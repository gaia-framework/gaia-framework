import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import OpenAI from 'openai';
import sinon from 'sinon';
import { installWebAcceptanceFetch } from '../../acceptance/web/support/transport/WebAcceptanceFetch.ts';
import { WebAcceptanceModelTrace } from '../../acceptance/web/support/tracing/WebAcceptanceModelTrace.ts';

describe('Web acceptance response trace isolation (offline)', () => {
  it('returns JSON headers before body completion without cloning or eagerly consuming the body', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-trace-forwarding-'));
    const previousFetch = globalThis.fetch;
    const clone = sinon.stub(Response.prototype, 'clone').throws(new Error('Response cloning is not diagnostic isolation'));
    const caller = new AbortController();
    let body!: ReadableStreamDefaultController<Uint8Array>;
    let timer: ReturnType<typeof setTimeout> | undefined;

    globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) {
      body = controller;
    } }), {
      status: 201, headers: { 'content-type': 'application/json', 'x-request-id': 'offline-request' },
    });

    try {
      const fixture = installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true);
      const response = await Promise.race([
        fetch('https://api.openai.com/v1/responses', { method: 'POST', signal: caller.signal,
          body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024 }) }),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Headers blocked on trace')), 200); }),
      ]);

      assert.equal(response.status, 201);
      assert.equal(response.headers.get('x-request-id'), 'offline-request');
      assert.equal(response.bodyUsed, false);
      body.enqueue(new TextEncoder().encode('{"exact":"界"}'));
      body.close();

      assert.equal(await response.text(), '{"exact":"界"}');
      assert.deepEqual(await fixture.flushModelTraces(), { complete: true, pending: 0, failed: 0 });
    } finally {
      clearTimeout(timer);
      caller.abort();
      globalThis.fetch = previousFetch;
      clone.restore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  for (const mode of ['pending', 'rejecting'] as const) {
    it(`keeps ${mode} request and response trace writes off the provider path and reports them at flush`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'gaia-trace-write-isolation-'));
      const previousFetch = globalThis.fetch;
      let release!: () => void;
      const blocked = new Promise<void>(resolve => { release = resolve; });
      const writes: { path: string; text: string }[] = [];
      const writer = new WebAcceptanceModelTrace(async (path, text) => {
        writes.push({ path, text });

        if (mode === 'pending') await blocked;
        else throw new Error('Private diagnostic failure must not become a provider error');
      });

      globalThis.fetch = async () => {
        assert.equal(JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8')).reservations.length, 1);

        return Response.json({ id: 'offline', output: [] }, { headers: { 'x-request-id': 'offline-response' } });
      };

      try {
        installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true, writer);

        const client = new OpenAI({ apiKey: 'SYNTHETIC_OFFLINE_ONLY', maxRetries: 0, timeout: 500 });
        const response = await client.responses.create({ model: 'gpt-5.4-mini', max_output_tokens: 1024, input: 'Offline.' });

        assert.deepEqual(response, { id: 'offline', output: [] });

        const flush = await writer.flush(1);

        assert.equal(flush.complete, false);
        assert.equal(mode === 'pending' ? flush.pending : flush.failed, 4);
        assert.equal(writes.length, 4);

        const terminal = JSON.parse(writes.find(write => write.path.endsWith('.transport.json'))!.text);

        assert.equal(terminal.reason, 'eof');
        assert.equal(terminal.status, 200);
        assert.equal(terminal.requestId, 'offline-response');
        assert.equal(terminal.transportComplete, true);
        assert.equal(writes.find(write => write.path.endsWith('.response.json'))!.text, '{"id":"offline","output":[]}');
      } finally {
        release();
        await writer.flush();
        globalThis.fetch = previousFetch;
        await rm(directory, { recursive: true, force: true });
      }
    });
  }

  for (const mode of ['limit', 'no-body', 'caller', 'error'] as const) {
    it(`preserves ${mode} response semantics and records terminal state without manufacturing a full capture`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'gaia-trace-termination-'));
      const previousFetch = globalThis.fetch;
      const writes: { path: string; text: string }[] = [];
      const writer = new WebAcceptanceModelTrace(async (path, text) => { writes.push({ path, text }); });
      const caller = new AbortController();
      const reason = new Error('PRIVATE_BODY_FAILURE');
      let body!: ReadableStreamDefaultController<Uint8Array>;
      let cancelReason: unknown;
      const content = 'x'.repeat(200_001);

      globalThis.fetch = async () => mode === 'no-body' ? new Response(null, { status: 204 })
        : new Response(new ReadableStream({
          start(controller) {
            body = controller;
          },
          cancel(value) {
            cancelReason = value;
          },
        }), { status: 429, headers: { 'content-type': 'application/json' } });

      try {
        installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true, writer);

        const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST', signal: caller.signal,
          body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024 }) });

        if (mode === 'limit') {
          body.enqueue(new TextEncoder().encode(content));
          body.close();

          assert.equal(await response.text(), content);
        } else if (mode === 'no-body') {
          assert.equal(response.status, 204);
          assert.equal(response.body, null);
        } else {
          const read = response.text();

          if (mode === 'caller') caller.abort(reason);
          else body.error(reason);

          await assert.rejects(read, error => error === reason);

          if (mode === 'caller') assert.equal(cancelReason, reason);
        }

        assert.deepEqual(await writer.flush(), { complete: true, pending: 0, failed: 0 });

        const terminal = JSON.parse(writes.find(write => write.path.endsWith('.transport.json'))!.text);

        assert.equal(terminal.reason, mode === 'caller' ? 'cancel' : mode === 'error' ? 'error' : 'eof');
        assert.equal(terminal.status, mode === 'no-body' ? 204 : 429);
        assert.equal(terminal.captureLimitExceeded, mode === 'limit');
        assert.equal(terminal.transportComplete, mode === 'limit' || mode === 'no-body');
        assert.equal(writes.some(write => write.path.endsWith('.response.json')), mode === 'no-body');
        assert(!JSON.stringify(writes).includes('PRIVATE_BODY_FAILURE'));
      } finally {
        caller.abort();
        globalThis.fetch = previousFetch;
        await rm(directory, { recursive: true, force: true });
      }
    });
  }

  it('preserves SDK retry after fast error-response cancellation and reserves every attempt', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-trace-sdk-retry-'));
    const previousFetch = globalThis.fetch;
    let dispatched = 0;
    let cancelled = 0;

    globalThis.fetch = async () => {
      dispatched++;

      if (dispatched === 1) return new Response(new ReadableStream({ cancel() {
        cancelled++;
      } }), {
        status: 500, headers: { 'content-type': 'application/json', 'retry-after-ms': '1' },
      });

      return Response.json({ id: 'offline-retry', output: [] });
    };

    try {
      installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

      const client = new OpenAI({ apiKey: 'SYNTHETIC_OFFLINE_ONLY', maxRetries: 1, timeout: 1000 });

      assert.deepEqual(await client.responses.create({ model: 'gpt-5.4-mini', max_output_tokens: 1024, input: 'Offline.' }),
        { id: 'offline-retry', output: [] });
      assert.equal(dispatched, 2);
      assert.equal(cancelled, 1);

      const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

      assert.deepEqual(ledger.reservations.map((row: { cents: number }) => row.cents), [25, 25]);
    } finally {
      globalThis.fetch = previousFetch;
      await rm(directory, { recursive: true, force: true });
    }
  });

  for (const mode of ['error', 'caller', 'timeout'] as const) {
    it(`distinguishes pending fetch from ${mode} before headers without inventing response metadata`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'gaia-trace-preheaders-'));
      const previousFetch = globalThis.fetch;
      const previousTimer = globalThis.setTimeout;
      const caller = new AbortController();
      const reason = new Error('PRIVATE_FETCH_OR_CALLER_ERROR');
      const writes: { path: string; text: string }[] = [];
      const writer = new WebAcceptanceModelTrace(async (path, text) => { writes.push({ path, text }); });
      let reportEntered!: () => void;
      const entered = new Promise<void>(resolve => { reportEntered = resolve; });

      globalThis.setTimeout = ((callback: (...args: unknown[]) => void, milliseconds?: number, ...args: unknown[]) => previousTimer(callback,
        milliseconds === 120_000 ? 150 : milliseconds, ...args)) as typeof setTimeout;
      globalThis.fetch = async () => {
        reportEntered();

        if (mode === 'error') throw reason;

        return new Promise<Response>(() => {});
      };

      try {
        installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true, writer);

        const result = fetch('https://api.openai.com/v1/responses', { method: 'POST', signal: caller.signal,
          body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024 }) }).then(() => undefined, error => error as unknown);

        await entered;

        if (mode !== 'error') {
          await writer.flush();

          assert.equal(writes.length, 1, 'Pending fetch has only its request diagnostic.');

          if (mode === 'caller') caller.abort(reason);
        }

        const error = await result;

        if (mode === 'timeout') assert(error instanceof Error && error.name === 'TimeoutError');
        else assert.equal(error, reason);

        assert.deepEqual(await writer.flush(), { complete: true, pending: 0, failed: 0 });
        assert.equal(writes.length, 2);

        const terminal = JSON.parse(writes.find(write => write.path.endsWith('.transport.json'))!.text);

        assert.equal(terminal.phase, 'headers');
        assert.equal(terminal.reason, mode === 'caller' ? 'cancel' : mode);
        assert(Number.isFinite(Date.parse(terminal.endedAt)));
        assert.equal(terminal.status, undefined);
        assert.equal(terminal.requestId, undefined);
        assert(!JSON.stringify(writes).includes('PRIVATE_FETCH_OR_CALLER_ERROR'));
      } finally {
        caller.abort();
        globalThis.fetch = previousFetch;
        globalThis.setTimeout = previousTimer;
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
});
