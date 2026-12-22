import { AsyncLocalStorage } from 'node:async_hooks';

export interface Operation {
  kind: 'attempt' | 'model' | 'tool' | 'context' | 'context_recovery' | 'prepare' | 'retry' | 'admission' |
    'approval' | 'media' | 'voice' | 'memory' | 'retrieval';
  at: string;
  durationMs?: number;
  status: string;
  name?: string;
  model?: string;
  provider?: string;
  reason?: string;
  inputTokens?: number;
  outputTokens?: number;
  httpStatus?: number;
  waitMs?: number;
  retries?: number;
}

export interface OperationBatch {
  operations: Operation[];
  context: Record<string, number>;
  warnings: string[];
  truncated: boolean;
}

export interface RetryObserver {
  retry(waitMs: number, retries: number): void;
}

interface RunObservation {
  phase?: 'attempt' | 'admission';
  runId?: string;
  observer?: RetryObserver;
}

interface Scope extends RunObservation {
  batch: OperationBatch;
  outcome?: string;
  lastTool?: string;
  streak: number;
  closed: boolean;
}

const current = new AsyncLocalStorage<Scope>();

export function observeAttemptOutcome(runId: string, outcome: string): void {
  const scope = current.getStore();
  if (scope && !scope.closed && scope.runId === runId && scope.outcome !== 'lease_lost') {
    scope.outcome = outcome;
  }
}

export function observingRun(): boolean {
  const scope = current.getStore();
  return !!scope && !scope.closed;
}

export function contextCounts(counts: Record<string, number | undefined>): void {
  const scope = current.getStore();
  if (!scope || scope.closed) return;

  for (const [key, count] of Object.entries(counts)) {
    if (count == null || !Number.isSafeInteger(count) || count < 0) continue;

    if (key === 'preparedInputTokens') scope.batch.context.firstPreparedInputTokens ??= count;

    scope.batch.context[key] = count;
  }
}

/** This is a diagnostic signal only. Repeated calls can be intentional. Never inspect arguments. */
export function observeToolStart(toolIdentity: string): void {
  const scope = current.getStore();
  if (!scope || scope.closed) return;

  // Concurrent tools can finish in a different order from the one the agent initiated.
  scope.streak = toolIdentity === scope.lastTool ? scope.streak + 1 : 1;
  scope.lastTool = toolIdentity;
  if (scope.streak === 4 && !scope.batch.warnings.includes('repeated_tool')) {
    scope.batch.warnings.push('repeated_tool');
  }
}

export function recordOperation(operation: Operation): void {
  const scope = current.getStore();
  if (!scope || scope.closed) return;

  // The inspector has a storage cap. The operational metrics still cover every retry.
  if (operation.kind === 'retry' && operation.waitMs !== undefined) {
    try {
      scope.observer?.retry(operation.waitMs, operation.retries ?? 0);
    } catch { /* A failed observer must not interrupt the SDK. */ }
  }

  const batch = scope.batch;
  if (batch.operations.length >= 100) {
    batch.truncated = true;
    return;
  }

  batch.operations.push(operation);
}

export function startOperation() {
  const at = new Date().toISOString();
  const start = performance.now();
  return () => ({ at, durationMs: Math.round(performance.now() - start) });
}

export async function withinRun<T>(
  work: () => Promise<T>,
  submit: (batch: OperationBatch, result?: T) => void,
  options: RunObservation = {},
): Promise<T> {
  const scope: Scope = {
    ...options,
    batch: { operations: [], context: {}, warnings: [], truncated: false }, closed: false, streak: 0,
  };

  return current.run(scope, async () => {
    const timing = startOperation();
    let status = 'returned';
    let result: T | undefined;
    try {
      result = await work();
      return result;
    } catch (error) {
      status = 'error';
      throw error;
    } finally {
      scope.closed = true;
      if (scope.phase !== 'admission') {
        const outcome = status === 'error' && !['lease_lost', 'failed'].includes(scope.outcome ?? '')
          ? status : scope.outcome ?? status;
        scope.batch.operations.unshift({ kind: 'attempt', ...timing(), status: outcome });
      }
      try { submit(scope.batch, result); } catch { /* Diagnostics must not change execution. */ }
    }
  });
}
