import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import sinon from 'sinon';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { installWebAcceptanceFetch } from '../../acceptance/web/support/transport/WebAcceptanceFetch.ts';
import { WebAcceptanceModelTrace } from '../../acceptance/web/support/tracing/WebAcceptanceModelTrace.ts';

const encoder = new TextEncoder();
const model = 'claude-haiku-4-5-20251001';
const endpoint = 'https://api.anthropic.com/v1/messages';
const secret = 'NEVER_PERSIST_THINKING_SIGNATURE_OR_HEADER';
const frame = (type: string, fields: object = {}) => `event: ${type}\r\ndata: ${JSON.stringify({ type, ...fields })}\r\n\r\n`;
const start = () => frame('message_start', { message: { id: 'msg_offline', type: 'message', role: 'assistant', model,
  content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 0 } } });
const textStart = (index = 0) => frame('content_block_start', { index, content_block: { type: 'text', text: '' } });
const textDelta = (text: string, index = 0) => frame('content_block_delta', { index, delta: { type: 'text_delta', text } });
const close = (index = 0) => frame('content_block_stop', { index });
const end = (reason = 'end_turn') => frame('message_delta', {
  delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 37 },
}) + frame('message_stop');
const wire = (text: string, reason = 'end_turn') => start() + textStart() + textDelta(text) + close() + end(reason);

function streamResponse(bytes: Uint8Array, width = 17): Response {
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({ pull(controller) {
      if (offset >= bytes.length) {
        controller.close();

        return;
      }

      controller.enqueue(bytes.subarray(offset, offset + width));
      offset += width;
    } });
  const response = new Response(body, { status: 201, statusText: 'Created',
    headers: { 'content-type': 'text/event-stream', 'x-request-id': 'offline-request', 'x-private-header': secret } });

  Object.defineProperty(response, 'url', { value: endpoint });

  return response;
}

interface OfflineContext {
  directory: string;
  guard: ReturnType<typeof installWebAcceptanceFetch>;
  attempts: Request[];
  artifacts(): Promise<{ names: string[]; contents: string[] }>;
  assertOneReservation(): Promise<void>;
}

async function offline(response: () => Response, run: (context: OfflineContext) => Promise<void>): Promise<void> {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, 'gaia-web-sse-trace-'));
  const original = globalThis.fetch;
  const keys = ['GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_MAX_TOKENS', 'GAIA_WEB_QUALITY_RUN_TIMEOUT_MS',
    'GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT', 'GAIA_WEB_QUALITY_REASONING_EFFORT', 'GAIA_WEB_ACCEPTANCE_CEILING_CENTS'];
  const saved = keys.map(key => process.env[key]);

  for (const key of keys) delete process.env[key];

  const attempts: Request[] = [];

  globalThis.fetch = async input => {
    attempts.push(new Request(input));

    return response();
  };

  const guard = installWebAcceptanceFetch(directory, 'http://127.0.0.1:1', true, undefined, true);
  const traceDirectory = join(directory, 'model-requests');

  try {
    await run({ directory, guard, attempts,
      artifacts: async () => {
        const names = await readdir(traceDirectory);

        return { names, contents: await Promise.all(names.map(name => readFile(join(traceDirectory, name), 'utf8'))) };
      },
      assertOneReservation: async () => {
        assert.equal(attempts.length, 1);

        const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

        assert.equal(ledger.reservations.length, 1);
        assert.equal(ledger.reservations[0].kind, 'model');
        assert.equal(ledger.reservations[0].cents, 25);
      },
    });
  } finally {
    await guard.flushModelTraces();
    globalThis.fetch = original;
    keys.forEach((key, index) => {
      const value = saved[index];

      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    });

    assert.equal(dirname(directory), parent);
    assert(basename(directory).startsWith('gaia-web-sse-trace-'));
    await rm(directory, { recursive: true, force: true });
  }
}

const request = (signal?: AbortSignal) => fetch(endpoint, { method: 'POST', signal,
  headers: { 'content-type': 'application/json', 'x-api-key': secret },
  body: JSON.stringify({ model, max_tokens: 10001, messages: [{ role: 'user', content: 'Generated offline fixture.' }], stream: true }) });

async function sdkMessage(reason = 'end_turn', text = 'Exact visible JSON: Grüße 🌍') {
  const client = new Anthropic({ apiKey: secret, maxRetries: 2, fetch: globalThis.fetch });
  const stream = client.messages.stream({ model, max_tokens: 10001, messages: [{ role: 'user', content: 'Generated offline fixture.' }] });
  const message = await stream.finalMessage();

  stream.abort();

  assert.equal(message.stop_reason, reason);
  assert.deepEqual(message.content.filter(block => block.type === 'text'), [{ type: 'text', text }]);

  return message;
}

describe('Web acceptance installed SSE trace hook (offline)', () => {
  it('captures the installed SDK finalMessage before normal abort without copying thought, signature or header secrets', async () => {
    const text = 'Exact visible JSON: Grüße 🌍';
    const bytes = encoder.encode(start()
      + frame('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } })
      + frame('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: secret } })
      + frame('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: secret } }) + close(0)
      + textStart(1) + textDelta(text, 1) + close(1)
      + frame('content_block_start', { index: 2, content_block: { type: 'tool_use', id: 'tool_offline', name: 'web_find', input: {} } })
      + frame('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: '{"sourceRef":"shown","text":"café"}' } })
      + close(2) + end('tool_use'));
    const upstream = streamResponse(bytes, 1);
    const getReader = sinon.spy(upstream.body!, 'getReader');
    const clone = sinon.spy(upstream, 'clone');

    await offline(() => upstream, async context => {
      const message = await sdkMessage('tool_use', text);

      assert.deepEqual(message.content.find(block => block.type === 'tool_use'), {
        type: 'tool_use', id: 'tool_offline', name: 'web_find', input: { sourceRef: 'shown', text: 'café' },
      });
      assert.deepEqual(await context.guard.flushModelTraces(), { complete: true, pending: 0, failed: 0 });

      const artifacts = await context.artifacts();
      const trace = JSON.parse(artifacts.contents[artifacts.names.findIndex(name => name.endsWith('.response.json'))]);

      assert.deepEqual(trace.content, [{ type: 'text', text },
      { type: 'tool_use', id: 'tool_offline', name: 'web_find', input: { sourceRef: 'shown', text: 'café' } }]);
      assert.equal(trace.stop_reason, 'tool_use');
      assert.deepEqual(trace.usage, { input_tokens: 12, output_tokens: 37 });
      assert(!artifacts.contents.join('').includes(secret));
      sinon.assert.calledOnce(getReader);
      sinon.assert.notCalled(clone);
      await context.assertOneReservation();
    });
  });

  it('forwards exactly the original bytes and response metadata while retaining a max_tokens stop', async () => {
    const bytes = encoder.encode(wire('Partial model output.', 'max_tokens'));
    const upstream = streamResponse(bytes, 7);

    await offline(() => upstream, async context => {
      const response = await request();

      assert.equal(response.status, upstream.status);
      assert.equal(response.statusText, upstream.statusText);
      assert.equal(response.url, upstream.url);
      assert.equal(response.type, upstream.type);
      assert.equal(response.redirected, upstream.redirected);
      assert.deepEqual([...response.headers], [...upstream.headers]);
      assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
      await context.guard.flushModelTraces();

      const artifacts = await context.artifacts();
      const trace = JSON.parse(artifacts.contents[artifacts.names.findIndex(name => name.endsWith('.response.json'))]);

      assert.equal(trace.stop_reason, 'max_tokens');
      assert.equal(trace._diagnostic.transportComplete, true, 'Transport completion must not relabel model truncation.');
      await context.assertOneReservation();
    });
  });

  it('preserves the original body error and records only an incomplete marker before message_stop', async () => {
    const cause = new TypeError('Original offline stream failure.');
    let pulls = 0;
    const prefix = encoder.encode(start() + textStart() + textDelta(secret));
    const response = new Response(new ReadableStream<Uint8Array>({ pull(controller) {
        if (pulls++ === 0) controller.enqueue(prefix);
        else controller.error(cause);
      } }), { headers: { 'content-type': 'text/event-stream' } });

    await offline(() => response, async context => {
      const received = await request();

      await assert.rejects(received.arrayBuffer(), error => error === cause);
      await context.guard.flushModelTraces();

      const artifacts = await context.artifacts();

      assert.equal(artifacts.names.filter(name => name.endsWith('.response.json')).length, 0);

      const marker = JSON.parse(artifacts.contents[artifacts.names.findIndex(name => name.endsWith('.trace.json'))]);

      assert.equal(marker.transportComplete, false);
      assert.equal(marker.reason, 'stream_error');
      assert(!artifacts.contents.join('').includes(secret));
      await context.assertOneReservation();
    });
  });

  it('preserves caller cancellation and upstream cancellation identity without persisting unfinished text', async () => {
    const cause = new Error('Original offline caller cancellation.');
    let cancelled: unknown;
    const prefix = encoder.encode(start() + textStart() + textDelta(secret));
    const response = new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(prefix);
    },
      cancel(reason) {
        cancelled = reason;
      } }), { headers: { 'content-type': 'text/event-stream' } });

    await offline(() => response, async context => {
      const controller = new AbortController();
      const received = await request(controller.signal);
      const reader = received.body!.getReader();

      assert.equal((await reader.read()).done, false);
      controller.abort(cause);

      await assert.rejects(reader.read(), error => error === cause);
      await context.guard.flushModelTraces();

      const artifacts = await context.artifacts();

      assert.equal(cancelled, cause);
      assert.equal(artifacts.names.filter(name => name.endsWith('.response.json')).length, 0);
      assert(artifacts.contents.some(text => text.includes('stream_cancelled')));
      assert(!artifacts.contents.join('').includes(secret));
      await context.assertOneReservation();
    });
  });

  it('does not change an SDK completion when the diagnostic observer exceeds its frame bound', async () => {
    const text = 'x'.repeat(65_536);

    await offline(() => streamResponse(encoder.encode(wire(text))), async context => {
      await sdkMessage('end_turn', text);
      await context.guard.flushModelTraces();

      const artifacts = await context.artifacts();

      assert.equal(artifacts.names.filter(name => name.endsWith('.response.json')).length, 0);
      assert(artifacts.contents.some(value => value.includes('trace_limit')));
      await context.assertOneReservation();
    });
  });

  it('keeps premature EOF byte-identical and never writes unfinished text as a completed response', async () => {
    const bytes = encoder.encode(start() + textStart() + textDelta(secret));

    await offline(() => streamResponse(bytes), async context => {
      const response = await request();

      assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
      await context.guard.flushModelTraces();

      const artifacts = await context.artifacts();

      assert.equal(artifacts.names.filter(name => name.endsWith('.response.json')).length, 0);
      assert(artifacts.contents.some(text => text.includes('stream_eof')));
      assert(!artifacts.contents.join('').includes(secret));
      await context.assertOneReservation();
    });
  });

  it('keeps the SDK result when real diagnostic filesystem writes fail and flush reports the failure', async () => {
    const record = WebAcceptanceModelTrace.prototype.record;
    let blockedPath: string;
    const stub = sinon.stub(WebAcceptanceModelTrace.prototype, 'record').callsFake(function (
      this: WebAcceptanceModelTrace, _path, result,
    ) {
      // A pre-existing owned file makes this failure independent of queued request-write order.
      record.call(this, join(blockedPath, 'unwritable-child'), result);
    });

    try {
      await offline(() => streamResponse(encoder.encode(wire('Exact visible JSON: Grüße 🌍'))), async context => {
        blockedPath = join(context.directory, 'blocked');
        await writeFile(blockedPath, 'Owned non-directory.');
        await sdkMessage();

        assert.deepEqual(await context.guard.flushModelTraces(), { complete: false, pending: 0, failed: 1 });

        const artifacts = await context.artifacts();

        assert.equal(artifacts.names.length, 3);
        assert.equal(JSON.parse(artifacts.contents[artifacts.names.findIndex(name => !name.includes('.json.'))]).body.model, model);
        assert(!artifacts.names.some(name => name.endsWith('.response.json')));
        await context.assertOneReservation();
      });
    } finally { stub.restore(); }
  });

  it('does not change SDK completion or redispatch when a diagnostic callback fails', async () => {
    const stub = sinon.stub(WebAcceptanceModelTrace.prototype, 'record').throws(new Error('Injected diagnostic callback failure.'));

    try {
      await offline(() => streamResponse(encoder.encode(wire('Exact visible JSON: Grüße 🌍'))), async context => {
        await sdkMessage();
        await context.guard.flushModelTraces();

        const artifacts = await context.artifacts();

        assert.equal(artifacts.names.length, 3, 'Request and transport metadata survive the failed SSE-content callback.');
        assert(!artifacts.names.some(name => name.endsWith('.response.json')));
        await context.assertOneReservation();
      });
    } finally { stub.restore(); }
  });
});
