import assert from 'node:assert/strict';
import type { OpenAIModelInfo } from '../../../../../src/core/infrastructure/ai/llm/providers/openai/OpenAIConfig.js';

export type SubagentLiveProvider = 'azure' | 'openai' | 'google' | 'anthropic' | 'groq';

export interface SubagentLiveProviderSelection {
  provider: SubagentLiveProvider;
  model: string;
  environment: Record<string, string>;
}

export interface SubagentLiveVoiceConfiguration {
  openaiApiKey: string;
  sessionMs: number;
  profile?: SubagentLiveVoiceProfile;
}

export type SubagentLiveVoiceProfile = 'legacy-ws' | 'voice-ws';

/** Speech is a separate explicit provider selection; it must not enable OpenAI LLM fallback. */
export function configureSubagentLiveVoice(
  primary: { provider?: SubagentLiveProvider; model?: string },
  voice: SubagentLiveVoiceConfiguration,
  environment: Record<string, string>,
): void {
  const direct = primary.provider === 'openai' && primary.model === 'openai/gpt-6.2-sol' && voice.profile === 'voice-ws';
  assert(direct || primary.provider === 'azure' && primary.model === 'azure/gpt-6.1-sol',
    'Select a supported voice qualification provider and model');
  assert(voice.openaiApiKey.trim() && voice.openaiApiKey !== 'fixture-unused', 'An explicit OpenAI speech credential is required');
  assert(Number.isSafeInteger(voice.sessionMs) && voice.sessionMs >= 10_000 && voice.sessionMs <= 120_000, 'Live fixture sessions are bounded to two minutes');
  assert.equal(environment.OPENAI_LLM_PROVIDER_ENABLED, String(direct), 'Speech must preserve the explicit text provider');

  const profile = voice.profile ?? 'legacy-ws';

  assert(profile === 'legacy-ws' || profile === 'voice-ws', 'Select an explicit supported voice profile');

  Object.assign(environment, {
    OPENAI_API_KEY: voice.openaiApiKey,
    GPT_LIVE_ENABLED: 'true',
    GPT_LIVE_CLIENT_TRANSPORT: 'websocket',
    VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: String(profile === 'legacy-ws'),
    VOICE_MEDIA_WORKER_MODE: 'supervised',
    VOICE_MEDIA_WORKER_MAX_SESSIONS: '1',
    GAIA_SUBAGENT_VOICE_PROVIDER: 'openai',
    GAIA_CONFIG_ai_speech_live_sessionMs: String(voice.sessionMs),
    GAIA_CONFIG_ai_speech_live_idleMs: '15000',
    GAIA_CONFIG_voiceMedia_backendModels: JSON.stringify({
      intent: primary.model,
      intentReasoningEffort: 'high',
      run: primary.model,
      runReasoningEffort: 'high',
    }),
  });

  if (profile === 'voice-ws') {
    // Generic fixtures fill API-key placeholders. App WebSocket uses no room
    // server, so an unused camera key must not imply a partial LiveKit connection.
    Object.assign(environment, {
      REALTIME_MEDIA_API_URL: '',
      REALTIME_MEDIA_WEBSOCKET_URL: '',
      REALTIME_MEDIA_API_KEY: '',
      REALTIME_MEDIA_API_SECRET: ''
    });
  }
}

/** A fixture enables only explicitly selected credentials and vendor hosts. */
export function configureSubagentLiveProviders(
  selections: readonly SubagentLiveProviderSelection[],
  environment: Record<string, string>,
  template: string,
): string {
  if (!selections.length) return template;

  const providers = new Set<SubagentLiveProvider>();

  environment.OPENAI_LLM_PROVIDER_ENABLED = 'false';

  for (const selection of selections) {
    assert(['azure', 'openai', 'google', 'anthropic', 'groq'].includes(selection.provider), 'Unknown live provider');
    assert(selection.model.startsWith(`${selection.provider}/`), 'A live fixture requires an explicit provider model');
    assert(!providers.has(selection.provider), 'Duplicate live provider selection');
    providers.add(selection.provider);
    const prefix = `${selection.provider.toUpperCase()}_`;

    for (const [key, value] of Object.entries(selection.environment)) {
      assert(key.startsWith(prefix), `Provider environment key is not allowlisted: ${key}`);
      environment[key] = value;
    }

    environment[`${prefix}LLM_PROVIDER_ENABLED`] = 'true';

    if (selection.provider === 'azure') template = configureAzureDeployment(template, selection.model, selection.environment.AZURE_ACCEPTANCE_PROTOCOL, selection.environment.AZURE_ACCEPTANCE_DEFAULT_MAX_TOKENS);

    if (selection.environment.OPENAI_ACCEPTANCE_CHAT_MODEL) {
      assert.equal(selection.provider, 'openai');
      assert.equal(selection.model, 'openai/gpt-4.1-mini');
      assert.equal(selection.environment.OPENAI_ACCEPTANCE_CHAT_MODEL, 'gpt-4.1-mini');
    }
  }

  environment.DEFAULT_MODEL = selections[0].model;
  environment.GAIA_SUBAGENT_LIVE_PROVIDER = selections[0].provider;
  environment.GAIA_SUBAGENT_LIVE_PROVIDERS = [...providers].join(',');

  return template;
}

function configureAzureDeployment(template: string, model: string, protocol?: string, defaultMaxTokens?: string): string {
  const deployment = model.slice('azure/'.length);

  assert(/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(deployment), 'Invalid Azure acceptance deployment');
  let metadata = {};

  if (protocol === 'chat_completions') {
    assert.equal(deployment, 'gpt-4.1', 'Explicit Chat qualification requires the verified GPT-4.1 deployment');
    metadata = {
      api: protocol,
      supportedApis: [protocol],
      supportsTools: true,
      maxContextLength: 1_047_576,
      maxOutputTokens: 32_768
    };
  } else if (protocol === 'messages') {
    assert.equal(deployment, 'claude-sonnet-5', 'Messages qualification requires the verified Sonnet 5 deployment');
    metadata = { api: protocol };
  } else assert(protocol === undefined, 'Unknown Azure acceptance protocol');

  if (defaultMaxTokens !== undefined) {
    assert(['4096', '8192'].includes(defaultMaxTokens), 'Explicit bounded test-owned Azure output profile required');
    metadata = { ...metadata, defaultSettings: { maxTokens: Number(defaultMaxTokens) } };
  }

  assert(template.includes('        enabled: ${AZURE_LLM_PROVIDER_ENABLED:-false}'), 'Azure fixture template marker missing');

  return template.replace('        enabled: ${AZURE_LLM_PROVIDER_ENABLED:-false}',
    `        enabled: \${AZURE_LLM_PROVIDER_ENABLED:-false}\n        deployments:\n          ${JSON.stringify(deployment)}: ${JSON.stringify(metadata)}`);
}

/** Only the isolated acceptance process gains this explicit protocol profile. */
export function installSubagentFixtureOpenAIChatModel(environment: Record<string, string | undefined>, catalog: OpenAIModelInfo[]): void {
  const selected = environment.OPENAI_ACCEPTANCE_CHAT_MODEL;

  if (!selected) return;

  assert.equal(environment.GAIA_SUBAGENT_FIXTURE_PROCESS, 'true', 'Fixture model metadata must remain test-owned');
  assert.equal(environment.GAIA_SUBAGENT_LIVE_PROVIDER, 'openai');
  assert.equal(selected, 'gpt-4.1-mini');
  assert.equal(environment.DEFAULT_MODEL, 'openai/gpt-4.1-mini');
  assert(!catalog.some(model => model.id === 'openai/gpt-4.1-mini'), 'Fixture model must not overwrite a production definition');
  // Official model profile and protocol, verified October 21. No GPT-6 API substitution.
  // https://developers.openai.com/api/docs/models/gpt-4.1-mini
  catalog.push({
    id: 'openai/gpt-4.1-mini',
    providerModel: selected,
    provider: 'OpenAI',
    displayName: 'GPT-4.1 mini (test-owned Chat qualification)',
    type: 'llm',
    api: 'chat_completions',
    supportsTools: true,
    supportsInstructions: true,
    inputModalities: ['text'],
    outputModalities: ['text'],
    maxContextLength: 1_047_576,
    maxOutputTokens: 32_768,
    defaultSettings: { maxTokens: 4096 }
  });
}
