import assert from 'node:assert/strict';
import type OpenAI from 'openai';

assert.equal(process.env.GAIA_WEB_AUDIT_FIXTURE, 'true');
assert(process.send, 'Start only through the owned integration fixture');

function loopbackOrigin(value: string | undefined): string {
  assert(value);

  const url = new URL(value);

  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.origin === value);

  return value;
}

const providerBase = loopbackOrigin(process.env.GAIA_WEB_AUDIT_PROVIDER_BASE);
const backendBase = loopbackOrigin(process.env.API_BASE_URL);
const nativeFetch = globalThis.fetch;

async function requestText(input: Parameters<typeof nativeFetch>[0], init?: RequestInit): Promise<string | undefined> {
  if (typeof init?.body === 'string') return init.body;

  return input instanceof Request ? await input.clone().text() : undefined;
}

function auditRequest(text: string | undefined): boolean {
  if (!text) return false;

  const body: unknown = JSON.parse(text);

  if (!body || typeof body !== 'object' || !('text' in body)) return false;

  const textOptions = body.text;

  if (!textOptions || typeof textOptions !== 'object' || !('format' in textOptions)) return false;

  const format = textOptions.format;

  return Boolean(format && typeof format === 'object' && 'name' in format && format.name === 'web_answer_audit');
}

// Installed before provider construction, without a paid reservation hook or a
// competing deadline. Native response bodies remain owned by the real SDK.
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);

  if (url.href === 'https://api.tavily.com/extract') {
    const original = input instanceof Request ? input : undefined;

    return nativeFetch(`${providerBase}/extract`, {
      ...init,
      method: init?.method ?? original?.method,
      headers: init?.headers ?? original?.headers,
      body: init?.body ?? (original ? await original.clone().arrayBuffer() : undefined),
      signal: init?.signal ?? original?.signal,
      redirect: 'error',
    });
  }

  assert(url.origin === providerBase || url.origin === backendBase, 'Offline audit fixture forbids this network destination');

  const audit = url.origin === providerBase && url.pathname === '/v1/responses'
    && auditRequest(await requestText(input, init));
  const response = await nativeFetch(input, init);

  if (audit) process.send?.({ type: 'audit_headers', status: response.status });

  return response;
};

console.error('Offline audit fixture: importing compiled backend');
const { createGaiaBackend }: typeof import('../../../../src/index.js') =
  await import(new URL('../../../../build/src/index.js', import.meta.url).href);
const backend = createGaiaBackend();

console.error('Offline audit fixture: preparing isolated backend');
await backend.prepare();

const { getActiveContainer }: typeof import('../../../../src/infrastructure/runtime/runtimeContext.js') =
  await import(new URL('../../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);
const { default: CoreTypes }: typeof import('../../../../src/core/infrastructure/di/types.js') =
  await import(new URL('../../../../build/src/core/infrastructure/di/types.js', import.meta.url).href);
const { OpenAIClient }: typeof import('../../../../src/core/infrastructure/ai/llm/providers/openai/OpenAIClient.js') =
  await import(new URL('../../../../build/src/core/infrastructure/ai/llm/providers/openai/OpenAIClient.js', import.meta.url).href);
const client = getActiveContainer().get<OpenAI>(CoreTypes.OpenAI);

assert(client instanceof OpenAIClient, 'Exercise the production DI OpenAI adapter');
client.baseURL = `${providerBase}/v1`;
client.timeout = 5_000;
client.maxRetries = 0;

console.error('Offline audit fixture: starting isolated backend');
await backend.start();
process.send?.({ type: 'ready' });

let stopping = false;

process.on('message', message => {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'shutdown' || stopping) return;

  stopping = true;

  void backend.shutdown().then(() => {
    process.disconnect();
    process.exit(0);
  });
});
