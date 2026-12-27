import type { ContextBudgetSnapshot } from '../../../core/domain/ports/ai/llm/RunContextAdapter.js';

export type ToolActivity = {
  id: string;
  operation: 'list' | 'read' | 'edit' | 'create' | 'diff' | 'check' | 'debug' | 'report' | 'verify';
  state: 'running' | 'completed' | 'failed' | 'stopped';
  path?: string;
  command?: string;
  additions?: number;
  deletions?: number;
  hasDetail?: boolean;
};

export type ActivityDetail = { patch?: string; output?: string; truncated: boolean };

/** A public, task-scoped record. Never store raw provider events or tool arguments here. */
export type ActivityEntry = Partial<ToolActivity> & {
  kind: 'progress' | 'tool' | 'reasoning' | 'compaction';
  text: string;
  at: string;
};

export type AgentIntegration = 'pending' | 'applied' | 'conflict' | 'discarded';

export type AgentActivity = {
  id: string;
  name: string;
  task: string;
  model: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'stopped';
  updatedAt: string;
  summary?: string;
  team?: string;
  workspace?: 'shared' | 'isolated';
  changes?: { path: string; additions: number; deletions: number; state: AgentIntegration }[];
  integration?: AgentIntegration;
  context?: ContextBudgetSnapshot & { at: string };
};

export type TurnActivity = {
  agents?: AgentActivity[];
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  entries: ActivityEntry[];
  omitted?: number;
  inputTokens?: number;
  outputTokens?: number;
  context?: ContextBudgetSnapshot & { at: string };
};

export function startActivity(id: string): TurnActivity {
  return { id, startedAt: new Date().toISOString(), status: 'running', entries: [] };
}

export function finishActivity(
  activity: TurnActivity | undefined,
  status: Exclude<TurnActivity['status'], 'running'>,
) {
  if (activity?.status !== 'running') return;
  for (const agent of activity.agents ?? []) {
    if (agent.status === 'running' || agent.status === 'queued') {
      agent.status = status === 'stopped' ? 'stopped' : 'failed';
    }
  }
  for (const item of activity.entries) {
    if (item.state === 'running') item.state = status === 'stopped' ? 'stopped' : 'failed';
  }
  activity.status = status;
  activity.finishedAt = new Date().toISOString();
}

// Details travel with the task snapshot on mobile. Bound diagnostics independently of the transcript.
const maxCharacters = 24000;
const maxEntries = 120;
// Sequence only breaks timestamp ties during replay. It isn't part of the public snapshot.
const replayOrder = new WeakMap<ActivityEntry, number>();

export function addActivity(
  activity: TurnActivity | undefined,
  kind: ActivityEntry['kind'],
  value: string,
  at = new Date().toISOString(),
  sequence?: number,
  tool?: ToolActivity,
) {
  if (activity?.status !== 'running') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const text = trimmed.length > 3000 ? Array.from(trimmed).slice(0, 2999).join('') + '…' : trimmed;
  const { entries } = activity;
  const last = entries.at(-1);
  // Distinct summary items may repeat verbatim. RunActivity de-duplicates their event and content IDs.
  if (kind === 'progress' && last?.kind === kind && last.text === text) return false;
  const entry = { kind, text, at, ...tool };
  if (sequence !== undefined) replayOrder.set(entry, sequence);
  const index = entries.findIndex(
    (item) =>
      item.at > at || (item.at === at && sequence !== undefined && (replayOrder.get(item) ?? -1) > sequence),
  );
  entries.splice(index < 0 ? entries.length : index, 0, entry);
  let size = entries.reduce((total, item) => total + item.text.length, 0);
  while (entries.length > maxEntries || size > maxCharacters) {
    size -= entries.shift()!.text.length;
    activity.omitted = (activity.omitted ?? 0) + 1;
  }
  return true;
}
