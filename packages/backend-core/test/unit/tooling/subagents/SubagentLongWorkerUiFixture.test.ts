import assert from 'node:assert/strict';
import { longWorkerFixtureOptions, longWorkerFrontend, longWorkerModel } from '../../../integration/subagents/support/ui/SubagentLongWorkerUiFixture.ts';

describe('Bounded Azure long-worker fixture selection', () => {
  const environment = {
    AZURE_FOUNDRY_PROJECT_ENDPOINT: 'https://project.example.test',
    AZURE_FOUNDRY_PROJECT_API_KEY: 'synthetic-key',
    GAIA_SUBAGENT_WORKSPACE_IMAGE: 'local-workspace:acceptance',
    OPENAI_API_KEY: 'must-not-inherit',
    ANTHROPIC_API_KEY: 'must-not-inherit'
  };

  it('selects only Azure credentials with bounded requests, task lifetime and child admissions', () => {
    const options = longWorkerFixtureOptions(environment);

    assert.equal(options.frontendBaseUrl, longWorkerFrontend);
    assert.equal(options.model, longWorkerModel);
    assert.equal(options.liveProvider, 'azure');
    assert.deepEqual(Object.keys(options.providerEnvironment!).sort(), ['AZURE_FOUNDRY_PROJECT_API_KEY', 'AZURE_FOUNDRY_PROJECT_ENDPOINT']);
    assert.equal(options.liveVoice, undefined);
    assert.equal(options.modelRequestLimit, 32);
    assert.deepEqual(options.subagentPolicy, { maxTaskDurationMs: 720_000, maxAdmissions: 3, maxReservedInputTokens: 64_000_000 });
  });

  it('rejects missing explicit credentials, executor images and insecure endpoints before startup', () => {
    for (const key of ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY', 'GAIA_SUBAGENT_WORKSPACE_IMAGE']) {
      assert.throws(() => longWorkerFixtureOptions({ ...environment, [key]: undefined }));
    }

    assert.throws(() => longWorkerFixtureOptions({ ...environment, AZURE_FOUNDRY_PROJECT_ENDPOINT: 'http://project.example.test' }));
  });
});
