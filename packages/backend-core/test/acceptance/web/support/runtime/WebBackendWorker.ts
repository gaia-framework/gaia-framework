import assert from 'node:assert/strict';
import { installWebAcceptanceFetch } from '../transport/WebAcceptanceFetch.ts';

assert(process.send && process.env.HOST === '127.0.0.1' && process.env.GAIA_WEB_ACCEPTANCE_PROCESS === 'true');
assert(process.env.GAIA_WEB_ACCEPTANCE_LEDGER && process.env.API_BASE_URL);
const modelTraces = installWebAcceptanceFetch(process.env.GAIA_WEB_ACCEPTANCE_LEDGER, process.env.API_BASE_URL,
  process.env.GAIA_WEB_ACCEPTANCE_OFFLINE_SMOKE !== '1', process.env.GAIA_WEB_ACCEPTANCE_FAIL_TAVILY_URL,
  process.env.GAIA_WEB_ACCEPTANCE_TRACE_MODELS === '1');

console.error('Web fixture: importing candidate backend');

const { createGaiaBackend }: typeof import('../../../../../src/index.js') =
  await import(new URL('../../../../../build/src/index.js', import.meta.url).href);
const backend = createGaiaBackend();

console.error('Web fixture: preparing isolated backend');

await backend.prepare();
console.error('Web fixture: starting isolated backend');
await backend.start();
const { getActiveConfigService }: typeof import('../../../../../src/infrastructure/runtime/runtimeContext.js') =
  await import(new URL('../../../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);

process.send?.({ type: 'ready', runtimeSettings: {
  maxToolCallIterations: getActiveConfigService().getNumber('ai.llm.options.maxToolCallIterations'),
  maxWebProviderCalls: getActiveConfigService().getOptionalNumber('tools.web.maxProviderCalls') ?? null,
  maxWebEstimatedCostUsd: getActiveConfigService().getOptionalNumber('tools.web.maxEstimatedCostUsd') ?? null,
} });
let firecrawlSmokeStarted = false;

process.on('message', message => {
  const type = controlMessageType(message);

  if (type === 'shutdown') {
    void backend.shutdown().then(async () => {
      await modelTraces.flushModelTraces();
      process.exit(0);
    });
  }

  if (isTraceFlushRequest(message)) {
    void modelTraces.flushModelTraces().then(result => {
      process.send?.({ type: 'web_model_traces_flushed', requestId: message.requestId, result });
    });
  }

  if (type === 'firecrawl_smoke' && !firecrawlSmokeStarted) {
    firecrawlSmokeStarted = true;
    void runFirecrawlSmoke();
  }
});

function controlMessageType(value: unknown): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, 'type') : undefined;
}

function isTraceFlushRequest(value: unknown): value is { requestId: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const message = value as Record<string, unknown>;

  return message.type === 'web_model_traces_flush' && typeof message.requestId === 'string' && message.requestId.length <= 100;
}

async function runFirecrawlSmoke(): Promise<void> {
  try {
    const { getActiveContainer }: typeof import('../../../../../src/infrastructure/runtime/runtimeContext.js') =
      await import(new URL('../../../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);
    const { default: types }: typeof import('../../../../../src/core/infrastructure/di/types.js') =
      await import(new URL('../../../../../build/src/core/infrastructure/di/types.js', import.meta.url).href);
    const provider = getActiveContainer().get<import('../../../../../src/core/domain/ports/services/WebRetrievalProvider.js').WebExtractionProvider>(types.FirecrawlWebProvider);
    const document = await provider.extract('https://example.com/', AbortSignal.timeout(45_000));

    assert(document.content.trim().length > 0);
    process.send?.({ type: 'firecrawl_smoke_result', ok: true, url: document.url, characters: document.content.length });
  } catch {
    process.send?.({ type: 'firecrawl_smoke_result', ok: false });
  }
}
