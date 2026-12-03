import assert from 'node:assert/strict';
import { configureSubagentLiveProviders, configureSubagentLiveVoice, installSubagentFixtureOpenAIChatModel, type SubagentLiveProvider } from '../../../integration/subagents/support/providers/SubagentLiveProviderConfiguration.ts';
import type { OpenAIModelInfo } from '../../../../src/core/infrastructure/ai/llm/providers/openai/OpenAIConfig.js';

describe('Subagent live fixture provider isolation', () => {
  it('keeps synthetic defaults unchanged without an explicit vendor selection', () => {
    const environment = { OPENAI_LLM_PROVIDER_ENABLED: 'true' };

    assert.equal(configureSubagentLiveProviders([], environment, 'template'), 'template');
    assert.deepEqual(environment, { OPENAI_LLM_PROVIDER_ENABLED: 'true' });
  });

  it('enables two explicit providers without inheriting direct OpenAI access', () => {
    const environment: Record<string, string> = {};

    configureSubagentLiveProviders([
      {
        provider: 'google',
        model: 'google/fixture',
        environment: { GOOGLE_AI_API_KEY: 'synthetic-google' }
      },
      {
        provider: 'anthropic',
        model: 'anthropic/fixture',
        environment: { ANTHROPIC_API_KEY: 'synthetic-anthropic' }
      },
    ], environment, 'template');
    assert.equal(environment.GOOGLE_LLM_PROVIDER_ENABLED, 'true');
    assert.equal(environment.ANTHROPIC_LLM_PROVIDER_ENABLED, 'true');
    assert.equal(environment.OPENAI_LLM_PROVIDER_ENABLED, 'false');
    assert.equal(environment.GAIA_SUBAGENT_LIVE_PROVIDERS, 'google,anthropic');
    assert.equal(environment.DEFAULT_MODEL, 'google/fixture');
  });

  it('rejects credentials for an unselected provider', () => {
    assert.throws(() => configureSubagentLiveProviders([
      { provider: 'google', model: 'google/fixture', environment: { OPENAI_API_KEY: 'synthetic' } },
    ], {}, 'template'), /not allowlisted/);
  });

  it('rejects mismatched models and duplicate vendor selections', () => {
    assert.throws(() => configureSubagentLiveProviders([
      { provider: 'google', model: 'anthropic/fixture', environment: {} },
    ], {}, 'template'), /explicit provider model/);
    assert.throws(() => configureSubagentLiveProviders([
      { provider: 'google', model: 'google/one', environment: {} },
      { provider: 'google', model: 'google/two', environment: {} },
    ], {}, 'template'), /Duplicate/);
  });

  it('rejects an inherited object property as a vendor name', () => {
    assert.throws(() => configureSubagentLiveProviders([
      { provider: 'constructor' as SubagentLiveProvider, model: 'constructor/fixture', environment: {} },
    ], {}, 'template'), /Unknown live provider/);
  });

  it('enables only the selected Groq credential and keeps direct OpenAI disabled', () => {
    const environment: Record<string, string> = {};

    configureSubagentLiveProviders([{ provider: 'groq', model: 'groq/openai/gpt-oss-120b', environment: { GROQ_API_KEY: 'synthetic' } }], environment, 'template');
    assert.equal(environment.GROQ_LLM_PROVIDER_ENABLED, 'true');
    assert.equal(environment.OPENAI_LLM_PROVIDER_ENABLED, 'false');
    assert.equal(environment.DEFAULT_MODEL, 'groq/openai/gpt-oss-120b');
  });

  it('captures an explicit bounded Azure fixture default without changing other deployment metadata', () => {
    const template = '        enabled: ${AZURE_LLM_PROVIDER_ENABLED:-false}';
    const configured = configureSubagentLiveProviders([{
      provider: 'azure',
      model: 'azure/gpt-6.1-sol',
      environment: { AZURE_ACCEPTANCE_DEFAULT_MAX_TOKENS: '4096' }
    }], {}, template);

    assert(configured.includes('"gpt-6.1-sol": {"defaultSettings":{"maxTokens":4096}}'));
    const mediaConfigured = configureSubagentLiveProviders([{
      provider: 'azure', model: 'azure/gpt-6.1-sol',
      environment: { AZURE_ACCEPTANCE_DEFAULT_MAX_TOKENS: '8192' }
    }], {}, template);
    assert(mediaConfigured.includes('"defaultSettings":{"maxTokens":8192}'));
    assert.throws(() => configureSubagentLiveProviders([{
      provider: 'azure',
      model: 'azure/gpt-6.1-sol',
      environment: { AZURE_ACCEPTANCE_DEFAULT_MAX_TOKENS: '5000' }
    }], {}, template), /bounded test-owned/);
  });

  it('selects the verified Azure Chat deployment with a known whole-context bound', () => {
    const template = '        enabled: ${AZURE_LLM_PROVIDER_ENABLED:-false}';
    const configured = configureSubagentLiveProviders([{
      provider: 'azure',
      model: 'azure/gpt-4.1',
      environment: { AZURE_ACCEPTANCE_PROTOCOL: 'chat_completions' }
    }], {}, template);
    const metadata = JSON.parse(configured.split('"gpt-4.1": ')[1]);

    assert.deepEqual(metadata, {
      api: 'chat_completions',
      supportedApis: ['chat_completions'],
      supportsTools: true,
      maxContextLength: 1_047_576,
      maxOutputTokens: 32_768
    });
    assert.throws(() => configureSubagentLiveProviders([{
      provider: 'azure',
      model: 'azure/gpt-6.1-sol',
      environment: { AZURE_ACCEPTANCE_PROTOCOL: 'chat_completions' }
    }], {}, template), /GPT-4.1/);
  });

  it('selects the actual Azure Messages template without changing its thinking policy', () => {
    const configured = configureSubagentLiveProviders([{
      provider: 'azure',
      model: 'azure/claude-sonnet-5',
      environment: { AZURE_ACCEPTANCE_PROTOCOL: 'messages' }
    }], {}, '        enabled: ${AZURE_LLM_PROVIDER_ENABLED:-false}');

    assert(configured.includes('"claude-sonnet-5": {"api":"messages"}'));
    assert.throws(() => configureSubagentLiveProviders([{
      provider: 'azure',
      model: 'azure/claude-sonnet-5',
      environment: { AZURE_ACCEPTANCE_PROTOCOL: 'unknown' }
    }], {}, 'template'), /Unknown Azure/);
  });

  it('installs the explicitly selected Mini Chat profile only in an isolated fixture catalog', () => {
    const catalog: OpenAIModelInfo[] = [];
    const environment = {
      GAIA_SUBAGENT_FIXTURE_PROCESS: 'true',
      GAIA_SUBAGENT_LIVE_PROVIDER: 'openai',
      DEFAULT_MODEL: 'openai/gpt-4.1-mini',
      OPENAI_ACCEPTANCE_CHAT_MODEL: 'gpt-4.1-mini'
    };

    installSubagentFixtureOpenAIChatModel(environment, catalog);
    assert.equal(catalog.length, 1);
    assert.equal(catalog[0].api, 'chat_completions');
    assert.equal(catalog[0].providerModel, 'gpt-4.1-mini');
    assert.equal(catalog[0].maxContextLength, 1_047_576);
    assert.throws(() => installSubagentFixtureOpenAIChatModel(environment, catalog), /overwrite/);
    assert.throws(() => installSubagentFixtureOpenAIChatModel({ ...environment, GAIA_SUBAGENT_FIXTURE_PROCESS: 'false' }, []), /test-owned/);
    assert.throws(() => installSubagentFixtureOpenAIChatModel({ ...environment, OPENAI_ACCEPTANCE_CHAT_MODEL: 'gpt-6.1-sol' }, []));
    installSubagentFixtureOpenAIChatModel({}, catalog);
    assert.equal(catalog.length, 1);
  });
});

describe('Explicit Live speech fixture configuration', () => {
  const primary = { provider: 'azure' as const, model: 'azure/gpt-6.1-sol' };
  const voice = { openaiApiKey: 'synthetic-speech-key', sessionMs: 120_000 };

  it('enables speech without enabling direct OpenAI LLMs or changing Azure workers', () => {
    const environment = { OPENAI_LLM_PROVIDER_ENABLED: 'false', AZURE_LLM_PROVIDER_ENABLED: 'true' } as Record<string, string>;

    configureSubagentLiveVoice(primary, voice, environment);

    assert.equal(environment.OPENAI_LLM_PROVIDER_ENABLED, 'false');
    assert.equal(environment.AZURE_LLM_PROVIDER_ENABLED, 'true');
    assert.equal(environment.GAIA_SUBAGENT_VOICE_PROVIDER, 'openai');
    assert.equal(environment.GPT_LIVE_ENABLED, 'true');
    assert.equal(environment.GPT_LIVE_CLIENT_TRANSPORT, 'websocket');
    assert.equal(environment.VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK, 'true');
    assert.equal(environment.GAIA_CONFIG_ai_speech_live_sessionMs, '120000');
    assert.deepEqual(JSON.parse(environment.GAIA_CONFIG_voiceMedia_backendModels), {
      intent: primary.model,
      intentReasoningEffort: 'high',
      run: primary.model,
      runReasoningEffort: 'high',
    });
  });

  it('selects the modern media worker explicitly without changing app WebSocket or backend models', () => {
    const configured: Record<string, string> = { OPENAI_LLM_PROVIDER_ENABLED: 'false', REALTIME_MEDIA_API_KEY: 'fixture-unused' };

    configureSubagentLiveVoice(primary, { ...voice, profile: 'voice-ws' }, configured);

    assert.equal(configured.VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK, 'false');
    assert.equal(configured.GPT_LIVE_CLIENT_TRANSPORT, 'websocket');
    assert.equal(configured.VOICE_MEDIA_WORKER_MODE, 'supervised');
    assert.equal(configured.VOICE_MEDIA_WORKER_MAX_SESSIONS, '1');
    assert.equal(configured.REALTIME_MEDIA_API_KEY, '');
    assert.equal(configured.REALTIME_MEDIA_API_SECRET, '');
    assert.equal(configured.REALTIME_MEDIA_API_URL, '');
    assert.equal(configured.REALTIME_MEDIA_WEBSOCKET_URL, '');
    assert.equal(configured.GAIA_CONFIG_ai_speech_live_sessionMs, '120000');
    assert.deepEqual(JSON.parse(configured.GAIA_CONFIG_voiceMedia_backendModels), {
      intent: primary.model,
      intentReasoningEffort: 'high',
      run: primary.model,
      runReasoningEffort: 'high',
    });
  });

  it('allows the selected direct text model with explicit OpenAI access on the modern WebSocket profile', () => {
    const selected = { provider: 'openai' as const, model: 'openai/gpt-6.2-sol' };
    const environment: Record<string, string> = { OPENAI_LLM_PROVIDER_ENABLED: 'true' };

    configureSubagentLiveVoice(selected, { ...voice, profile: 'voice-ws' }, environment);
    assert.equal(JSON.parse(environment.GAIA_CONFIG_voiceMedia_backendModels).run, selected.model);
    assert.throws(() => configureSubagentLiveVoice(selected, voice, environment), /supported voice qualification/);
  });

  it('rejects worker substitutions, inherited direct LLM access and missing speech credentials', () => {
    const environment = { OPENAI_LLM_PROVIDER_ENABLED: 'false' };

    assert.throws(() => configureSubagentLiveVoice({ provider: 'openai', model: 'openai/gpt-6.1-sol' }, voice, environment), /supported voice qualification/);
    assert.throws(() => configureSubagentLiveVoice(primary, voice, { OPENAI_LLM_PROVIDER_ENABLED: 'true' }), /preserve the explicit text provider/);
    assert.throws(() => configureSubagentLiveVoice(primary, { ...voice, openaiApiKey: '' }, environment), /credential/);
  });

  it('rejects unbounded, fractional and too-short voice lifetimes', () => {
    for (const sessionMs of [0, 9999, 120001, 60_000.5, Number.POSITIVE_INFINITY]) {
      assert.throws(() => configureSubagentLiveVoice(primary, { ...voice, sessionMs }, { OPENAI_LLM_PROVIDER_ENABLED: 'false' }), /two minutes/);
    }
  });
});
