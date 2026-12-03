import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { it as test } from 'mocha';
import { installWebAcceptanceFetch } from '../../acceptance/web/support/transport/WebAcceptanceFetch.ts';
import { webAcceptanceRequestDeadline } from '../../acceptance/web/support/transport/WebAcceptanceRequestDeadline.ts';

test('real OpenAI SDK non-streaming JSON deadlines and caller cancellation survive forced GC', async () => {
  const fixture = fileURLToPath(new URL('../../acceptance/web/support/transport/WebAcceptanceFetchJson.fixture.ts', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, ['--expose-gc', fixture], { timeout: 12_000 });
  const result = JSON.parse(stdout);

  assert.equal(result.runtime, process.version);
  assert.deepEqual(result.results.map((item: { mode: string }) => item.mode), ['headers', 'partial', 'caller', 'complete']);
  assert.equal(result.temporaryReservedCents, 200);
}).timeout(15_000);

test('deadline keeps setup and body ownership separate and does not favor a late completed operation over cancellation', async () => {
  const controller = new AbortController();
  const deadline = webAcceptanceRequestDeadline(controller.signal, 30);

  deadline.release('body');

  const keepAlive = setTimeout(() => {}, 1000);

  try {
    await assert.rejects(deadline.wait(new Promise(() => {})), error => error instanceof Error && error.name === 'TimeoutError');
    await assert.rejects(deadline.wait(Promise.resolve('late')), error => error === deadline.signal.reason);
  } finally {
    clearTimeout(keepAlive);
    deadline.dispose();
  }
});

test('completed or explicitly disposed ownership clears the timer without altering original cancellation reasons', async () => {
  const controller = new AbortController();
  const completed = webAcceptanceRequestDeadline(controller.signal, 15);

  completed.release('setup');
  completed.release('body');
  completed.release('body');

  const disposed = webAcceptanceRequestDeadline(controller.signal, 15);

  disposed.dispose();
  await new Promise(resolve => setTimeout(resolve, 30));

  assert.equal(completed.signal.aborted, false);
  assert.equal(disposed.signal.aborted, false);

  const reason = new Error('Already cancelled');

  controller.abort(reason);

  assert.throws(() => webAcceptanceRequestDeadline(controller.signal, 15), error => error === reason);
});

test('already-aborted deadlines still handle a late operation rejection', async () => {
  const controller = new AbortController();
  const deadline = webAcceptanceRequestDeadline(controller.signal, 1000);
  const reason = new Error('Original cancellation');
  const late = new Error('Late dependency rejection');
  const unhandled: unknown[] = [];
  const record = (error: unknown) => { unhandled.push(error); };

  process.on('unhandledRejection', record);

  try {
    controller.abort(reason);

    await assert.rejects(deadline.wait(Promise.reject(late)), error => error === reason);
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', record);
    deadline.dispose();
  }
});

for (const mode of ['timeout', 'caller', 'upstream'] as const) {
  test(`upstream cancellation stays bounded by ${mode} and handles a late rejection after releasing its reader`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-cancel-deadline-'));
    const previousFetch = globalThis.fetch;
    const previousTimer = globalThis.setTimeout;
    const caller = new AbortController();
    const callerReason = new Error('Original caller reason');
    const consumerReason = new Error('Consumer cancellation');
    const lateError = new Error('Late upstream cancellation rejection');
    let rejectCancel!: (reason: Error) => void;
    let cancellationReason: unknown;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const body = new ReadableStream<Uint8Array>({ cancel(reason) {
        cancellationReason = reason;

        return new Promise<void>((_resolve, reject) => { rejectCancel = reject; });
      } });
    const unhandled: unknown[] = [];
    const record = (error: unknown) => { unhandled.push(error); };

    process.on('unhandledRejection', record);
    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, milliseconds?: number, ...args: unknown[]) => previousTimer(callback,
      milliseconds === 120_000 ? (mode === 'timeout' ? 40 : 5000) : milliseconds, ...args)) as typeof setTimeout;
    globalThis.fetch = async () => new Response(body, { status: 500 });

    try {
      installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

      const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST', signal: caller.signal,
        body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024 }) });
      const cancellation = response.body!.cancel(consumerReason);

      if (mode === 'caller') previousTimer(() => caller.abort(callerReason), 10);

      if (mode === 'upstream') previousTimer(() => rejectCancel(lateError), 10);

      await assert.rejects(Promise.race([cancellation, new Promise<never>((_resolve, reject) => {
        watchdog = previousTimer(() => reject(new Error('Cancellation watchdog')), 400);
      })]), error => mode === 'caller' ? error === callerReason : mode === 'upstream' ? error === lateError
        : error instanceof Error && error.name === 'TimeoutError');
      assert.equal(cancellationReason, consumerReason);
      assert.equal(body.locked, false);
      rejectCancel(lateError);
      await new Promise(resolve => setImmediate(resolve));

      assert.deepEqual(unhandled, []);
      assert.equal(JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8')).reservations.length, 1);
    } finally {
      clearTimeout(watchdog);
      rejectCancel?.(lateError);
      caller.abort(callerReason);
      process.off('unhandledRejection', record);
      globalThis.fetch = previousFetch;
      globalThis.setTimeout = previousTimer;
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('EOF, body cancellation and body errors release their deadline after setup', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-fetch-deadline-release-'));
  const previousFetch = globalThis.fetch;
  const previousTimer = globalThis.setTimeout;
  const reason = new Error('Owned body failure');

  globalThis.setTimeout = ((callback: (...args: unknown[]) => void, milliseconds?: number, ...args: unknown[]) => previousTimer(callback,
    milliseconds === 120_000 ? 30 : milliseconds, ...args)) as typeof setTimeout;

  try {
    for (const mode of ['eof', 'cancel', 'error']) {
      let signal: AbortSignal | undefined;

      globalThis.fetch = async input => {
        assert(input instanceof Request);
        signal = input.signal;

        return new Response(new ReadableStream({ start(controller) {
            if (mode === 'eof') controller.close();
            if (mode === 'error') controller.error(reason);
          } }), { headers: { 'content-type': 'text/event-stream' } });
      };
      installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

      const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST',
        body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024 }) });

      if (mode === 'cancel') await response.body!.cancel('Owned body cancellation');
      else if (mode === 'error') await assert.rejects(response.text(), error => error === reason);
      else assert.equal(await response.text(), '');

      await new Promise(resolve => previousTimer(resolve, 50));

      assert.equal(signal?.aborted, false, `${mode} must clear its owned deadline`);
    }
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.setTimeout = previousTimer;
    await rm(directory, { recursive: true, force: true });
  }
});

for (const mode of ['headers', 'json-trace', 'stream', 'caller'] as const) {
  test(`owned acceptance deadline bounds ${mode} even when its dependency ignores abort`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-fetch-owned-deadline-'));
    const previousFetch = globalThis.fetch;
    const previousTimer = globalThis.setTimeout;
    const caller = new AbortController();
    let dispatchedSignal: AbortSignal | undefined;
    let dispatched = 0;
    let upstreamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    let lateHeaders: ((response: Response) => void) | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const callerReason = new Error('Owned caller cancellation');

    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, milliseconds?: number, ...args: unknown[]) => previousTimer(callback,
      milliseconds === 120_000 ? (mode === 'caller' ? 5000 : 40) : milliseconds, ...args)) as typeof setTimeout;
    globalThis.fetch = async input => {
      assert(input instanceof Request);
      dispatchedSignal = input.signal;
      dispatched++;

      assert.equal(JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8')).reservations.length, 1);

      if (mode === 'headers' || mode === 'caller') return new Promise<Response>(resolve => {
        lateHeaders = resolve;
        // This scenario tests in-flight cancellation, independently of admission filesystem latency.
        if (mode === 'caller') queueMicrotask(() => caller.abort(callerReason));
      });

      return new Response(new ReadableStream({ start(controller) {
          upstreamController = controller;

          if (mode === 'json-trace') controller.enqueue(new TextEncoder().encode('{"partial":'));
        } }), { headers: { 'content-type': mode === 'stream' ? 'text/event-stream' : 'application/json' } });
    };

    let operation: Promise<unknown> | undefined;

    try {
      installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true);
      operation = fetch('https://api.openai.com/v1/responses', { method: 'POST', signal: caller.signal,
        body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024 }) })
        .then<string | Response>(response => mode === 'stream' || mode === 'json-trace' ? response.text() : response);

      const bounded = Promise.race([operation, new Promise<never>((_resolve, reject) => {
        watchdog = previousTimer(() => reject(new Error('Owned deadline regression watchdog')), 500);
      })]);

      await assert.rejects(bounded, error => mode === 'caller' ? error === callerReason
        : error instanceof Error && error.name === 'TimeoutError');
      assert.equal(dispatched, 1);
      assert.equal(dispatchedSignal?.aborted, true);

      if (mode === 'caller') assert.equal(dispatchedSignal?.reason, callerReason);

      if (mode === 'headers') {
        let cancelled: unknown;

        lateHeaders!(new Response(new ReadableStream({ cancel(reason) {
          cancelled = reason;
        } })));
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(cancelled, dispatchedSignal?.reason);
      }

      const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

      assert.equal(ledger.reservations.length, 1);
      assert.equal(ledger.reservations[0].cents, 25);
    } finally {
      clearTimeout(watchdog);
      caller.abort(callerReason);

      try { upstreamController?.error(callerReason); } catch { /* Already settled by cancellation. */ }

      void operation?.catch(() => {});
      globalThis.fetch = previousFetch;
      globalThis.setTimeout = previousTimer;
      await rm(directory, { recursive: true, force: true });
    }
  });
}
