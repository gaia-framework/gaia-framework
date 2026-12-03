import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { reserveWebAcceptanceRequest } from '../budget/WebAcceptanceBudget.ts';
import type { WebAcceptanceAdmissionRejection, WebAcceptanceRequestLimitRejection } from '../budget/WebAcceptanceAdmission.ts';
import { readWebQualityControls, resolveWebQualityModel, webQualityControlSettings, type WebQualityControls } from '../quality/WebQualityControlPolicy.ts';
import { createAnthropicSseTraceObserver } from '../tracing/AnthropicSseTraceObserver.ts';
import { WebAcceptanceModelTrace } from '../tracing/WebAcceptanceModelTrace.ts';
import { webAcceptanceRequestDeadline } from './WebAcceptanceRequestDeadline.ts';
import { createWebModelResponseTraceObserver } from '../tracing/WebModelResponseTraceObserver.ts';

export const WEB_ACCEPTANCE_REQUEST_TIMEOUTS_MS = Object.freeze({ model: 120_000, search: 45_000, extract: 45_000 });

/** Effective guard metadata uses the same actual-model bound as admission. */
export function webAcceptanceModelInputLimit(model: string): number {
  if ((model.startsWith('anthropic/') && model !== 'anthropic/claude-haiku-5-5') || model === 'google/gemini-4-carbon') return 90_000;

  return 200_000;
}

class WebAcceptanceInputLimitError extends assert.AssertionError {
  readonly actualBytes: number;
  readonly maxBytes: number;

  constructor(actualBytes: number, maxBytes: number) {
    super({ message: `Web acceptance model reservation requires at most ${maxBytes} request bytes` });
    this.actualBytes = actualBytes;
    this.maxBytes = maxBytes;
  }
}

/** Install before importing backend providers so every vendor attempt reserves first. */
export function installWebAcceptanceFetch(directory: string, base: string, allowPaidRequests = true, failTavilyUrl?: string,
  traceModels = false, modelTraces = new WebAcceptanceModelTrace()) {
  const controls = readWebQualityControls(process.env);
  const nativeFetch = globalThis.fetch;
  const injectTavilyFailure = createTavilyFailure(failTavilyUrl);

  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (url.origin === base) return nativeFetch(request);

    assert(allowPaidRequests, 'Offline web acceptance smoke forbids vendor dispatch');

    assert(url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443'), 'Web acceptance forbids this HTTP destination');
    assert(request.method === 'POST', 'Web acceptance permits only bounded vendor POSTs');

    const rawBody = await request.clone().text();
    const rawBytes = Buffer.byteLength(rawBody, 'utf8');

    if (rawBytes > 200_000 && isModelOperation(url)) await recordRequestLimit(rawBytes, 200_000);

    assert(rawBytes <= 200_000, 'Web acceptance request body exceeds 200000 bytes');

    const body: unknown = JSON.parse(rawBody);

    assert(body && typeof body === 'object', 'Web acceptance requires JSON requests');

    const kind = await validateVendorAdmission(url, body, controls);
    const requestTimeoutMs = WEB_ACCEPTANCE_REQUEST_TIMEOUTS_MS[kind];
    const injected = injectTavilyFailure(url, body);

    if (injected) return injected;

    const cents = kind === 'model' ? modelReservationCents(url, body) : 5;

    await reserveForDispatch(directory, kind, cents);

    let tracePath: string | undefined;

    if (traceModels && kind === 'model') {
      const traces = join(directory, 'model-requests');
      // Generated test conversations only. Never retain request headers or URL API keys.
      tracePath = join(traces, `${Date.now()}-${randomUUID()}.json`);
      modelTraces.recordRequest(tracePath, {
        provider: url.hostname, operation: url.pathname, requestTimeoutMs, inputLimitBytes: requestModelInputLimit(url, body), body,
      });
    }

    return dispatchWebAcceptanceRequest(nativeFetch, request, url, requestTimeoutMs, modelTraces, tracePath);
  };

  return { flushModelTraces: () => modelTraces.flush() };
}

async function dispatchWebAcceptanceRequest(nativeFetch: typeof globalThis.fetch, request: Request, url: URL,
  requestTimeoutMs: number, modelTraces: WebAcceptanceModelTrace, tracePath?: string): Promise<Response> {
  // Unknown outcomes and cancelled requests retain their reservation. Redirects
  // cannot bypass the allowlist or dispatch another unreserved request.
  const deadline = webAcceptanceRequestDeadline(request.signal, requestTimeoutMs);
  let headersReceived = false;

  try {
    const dispatchedRequest = new Request(request, { redirect: 'error', signal: deadline.signal });
    const upstream = await deadline.wait(nativeFetch(dispatchedRequest)
      .then(response => responseBeforeDeadline(response, deadline.signal)));

    headersReceived = true;

    const observer = tracePath ? modelResponseObserver(url, upstream, tracePath, modelTraces) : undefined;
    const response = ownResponseRequest(upstream, dispatchedRequest, request, () => deadline.release('body'),
      operation => deadline.wait(operation), observer);

    deadline.release('setup');

    return response;
  } catch (error) {
    if (tracePath && !headersReceived) {
      let reason: 'cancel' | 'timeout' | 'error' = 'error';

      if (deadline.signal.aborted) reason = 'timeout';

      if (request.signal.aborted) reason = 'cancel';

      modelTraces.recordPreheadersFailure(tracePath, reason);
    }

    deadline.dispose();

    throw error;
  }
}

function responseBeforeDeadline(response: Response, signal: AbortSignal): Response {
  if (signal.aborted) {
    void response.body?.cancel(signal.reason).catch(() => {});

    throw signal.reason;
  }

  return response;
}

function modelResponseObserver(url: URL, response: Response, path: string, traces: WebAcceptanceModelTrace) {
  const transport = createWebModelResponseTraceObserver(response, event => { traces.recordResponse(path, event); });
  const anthropic = url.hostname === 'api.anthropic.com' && String(response.headers.get('content-type')).includes('text/event-stream')
    ? createAnthropicSseTraceObserver(result => { traces.record(path, result); }) : undefined;

  return {
    observe(chunk: Uint8Array) {
      transport.observe(chunk);
      anthropic?.observe(chunk);
    },
    settle(reason: 'eof' | 'cancel' | 'error') {
      transport.settle(reason);
      anthropic?.settle(reason);
    },
  };
}

async function validateVendorAdmission(url: URL, body: object, controls: WebQualityControls) {
  try { return validateVendorRequest(url, body, controls); }
  catch (error) {
    if (error instanceof WebAcceptanceInputLimitError) await recordRequestLimit(error.actualBytes, error.maxBytes);

    throw error;
  }
}

function isModelOperation(url: URL): boolean {
  if (url.hostname === 'api.anthropic.com') return url.pathname === '/v1/messages';

  if (url.hostname === 'api.openai.com') return ['/v1/responses', '/v1/chat/completions'].includes(url.pathname);

  return url.hostname === 'generativelanguage.googleapis.com' && /^\/v1beta\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/u.test(url.pathname);
}

function requestModelInputLimit(url: URL, body: object): number {
  if (url.hostname === 'api.anthropic.com') return webAcceptanceModelInputLimit(`anthropic/${Reflect.get(body, 'model')}`);

  if (url.hostname === 'generativelanguage.googleapis.com') return webAcceptanceModelInputLimit(`google/${url.pathname.split('/').at(-1)?.split(':')[0]}`);

  return webAcceptanceModelInputLimit(`openai/${Reflect.get(body, 'model')}`);
}

async function recordRequestLimit(actualBytes: number, maxBytes: number): Promise<void> {
  await recordHarnessDiagnostic({ type: 'web_acceptance_request_limit_rejected', phase: 'pre_dispatch', kind: 'model',
    reason: 'input_limit', actualBytes, maxBytes, reservationAttempted: false });
}

async function reserveForDispatch(directory: string, kind: WebAcceptanceAdmissionRejection['kind'],
  cents: WebAcceptanceAdmissionRejection['cents']): Promise<void> {
  try {
    await reserveWebAcceptanceRequest(directory, kind, undefined, cents);
  } catch (error) {
    await recordHarnessDiagnostic({ type: 'web_acceptance_admission_rejected', phase: 'pre_dispatch', kind, cents,
      reason: error instanceof assert.AssertionError && error.message === 'Web acceptance reservation ceiling exhausted'
        ? 'ceiling_exhausted' : 'reservation_failed' });

    throw error;
  }
}

async function recordHarnessDiagnostic(event: WebAcceptanceAdmissionRejection | WebAcceptanceRequestLimitRejection): Promise<void> {
  // Do not include request content, destinations, credentials, or raw ledger errors.
  const prefix = event.type === 'web_acceptance_admission_rejected' ? 'WEB_ACCEPTANCE_ADMISSION' : 'WEB_ACCEPTANCE_REQUEST_LIMIT';

  console.error(`${prefix} ${JSON.stringify(event)}`);

  if (process.connected && process.send) {
    await new Promise<void>(done => {
      try { process.send!(event, () => done()); }
      catch { done(); } // A closing fixture IPC channel must not replace the reservation error.
    });
  }
}

function ownResponseRequest(response: Response, request: Request, originalRequest: Request, release: () => void,
  waitForCancellation: (operation: Promise<void>) => Promise<void>,
  observer?: ReturnType<typeof modelResponseObserver>): Response {
  if (!response.body) {
    observer?.settle('eof');
    release();

    return response;
  }

  const reader = response.body.getReader();
  let settled = false;
  let readerReleased = false;
  const releaseReader = () => {
    if (readerReleased) return;

    readerReleased = true;
    reader.releaseLock();
  };
  const finish = (): boolean => {
    if (settled) return false;

    settled = true;
    request.signal.removeEventListener('abort', abort);
    release();

    return true;
  };
  let abort: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => {
        if (!finish()) return;

        observer?.settle('cancel');
        controller.error(request.signal.reason);
        void waitForCancellation(reader.cancel(request.signal.reason)).catch(() => {}).finally(releaseReader);
      };
      request.signal.addEventListener('abort', abort, { once: true });

      if (request.signal.aborted) abort();
    },
    async pull(controller) {
      try {
        // Undici can lose an unowned reconstructed Request's abort chain after
        // headers under GC. Keep this actual Request alive through body reads.
        originalRequest.signal.throwIfAborted();
        request.signal.throwIfAborted();

        const chunk = await reader.read();

        if (settled) return;

        if (chunk.done) {
          finish();
          observer?.settle('eof');
          releaseReader();
          controller.close();
        } else {
          observer?.observe(chunk.value);
          controller.enqueue(chunk.value);
        }
      } catch (error) {
        if (!finish()) return;

        observer?.settle('error');
        releaseReader();
        controller.error(error);
      }
    },
    async cancel(reason) {
      if (settled) return;

      settled = true;

      try { await waitForCancellation(reader.cancel(reason)); }
      finally {
        request.signal.removeEventListener('abort', abort);
        release();
        observer?.settle('cancel');
        releaseReader();
      }
    },
  });
  const owned = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });

  for (const property of ['url', 'redirected', 'type'] as const) {
    Object.defineProperty(owned, property, { value: response[property] });
  }

  return owned;
}

function validateVendorRequest(url: URL, body: object, controls: WebQualityControls): 'model' | 'search' | 'extract' {
  switch (url.hostname) {
    case 'api.openai.com':
      validateModelRequest(url, body, controls);
      return 'model';
    case 'api.anthropic.com':
      validateAnthropicRequest(url, body, controls);
      return 'model';
    case 'generativelanguage.googleapis.com':
      validateGoogleRequest(url, body, controls);
      return 'model';
    case 'api.tavily.com':
      return validateTavilyRequest(url, body);
    default:
      assert(url.hostname === 'api.firecrawl.dev' && url.pathname === '/v2/scrape', 'Web acceptance forbids this vendor host or operation');
      assert(!('actions' in body), 'Web acceptance forbids Firecrawl actions');
      return 'extract';
  }
}

function validateTavilyRequest(url: URL, body: object): 'search' | 'extract' {
  assert(['/search', '/extract'].includes(url.pathname), 'Unapproved Tavily operation');

  if (url.pathname === '/search') {
    assert(Reflect.get(body, 'max_results') <= 3 && Reflect.get(body, 'search_depth') === 'basic', 'Web acceptance requires bounded basic search');

    return 'search';
  }

  assert(Array.isArray(Reflect.get(body, 'urls')) && Reflect.get(body, 'urls').length === 1, 'Web acceptance permits one extraction URL');

  return 'extract';
}

function createTavilyFailure(failTavilyUrl?: string): (url: URL, body: object) => Response | undefined {
  let injected = false;

  return (url, body) => {
    if (!failTavilyUrl || injected || url.hostname !== 'api.tavily.com' || url.pathname !== '/extract'
      || Reflect.get(body, 'urls')[0] !== failTavilyUrl) return undefined;

    assert.equal(failTavilyUrl, 'https://example.com/');
    injected = true;

    return Response.json({ results: [], failed_results: [{ url: failTavilyUrl, error: 'Injected definite extraction failure' }] });
  };
}

function validateAnthropicRequest(url: URL, body: object, controls: WebQualityControls): void {
  assert.equal(url.pathname, '/v1/messages');

  const model = resolveWebQualityModel('anthropic/claude-haiku-4-5-20251001', controls).slice('anthropic/'.length);

  assert.equal(Reflect.get(body, 'model'), model);

  const selectedTokens = webQualityControlSettings(`anthropic/${model}`, controls).maxTokens;

  validateModelInputSize(body, webAcceptanceModelInputLimit(`anthropic/${model}`));

  assert(!hasMedia(body), 'Web acceptance permits text-only model input');

  const tokens = Reflect.get(body, 'max_tokens');
  // GAIA's legacy Haiku 4.5 policy allocates 10000 thinking tokens. Even with a
  // full 1-hour cache write, 90000 input bytes + 10001 output tokens fit $0.25.
  // Adaptive Haiku 5.5 and Sonnet controls retain the explicitly selected output cap.
  const maximum = model === 'claude-haiku-4-5-20251001' ? 10_001 : selectedTokens;

  assert(Number.isSafeInteger(tokens) && tokens > 0 && tokens <= maximum, `Anthropic acceptance permits at most ${maximum} total output tokens`);

  const tools = Reflect.get(body, 'tools');

  assert(tools === undefined || Array.isArray(tools) && tools.every(tool => tool && typeof tool === 'object'
    && !Reflect.get(tool, 'type') && Reflect.get(tool, 'input_schema')), 'Only custom function tools permitted');
  assert(!Reflect.get(body, 'service_tier') || Reflect.get(body, 'service_tier') === 'standard_only');
}

function validateGoogleRequest(url: URL, body: object, controls: WebQualityControls): void {
  const model = resolveWebQualityModel('google/gemini-3.1-flash-lite', controls).slice('google/'.length);

  assert([`/v1beta/models/${model}:generateContent`, `/v1beta/models/${model}:streamGenerateContent`].includes(url.pathname));

  const maximum = webQualityControlSettings(`google/${model}`, controls).maxTokens;

  if (model === 'gemini-4-carbon') validateModelInputSize(body, webAcceptanceModelInputLimit(`google/${model}`));

  assert(!hasMedia(body), 'Web acceptance permits text-only model input');

  const generation = Reflect.get(body, 'generationConfig');
  const tokens = generation && Reflect.get(generation, 'maxOutputTokens');

  assert(Number.isSafeInteger(tokens) && tokens > 0 && tokens <= maximum, `Web acceptance requires at most ${maximum} output tokens`);

  const tools = Reflect.get(body, 'tools');

  assert(tools === undefined || Array.isArray(tools) && tools.every(tool => tool && typeof tool === 'object'
    && Object.keys(tool).every(key => key === 'functionDeclarations')), 'Only custom function tools permitted');
}

function validateModelRequest(url: URL, body: object, controls: WebQualityControls): void {
  assert(['/v1/responses', '/v1/chat/completions'].includes(url.pathname), 'Unapproved OpenAI operation');

  if (Reflect.get(body, 'model') === 'gpt-6.1-sol') validateSolPricing(body);

  if (controls.auditVerifier && isNativeAuditRequest(body)) {
    validateAuditVerifierRequest(url, body, controls.auditVerifier);

    return;
  }

  const model = resolveWebQualityModel('openai/gpt-5.4-mini', controls).slice('openai/'.length);

  assert('model' in body && body.model === model, `Web acceptance requires the explicitly selected OpenAI model ${model}`);

  const maximum = webQualityControlSettings(`openai/${model}`, controls).maxTokens;
  // Sol tiers below include default implicit cache-write pricing. The global
  // 200k request-byte ceiling and caller output cap still apply before dispatch.
  assert(!hasMedia(body), 'Web acceptance permits text-only model input');

  const tools: unknown = Reflect.get(body, 'tools');

  assert(tools === undefined || Array.isArray(tools) && tools.every(tool => tool && typeof tool === 'object'
    && Reflect.get(tool, 'type') === 'function'), 'Web acceptance permits only function tools');

  const tokens = Reflect.get(body, 'max_output_tokens') ?? Reflect.get(body, 'max_completion_tokens') ?? Reflect.get(body, 'max_tokens');

  assert(Number.isSafeInteger(tokens) && tokens > 0 && tokens <= maximum, `Web acceptance requires a maximum of ${maximum} output tokens`);
}

function isNativeAuditRequest(body: object): boolean {
  const text = Reflect.get(body, 'text');
  const format = text && typeof text === 'object' && Reflect.get(text, 'format');

  return Boolean(format && typeof format === 'object' && Reflect.get(format, 'type') === 'json_schema'
    && Reflect.get(format, 'name') === 'web_answer_audit');
}

function validateAuditVerifierRequest(url: URL, body: object, verifier: NonNullable<WebQualityControls['auditVerifier']>): void {
  assert.equal(url.pathname, '/v1/responses', 'Audit verifier control requires native Responses output schema');
  assert.equal(Reflect.get(body, 'model'), verifier.model.slice('openai/'.length), 'Audit verifier must use the explicitly selected model');
  assert.equal(Reflect.get(body, 'max_output_tokens'), verifier.maxTokens, 'Audit verifier must use its explicit token setting');

  const reasoning = Reflect.get(body, 'reasoning');

  assert(reasoning && typeof reasoning === 'object' && Reflect.get(reasoning, 'effort') === verifier.reasoningEffort,
    'Audit verifier must use its explicit reasoning setting');

  const tools = Reflect.get(body, 'tools');

  assert(tools === undefined || Array.isArray(tools) && tools.length === 0, 'Audit verifier must be tool-free');
  assert(!['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'].some(key => Object.hasOwn(body, key)),
    'Audit verifier must not inherit caller sampling settings');
  assert(!hasMedia(body), 'Audit verifier permits text-only input');
  validateModelInputSize(body, webAcceptanceModelInputLimit(verifier.model));
}

function validateSolPricing(body: object): void {
  assert(Reflect.get(body, 'service_tier') === undefined || Reflect.get(body, 'service_tier') === 'default',
    'Sol reservation permits only standard service pricing');
  assert(!hasExplicitCacheWrite(body), 'Sol reservation forbids explicit cache-write or extended-retention settings');
}

function hasExplicitCacheWrite(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;

  const record = value as Record<string, unknown>;

  return ['prompt_cache_retention', 'cache_control', 'cache_retention', 'cache_ttl',
    'prompt_cache_options', 'prompt_cache_breakpoint'].some(key => Object.hasOwn(record, key))
    || Object.values(record).some(hasExplicitCacheWrite);
}

function validateModelInputSize(body: object, maximum: number): void {
  // At most one input token per UTF-8 byte: Sonnet's 2x cache-write input
  // plus 4096 output tokens fits its explicit 50-cent reservation at 90000 bytes.
  const actualBytes = Buffer.byteLength(JSON.stringify(body), 'utf8');

  if (actualBytes > maximum) throw new WebAcceptanceInputLimitError(actualBytes, maximum);
}

function modelReservationCents(url: URL, body: object): 25 | 50 | 75 {
  if (url.hostname === 'api.openai.com' && Reflect.get(body, 'model') === 'gpt-6.1-sol') {
    // Worst-case implicit writes at $2.50/M plus $10/M output: 80k/4096 fits
    // 25c; 160k/8192 fits 50c; the unchanged 200k/8192 limit fits 75c.
    const bytes = Buffer.byteLength(JSON.stringify(body), 'utf8');

    if (bytes > 160_000) return 75;

    return Reflect.get(body, 'max_output_tokens') > 4096 || bytes > 80_000 ? 50 : 25;
  }

  const strongerModel = url.hostname === 'api.anthropic.com' && Reflect.get(body, 'model') === 'claude-sonnet-5'
    || url.hostname === 'generativelanguage.googleapis.com' && url.pathname.startsWith('/v1beta/models/gemini-4-carbon:');

  return strongerModel && Buffer.byteLength(JSON.stringify(body), 'utf8') > 45_000 ? 50 : 25;
}

function hasMedia(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;

  if (Array.isArray(value)) return value.some(hasMedia);

  const record = value as Record<string, unknown>;
  const mediaTypes = ['input_image', 'image_url', 'input_audio', 'input_file', 'file', 'document', 'video', 'audio', 'image', 'output_audio'];

  return mediaTypes.includes(String(record.type)) || Object.keys(record).some(key => ['image_url', 'input_audio', 'file_id', 'file_url', 'attachments', 'inlineData', 'fileData'].includes(key))
    || Object.values(record).some(hasMedia);
}
