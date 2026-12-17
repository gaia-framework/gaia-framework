import type { RunWorkReader } from '../../../core/application/services/runs/RunWorkReader.js';
import type { Container } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import type { ContextScope } from '../../../core/domain/models/projects/ContextScope.js';
import { InsightService } from '../../proactive-intelligence/application/InsightService.js';
import { sourceLimit, type Incomplete, type Row, type Sources } from '../application/Activity.js';
import { ActivityAccess } from './ActivityAccess.js';

type Timestamp = Date | string | number;
type Lifecycle = 'now' | 'monitoring' | 'history' | 'decision';
const states: Record<string, Record<string, Lifecycle>> = {
  run: {
    queued: 'now',
    running: 'now',
    queued_backpressure: 'now',
    queued_subagent: 'now',
    cancelling: 'now',
    waiting_for_approval: 'decision',
    waiting_for_voice_context: 'now',
    waiting_for_subagents: 'now',
    waiting_for_recovery: 'now',
    waiting_for_workspace: 'now',
    waiting_for_budget: 'now',
  },
  watcher: { active: 'monitoring', paused: 'monitoring', completed: 'history', needs_attention: 'decision' },
  goal: { active: 'monitoring', paused: 'monitoring', completed: 'history' },
  task: {
    running: 'now',
    active: 'monitoring',
    paused: 'monitoring',
    completed: 'history',
    cancelled: 'history',
    failed: 'history',
  },
  workflow: {
    pending: 'now',
    running: 'now',
    waiting: 'monitoring',
    cancelling: 'now',
    needs_attention: 'decision',
    completed: 'history',
    failed: 'history',
    cancelled: 'history',
  },
};

function row(source: string, sourceId: string, title: string, status: string, updated: Timestamp): Row {
  if (!Object.hasOwn(states[source], status)) throw new Error('Unsupported activity state');
  const phase = states[source][status];
  return {
    id: source + ':' + sourceId,
    source,
    sourceId,
    title,
    status,
    updatedAt: new Date(updated).toISOString(),
    needsYou: phase === 'decision',
    revision: 0,
    actions: [],
    detail: status.replaceAll('_', ' '),
    section: phase === 'decision' ? 'now' : phase,
  };
}

// Keep one malformed record or temporarily unavailable scope from hiding the
// rest of the same source. Do not expose the record or the underlying error.
async function project<T>(items: T[], incomplete: Incomplete, select: (item: T) => Promise<Row | undefined>) {
  const rows: Row[] = [];
  for (const item of items) {
    try {
      const result = await select(item);
      if (result) rows.push(result);
    } catch {
      incomplete();
    }
  }
  return rows;
}

async function* windows<T extends RecordBase>(
  query: Knex.QueryBuilder,
  alias: string,
  history: boolean,
  access: ActivityAccess,
  ids: (record: T) => (string | null)[],
  incomplete: Incomplete,
  select: (record: T) => Promise<Row | undefined>,
) {
  // Apply authorization inside every keyset window, including empty ones.
  // An entirely hidden batch is not the end of the feed.
  let after: string | undefined;
  if (!history) query.whereNotIn(alias + '.status', ['completed', 'failed', 'cancelled']);
  for (;;) {
    const key = alias + '.id';
    const batch = query.clone().orderBy(key).limit(sourceLimit);
    if (after) batch.where(key, '>', after);
    const records: T[] = await batch;
    await access.load(records.flatMap(ids));
    if (records.length) yield await project(records, incomplete, select);
    if (records.length < sourceLimit) return;
    after = records.at(-1)!.id;
  }
}

interface RecordBase {
  id: string;
  status: string;
  updatedAt: Timestamp;
}
interface Run extends RecordBase {
  conversationId: string;
  projectId: string | null;
  statusDetail: string | null;
}
interface Watcher extends RecordBase {
  conversationId: string | null;
  definition: string;
  revision: number;
  nextCheckAt: string | null;
}
interface Task extends RecordBase {
  executing: boolean;
  originConversationId: string | null;
  targetConversationId: string | null;
  payload: string;
  nextTriggerAt: Timestamp | null;
  version: number;
}
interface Execution extends RecordBase {
  name: string;
  projectId: string | null;
  workflowProject: string | null;
  conversationId: string | null;
  sequence: number;
  contextScope: string;
}

function runs(db: Knex, owner: string, access: ActivityAccess, incomplete: Incomplete, history: boolean) {
  // Automated executions already have their own roots. Short interactive
  // replies stay in chat unless they are blocked on a user or tool decision.
  return windows<Run>(
    db('runs as r')
      .where({ 'r.userId': owner })
      .whereNull('r.parentRunId')
      .where((q) => q.whereNull('r.origin').orWhere('r.origin', 'interactive'))
      .whereIn('r.status', ['queued', 'running'])
      .where((q) =>
        q.whereNotNull('r.statusDetail').orWhere('r.createdAt', '<=', new Date(Date.now() - 30_000)),
      )
      .select('r.id', 'r.conversationId', 'r.projectId', 'r.status', 'r.statusDetail', 'r.updatedAt'),
    'r',
    history,
    access,
    (r) => [r.conversationId],
    incomplete,
    async (r) => {
      if (!r.conversationId) return;
      const destination = await access.destination(r.conversationId, undefined, r.projectId);
      if (!destination) return;
      const base = row('run', r.id, 'Chat in progress', r.statusDetail || r.status, r.updatedAt);
      return { ...base, ...destination, conversationId: r.conversationId };
    },
  );
}

function watchers(db: Knex, owner: string, access: ActivityAccess, incomplete: Incomplete, history: boolean) {
  return windows<Watcher>(
    db('watchers as w')
      .where({ 'w.userId': owner })
      .select('id', 'status', 'updatedAt', 'definition', 'conversationId', 'revision', 'nextCheckAt'),
    'w',
    history,
    access,
    (w) => [w.conversationId],
    incomplete,
    async (w) => {
      const definition: { name?: string; contextScope?: ContextScope } = JSON.parse(w.definition);
      const destination = await access.destination(w.conversationId, definition.contextScope);
      if (!destination) return;
      const base = row('watcher', w.id, definition.name || 'Watcher', w.status, w.updatedAt);
      return {
        ...base,
        ...destination,
        revision: w.revision,
        nextCheckAt: w.status === 'active' ? (w.nextCheckAt ?? undefined) : undefined,
      };
    },
  );
}

function tasks(db: Knex, owner: string, access: ActivityAccess, incomplete: Incomplete, history: boolean) {
  const running = db('task_executions as x')
    .select('x.id')
    .whereRaw('?? = ??', ['x.taskDefinitionId', 't.id'])
    .where('x.userId', owner)
    .whereIn('x.status', ['running', 'awaiting_run']);
  return windows<Task>(
    db('task_definitions as t')
      .where({ 't.userId': owner })
      .select(
        'id',
        'status',
        'updatedAt',
        'originConversationId',
        'targetConversationId',
        'payload',
        'nextTriggerAt',
        'version',
        db.raw('exists ? as ??', [running, 'executing']),
      ),
    't',
    history,
    access,
    (t) => [t.originConversationId, t.targetConversationId],
    incomplete,
    async (t) => {
      const origin = await access.destination(t.originConversationId);
      const target = await access.destination(t.targetConversationId);
      if (!origin || !target) return;
      if (
        origin.conversationId &&
        target.conversationId &&
        (origin.projectId !== target.projectId || origin.assistantId !== target.assistantId)
      )
        return;
      const payload = typeof t.payload === 'string' ? JSON.parse(t.payload) : t.payload;
      const title = payload.kind === 'message' ? payload.subject || 'Scheduled reminder' : 'Scheduled task';
      const base = row(
        'task',
        t.id,
        title,
        t.executing && t.status === 'active' ? 'running' : t.status,
        t.updatedAt,
      );
      const nextCheckAt =
        t.status === 'active' && t.nextTriggerAt ? new Date(t.nextTriggerAt).toISOString() : undefined;
      return {
        ...base,
        ...(t.originConversationId ? origin : target),
        nextCheckAt,
        revision: t.version ?? 0,
      };
    },
  );
}

function workflows(
  db: Knex,
  owner: string,
  access: ActivityAccess,
  incomplete: Incomplete,
  history: boolean,
) {
  // Do not load workflow inputs, outputs, trace or step payloads into Activity.
  return windows<Execution>(
    db('workflow_executions as e')
      .join('workflows as w', 'w.id', 'e.workflowId')
      .where({ 'w.userId': owner, 'e.userId': owner })
      .whereNull('e.parentExecutionId')
      .select(
        'w.name',
        'w.projectId as workflowProject',
        'e.projectId',
        'e.id',
        'e.status',
        'e.updatedAt',
        'e.sequence',
        'e.conversationId',
        'e.contextScope',
      ),
    'e',
    history,
    access,
    (e) => [e.conversationId],
    incomplete,
    async (e) => {
      if (e.workflowProject !== e.projectId) return;
      const recorded: ContextScope = JSON.parse(e.contextScope);
      if (!recorded) return;
      const destination = await access.destination(e.conversationId, recorded, e.projectId);
      if (!destination) return;
      const base = row('workflow', e.id, e.name, e.status, e.updatedAt);
      return { ...base, ...destination, conversationId: e.conversationId ?? undefined, revision: e.sequence };
    },
  );
}

export function feeds(container: Container, privateChats?: RunWorkReader): Sources {
  function source(read: typeof runs) {
    return (owner: string, incomplete: Incomplete, history: boolean) => {
      const db = container.get<Knex>(CoreTypes.KnexClient);
      return read(
        db,
        owner,
        new ActivityAccess(db, owner, container.get(InsightService), privateChats),
        incomplete,
        history,
      );
    };
  }
  return {
    // Work lookup uses the more restrictive interactive Run projection instead.
    ...(privateChats ? {} : { run: source(runs) }),
    watcher: source(watchers),
    task: source(tasks),
    workflow: source(workflows),
    async goal(owner, incomplete) {
      const service = container.get(InsightService);
      return project(await service.delegationGoals(owner), incomplete, async (g) => {
        if (!(await service.validScope(owner, g))) return;
        const base = row('goal', g.id, g.title, g.state, g.changedAt);
        return {
          ...base,
          projectId: g.projectId ?? undefined,
          assistantId: g.assistantId ?? undefined,
          done: g.steps.filter((s) => s.done).length,
          total: g.steps.length,
        };
      });
    },
  };
}
