import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { formatPatch, structuredPatch } from 'diff';
import {
  addActivity,
  type ActivityDetail,
  type ActivityEntry,
  type ToolActivity,
} from '../../../modules/code/domain/Activity.js';
import { allowedPath, type Check, type Task } from '../../../modules/code/domain/Session.js';
import type { Journal } from '../../../modules/code/infrastructure/persistence/Journal.js';

const detailLimit = 60000;
const sensitiveField = /\b[\w-]{0,96}(?:token|secret|password|api[_-]?key|authorization)["']?/;
const separator = String.raw`(?:[ \t]*[:=][ \t]*|[ \t]+)`;
const sensitiveValue = /(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/;
const secretAssignment = new RegExp('(' + sensitiveField.source + separator + ')' + sensitiveValue.source, 'gi');

function visible(text: string) {
  return stripVTControlCharacters(text)
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [redacted]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(secretAssignment, '$1[redacted]')
    .replace(/\b(?:gc_|pair_|gh[pousr]_|github_pat_|sk-)[a-zA-Z0-9_-]{14,}/g, '[redacted]')
    .replace(
      /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/g,
      '[redacted]',
    );
}

function command(value: string) {
  const safe = visible(value);
  return safe.length > 2048 ? safe.slice(0, 2047) + '…' : safe;
}

function detail(kind: 'output' | 'patch', raw: string): ActivityDetail {
  const text = visible(raw);
  return { [kind]: text.slice(0, detailLimit), truncated: text.length > detailLimit };
}

// Capture this edit's actual preimage. A later review may include several edits to the same file.
export function editDetail(entry: ActivityEntry, before: string, after: string) {
  if (!entry.path || !allowedPath(entry.path)) return;
  const patch = structuredPatch(
    entry.operation === 'create' ? '/dev/null' : 'a/' + entry.path,
    'b/' + entry.path,
    before,
    after,
    '',
    '',
    { context: 3, timeout: 80, maxEditLength: 4000 },
  );
  if (!patch) return;
  let additions = 0;
  let deletions = 0;
  for (const hunk of patch.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) additions++;
      if (line.startsWith('-')) deletions++;
    }
  }
  entry.additions = additions;
  entry.deletions = deletions;
  if (patch.hunks.length) return detail('patch', formatPatch(patch));
}

export class ToolTrace {
  private readonly entry?: ActivityEntry;
  private body?: ActivityDetail;

  constructor(
    private readonly task: Task,
    private readonly journal: Journal,
    operation: ToolActivity['operation'],
    path?: string,
    test?: string,
  ) {
    const activity = task.history.at(-1)?.activity;
    const id = randomUUID();
    if (
      !addActivity(activity, 'tool', task.message, undefined, undefined, {
        operation,
        id,
        state: 'running',
        path: path && allowedPath(path) ? path : undefined,
        command: test ? command(test) : undefined,
      })
    )
      return;
    this.entry = activity?.entries.find((entry) => entry.id === id);
    this.journal.save(task);
  }

  edited(before: string, after: string, created = false) {
    if (!this.entry) return;
    if (created) this.entry.operation = 'create';
    try {
      this.body = editDetail(this.entry, before, after);
    } catch {
      // A failed preview must never make the model retry a successful file write.
    }
  }

  checked(check: Check) {
    if (!this.entry) return;
    this.entry.command = command(check.name);
    this.entry.state = check.status === 'passed' ? 'completed' : 'failed';
    this.body = detail('output', check.output);
  }

  finish(error: boolean, stopped: boolean) {
    const entry = this.entry;
    if (!entry?.id || !this.task.history.at(-1)?.activity?.entries.includes(entry)) return;
    if (entry.state === 'running') {
      const result = error ? 'failed' : 'completed';
      entry.state = stopped ? 'stopped' : result;
    }
    entry.hasDetail = !!this.body;
    this.journal.save(this.task, [], false, this.body && { entry: entry.id, body: this.body });
  }
}
