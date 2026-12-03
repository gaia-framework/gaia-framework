import assert from 'node:assert/strict';
import { startSubagentBackendFixture } from '../backend/SubagentBackendFixture.ts';
import type { SubagentLiveVoiceProfile } from '../providers/SubagentLiveProviderConfiguration.ts';

export const liveUiFrontend = 'http://127.0.0.1:5392';
export const liveUiWorkerModel = 'azure/gpt-6.1-sol';
export const liveUiSpeechModel = 'openai:gpt-live-1.1';

/** Prepare local state only. A client must explicitly start the paid voice connection later. */
export async function startLiveVoiceUiFixture(profile: SubagentLiveVoiceProfile = 'legacy-ws') {
  const required = ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY', 'OPENAI_API_KEY'];

  for (const key of required)
    assert(process.env[key], `Missing ${key}`);

  const fixture = await startSubagentBackendFixture({
    frontendBaseUrl: liveUiFrontend,
    liveProvider: 'azure',
    model: liveUiWorkerModel,
    providerEnvironment: Object.fromEntries(required.slice(0, 2).map(key => [key, process.env[key]!])),
    liveVoice: { openaiApiKey: process.env.OPENAI_API_KEY!, sessionMs: 120_000, profile },
    modelRequestLimit: 32,
    startupTimeoutMs: 300_000,
  });

  try {
    const catalog = await fixture.request('/voice/models');

    assert.equal(catalog.status, 200, 'Local voice catalog must be readable');
    const models = catalog.value.models as Array<Record<string, unknown>>;
    const model = models.find(candidate => candidate.id === liveUiSpeechModel);

    assert(model, 'The explicitly selected speech model must be present');
    assert.equal((model.availability as Record<string, unknown>).configured, true);
    assert.equal((model.capabilities as Record<string, unknown>).delegatedWork, true);
    assert.equal(model.websocketRoute, '/live');

    if (profile === 'voice-ws') {
      assert.equal((model.capabilities as Record<string, unknown>).alignedAssistantRecording, true);
      assert.equal((model.appTransports as Record<string, unknown>).preferred, 'websocket');
    }

    const clients: Array<Awaited<ReturnType<typeof prepareLiveClient>> & { voiceMediaProfile: SubagentLiveVoiceProfile }> = [];

    for (const client of ['react-live', 'android-live', 'windows-live']) {
      clients.push({ ...await prepareLiveClient(fixture, client), voiceMediaProfile: profile });
    }

    return { fixture, clients };
  } catch (error) {
    await fixture.close();

    throw error;
  }
}

async function prepareLiveClient(fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>, client: string) {
  const conversation = await fixture.request('/conversations', {
    title: `Live speech and Azure delegated work acceptance: ${client}`,
    model: liveUiWorkerModel,
    delegation: { enabled: true },
    settings: { reasoningEffort: 'high', maxTokens: 4096 },
    instructions: 'For an explicitly accepted delegated task, use two workers with brief visible progress and concise results. Keep assignments small. Do not execute a task until the user accepts it.',
  });

  assert.equal(conversation.status, 200, 'Live acceptance Conversation must be saved');
  const conversationId = String(conversation.value.id);
  const runs = await fixture.request(`/runs?conversationId=${conversationId}`);
  const sessions = await fixture.request(`/voice/sessions?conversationId=${conversationId}`);

  assert.equal(runs.status, 200);
  assert.equal(sessions.status, 200);
  assert.deepEqual(runs.value.runs, []);
  assert.deepEqual(sessions.value.sessions, []);

  return {
    client,
    conversationId,
    model: liveUiWorkerModel,
    reasoningEffort: 'high',
    speechModel: liveUiSpeechModel,
    sessionMs: 120_000,
    modelRequestLimit: 32,
    evidence: 'local readiness only; no voice session, provider connection, audio or Run started'
  };
}
