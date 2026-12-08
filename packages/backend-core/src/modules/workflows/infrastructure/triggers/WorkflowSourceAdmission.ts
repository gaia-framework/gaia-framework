import { githubStreamKey } from '../../../webhooks/domain/models/GitHubPullRequestObservation.js';
import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { WorkflowError } from '../../domain/Workflow.js';
import type { WorkflowSource } from '../../domain/WorkflowBinding.js';
import type { SourceFact } from './WorkflowBindingSources.js';

type Item = { id: string };
function identified(value: unknown): value is Item {
  return (
    value !== null && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && value.id.length > 0
  );
}

/** The producer selects qualifying items. A mutable title cannot identify an item. */
export function eligibleFacts(source: WorkflowSource, fact: SourceFact): SourceFact[] {
  if (source.kind === 'schedule' && fact.occurrences) {
    return fact.occurrences.map((instant) => ({
      ...fact,
      id: instant,
      payload: { ...(fact.payload as object), scheduledAt: instant },
    }));
  }
  if (source.kind !== 'watcher' || source.mode !== 'per-item') return [fact];
  const payload = fact.payload as { items?: unknown[] };
  if (
    !Array.isArray(payload?.items) ||
    payload.items.length === 0 ||
    payload.items.length > 100 ||
    !payload.items.every(identified)
  )
    throw new WorkflowError(409, 'workflow_item_identity_missing', 'This match lacks qualified item identities');
  if (new Set(payload.items.map((item) => item.id)).size !== payload.items.length)
    throw new WorkflowError(409, 'workflow_item_identity_missing', 'The source contains duplicate item identities');
  const { items, ...match } = payload;
  return items.map((item) => ({
    ...fact,
    id: createHash('sha256')
      .update(JSON.stringify([fact.id, item.id]))
      .digest('hex'),
    payload: { ...match, item },
  }));
}

export async function checkSource(
  db: Knex,
  userId: string,
  projectId: string | null,
  source: WorkflowSource,
): Promise<void> {
  if (source.kind === 'watcher') {
    const watcher = await db('watchers').where({ id: source.id, userId }).first('definition');
    if (!watcher) throw new WorkflowError(404, 'source_not_found', 'Watcher not found');
    const scope = JSON.parse(watcher.definition).contextScope;
    if ((scope?.projectId ?? null) !== projectId)
      throw new WorkflowError(403, 'workflow_source_scope', 'Watcher and workflow must share their project scope');
  }
  if (source.kind === 'device_event') {
    const device = await db('connected_devices')
      .where({ id: source.id, userId })
      .first('trusted', 'revokedAt', 'status', 'supportedEvents', 'eventDescriptors');
    if (!device || device.revokedAt || device.status === 'revoked' || !device.trusted)
      throw new WorkflowError(403, 'workflow_device_unavailable', 'Device trust is required');
    const names = list(device.supportedEvents);
    const descriptors = list(device.eventDescriptors);
    if (
      !names.includes(source.event) &&
      !descriptors.some(
        (entry) => typeof entry === 'object' && entry !== null && 'event' in entry && entry.event === source.event,
      )
    )
      throw new WorkflowError(422, 'workflow_device_event_unavailable', 'The device does not advertise this event');
  }
}

function list(data: unknown): unknown[] {
  const parsed: unknown = typeof data === 'string' ? JSON.parse(data) : data;
  return Array.isArray(parsed) ? parsed : [];
}

export async function requireContiguous(
  db: Knex,
  owner: string,
  source: WorkflowSource,
  cursor: number,
  fact?: SourceFact,
): Promise<void> {
  if (fact?.sequence === cursor + 1) return;
  if (source.kind === 'schedule' || source.kind === 'webhook') return;
  const lookup =
    source.kind === 'github_webhook' ? githubCursor(db, source, cursor) : ownerCursor(db, owner, source, cursor);
  const boundary = await lookup.first();
  if (!boundary) throw new WorkflowError(404, 'source_not_found', 'Workflow trigger source no longer exists');
  if (Number(boundary.highWater) > cursor && !boundary.hasNext)
    throw new WorkflowError(409, 'workflow_source_gap', 'Source evidence expired before delivery');
}
function githubCursor(db: Knex, source: Extract<WorkflowSource, { kind: 'github_webhook' }>, cursor: number) {
  const sourceKey = githubStreamKey(source);
  const next = db('github_webhook_facts')
    .select(db.raw('1'))
    .where({ sourceKey, sequence: cursor + 1 })
    .whereNotNull('payload');
  return db('github_webhook_streams')
    .where({ sourceKey })
    .select({ highWater: 'sequence' })
    .select(db.raw('exists ? as ??', [next, 'hasNext']));
}
function ownerCursor(
  db: Knex,
  userId: string,
  source: Extract<WorkflowSource, { kind: 'watcher' | 'device_event' }>,
  cursor: number,
) {
  const watch = source.kind === 'watcher';
  const sourceTable = watch ? 'watchers' : 'connected_devices';
  const next = db(watch ? 'watcher_match_facts' : 'connected_device_events')
    .select(db.raw('1'))
    .where({ userId })
    .where(watch ? 'watcherId' : 'deviceId', source.id)
    .where(watch ? 'sequence' : 'sourceSequence', cursor + 1);
  return db(sourceTable)
    .where({ id: source.id, userId })
    .select({ highWater: watch ? 'matchSequence' : 'eventSequence' })
    .select(db.raw('exists ? as ??', [next, 'hasNext']));
}
