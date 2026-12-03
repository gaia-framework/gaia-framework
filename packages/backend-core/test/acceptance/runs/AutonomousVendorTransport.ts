import assert from 'node:assert/strict';
import type { AutonomousPaidBudget } from './AutonomousPaidBudget.ts';

export interface AutonomousTransportFailure {
  readonly kind: 'provider-transport-failed';
  readonly observedAt: string;
  readonly errorName: string;
  readonly transportCode?: string;
}

const errorNames = new Set(['Error', 'TypeError', 'AbortError', 'TimeoutError']);
const transportCodes = new Set([
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_ABORTED', 'UND_ERR_CLOSED', 'UND_ERR_DESTROYED', 'UND_ERR_REQ_CONTENT_LENGTH_MISMATCH',
  'UND_ERR_RES_CONTENT_LENGTH_MISMATCH', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT',
  'EAI_AGAIN', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH',
]);

/** Observe each fetch before the SDK can retry and hide its original transport cause. */
export function observeAutonomousVendorFetch(nativeFetch: typeof fetch, budget: Pick<AutonomousPaidBudget, 'observeFailure'>,
  input: Parameters<typeof fetch>[0], init: RequestInit, observe: (failure: AutonomousTransportFailure) => void): Promise<Response> {
  return budget.observeFailure('vendor.fetch', async () => {
    try {
      return await nativeFetch(input, init);
    } catch (error) {
      observe(autonomousTransportFailure(error));
      throw error;
    }
  });
}

/** IPC evidence contains allowlisted identifiers only; detailed causes stay in private diagnostics. */
export function autonomousTransportFailure(error: unknown): AutonomousTransportFailure {
  const errorName = error instanceof Error && errorNames.has(error.name) ? error.name : 'ProviderError';
  const visited = new Set<object>();
  let cause = error;
  let transportCode: string | undefined;
  while (cause && typeof cause === 'object' && visited.size < 4 && !visited.has(cause)) {
    visited.add(cause);
    const value = cause as { code?: unknown; cause?: unknown };
    if (typeof value.code === 'string' && transportCodes.has(value.code)) {
      transportCode = value.code;
      break;
    }
    cause = value.cause;
  }
  return { kind: 'provider-transport-failed', observedAt: new Date().toISOString(), errorName,
    ...(transportCode ? { transportCode } : {}) };
}

/** Unknown vendor outcomes must fail before successful workspace deletion, even if an SDK retry succeeds. */
export function assertAutonomousTransportSucceeded(children: readonly { observations: readonly { kind: string }[] }[]): void {
  assert(!children.some(child => child.observations.some(event => event.kind === 'provider-transport-failed')),
    'A provider fetch failed before an HTTP response; preserve the unknown outcome and retained workspace');
}
