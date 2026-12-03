import { randomUUID } from 'node:crypto';
import type { WebModelTraceFlush } from './WebAcceptanceModelTrace.ts';

const unavailable = (): WebModelTraceFlush => ({ complete: false, pending: 0, failed: 1 });

interface FixtureTraceChannel {
  connected: boolean;
  on(event: 'message', listener: (value: unknown) => void): unknown;
  off(event: 'message', listener: (value: unknown) => void): unknown;
  send(message: { type: 'web_model_traces_flush'; requestId: string }, callback: (error: Error | null) => void): unknown;
}

/** Only a generated local fixture uses this IPC; it grants no backend API capability. */
export function flushWebFixtureModelTraces(child: FixtureTraceChannel, timeoutMs = 2500): Promise<WebModelTraceFlush> {
  if (!child.connected) return Promise.resolve(unavailable());

  return new Promise(resolve => {
    const requestId = randomUUID();
    const finish = (result: WebModelTraceFlush) => {
      clearTimeout(timer);
      child.off('message', receive);
      resolve(result);
    };
    const receive = (value: unknown) => {
      if (!isFlushResponse(value, requestId)) return;

      finish(value.result);
    };
    const timer = setTimeout(() => finish(unavailable()), timeoutMs);

    child.on('message', receive);

    try {
      child.send({ type: 'web_model_traces_flush', requestId }, error => { if (error) finish(unavailable()); });
    } catch {
      finish(unavailable());
    }
  });
}

function isFlushResponse(value: unknown, requestId: string): value is { result: WebModelTraceFlush } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const response = value as Record<string, unknown>;

  if (response.type !== 'web_model_traces_flushed' || response.requestId !== requestId) return false;

  return isFlushResult(response.result);
}

function isFlushResult(value: unknown): value is WebModelTraceFlush {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const result = value as Partial<WebModelTraceFlush>;

  return typeof result.complete === 'boolean' && nonnegativeInteger(result.pending) && nonnegativeInteger(result.failed)
    && result.complete === (result.pending === 0 && result.failed === 0);
}

function nonnegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}
