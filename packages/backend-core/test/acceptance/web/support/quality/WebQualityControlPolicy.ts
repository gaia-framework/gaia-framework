import assert from 'node:assert/strict';

export type WebQualityProvider = 'anthropic' | 'google' | 'openai';
export interface WebQualityAuditVerifier {
  readonly model: 'openai/gpt-6.1-sol';
  readonly maxTokens: number;
  readonly reasoningEffort: 'low' | 'medium' | 'high';
}
export interface WebQualityControls {
  readonly modelOverrides: Readonly<Partial<Record<WebQualityProvider, string>>>;
  readonly maxTokens: number;
  readonly runTimeoutMs: number;
  readonly controlReasoningEffort: 'low' | 'medium' | 'high' | null;
  readonly openaiReasoningEffort: 'none' | 'low';
  readonly comparativeControl: boolean;
  readonly auditVerifier?: WebQualityAuditVerifier;
}

const providers = new Set<WebQualityProvider>(['anthropic', 'google', 'openai']);
const approvedModels: Readonly<Record<WebQualityProvider, readonly string[]>> = {
  anthropic: ['anthropic/claude-haiku-4-5-20251001', 'anthropic/claude-haiku-5-5', 'anthropic/claude-sonnet-5'],
  google: ['google/gemini-3.1-flash-lite', 'google/gemini-4-carbon'],
  openai: ['openai/gpt-5.4-mini', 'openai/gpt-6.1-sol'],
};

export function readWebQualityControls(environment: Readonly<Record<string, string | undefined>>): WebQualityControls {
  const auditVerifier = readWebQualityAuditVerifier(environment.GAIA_WEB_QUALITY_AUDIT_VERIFIER);
  const modelOverrides = parseModelOverrides(environment.GAIA_WEB_QUALITY_MODEL_OVERRIDES);
  const tokenLimit = environment.GAIA_WEB_QUALITY_MAX_TOKENS;
  const maxTokens = tokenLimit === undefined ? 1024 : Number(tokenLimit);
  const maximumTokens = modelOverrides.anthropic === 'anthropic/claude-haiku-5-5' ? 16384 : 4096;

  assert((tokenLimit === undefined || /^[1-9]\d*$/u.test(tokenLimit)) && Number.isSafeInteger(maxTokens)
    && maxTokens >= 512 && maxTokens <= maximumTokens, `Quality max token control must be an integer from 512 to ${maximumTokens}`);

  const runTimeout = environment.GAIA_WEB_QUALITY_RUN_TIMEOUT_MS;
  const runTimeoutMs = runTimeout === undefined ? 120000 : Number(runTimeout);

  assert((runTimeout === undefined || /^[1-9]\d*$/u.test(runTimeout)) && Number.isSafeInteger(runTimeoutMs)
    && runTimeoutMs >= 120000 && runTimeoutMs <= 600000, 'Run timeout control must be an integer from 120000 to 600000 milliseconds');

  const controlReasoningEffort = environment.GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT ?? null;

  assert(controlReasoningEffort === null || controlReasoningEffort === 'low' || controlReasoningEffort === 'medium'
    || controlReasoningEffort === 'high', 'Comparative reasoning control must be low, medium or high when supplied');

  const openaiReasoningEffort = environment.GAIA_WEB_QUALITY_REASONING_EFFORT ?? 'none';

  assert(openaiReasoningEffort === 'none' || openaiReasoningEffort === 'low', 'Quality reasoning control must be none or low');
  assert(modelOverrides.openai !== 'openai/gpt-6.1-sol' || (controlReasoningEffort ?? openaiReasoningEffort) !== 'none',
    'Sol control requires explicit low, medium or high reasoning, or legacy low reasoning');

  const comparativeControl = ['GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_MAX_TOKENS',
    'GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT', 'GAIA_WEB_QUALITY_RUN_TIMEOUT_MS',
    'GAIA_WEB_QUALITY_AUDIT_VERIFIER'].some(key => environment[key] !== undefined);

  return { modelOverrides, maxTokens, runTimeoutMs, controlReasoningEffort, openaiReasoningEffort, comparativeControl,
    ...(auditVerifier ? { auditVerifier } : {}) };
}

/** A separate explicit audit control never increases ordinary caller/synthesis limits. */
export function readWebQualityAuditVerifier(value: string | undefined): WebQualityAuditVerifier | undefined {
  if (value === undefined) return undefined;

  const parsed: unknown = JSON.parse(value);

  assert(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'Audit verifier control must be a JSON object');

  const fields = Object.keys(parsed);

  assert(fields.length === 3 && ['model', 'maxTokens', 'reasoningEffort'].every(key => fields.includes(key)),
    'Audit verifier control requires exactly model, maxTokens and reasoningEffort');

  const { model, maxTokens, reasoningEffort } = parsed as Record<string, unknown>;

  assert(model === 'openai/gpt-6.1-sol', 'Unapproved audit verifier control model');
  assert(typeof maxTokens === 'number' && Number.isSafeInteger(maxTokens) && maxTokens >= 512 && maxTokens <= 8192,
    'Audit verifier tokens must be an integer from 512 to 8192');
  assert(reasoningEffort === 'low' || reasoningEffort === 'medium' || reasoningEffort === 'high',
    'Audit verifier reasoning must be explicitly low, medium or high');

  return { model, maxTokens, reasoningEffort };
}

export function resolveWebQualityModel(model: string | undefined, controls: WebQualityControls): string {
  const baseline = model ?? 'openai/gpt-5.4-mini';

  return controls.modelOverrides[modelProvider(baseline)] ?? baseline;
}

/** The event connection may outlive the explicit Run wait by its existing 30-second drain margin. */
export function webQualityEventsTimeout(timeoutMs: number): number {
  assert(Number.isSafeInteger(timeoutMs) && timeoutMs >= 150_000 && timeoutMs <= 630_000, 'Invalid acceptance SSE wait');

  return timeoutMs;
}

export function webQualityControlSettings(model: string, controls: WebQualityControls): {
  maxTokens: number; reasoningEffort: 'none' | 'low' | 'medium' | 'high' | 'minimal';
} {
  assert(controls.maxTokens <= 4096 || model === 'anthropic/claude-haiku-5-5',
    'Quality controls above 4096 tokens require the actual Haiku 5.5 model');

  return { maxTokens: controls.maxTokens, reasoningEffort: controls.controlReasoningEffort
      ?? (modelProvider(model) === 'openai' ? controls.openaiReasoningEffort : 'minimal') };
}

function parseModelOverrides(value: string | undefined): Partial<Record<WebQualityProvider, string>> {
  if (value === undefined) return {};

  const parsed: unknown = JSON.parse(value);

  assert(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'Quality model overrides must be a provider JSON object');

  const overrides: Partial<Record<WebQualityProvider, string>> = {};

  for (const [provider, model] of Object.entries(parsed)) {
    assert(providers.has(provider as WebQualityProvider), 'Unknown quality model override provider');
    assert(typeof model === 'string' && model.trim() && model.length <= 200
      && model.startsWith(`${provider}/`) && model.slice(provider.length + 1).trim(), 'Quality model overrides must keep their provider prefix');
    assert(approvedModels[provider as WebQualityProvider].includes(model), 'Unapproved quality control model');
    overrides[provider as WebQualityProvider] = model;
  }

  return overrides;
}

function modelProvider(model: string): WebQualityProvider {
  const provider = model.split('/')[0] as WebQualityProvider;

  assert(providers.has(provider) && model.startsWith(`${provider}/`) && model.slice(provider.length + 1).trim(), 'Unknown quality model provider');

  return provider;
}
