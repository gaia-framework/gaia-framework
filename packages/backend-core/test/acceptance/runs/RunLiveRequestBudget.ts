import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

export interface RunLiveRequestBudget { limit: number; physicalRequests: number; reservedOutputTokens: number; tokenCountRequests?: number }
export interface RunLiveRequestBudgetMaximum { maximumPhysicalRequests: 32 | 64; budgetPath: string }

function maximumPhysicalRequests(value: unknown = 32): 32 | 64 {
  assert(value === 32 || value === 64, 'Qualification maximum must be explicitly 32 or 64');

  return value;
}

function matchingBudgetPath(expected: string | undefined, actual: string | undefined): string {
  assert(expected && actual && isAbsolute(expected) && isAbsolute(actual), 'Explicit absolute physical-budget paths required');
  const normalize = (value: string) => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value);

  assert.equal(normalize(actual), normalize(expected), 'Qualification maximum must match the selected physical-budget path');

  return resolve(expected);
}

/** Only the owned combined Azure/OpenAI voice fixture may explicitly select a larger test cap. */
export function runLiveBudgetMaximumEnvironment(options: {
  liveRequestBudgetMaximum?: RunLiveRequestBudgetMaximum;
  profile?: string; workerReplicas?: number; liveProvider?: string; model?: string; additionalLiveProviders?: readonly unknown[];
  providerEnvironment?: Record<string, string>; liveVoice?: { profile?: string; sessionMs: number };
}): Record<string, string> {
  const selected = options.liveRequestBudgetMaximum;

  if (selected === undefined) return {};

  const maximum = maximumPhysicalRequests(selected.maximumPhysicalRequests);

  assert(options.profile === 'standalone' && (options.workerReplicas ?? 1) === 1, 'Explicit qualification maximum requires one standalone combined fixture');
  assert(options.liveProvider === 'azure' && options.model === 'azure/gpt-6.1-sol' && !options.additionalLiveProviders?.length,
    'Explicit qualification maximum requires the single selected Azure model');
  assert(options.liveVoice?.profile === 'voice-ws' && Number.isSafeInteger(options.liveVoice.sessionMs)
    && options.liveVoice.sessionMs >= 10000 && options.liveVoice.sessionMs <= 120000,
    'Explicit qualification maximum requires bounded modern OpenAI voice');
  assert(options.providerEnvironment?.OPENAI_UNIFIED_QUALIFICATION_BUDGET_PATH === undefined, 'A second physical-budget path is not allowed');
  const path = matchingBudgetPath(selected.budgetPath, options.providerEnvironment?.AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH);

  return {
    GAIA_UNIFIED_LIVE_MAXIMUM_PHYSICAL_REQUESTS: String(maximum),
    GAIA_UNIFIED_LIVE_MAXIMUM_BUDGET_PATH: path,
    GAIA_UNIFIED_LIVE_MAXIMUM_WORKER_REPLICAS: '1'
  };
}

/** Revalidate the option at the child boundary before any selected vendor transport is installed. */
export function runLiveBudgetMaximumFromEnvironment(environment: Readonly<Record<string, string | undefined>>, budgetPath?: string): {
  maximumPhysicalRequests: 32 | 64;
} {
  const selected = environment.GAIA_UNIFIED_LIVE_MAXIMUM_PHYSICAL_REQUESTS;

  if (selected === undefined) {
    assert(environment.GAIA_UNIFIED_LIVE_MAXIMUM_BUDGET_PATH === undefined
      && environment.GAIA_UNIFIED_LIVE_MAXIMUM_WORKER_REPLICAS === undefined, 'Incomplete qualification maximum opt-in');

    return { maximumPhysicalRequests: 32 };
  }

  assert(selected === '32' || selected === '64', 'Malformed qualification maximum opt-in');
  assert(environment.GAIA_SUBAGENT_FIXTURE_PROCESS === 'true' && environment.HOST === '127.0.0.1'
    && environment.GAIA_DEPLOYMENT_MODE === 'standalone' && environment.GAIA_PROCESS_ROLE === 'combined'
    && environment.GAIA_UNIFIED_LIVE_MAXIMUM_WORKER_REPLICAS === '1', 'Qualification maximum requires the owned single combined fixture');
  assert(environment.GAIA_SUBAGENT_LIVE_PROVIDER === 'azure' && environment.GAIA_SUBAGENT_LIVE_PROVIDERS === 'azure'
    && environment.DEFAULT_MODEL === 'azure/gpt-6.1-sol' && environment.GAIA_SUBAGENT_VOICE_PROVIDER === 'openai'
    && environment.OPENAI_LLM_PROVIDER_ENABLED === 'false' && environment.VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK === 'false'
    && environment.VOICE_MEDIA_WORKER_MODE === 'supervised' && environment.GPT_LIVE_ENABLED === 'true'
    && environment.GPT_LIVE_CLIENT_TRANSPORT === 'websocket' && environment.VOICE_MEDIA_WORKER_MAX_SESSIONS === '1',
    'Qualification maximum provider or voice profile mismatch');
  assert(environment.OPENAI_UNIFIED_QUALIFICATION_BUDGET_PATH === undefined, 'A second physical-budget path is not allowed');
  const sessionMs = Number(environment.GAIA_CONFIG_ai_speech_live_sessionMs);

  assert(Number.isSafeInteger(sessionMs) && sessionMs >= 10000 && sessionMs <= 120000, 'Qualification maximum requires a bounded voice session');
  matchingBudgetPath(environment.GAIA_UNIFIED_LIVE_MAXIMUM_BUDGET_PATH, budgetPath);
  matchingBudgetPath(budgetPath, environment.AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH);

  return { maximumPhysicalRequests: maximumPhysicalRequests(Number(selected)) };
}

/** One combined-process campaign ledger also fences SDK transport retries. */
export async function runLiveBudgetFetch(path: string, transport: typeof fetch, hosts: ReadonlySet<string>,
  options: { maximumPhysicalRequests?: 32 | 64; maximumInputBytes?: 65536 | 262144; maximumOutputTokens?: 4096 | 8192 } = {}): Promise<typeof fetch> {
  const maximum = maximumPhysicalRequests(options.maximumPhysicalRequests);
  const maximumInputBytes = options.maximumInputBytes ?? 65536;
  assert(maximumInputBytes === 65536 || maximumInputBytes === 262144, 'Select a bounded qualification input size');
  const maximumOutputTokens = options.maximumOutputTokens ?? 4096;
  assert(maximumOutputTokens === 4096 || maximumOutputTokens === 8192, 'Select a bounded qualification output size');
  const budget = JSON.parse(await readFile(path, 'utf8')) as RunLiveRequestBudget;

  assert(Number.isSafeInteger(budget.limit) && budget.limit >= 1 && budget.limit <= maximum);
  assert(Number.isSafeInteger(budget.physicalRequests) && budget.physicalRequests >= 0 && budget.physicalRequests <= budget.limit);
  assert(Number.isSafeInteger(budget.tokenCountRequests ?? 0) && (budget.tokenCountRequests ?? 0) >= 0
    && (budget.tokenCountRequests ?? 0) <= 32);
  let saving = Promise.resolve();

  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');

    if (!hosts.has(url.hostname) || method !== 'POST') return transport(input, init);

    assert.equal(url.protocol, 'https:');
    const text = typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.clone().text() : '';

    assert(text && Buffer.byteLength(text, 'utf8') <= maximumInputBytes, 'Live qualification input is bounded');
    const body = JSON.parse(text) as Record<string, unknown>;
    if (url.pathname.endsWith('/responses/input_tokens')) {
      // Count endpoints do not generate output. Fence them separately without
      // increasing the existing generation-call or output-token allowance.
      assert((budget.tokenCountRequests ?? 0) < 32, 'Token-count request allowance exhausted');
      budget.tokenCountRequests = (budget.tokenCountRequests ?? 0) + 1;
    } else {
      const output = body.max_output_tokens ?? body.max_completion_tokens ?? body.max_tokens;
      assert(Number.isSafeInteger(output) && Number(output) >= 1 && Number(output) <= maximumOutputTokens, 'Explicit bounded physical output is required');
      assert(budget.physicalRequests < budget.limit, 'Authorized unified live physical request count exhausted');
      budget.physicalRequests++;
      budget.reservedOutputTokens += Number(output);
    }
    saving = saving.then(async () => {
      await writeFile(`${path}.next`, JSON.stringify(budget));
      await rename(`${path}.next`, path);
    });
    await saving;

    return transport(input, init);
  };
}
