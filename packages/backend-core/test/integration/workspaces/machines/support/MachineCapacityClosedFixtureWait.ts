import assert from 'node:assert/strict';

interface OwnedTestTransaction {
  isCompleted(): boolean;
  rollback(): Promise<unknown>;
}
type RefusalObservation = { ok: true } | { ok: false; error: unknown };

/** Attach both handlers immediately; a pre-barrier assertion failure cannot become unhandled. */
export function observeClosedCapacityRefusal(work: Promise<unknown>): Promise<RefusalObservation> {
  return assert.rejects(work, /prerequisites are closed/).then(() => ({ ok: true as const }),
    error => ({ ok: false as const, error }));
}

/** Roll back both owned transactions before joining a possibly still blocked statement. */
export async function finishClosedCapacityTransactions(transactions: readonly OwnedTestTransaction[],
  observed: Promise<RefusalObservation> | undefined, initialFailures: readonly unknown[]): Promise<void> {
  const failures = [...initialFailures];
  for (const transaction of transactions) {
    try { if (!transaction.isCompleted()) await transaction.rollback(); } catch (error) { failures.push(error); }
  }
  if (observed) {
    const result = await observed;
    if (!result.ok && !failures.includes(result.error)) failures.push(result.error);
  }
  if (failures.length) throw new AggregateError(failures, 'Closed capacity concurrency fixture failed');
}
