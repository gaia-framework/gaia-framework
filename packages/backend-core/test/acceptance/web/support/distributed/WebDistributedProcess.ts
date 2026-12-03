import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

assert(process.send && process.env.GAIA_WEB_DISTRIBUTED_ACCEPTANCE === '1');
assert(process.env.POSTGRES_DATABASE_URL === '127.0.0.1');
assert(/^gaia_web_[a-f0-9]+$/.test(process.env.POSTGRES_DATABASE_NAME ?? ''));
assert(process.env.REDIS_URL?.startsWith('redis://127.0.0.1:'));

const localFetch = globalThis.fetch;
const paused = new Map<string, () => void>();

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);

  if (url.origin === process.env.API_BASE_URL) return localFetch(request);

  // Nothing else reaches a socket. These are deterministic adapter responses,
  // not evidence about vendor availability or paid-provider correctness.
  assert.equal(request.method, 'POST');

  const body = await request.json() as Record<string, unknown>;

  if (url.hostname === 'api.openai.com' && url.pathname === '/v1/responses') {
    try { return modelResponse(body); }
    catch (error) {
      console.error('Distributed fixture model assertion:', error);

      throw error;
    }
  }

  assert(url.hostname === 'api.tavily.com' && url.pathname === '/search', 'Unapproved fixture destination');

  const query = String(body.query);

  assert(/^gaia-web-(accepted|crash|cancel|interval|outage)$/.test(query));
  process.send?.({ type: 'vendor_dispatch', query });

  if (query !== 'gaia-web-accepted') {
    // Deliberately ignore abort: cancellation must also reject a provider that
    // returns a late successful response after the caller has stopped waiting.
    await new Promise<void>(resolve => {
      paused.set(query, resolve);
    });
  }

  process.send?.({ type: 'vendor_response', query });

  return Response.json({ results: [{
      url: 'https://example.com/evidence',
      title: 'Synthetic observed evidence',
      content: 'Deterministic worker qualification evidence.',
    }] });
};

console.error('Distributed fixture importing candidate');
let stop: () => Promise<void>;

if (process.env.GAIA_PROCESS_ROLE === 'worker') {
  const entry = new URL('../../../../../build/src/core/infrastructure/workers/runs/startRunsWorkerHost.js', import.meta.url);
  const { startRunsWorkerHost } = await import(entry.href);
  const host = await startRunsWorkerHost();

  assert(host);
  stop = () => host.stop();
} else {
  const entry = new URL('../../../../../build/src/infrastructure/builders/GaiaBackendBuilder.js', import.meta.url);
  const { createGaiaBackend } = await import(entry.href);

  console.error('Distributed fixture preparing candidate');
  const backend = createGaiaBackend();

  await backend.prepare();
  await backend.start();
  stop = () => backend.shutdown();
}

const { getActiveContainer } = await import(new URL('../../../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);
const { default: CoreTypes } = await import(new URL('../../../../../build/src/core/infrastructure/di/types.js', import.meta.url).href);
const redisManager: { isConnected(): boolean } = getActiveContainer().get(CoreTypes.RedisClientManager);
const physicalRedisConnected = redisManager.isConnected.bind(redisManager);
let holdExecutionTransport = false;

redisManager.isConnected = () => physicalRedisConnected() && !holdExecutionTransport;
process.send?.({ type: 'ready' });
process.on('message', message => {
  if (!message || typeof message !== 'object' || !('type' in message)) return;

  if (message.type === 'release') {
    for (const release of paused.values()) release();
  }

  if (message.type === 'shutdown') void stop().then(() => process.exit(0));

  if (message.type === 'redis_status') process.send?.({ type: 'redis_status', connected: physicalRedisConnected() });

  if (message.type === 'execution_transport' && 'hold' in message) {
    holdExecutionTransport = message.hold === true;
    process.send?.({ type: 'execution_transport', held: holdExecutionTransport });
  }
});

function modelResponse(body: Record<string, unknown>): Response {
  assert.notEqual(body.stream, true, 'Fixture requires non-streaming model requests');

  const history = Array.isArray(body.input) ? body.input : [];
  const hasOutput = history.some(item => item && typeof item === 'object' && item.type === 'function_call_output');
  const marker = /gaia-web-(accepted|crash|cancel|interval|outage)/.exec(JSON.stringify(history))?.[0];

  assert(marker, 'Run must use a deterministic qualification marker');

  const output = hasOutput ? [{
    type: 'message',
    id: 'answer',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: '[Evidence](https://example.com/evidence)', annotations: [] }],
  }] : [{
    type: 'function_call',
    id: 'web-call',
    call_id: 'web-call',
    name: 'web_search',
    arguments: JSON.stringify({ query: marker, searchDepth: 'basic', maxResults: 1 }),
  }];

  return Response.json({
    id: randomUUID(),
    object: 'response',
    created_at: 1,
    status: 'completed',
    model: 'gpt-5.4-mini',
    output,
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  });
}
