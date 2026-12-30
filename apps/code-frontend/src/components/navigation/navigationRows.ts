import type { CodeSummary, Organization } from '@gaia-framework/code-preview-client';
import { isActiveTask } from '../../state/taskStatus.ts';

export type TaskFilter = 'all' | 'active' | 'attention';

export function needsAttention(row: CodeSummary) {
  return !!(row.approval || row.question || row.state === 'blocked');
}

// On narrow sidebars the rest of a long task title can be elided.
function titleGroup(row: CodeSummary) {
  return JSON.stringify([row.repository, row.title.trimStart().slice(0, 16).toLowerCase()]);
}

function shortBranch(row: CodeSummary) {
  return (row.branch ?? '').trim().replace(/^gaia\/([\da-f]{8})-[\da-f-]{27}$/i, '$1');
}

function duplicateValues(rows: CodeSummary[], label: (row: CodeSummary) => string) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const row of rows) {
    const value = label(row);
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return duplicates;
}

// During checkout several tasks may still have the same base branch.
function taskReferences(groups: Map<string, CodeSummary[]>) {
  const references = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const shared = duplicateValues(group, shortBranch);
    const prefixes = duplicateValues(group, (row) => row.id.slice(0, 8));
    for (const row of group) {
      const branch = shortBranch(row);
      const prefix = row.id.slice(0, 8);
      const id = prefixes.has(prefix) ? row.id.slice(-8) : prefix;
      references.set(row.id, branch && !shared.has(branch) ? branch : '#' + id);
    }
  }
  return references;
}

export function navigationRows(
  rows: CodeSummary[],
  organization: Organization | undefined,
  query: string,
  archive: boolean,
) {
  const all = organization?.projects ?? [];
  const meta = new Map(organization?.items.map((item) => [item.sessionId, item]));
  const names = new Map(all.map((project) => [project.id, project.name]));
  const matches: CodeSummary[] = [];
  const active: CodeSummary[] = [];
  const attention: CodeSummary[] = [];
  const previous: CodeSummary[] = [];
  const pinned: CodeSummary[] = [];
  const folders = new Map<string, CodeSummary[]>();
  const titles = new Map<string, CodeSummary[]>();
  const identifier = query.startsWith('#') ? query.slice(1) : '';

  const isArchived = (row: CodeSummary) => archive && meta.get(row.id)?.archivedVersion === row.version;

  // All groups follow the same stable order as the task index.
  for (const row of rows) {
    const item = meta.get(row.id);
    if (query) {
      const values = [row.title, row.branch, row.host, row.repository, names.get(item?.projectId ?? '')];
      const identified = identifier && row.id.toLowerCase().includes(identifier);
      if (!identified && !values.join(' ').toLowerCase().includes(query)) continue;
    }
    const key = titleGroup(row);
    const group = titles.get(key);
    if (group) group.push(row);
    else titles.set(key, [row]);

    if (isArchived(row)) {
      previous.push(row);
      continue;
    }
    matches.push(row);
    if (isActiveTask(row)) active.push(row);
    if (needsAttention(row)) attention.push(row);
    if (item?.pinned) pinned.push(row);
    if (item?.projectId) {
      const folder = folders.get(item.projectId);
      if (folder) folder.push(row);
      else folders.set(item.projectId, [row]);
    }
  }

  const references = taskReferences(titles);
  return { all, meta, matches, active, attention, previous, pinned, folders, references, isArchived };
}
