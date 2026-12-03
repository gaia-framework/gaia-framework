import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import OpenAI from 'openai';
import { installWebAcceptanceFetch } from './WebAcceptanceFetch.ts';

assert.equal(typeof globalThis.gc, 'function');
const nativeFetch = globalThis.fetch;
const nativeTimer = globalThis.setTimeout;
const directory = await mkdtemp(join(tmpdir(), 'gaia-json-deadline-'));
let mode = 'headers';
let dispatched = 0;
const server = createServer((request, response) => {
  dispatched++;
  request.resume();

  if (mode !== 'headers') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.flushHeaders();

    if (mode === 'complete') response.end('{"id":"response","object":"response","status":"completed","output":[]}');
    else response.write('{"id":');
  }
});

await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();

assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
const results: { mode: string; elapsedMs: number }[] = [];

try {
  process.env.GAIA_WEB_QUALITY_AUDIT_VERIFIER = '{"model":"openai/gpt-6.1-sol","maxTokens":8192,"reasoningEffort":"high"}';
  globalThis.setTimeout = ((callback: (...args: unknown[]) => void, milliseconds?: number, ...args: unknown[]) => nativeTimer(callback,
    milliseconds === 120_000 ? 200 : milliseconds, ...args)) as typeof setTimeout;
  globalThis.fetch = async input => {
    assert(input instanceof Request);
    assert.equal(new URL(input.url).hostname, 'api.openai.com');

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, dispatched + 1);

    return nativeFetch(origin, { method: 'POST', body: await input.text(), signal: input.signal });
  };
  const fixture = installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true);

  for (mode of ['headers', 'partial', 'caller', 'complete']) {
    const caller = new AbortController();
    const gc = setInterval(() => globalThis.gc?.(), 15);
    const started = performance.now();
    // Cancel an in-flight request after the loopback server has received it, even on a busy CI runner.
    if (mode === 'caller') server.once('request', () => caller.abort());
    const client = new OpenAI({ apiKey: 'SYNTHETIC_OFFLINE_ONLY', maxRetries: 0, timeout: 3000 });
    const operation = client.responses.create({ model: 'gpt-6.1-sol', max_output_tokens: 8192, reasoning: { effort: 'high' },
      text: { format: { type: 'json_schema', name: 'web_answer_audit', strict: true,
        schema: { type: 'object', properties: {}, additionalProperties: false, required: [] } } },
      tools: [], input: 'Generated loopback JSON.' }, { signal: caller.signal });
    let watchdog: ReturnType<typeof setTimeout> | undefined;

    try {
      const bounded = Promise.race([operation, new Promise<never>((_resolve, reject) => {
        watchdog = nativeTimer(() => reject(new Error('Owned JSON regression watchdog')), 1500);
      })]);

      if (mode === 'complete') assert.equal((await bounded).status, 'completed');
      else await assert.rejects(bounded, error => error instanceof Error
        && (mode === 'caller' ? error.name === 'Error' && /aborted/i.test(error.message)
          : error.name === 'TimeoutError' || /timed out/i.test(error.message)));

      results.push({ mode, elapsedMs: Math.round(performance.now() - started) });
    } finally {
      clearTimeout(watchdog);
      clearInterval(gc);
      caller.abort();
      server.closeAllConnections();
      await operation.catch(() => {});
    }
  }

  assert.deepEqual(await fixture.flushModelTraces(), { complete: true, pending: 0, failed: 0 });
  const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

  assert.equal(dispatched, 4);
  assert.equal(ledger.reservations.length, dispatched);
  console.log(JSON.stringify({ runtime: process.version, results, temporaryReservedCents: 200 }));
} finally {
  globalThis.fetch = nativeFetch;
  globalThis.setTimeout = nativeTimer;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await rm(directory, { recursive: true, force: true });
}
