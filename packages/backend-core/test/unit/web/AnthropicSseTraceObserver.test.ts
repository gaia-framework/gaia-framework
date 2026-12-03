import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createAnthropicSseTraceObserver, ANTHROPIC_SSE_TRACE_LIMITS, type AnthropicSseTraceResult } from '../../acceptance/web/support/tracing/AnthropicSseTraceObserver.ts';

const encoder = new TextEncoder();
const frame = (type: string, values: object = {}, newline = '\n') => `event: ${type}${newline}data: ${JSON.stringify({ type, ...values })}${newline}${newline}`;
const start = () => frame('message_start', { message: { id: 'msg_fixture', model: 'claude-haiku-4-5-20251001', content: [],
  usage: { input_tokens: 12, output_tokens: 0, cache_read_input_tokens: 3, ignored_numeric: 99 } } });
const openText = (index = 0) => frame('content_block_start', { index, content_block: { type: 'text', text: '' } });
const delta = (text: string, index = 0) => frame('content_block_delta', { index, delta: { type: 'text_delta', text } });
const close = (index = 0) => frame('content_block_stop', { index });
const end = (stop = 'end_turn') => frame('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 21 } }) + frame('message_stop');
const wire = (text = 'Exact visible reply.', stop = 'end_turn') => start() + openText() + delta(text) + close() + end(stop);

function capture(bytes: Uint8Array, width = bytes.length) {
  const results: AnthropicSseTraceResult[] = [];
  const observer = createAnthropicSseTraceObserver(result => { results.push(result); });

  for (let offset = 0; offset < bytes.length; offset += width) observer.observe(bytes.subarray(offset, offset + width));

  observer.settle('eof');

  assert.equal(results.length, 1);

  return results[0];
}

function completed(result: AnthropicSseTraceResult) {
  assert.equal(result.kind, 'completed');

  if (result.kind !== 'completed') assert.fail('Expected a completed diagnostic');

  return result.response;
}

function incomplete(result: AnthropicSseTraceResult, reason?: string) {
  assert.equal(result.kind, 'incomplete');

  if (result.kind !== 'incomplete') assert.fail('Expected an incomplete marker');

  if (reason) assert.equal(result.diagnostic.reason, reason);

  assert(!('response' in result));

  return result;
}

describe('Bounded Anthropic SSE diagnostic observer (offline only)', () => {
  it('retains exact visible private JSON across one-byte UTF-8/CRLF and multiline-data boundaries', () => {
    const text = '{"kind":"revise","reason":"missing_objective","note":"Grüße 🌍"}';
    const object = { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } };
    const multiline = 'event: content_block_delta\r\n' + JSON.stringify(object, null, 2).split('\n').map(line => `data: ${line}\r\n`).join('') + '\r\n';
    const bytes = encoder.encode((start() + openText()).replaceAll('\n', '\r\n') + multiline + (close() + end()).replaceAll('\n', '\r\n'));
    const response = completed(capture(bytes, 1));

    assert.deepEqual(response.content, [{ type: 'text', text }]);
    assert.deepEqual(response.usage, { input_tokens: 12, output_tokens: 21, cache_read_input_tokens: 3 });
    assert.equal(response.stop_reason, 'end_turn');
    assert.equal(response._diagnostic.thinkingAndSignaturesOmitted, true);
  });

  it('projects text and actual tool JSON while excluding thinking, signatures, unknown fields and HTTP-like data', () => {
    const secret = 'NEVER_STORE_THINKING_OR_SIGNATURE';
    const events = start() + frame('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: secret, signature: secret } })
      + frame('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: secret } })
      + frame('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: secret } }) + close(0)
      + frame('content_block_start', { index: 1, content_block: { type: 'redacted_thinking', data: secret } }) + close(1)
      + openText(2) + delta('Visible audit decision.', 2) + close(2)
      + frame('content_block_start', { index: 3, content_block: { type: 'tool_use', id: 'tool_1', name: 'web_find', input: {}, signature: secret } })
      + frame('content_block_delta', { index: 3, delta: { type: 'input_json_delta', partial_json: '{"sourceRef":"source",' }, headers: { authorization: secret } })
      + frame('content_block_delta', { index: 3, delta: { type: 'input_json_delta', partial_json: '"text":"café"}' } }) + close(3)
      + frame('future_event', { thinking: secret, signature: secret }) + end('tool_use');
    const response = completed(capture(encoder.encode(events), 17));

    assert.deepEqual(response.content, [{ type: 'text', text: 'Visible audit decision.' },
    { type: 'tool_use', id: 'tool_1', name: 'web_find', input: { sourceRef: 'source', text: 'café' } }]);
    assert(!JSON.stringify(response).includes(secret));
    assert(!JSON.stringify(response).includes('authorization'));
  });

  it('keeps message_stop completion stable through later SDK cleanup abort and preserves max_tokens', () => {
    const results: AnthropicSseTraceResult[] = [];
    const observer = createAnthropicSseTraceObserver(result => { results.push(result); });

    observer.observe(encoder.encode(wire('Truncated model output.', 'max_tokens')));
    observer.settle('cancel');
    observer.settle('error');
    observer.observe(encoder.encode('data: invalid\n\n'));

    assert.equal(results.length, 1);
    assert.equal(completed(results[0]).stop_reason, 'max_tokens');
    assert.equal(completed(results[0])._diagnostic.transportComplete, true);
  });

  for (const reason of ['eof', 'error', 'cancel'] as const) it(`discards all unfinished private text on ${reason}`, () => {
    const secret = 'UNFINISHED_PRIVATE_AUDIT_TEXT';
    const results: AnthropicSseTraceResult[] = [];
    const observer = createAnthropicSseTraceObserver(result => { results.push(result); });

    observer.observe(encoder.encode(start() + openText() + delta(secret)));
    observer.settle(reason);

    assert.equal(results.length, 1);
    incomplete(results[0], reason === 'eof' ? 'stream_eof' : reason === 'error' ? 'stream_error' : 'stream_cancelled');

    assert(!JSON.stringify(results).includes(secret));
  });

  it('does not fabricate a message_stop from a final unterminated frame', () => {
    const partial = wire().replace(/\n\n$/u, '');

    incomplete(capture(encoder.encode(partial)), 'stream_eof');
  });

  it('limits pending frames, accumulated output and indexed blocks independently without partial text', () => {
    incomplete(capture(encoder.encode('data: ' + 'x'.repeat(ANTHROPIC_SSE_TRACE_LIMITS.frameBytes + 1))), 'trace_limit');

    const output = start() + openText() + Array.from({ length: 11 }, () => delta('x'.repeat(20_000))).join('') + close() + end();

    incomplete(capture(encoder.encode(output), 1024), 'trace_limit');

    const blocks = start() + Array.from({ length: 257 }, (_, index) => openText(index) + close(index)).join('') + end();

    incomplete(capture(encoder.encode(blocks)), 'trace_limit');
  });

  it('admits an exactly bounded sanitized response and discards one byte over without partial text', () => {
    const baseBytes = encoder.encode(JSON.stringify(completed(capture(encoder.encode(wire('')))))).byteLength;
    const text = 'x'.repeat(ANTHROPIC_SSE_TRACE_LIMITS.outputBytes - baseBytes);
    const responseWire = (value: string) => start() + openText()
      + Array.from({ length: Math.ceil(value.length / 30_000) }, (_, index) => delta(value.slice(index * 30_000, (index + 1) * 30_000))).join('')
      + close() + end();
    const response = completed(capture(encoder.encode(responseWire(text)), 1024));

    assert.equal(encoder.encode(JSON.stringify(response)).byteLength, ANTHROPIC_SSE_TRACE_LIMITS.outputBytes);
    incomplete(capture(encoder.encode(responseWire(text + 'x')), 1024), 'trace_limit');
  });

  it('bounds ignored event and block inventories as well as visible output', () => {
    const events = start() + frame('ping').repeat(ANTHROPIC_SSE_TRACE_LIMITS.events) + wire();

    incomplete(capture(encoder.encode(events), 8192), 'trace_limit');

    const blocks = start() + Array.from({ length: 257 }, (_, index) => frame('content_block_start', {
      index, content_block: { type: 'thinking', thinking: 'IGNORED_THINKING' },
    }) + close(index)).join('') + end();

    const result = incomplete(capture(encoder.encode(blocks)), 'trace_limit');

    assert(!JSON.stringify(result).includes('IGNORED_THINKING'));
  });

  it('swallows synchronous callback failures and emits only once', () => {
    let calls = 0;
    const observer = createAnthropicSseTraceObserver(() => {
      calls += 1;

      throw new Error('Diagnostic writer unavailable');
    });

    assert.doesNotThrow(() => observer.observe(encoder.encode(wire())));
    observer.settle('error');
    observer.settle('eof');

    assert.equal(calls, 1);
  });

  for (const bad of [
    'data: {invalid}\n\n',
    start() + openText() + frame('content_block_delta', { index: 4, delta: { type: 'text_delta', text: 'No initialized block.' } }),
    start() + openText() + end(),
    start() + frame('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 't', name: 'web_find', input: {} } })
      + frame('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{broken' } }) + close(),
    start() + frame('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: '123' } }),
    start() + 'event: message_stop\ndata: {"type":"message_delta"}\n\n',
  ]) it('safely disables malformed diagnostic capture without throwing', () => {
    const result = capture(encoder.encode(bad));

    incomplete(result, 'malformed_event');
  });

  it('handles invalid UTF-8 and provider error events without retaining error text', () => {
    incomplete(capture(new Uint8Array([0xc3, 0x28])), 'malformed_event');

    const secret = 'ERROR_CONTENT_NOT_PERSISTED';
    const result = capture(encoder.encode(start() + openText() + delta('unfinished') + frame('error', { error: { message: secret } })));

    incomplete(result, 'provider_error_event');

    assert(!JSON.stringify(result).includes(secret));
  });

  it('never mutates forwarded chunks and observer callback failures do not replace transport completion', async () => {
    const bytes = encoder.encode(wire('Visible exact text.'));
    const chunks = Array.from({ length: Math.ceil(bytes.length / 13) }, (_, index) => bytes.slice(index * 13, (index + 1) * 13));
    const before = chunks.map(chunk => chunk.slice());
    const results: AnthropicSseTraceResult[] = [];
    const observer = createAnthropicSseTraceObserver(async result => {
      results.push(result);

      throw new Error('Simulated trace write failure');
    });
    let readerCount = 0;
    const source = new ReadableStream<Uint8Array>({ start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);

        controller.close();
      } });
    const getReader = source.getReader.bind(source);

    Object.defineProperty(source, 'getReader', { value: () => {
        readerCount += 1;

        return getReader();
      } });

    const upstream = new Response(source, { status: 201, statusText: 'Created', headers: { 'content-type': 'text/event-stream', 'x-test': 'preserved' } });
    const forwarded = forwardFixture(upstream, observer);
    const reader = forwarded.body!.getReader();
    const received: Uint8Array[] = [];

    for (;;) {
      const next = await reader.read();

      if (next.done) break;

      received.push(next.value);
    }

    await setImmediate();

    assert.equal(readerCount, 1);
    assert.equal(forwarded.status, 201);
    assert.equal(forwarded.headers.get('x-test'), 'preserved');
    assert.equal(received.length, chunks.length);

    for (let index = 0; index < chunks.length; index++) {
      assert.equal(received[index], chunks[index]);
      assert.deepEqual(chunks[index], before[index]);
    }

    assert.equal(results.length, 1);
    assert.equal(completed(results[0]).content[0].type, 'text');
  });

  it('preserves the original reader error and upstream cancellation reason identities', async () => {
    const failure = new Error('ORIGINAL_TRANSPORT_FAILURE');
    const errors: AnthropicSseTraceResult[] = [];
    const failed = forwardFixture(new Response(new ReadableStream({ pull(controller) {
      controller.error(failure);
    } })),
      createAnthropicSseTraceObserver(result => { errors.push(result); }));

    await assert.rejects(failed.body!.getReader().read(), error => error === failure);
    incomplete(errors[0], 'stream_error');

    const cancellation = { tag: 'ORIGINAL_CANCEL_REASON' };
    let actualReason: unknown;
    const cancellations: AnthropicSseTraceResult[] = [];
    const cancelled = forwardFixture(new Response(new ReadableStream({ cancel(reason) {
      actualReason = reason;
    } })),
      createAnthropicSseTraceObserver(result => { cancellations.push(result); }));

    await cancelled.body!.cancel(cancellation);

    assert.equal(actualReason, cancellation);
    incomplete(cancellations[0], 'stream_cancelled');
  });
});

/** Test fixture only: demonstrates same-chunk observation. Integrate hooks into existing owner, do not replace it. */
function forwardFixture(response: Response, observer: ReturnType<typeof createAnthropicSseTraceObserver>): Response {
  const reader = response.body!.getReader();

  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader.read();

        if (next.done) {
          observer.settle('eof');
          reader.releaseLock();
          controller.close();
        }
        else {
          observer.observe(next.value);
          controller.enqueue(next.value);
        }
      } catch (error) {
        observer.settle('error');
        reader.releaseLock();
        controller.error(error);
      }
    },
    async cancel(reason) {
      observer.settle('cancel');

      try { await reader.cancel(reason); } finally { reader.releaseLock(); }
    },
  }), { status: response.status, statusText: response.statusText, headers: response.headers });
}
