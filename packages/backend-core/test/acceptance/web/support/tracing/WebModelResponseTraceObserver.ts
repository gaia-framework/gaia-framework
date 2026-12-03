export const WEB_MODEL_RESPONSE_TRACE_LIMIT = 200_000;

type Settlement = 'eof' | 'cancel' | 'error';

interface ResponseHeaders {
  transport: 'json' | 'sse';
  status: number;
  requestId?: string;
  headersAt: string;
}

export type WebModelResponseTraceEvent = { kind: 'headers'; metadata: ResponseHeaders }
  | { kind: 'json'; text: string }
  | { kind: 'terminal'; metadata: ResponseHeaders & {
    endedAt: string;
    receivedBytes: number;
    capturedBytes: number;
    captureLimitExceeded: boolean;
    transportComplete: boolean;
    reason: Settlement;
  } };

/** Observes only bytes already being forwarded. Diagnostic callbacks cannot alter them. */
export function createWebModelResponseTraceObserver(response: Response, emit: (event: WebModelResponseTraceEvent) => void) {
  const requestId = response.headers.get('x-request-id');
  const headers: ResponseHeaders = {
    transport: String(response.headers.get('content-type')).includes('text/event-stream') ? 'sse' : 'json',
    status: response.status,
    ...(requestId && /^[A-Za-z0-9._:-]{1,200}$/u.test(requestId) ? { requestId } : {}),
    headersAt: new Date().toISOString(),
  };
  const publish = (event: WebModelResponseTraceEvent) => {
    try { emit(event); } catch { /* Diagnostic failures never replace provider outcomes. */ }
  };
  const chunks: Uint8Array[] = [];
  let receivedBytes = 0;
  let capturedBytes = 0;
  let settled = false;

  publish({ kind: 'headers', metadata: headers });

  return {
    observe(chunk: Uint8Array): void {
      if (settled) return;

      receivedBytes = Math.min(Number.MAX_SAFE_INTEGER, receivedBytes + chunk.byteLength);

      if (headers.transport !== 'json' || capturedBytes >= WEB_MODEL_RESPONSE_TRACE_LIMIT) return;

      const part = chunk.slice(0, WEB_MODEL_RESPONSE_TRACE_LIMIT - capturedBytes);

      chunks.push(part);
      capturedBytes += part.byteLength;
    },
    settle(reason: Settlement): void {
      if (settled) return;

      settled = true;

      const captureLimitExceeded = headers.transport === 'json' && receivedBytes > capturedBytes;

      if (headers.transport === 'json' && reason === 'eof' && !captureLimitExceeded) {
        publish({ kind: 'json', text: Buffer.concat(chunks).toString('utf8') });
      }

      publish({ kind: 'terminal', metadata: { ...headers, endedAt: new Date().toISOString(),
          receivedBytes, capturedBytes, captureLimitExceeded, transportComplete: reason === 'eof', reason } });
      chunks.length = 0;
    },
  };
}
