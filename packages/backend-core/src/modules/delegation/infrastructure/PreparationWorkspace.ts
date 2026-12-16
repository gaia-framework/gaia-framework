import type { Knex } from 'knex';
import { z } from 'zod';
import type { Scope } from '../domain/Assignment.js';

type Check = { done: boolean; detail: string };
interface ReceiptRow {
  workspaceId: string;
  toolCalls: unknown;
}

const unresolved = (): Check => ({ done: false, detail: 'No conclusive test receipt in this destination.' });
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

// Match only unambiguous test commands. Never parse shell expressions, run a command, or read stdout.
const tests = new Set([
  'yarn test',
  'npm test',
  'pnpm test',
  'node --test',
  'dotnet test',
  'go test ./...',
  'cargo test',
  'pytest',
  'python -m pytest',
  './gradlew test',
  'swift test',
]);

function readCalls(raw: unknown): unknown[] | undefined {
  try {
    const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function passed(call: Record<string, unknown>): boolean {
  const output = call.output;
  return (
    call.executionStatus === 'succeeded' &&
    call.error == null &&
    (call.approvalStatus === 'not_required' || call.approvalStatus === 'approved') &&
    record(output) &&
    output.exitCode === 0 &&
    output.signal == null &&
    output.cancelled !== true &&
    output.timedOut !== true &&
    output.success !== false
  );
}

function inspect(workspaceId: string, rows: ReceiptRow[]): Check {
  let count = 0;
  for (const row of rows) {
    const calls = readCalls(row.toolCalls);
    if (!calls) return unresolved();

    for (const call of calls) {
      if (!record(call) || call.toolName !== 'workspace_exec') continue;
      const args = call.toolArguments;
      if (!record(args) || args.runId !== workspaceId) continue;
      if (typeof args.command !== 'string' || !tests.has(args.command.trim())) continue;
      if (args.async === true || !passed(call)) {
        return { done: false, detail: 'A test command failed or lacks a final successful exit receipt.' };
      }
      count++;
    }
  }
  if (!count) return unresolved();
  return {
    done: true,
    detail: `${count} recorded test command${count === 1 ? '' : 's'} exited with code 0. Historical evidence only.`,
  };
}

/**
 * Owner-selected historical evidence, never a request to rerun a suite. A successful tool invocation
 * can still contain a failed process. Bind to the original completed Run and non-Fresh conversation.
 */
export async function readWorkspaceChecks(
  db: Knex,
  owner: string,
  scope: Scope,
  labels: string[],
): Promise<Map<string, Check>> {
  const targets = new Map<string, string>();
  for (const label of labels) {
    const id = z.uuid().safeParse(/^workspace (\S+)$/i.exec(label)?.[1]);
    if (id.success) targets.set(label, id.data);
  }
  const result = new Map<string, Check>();
  if (!targets.size) return result;

  const rows: ReceiptRow[] = await db('workspace_runs as w')
    .join('runs as r', 'w.parentRunId', 'r.id')
    .join('conversations as c', 'r.conversationId', 'c.id')
    .join('run_approval_checkpoints as p', 'p.runId', 'r.id')
    .whereRaw('?? = cast(?? as text)', ['w.conversationId', 'c.id'])
    .whereIn('w.id', [...targets.values()])
    .where({
      'w.userId': owner,
      'r.userId': owner,
      'c.userId': owner,
      'c.purpose': 'chat',
      'c.fresh': false,
      'c.projectId': scope.projectId ?? null,
      'c.assistantId': scope.assistantId ?? null,
      'r.status': 'completed',
      'w.status': 'completed',
      'p.status': 'consumed',
      'p.durableExecution': true,
    })
    .select('w.id as workspaceId', 'p.toolCalls');

  for (const [label, id] of targets) {
    result.set(
      label,
      inspect(
        id,
        rows.filter((row) => row.workspaceId === id),
      ),
    );
  }
  return result;
}
