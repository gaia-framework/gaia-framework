import type { Knex } from 'knex';
import { advanceSchedule } from '../../../watchers/domain/WatcherPolicy.js';
import { CronExpressionParser } from 'cron-parser';
import { githubStreamKey } from '../../../webhooks/domain/models/GitHubPullRequestObservation.js';
import { WorkflowError } from '../../domain/Workflow.js';
import type { WorkflowSource, WorkflowBinding } from '../../domain/WorkflowBinding.js';

export interface SourceFact {
  watcherCheckId?: string;
  sequence: number;
  id: string;
  expiresAt?: string;
  matches: boolean;
  payload: unknown;
  contextScope?: import('../../domain/Workflow.js').WorkflowContextScope;
  occurrences?: string[];
  nextReadyAt?: string;
}

type ScheduleSource = Extract<WorkflowSource, { kind: 'schedule' }>;
function cron(source: ScheduleSource) {
  const fields = source.recurrenceRule.trim().split(/\s+/);
  return {
    timezone: source.timezone,
    recurrenceRule: fields.length === 5 ? '0 ' + fields.join(' ') : source.recurrenceRule,
  };
}
function nextOccurrence(source: ScheduleSource, now: Date) {
  try {
    return advanceSchedule(cron(source), now);
  } catch {
    throw new WorkflowError(422, 'workflow_schedule_invalid', 'Invalid cron expression or time zone');
  }
}

export function nextSchedule(source: WorkflowSource, now: Date): string | null {
  return source.kind === 'schedule' ? nextOccurrence(source, now).toISOString() : null;
}

function scheduledFact(
  source: Extract<WorkflowSource, { kind: 'schedule' }>,
  firstDue: string,
  cursor: number,
  now: Date,
): SourceFact {
  const limit = source.catchUpLimit ?? 1;
  if (!Number.isInteger(limit) || limit < 1 || limit > 32)
    throw new WorkflowError(422, 'workflow_schedule_invalid', 'Catch-up must be between 1 and 32');
  // Reverse seeking is bounded even after years offline. Forward iteration defines actual instants across DST changes.
  const reverse = CronExpressionParser.parse(cron(source).recurrenceRule, {
    currentDate: new Date(now.getTime() + 1),
    tz: source.timezone,
    strict: true,
  });
  let start = firstDue;
  for (let i = 0; i < limit + 2; i++) {
    const candidate = reverse.prev().toDate().toISOString();
    start = candidate > firstDue ? candidate : firstDue;
    if (start === firstDue) break;
  }
  if (start !== firstDue) start = nextOccurrence(source, new Date(Date.parse(start) - 1)).toISOString();
  const occurrences = [start];
  let next = nextOccurrence(source, new Date(start));
  while (next <= now) {
    occurrences.push(next.toISOString());
    if (occurrences.length > limit) occurrences.shift();
    next = nextOccurrence(source, next);
  }
  const first = occurrences[0];
  const payload = {
    timezone: source.timezone,
    ...(first > firstDue ? { missedFrom: firstDue, missedBefore: first } : {}),
  };
  return { id: first, sequence: cursor + 1, matches: true, payload, occurrences, nextReadyAt: next.toISOString() };
}

export async function highWater(db: Knex.Transaction, owner: string, source: WorkflowSource): Promise<number> {
  if (source.kind === 'schedule' || source.kind === 'webhook') return 0;
  if (source.kind === 'github_webhook') {
    const sourceKey = githubStreamKey(source);
    await db('github_webhook_streams').insert({ sourceKey }).onConflict('sourceKey').ignore();
    await db('github_webhook_streams')
      .where({ sourceKey })
      .update({ sequence: db.ref('sequence') });
    return Number((await db('github_webhook_streams').where({ sourceKey }).first('sequence')).sequence);
  }
  const [table, key] =
    source.kind === 'watcher' ? ['watchers', 'matchSequence'] : ['connected_devices', 'eventSequence'];
  const query = db(table).where({ id: source.id, userId: owner });
  if (!(await query.clone().update({ [key]: db.ref(key) })))
    throw new WorkflowError(404, 'source_not_found', 'Source not found');
  return Number((await query.first(key))[key]);
}

async function nextGitHubObservation(
  db: Knex,
  source: Extract<WorkflowSource, { kind: 'github_webhook' }>,
  cursor: number,
): Promise<SourceFact | undefined> {
  const row = await db('github_webhook_facts')
    .where({ sourceKey: githubStreamKey(source) })
    .whereNotNull('payload')
    .where('sequence', '>', cursor)
    .orderBy('sequence')
    .first();
  if (!row) return;
  const payload = JSON.parse(row.payload);
  return {
    id: row.digest,
    sequence: Number(row.sequence),
    matches: !source.action || source.action === payload.action,
    payload: { ...payload, installationId: source.installationId, repositoryId: source.repositoryId },
  };
}

export async function nextFact(db: Knex, binding: WorkflowBinding, now: Date): Promise<SourceFact | undefined> {
  const source = binding.source;
  if (source.kind === 'github_webhook') {
    return nextGitHubObservation(db, source, binding.cursor);
  }
  if (source.kind === 'watcher') {
    const row = await db('watcher_match_facts')
      .where({ userId: binding.userId, watcherId: source.id })
      .where('sequence', '>', binding.cursor)
      .orderBy('sequence')
      .first();
    return (
      row && {
        sequence: Number(row.sequence),
        id: row.checkId,
        watcherCheckId: row.checkId,
        matches: true,
        expiresAt: row.expiresAt ?? undefined,
        contextScope: JSON.parse(row.scopeJson),
        payload: JSON.parse(row.payloadJson),
      }
    );
  }
  if (source.kind === 'device_event') {
    const row = await db('connected_device_events')
      .where({ userId: binding.userId, deviceId: source.id })
      .where('sourceSequence', '>', binding.cursor)
      .orderBy('sourceSequence')
      .first();
    return (
      row && {
        sequence: Number(row.sourceSequence),
        id: row.id,
        matches: row.eventType === source.event && (!source.streamKey || source.streamKey === row.streamKey),
        expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : undefined,
        payload: {
          eventId: row.id,
          deviceId: row.deviceId,
          event: row.eventType,
          streamKey: row.streamKey,
          payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
        },
      }
    );
  }
  if (source.kind === 'schedule' && binding.readyAt && binding.readyAt <= now.toISOString()) {
    return scheduledFact(source, binding.readyAt, binding.cursor, now);
  }
}
