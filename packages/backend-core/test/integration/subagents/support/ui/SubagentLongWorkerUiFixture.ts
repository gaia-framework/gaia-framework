import assert from 'node:assert/strict';
import { startSubagentBackendFixture, type SubagentBackendFixtureOptions } from '../backend/SubagentBackendFixture.ts';

export const longWorkerFrontend = 'http://127.0.0.1:5392';
export const longWorkerModel = 'azure/gpt-6.1-sol';

export function longWorkerFixtureOptions(environment: Record<string, string | undefined>): SubagentBackendFixtureOptions {
  const { AZURE_FOUNDRY_PROJECT_ENDPOINT: endpoint, AZURE_FOUNDRY_PROJECT_API_KEY: key,
    GAIA_SUBAGENT_WORKSPACE_IMAGE: image } = environment;

  assert(endpoint && new URL(endpoint).protocol === 'https:', 'An explicit Azure project HTTPS endpoint is required');
  assert(key, 'An explicit Azure project API key is required');
  assert(image, 'An explicit local workspace executor image is required');

  return {
    frontendBaseUrl: longWorkerFrontend,
    liveProvider: 'azure',
    model: longWorkerModel,
    providerEnvironment: { AZURE_FOUNDRY_PROJECT_ENDPOINT: endpoint, AZURE_FOUNDRY_PROJECT_API_KEY: key },
    workspaceImage: image,
    modelRequestLimit: 32,
    startupTimeoutMs: 300_000,
    subagentPolicy: { maxTaskDurationMs: 720_000, maxAdmissions: 3, maxReservedInputTokens: 64_000_000 },
  };
}

/** Prepare an inspectable candidate; accepted work begins only through the separate acceptance suite. */
export async function startLongWorkerUiFixture() {
  const fixture = await startSubagentBackendFixture(longWorkerFixtureOptions(process.env));

  try {
    const conversation = await fixture.request('/conversations', {
      title: 'Azure long worker workspace acceptance',
      model: longWorkerModel,
      delegation: { enabled: true },
      settings: { reasoningEffort: 'high', maxTokens: 4096 },
      instructions: 'Use exactly one worker for the requested workspace analysis. Keep visible progress concise. Preserve the same worker for follow-up tasks. Do not run workspace actions in the parent.',
    });

    assert.equal(conversation.status, 200);
    const conversationId = String(conversation.value.id);
    const runs = await fixture.request(`/runs?conversationId=${conversationId}`);

    assert.equal(runs.status, 200);
    assert.deepEqual(runs.value.runs, []);

    return {
      fixture,
      clients: [{
        client: 'react-long-worker',
        conversationId,
        model: longWorkerModel,
        reasoningEffort: 'high',
        modelRequestLimit: 32,
        taskDeadlineMs: 720_000,
        evidence: 'local readiness only; no Run or provider inference started'
      }]
    };
  } catch (error) {
    await fixture.close();

    throw error;
  }
}
