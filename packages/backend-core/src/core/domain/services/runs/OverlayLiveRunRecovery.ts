import type { Run } from '../../models/runs/Run.js';
import type { RunEvent } from '../../models/runs/RunEvent.js';
import type { RunRecoverySnapshot } from '../../models/runs/RunRecoverySnapshot.js';
import type { RunEventRepository } from '../../ports/repositories/runs/RunEventRepository.js';
import type { RunLiveEventBuffer } from './RunLiveEventBuffer.js';
import {
  buildRunRecoveryProjectionFromSnapshot,
  buildRunRecoverySnapshotFromProjection,
  createBaseRunRecoveryProjection,
  foldRunRecoveryProjection,
} from './RunRecoveryProjectionSupport.js';

/** Recover speculative events even when a later durable terminal event advanced the cursor. */
export async function overlayLiveRunRecovery(
  run: Run,
  snapshot: RunRecoverySnapshot,
  repository: RunEventRepository,
  buffer: RunLiveEventBuffer,
): Promise<RunRecoverySnapshot> {
  // The live lane is best-effort; an unavailable cache must not hide durable output.
  const live = await buffer.list(run.id, 0).catch(() => []);

  if (live.length === 0) return snapshot;

  const active = run.status === 'queued' || run.status === 'running';
  const earlier = live.filter(event => event.sequence <= snapshot.latestSequence);
  const durableAfterSequence = earlier.length > 0 ? undefined : snapshot.latestSequence;
  const durable = earlier.length > 0 || active
    ? await repository.list(run.id, durableAfterSequence).catch(() => null)
    : [];

  if (!durable) return snapshot;

  const durableSequences = new Set(durable.map(event => event.sequence));
  const rebuild = earlier.some(event => !durableSequences.has(event.sequence));
  const events = mergedRecoveryEvents(durable, live)
    .filter(event => rebuild || event.sequence > snapshot.latestSequence);

  if (events.length === 0) return snapshot;

  // Pruning can leave an old cache entry without the history needed to rebuild retained output.
  if (rebuild && !active && !hasRecoveryHistoryThrough(events, snapshot.latestSequence)) return snapshot;

  let projection = rebuild ? createBaseRunRecoveryProjection(run) : buildRunRecoveryProjectionFromSnapshot(run, snapshot);

  for (const event of events) {
    if (active && event.sequence !== projection.latestSequence + 1) break;

    projection = foldRunRecoveryProjection(projection, run, event);
  }

  return buildRunRecoverySnapshotFromProjection(projection);
}

function mergedRecoveryEvents(durable: RunEvent[], live: RunEvent[]): RunEvent[] {
  const merged = new Map(live.map(event => [event.sequence, event]));

  for (const event of durable) merged.set(event.sequence, event);

  return [...merged.values()].sort((left, right) => left.sequence - right.sequence);
}

function hasRecoveryHistoryThrough(events: RunEvent[], sequence: number): boolean {
  let expected = 1;

  for (const event of events) {
    if (expected > sequence) return true;

    if (event.sequence !== expected) return false;

    expected += 1;
  }

  return expected > sequence;
}
