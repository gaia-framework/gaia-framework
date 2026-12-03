import assert from 'node:assert/strict';
import { createWebModelResponseTraceObserver, WEB_MODEL_RESPONSE_TRACE_LIMIT, type WebModelResponseTraceEvent } from '../../acceptance/web/support/tracing/WebModelResponseTraceObserver.ts';

describe('Web model response trace observer (offline)', () => {
  it('retains exact UTF-8 JSON split across chunks and records only redacted response metadata', () => {
    const events: WebModelResponseTraceEvent[] = [];
    const observer = createWebModelResponseTraceObserver(Response.json({}, { status: 201, headers: {
        'x-request-id': 'request_offline-1', authorization: 'PRIVATE', 'set-cookie': 'PRIVATE_COOKIE',
      } }), event => { events.push(event); });
    const bytes = new TextEncoder().encode('{ "text": "界" }\n');

    observer.observe(bytes.subarray(0, 13));
    observer.observe(bytes.subarray(13));
    observer.settle('eof');
    observer.settle('error');
    observer.observe(bytes);

    assert.equal(events.length, 3);
    assert.deepEqual(events[1], { kind: 'json', text: '{ "text": "界" }\n' });
    assert(events[2].kind === 'terminal');
    assert.equal(events[2].metadata.receivedBytes, bytes.length);
    assert.equal(events[2].metadata.capturedBytes, bytes.length);
    assert.equal(events[2].metadata.transportComplete, true);
    assert.equal(events[2].metadata.status, 201);
    assert.equal(events[2].metadata.requestId, 'request_offline-1');
    assert(!JSON.stringify(events).includes('PRIVATE'));
    assert(Number.isFinite(Date.parse(events[2].metadata.headersAt)));
    assert(Number.isFinite(Date.parse(events[2].metadata.endedAt)));
  });

  for (const size of [WEB_MODEL_RESPONSE_TRACE_LIMIT, WEB_MODEL_RESPONSE_TRACE_LIMIT + 1]) {
    it(`bounds capture while preserving transport counts at ${size} bytes`, () => {
      const events: WebModelResponseTraceEvent[] = [];
      const observer = createWebModelResponseTraceObserver(Response.json({}), event => { events.push(event); });

      observer.observe(new Uint8Array(size).fill(32));
      observer.settle('eof');

      assert.equal(events.some(event => event.kind === 'json'), size === WEB_MODEL_RESPONSE_TRACE_LIMIT);

      const terminal = events.find(event => event.kind === 'terminal');

      assert(terminal?.kind === 'terminal');
      assert.equal(terminal.metadata.receivedBytes, size);
      assert.equal(terminal.metadata.capturedBytes, WEB_MODEL_RESPONSE_TRACE_LIMIT);
      assert.equal(terminal.metadata.captureLimitExceeded, size > WEB_MODEL_RESPONSE_TRACE_LIMIT);
      assert.equal(terminal.metadata.transportComplete, true);
    });
  }

  for (const reason of ['cancel', 'error'] as const) {
    it(`records ${reason} without claiming a complete JSON response or retaining exception details`, () => {
      const events: WebModelResponseTraceEvent[] = [];
      const observer = createWebModelResponseTraceObserver(Response.json({}), event => { events.push(event); });

      observer.observe(new TextEncoder().encode('{"partial":'));
      observer.settle(reason);

      assert.equal(events.length, 2);
      assert(events[1].kind === 'terminal');
      assert.equal(events[1].metadata.reason, reason);
      assert.equal(events[1].metadata.transportComplete, false);
    });
  }

  it('does not capture SSE bodies or invent a request ID from other headers', () => {
    const events: WebModelResponseTraceEvent[] = [];
    const observer = createWebModelResponseTraceObserver(new Response(null, { headers: {
        'content-type': 'text/event-stream', 'x-request-id': 'unsafe request id', 'request-id': 'not-the-approved-header',
      } }), event => { events.push(event); });

    observer.observe(new TextEncoder().encode('data: PRIVATE_THINKING\n\n'));
    observer.settle('eof');

    assert.equal(events.length, 2);
    assert(events[1].kind === 'terminal');
    assert.equal(events[1].metadata.capturedBytes, 0);
    assert.equal(events[1].metadata.receivedBytes, 24);
    assert.equal(events[1].metadata.requestId, undefined);
    assert(!JSON.stringify(events).includes('PRIVATE_THINKING'));
  });

  it('contains callback failures for headers, body completion and terminal metadata', () => {
    assert.doesNotThrow(() => {
      const observer = createWebModelResponseTraceObserver(Response.json({}), () => { throw new Error('Diagnostic failed'); });

      observer.observe(new TextEncoder().encode('{}'));
      observer.settle('eof');
    });
  });
});
