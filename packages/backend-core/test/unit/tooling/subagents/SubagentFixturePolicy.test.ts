import assert from 'node:assert/strict';
import { configureSubagentFixturePolicy, type SubagentFixturePolicy } from '../../../integration/subagents/support/backend/SubagentFixturePolicy.ts';

describe('Disposable subagent policy overrides', () => {
  it('maps only explicit numeric bounds and model reservation rates', () => {
    const environment: Record<string, string> = {};

    configureSubagentFixturePolicy({
      maxConcurrent: 3,
      maxTotal: 10,
      maxReservedInputTokens: 8192,
      maxReservedCostMicroUnits: 30,
      maxTaskDurationMs: 2000,
      maxAdmissions: 2,
      modelReservations: { 'fixture/model': { inputTokenCeiling: 8192, inputMicroUnitsPerMillion: 20, outputMicroUnitsPerMillion: 40 } },
    }, environment);
    assert.equal(environment.GAIA_CONFIG_runs_subagents_maxReservedInputTokens, '8192');
    assert.equal(environment.GAIA_CONFIG_runs_subagents_maxAdmissions, '2');
    assert.equal(environment.GAIA_CONFIG_runs_subagents_maxConcurrent, '3');
    assert.equal(environment.GAIA_CONFIG_runs_subagents_maxTotal, '10');
    assert.deepEqual(JSON.parse(environment.GAIA_CONFIG_runs_subagents_modelReservations), {
      'fixture/model': { inputTokenCeiling: 8192, inputMicroUnitsPerMillion: 20, outputMicroUnitsPerMillion: 40 },
    });
  });

  it('rejects unrelated environment injection and invalid numeric limits', () => {
    assert.throws(() => configureSubagentFixturePolicy({ OPENAI_API_KEY: 'synthetic' } as unknown as SubagentFixturePolicy, {}), /Unknown/);
    assert.throws(() => configureSubagentFixturePolicy({ maxAdmissions: -1 }, {}));
    assert.throws(() => configureSubagentFixturePolicy({ modelReservations: { fixture: { inputTokenCeiling: Number.NaN } } }, {}));
  });
});
