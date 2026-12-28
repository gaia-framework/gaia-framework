import type { RunEvent } from '../../../core/domain/models/runs/RunEvent.js';
import type { RunEventBus } from '../../../core/domain/services/runs/RunEventBus.js';
import type { AgentActivity, TurnActivity } from '../../../modules/code/domain/Activity.js';

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function label(value: unknown, length: number) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (text.length <= length) return text;

  return text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function identifier(value: unknown) {
  return typeof value === 'string' && value.length <= 128 ? value.trim() : '';
}

function assignment(value: unknown, team: boolean) {
  const preview = label(value, 240);
  // The team assignment starts with an internal board key. Preserve the
  // instruction itself in the specialist sheet without repeating the key.
  return team ? preview.replace(/^Team task [A-Za-z][A-Za-z0-9_-]{0,47}\s+/, '') || preview : preview;
}

export function contextSnapshot(event: RunEvent): TurnActivity['context'] {
  const usage = fields(fields(event.payload).usage);
  const { inputTokens, windowTokens, usableTokens, reservedOutputTokens, accuracy } = usage;
  if (
    typeof inputTokens !== 'number' ||
    typeof windowTokens !== 'number' ||
    typeof usableTokens !== 'number' ||
    typeof reservedOutputTokens !== 'number' ||
    ![inputTokens, windowTokens, usableTokens, reservedOutputTokens].every(Number.isSafeInteger) ||
    inputTokens < 0 ||
    reservedOutputTokens < 0 ||
    usableTokens <= 0 ||
    windowTokens - reservedOutputTokens !== usableTokens ||
    inputTokens > usableTokens ||
    (accuracy !== 'estimated' && accuracy !== 'measured')
  ) return undefined;

  return {
    inputTokens, windowTokens, reservedOutputTokens, usableTokens, accuracy,
    at: new Date(event.createdAt).toISOString(),
  };
}

function status(value: unknown): AgentActivity['status'] {
  switch (value) {
    case 'running':
    case 'completed':
    case 'failed':
      return value;
    case 'cancelled':
      return 'stopped';
    default:
      return 'queued';
  }
}

// The assignment and latest public update travel on the lead's own event
// stream. Never project worker prompts, hidden content or conversation IDs.
export class AgentUpdates {
  private readonly versions = new Map<string, number>();
  private readonly runs = new Map<string, string>();
  private readonly listeners = new Map<string, { run: string; unsubscribe?: () => void }>();
  private readonly usage = new Map<string, number>();
  private live?: {
    bus: Pick<RunEventBus, 'subscribe'>;
    owns: (run: string, worker: string) => Promise<boolean>;
    save: () => void;
  };

  connect(bus: Pick<RunEventBus, 'subscribe'>, owns: (run: string, worker: string) => Promise<boolean>, save: () => void) {
    this.live = { bus, owns, save };
  }

  disconnect() {
    this.live = undefined;
    for (const id of this.listeners.keys()) this.detach(id);
  }

  private detach(id: string) {
    const subscription = this.listeners.get(id);
    this.listeners.delete(id);
    try {
      subscription?.unsubscribe?.();
    } catch {
      // Ignore late callbacks after detaching, even if the bus is unavailable.
    }
  }

  // Observe only usage events for this exact assignment. A replacement Run or
  // cancellation can win the race with either asynchronous subscription step.
  private async listen(activity: TurnActivity, id: string, run: string) {
    const live = this.live;
    if (!live || !run || this.listeners.get(id)?.run === run) return;

    this.detach(id);
    const slot: { run: string; unsubscribe?: () => void } = { run };
    this.listeners.set(id, slot);
    const current = () => this.listeners.get(id) === slot && activity.status === 'running';
    try {
      if (!(await live.owns(run, id))) {
        if (current()) this.detach(id);
        return;
      }
      if (!current()) return;
      const unsubscribe = await live.bus.subscribe(run, (event) => {
        if (!current() || event.runId !== run || !event.type.startsWith('run.context.')) return;
        const agent = activity.agents?.find((item) => item.id === id);
        if (!agent || !this.measure(agent, event)) return;
        if (agent.status === 'queued') agent.status = 'running';
        agent.updatedAt = new Date(event.createdAt).toISOString();
        live.save();
      });
      if (current()) slot.unsubscribe = unsubscribe;
      else unsubscribe();
    } catch {
      // The authorized final replay below also works with an offline event bus.
      if (current()) this.detach(id);
    }
  }

  private measure(agent: AgentActivity, event: RunEvent) {
    if (event.type !== 'run.context.usage' && event.type !== 'run.context.compacted') return false;
    if ((this.usage.get(agent.id) ?? -1) >= event.sequence) return false;
    this.usage.set(agent.id, event.sequence);
    agent.context = event.type === 'run.context.usage' ? contextSnapshot(event) : undefined;
    return true;
  }

  receive(activity: TurnActivity, event: RunEvent, team: boolean) {
    if (event.type !== 'subagent.created' && event.type !== 'subagent.updated') return false;
    const worker = fields(fields(event.payload).subagent);
    const id = identifier(worker.id);
    const name = label(worker.name, 80);
    const model = label(worker.model, 160);
    if (!id || !name || !model || activity.status !== 'running' || (this.versions.get(id) ?? -1) >= event.sequence)
      return false;

    const agents = activity.agents ??= [];
    const index = agents.findIndex(agent => agent.id === id);
    const previous = agents[index];
    const runId = identifier(worker.currentRunId ?? worker.latestRunId);
    const same = !!runId && this.runs.get(id) === runId;
    const state = status(worker.currentRunStatus ?? worker.latestRunStatus);
    const agent: AgentActivity = {
      id,
      name,
      model,
      task: assignment(worker.task, team) || (same && previous?.task) || '',
      summary: state === 'queued' ? undefined : label(worker.latestUpdate, 240) || undefined,
      status: same && previous?.status === 'running' && state === 'queued' ? 'running' : state,
      team: team ? 'Agent team' : undefined,
      workspace: previous?.workspace,
      changes: previous?.changes,
      integration: previous?.integration,
      updatedAt: new Date(event.createdAt).toISOString(),
      context: same ? previous?.context : undefined,
    };
    this.versions.set(id, event.sequence);
    this.runs.set(id, runId);
    if (index < 0) agents.push(agent);
    else agents[index] = agent;
    if (!same) {
      this.usage.delete(id);
      this.detach(id);
    }
    if (agent.status === 'queued' || agent.status === 'running') void this.listen(activity, id, runId);
    else this.detach(id);
    return true;
  }

  async budgets(
    activity: TurnActivity,
    read: (id: string, worker: string, after?: number) => Promise<RunEvent[]>,
  ) {
    for (const agent of activity.agents ?? []) {
      const run = this.runs.get(agent.id);
      if (!run) continue;
      try {
        // Skip already measured turns when replaying an extended worker session.
        const events = await read(run, agent.id, this.usage.get(agent.id));
        if (this.runs.get(agent.id) !== run || activity.status !== 'running') continue;
        for (const event of events) {
          if (event.runId === run) this.measure(agent, event);
        }
      } catch {
        // Keep the last live measurement, if available.
      }
    }
  }
}
