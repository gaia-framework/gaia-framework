import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { installWebAcceptanceFetch } from './WebAcceptanceFetch.ts';

assert.equal(typeof globalThis.gc, 'function', 'Regression requires --expose-gc');
const nativeFetch = globalThis.fetch;
const nativeTimeout = globalThis.setTimeout;
const directory = await mkdtemp(join(tmpdir(), 'gaia-web-stream-lifetime-'));
let mode = 'headers';
let received = 0;
const closedResponses = new Set<number>();
let caller: AbortController;
let upstream: ReturnType<typeof setTimeout> | undefined;
const server = createServer((request, response) => {
  const ordinal = ++received;

  response.on('close', () => { closedResponses.add(ordinal); });
  request.resume();
  response.writeHead(200, { 'content-type': 'text/event-stream', 'x-fixture': 'owned-stream' });
  response.flushHeaders();

  if (mode === 'partial' || mode === 'complete') {
    response.write('data: ' + JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'Generated partial' }] },
        ...(mode === 'complete' ? { finishReason: 'STOP' } : {}) }] }) + '\n\n');
  }

  if (mode === 'complete') response.end();
});

await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();

assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
const results: { mode: string; chunks: number; elapsedMs: number }[] = [];

try {
  process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES = JSON.stringify({ google: 'google/gemini-4-carbon' });
  process.env.GAIA_WEB_QUALITY_MAX_TOKENS = '4096';
  globalThis.fetch = async input => {
    assert(input instanceof Request);
    assert.equal(new URL(input.url).hostname, 'generativelanguage.googleapis.com');

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, received + 1, 'Reservation must precede native dispatch');

    const response = await nativeFetch(origin, { method: 'POST', body: await input.text(), signal: input.signal });

    if (mode === 'upstream') upstream = setTimeout(() => caller.abort(), 100);

    return response;
  };
  globalThis.setTimeout = ((callback: (...args: unknown[]) => void, milliseconds?: number, ...args: unknown[]) => nativeTimeout(callback,
    milliseconds === 120_000 ? 300 : milliseconds, ...args)) as typeof setTimeout;
  installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');
  const client = new GoogleGenAI({ apiKey: 'SYNTHETIC_OFFLINE_FIXTURE' });

  for (mode of ['headers', 'partial', 'upstream', 'cancel', 'complete']) {
    const started = performance.now();
    let chunks = 0;
    let watchdog: ReturnType<typeof setTimeout> | undefined;

    caller = new AbortController();
    const gcInterval = setInterval(() => globalThis.gc?.(), 20);
    const operation = (async () => {
      if (mode === 'cancel') {
        const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', {
          method: 'POST', body: JSON.stringify({ generationConfig: { maxOutputTokens: 4096 } }),
        });

        assert.equal(response.headers.get('x-fixture'), 'owned-stream');
        assert.equal(response.status, 200);
        assert.equal(response.statusText, 'OK');
        assert.equal(response.url, origin + '/');
        assert.equal(response.type, 'basic');
        assert.equal(response.redirected, false);

        const reader = response.body!.getReader();
        const pending = reader.read();

        await reader.cancel('Owned fixture cancellation');

        assert.equal((await pending).done, true);
        reader.releaseLock();

        const closeDeadline = performance.now() + 1000;

        while (!closedResponses.has(received) && performance.now() < closeDeadline) await new Promise(resolve => setTimeout(resolve, 10));

        assert(closedResponses.has(received), 'Body cancellation must close the native response');

        return;
      }

      const consume = async () => {
        const stream = await client.models.generateContentStream({
          model: 'gemini-4-carbon', contents: 'Generated offline stream fixture', config: {
            abortSignal: caller.signal, maxOutputTokens: 4096, automaticContinuation: true,
            httpOptions: { timeout: 1_200_000, retryOptions: { attempts: 1 } },
          },
        });

        for await (const _chunk of stream) chunks++;
      };

      if (mode === 'complete') await consume();
      else await assert.rejects(consume(), error => error instanceof Error && error.name === (mode === 'upstream' ? 'AbortError' : 'TimeoutError'));
    })();

    try {
      await Promise.race([operation, new Promise<never>((_resolve, reject) => {
        watchdog = setTimeout(() => reject(new Error(`Stalled ${mode} stream ignored its deadline`)), 2000);
      })]);

      assert.equal(chunks, mode === 'partial' || mode === 'complete' ? 1 : 0);
      results.push({ mode, chunks, elapsedMs: Math.round(performance.now() - started) });
    } finally {
      clearTimeout(watchdog);
      clearTimeout(upstream);
      clearInterval(gcInterval);
      server.closeAllConnections();
      await operation.catch(() => {});
    }
  }

  const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

  assert.equal(received, 5);
  assert.equal(ledger.reservations.length, 5);
  assert(ledger.reservations.every((row: { cents: number }) => row.cents === 25));
  console.log(JSON.stringify({ runtime: process.version, results, temporaryReservationCents: 125 }));
} finally {
  globalThis.fetch = nativeFetch;
  globalThis.setTimeout = nativeTimeout;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await rm(directory, { recursive: true, force: true });
}
