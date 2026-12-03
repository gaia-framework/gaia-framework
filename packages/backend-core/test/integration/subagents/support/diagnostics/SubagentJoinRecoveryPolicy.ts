import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { readSubagentRecoveryDiagnostics } from './SubagentRecoveryDiagnostics.ts';

export type JoinRecoveryObservation = Pick<Awaited<ReturnType<typeof readSubagentRecoveryDiagnostics>>, 'run' | 'checkpoint' | 'root' | 'lease'>;
export interface RecoveryDeadlineClock {
  monotonicNow(): number;
  epochNow(): number;
  sleep(milliseconds: number): Promise<void>;
}

export function standaloneJoinRecoveryDeadlineMs(timing: { leaseDurationMs: number; recoveryIntervalMs: number }): number {
  assert(Number.isSafeInteger(timing.leaseDurationMs) && timing.leaseDurationMs > 0);
  assert(Number.isSafeInteger(timing.recoveryIntervalMs) && timing.recoveryIntervalMs > 0);

  // A dead owner can retain a full lease. The next periodic scan then admits
  // recovery, after which the fixture retains its existing 60s completion bound.
  const deadlineMs = timing.leaseDurationMs + timing.recoveryIntervalMs + 60_000;

  assert(Number.isSafeInteger(deadlineMs));

  return deadlineMs;
}

export function recoveryTimestampMilliseconds(value: unknown): number {
  const timestamp = value instanceof Date ? value.getTime()
    : typeof value === 'number' ? value
      : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ? Date.parse(value) : NaN;

  assert(Number.isSafeInteger(timestamp) && timestamp >= 0 && timestamp <= 8_640_000_000_000_000, 'Invalid persisted completion timestamp');

  if (typeof value === 'string') assert.equal(new Date(timestamp).toISOString(), value, 'Invalid persisted completion timestamp');

  return timestamp;
}

function isRecoveredJoinComplete(metadata: JoinRecoveryObservation, runId: string, checkpointId: string): boolean {
  const { run, checkpoint, root, lease } = metadata;

  assert.equal(run?.id, runId);
  assert.equal(checkpoint?.id, checkpointId, 'Recovery must retain the original durable join boundary');
  assert.equal(checkpoint.kind, 'subagent_join');
  assert.equal(checkpoint.durableExecution, true);
  assert.equal(checkpoint.status, run.status === 'completed' ? 'consumed' : 'executing');
  assert.deepEqual(checkpoint.toolOutcomes.map(call => call.providerCallId).sort(), [`${runId}:spawn:alpha`, `${runId}:spawn:beta`]);
  assert(checkpoint.toolOutcomes.every(call => call.toolName === 'subagent_spawn'
    && call.executionStatus === 'succeeded' && call.hasOutput), 'Both original spawn outcomes must remain durably terminal');
  assert.equal(root?.rootRunId, runId);
  assert.equal(root?.admissionCount, 2, 'Recovery must not duplicate assignment admissions');
  assert(!['failed', 'cancelled'].includes(String(run?.status)), `Run terminated before completing its retained join: ${run?.status}`);

  return run?.status === 'completed' && root?.activeCount === 0 && !lease;
}

export async function pollRecoveredJoin<T extends JoinRecoveryObservation>(options: {
  runId: string; checkpointId: string; timeoutMs: number; observe(): Promise<T>; clock?: RecoveryDeadlineClock;
}): Promise<{ completed: boolean; metadata: T; deadlineEpochMs: number }> {
  const clock = options.clock ?? { monotonicNow: () => performance.now(), epochNow: () => Date.now(), sleep: delay };

  assert(Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0);
  const deadlineEpochMs = clock.epochNow() + options.timeoutMs;
  const deadline = clock.monotonicNow() + options.timeoutMs;

  while (true) {
    const finalObservation = clock.monotonicNow() >= deadline;
    const metadata = await options.observe();

    if (isRecoveredJoinComplete(metadata, options.runId, options.checkpointId)) {
      const completedAt = recoveryTimestampMilliseconds(metadata.run.completedAt);

      return { completed: completedAt <= Math.min(deadlineEpochMs, clock.epochNow()), metadata, deadlineEpochMs };
    }

    if (finalObservation) return { completed: false, metadata, deadlineEpochMs };

    const remaining = deadline - clock.monotonicNow();
    // The read following this bounded sleep is the final observation. Its saved
    // completion timestamp must still belong to the original deadline above.
    if (remaining > 0) await clock.sleep(Math.min(1000, remaining));
  }
}
