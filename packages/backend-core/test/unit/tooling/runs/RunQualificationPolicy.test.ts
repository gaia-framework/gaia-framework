import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLiveBudgetMaximumEnvironment, runLiveBudgetMaximumFromEnvironment } from '../../../acceptance/runs/RunLiveRequestBudget.ts';
import { readRunQualificationState, runQualificationCall } from '../../../acceptance/runs/RunQualificationProvider.ts';
import { resolveRunQualificationHoldMs, runQualificationHoldEnvironment } from '../../../acceptance/runs/RunEndurancePolicy.ts';

describe('Run qualification policies', () => {
  it('keeps the normal three-minute hold and allows only bounded isolated scripted endurance overrides', () => {
    assert.equal(resolveRunQualificationHoldMs(), 180000);
    assert.equal(resolveRunQualificationHoldMs(2400000), 2400000);

    for (const invalid of [0, 179999, 2400001, 180000.5, NaN, Infinity])
      assert.throws(() => resolveRunQualificationHoldMs(invalid));

    assert.deepEqual(runQualificationHoldEnvironment({}), {});
    assert.deepEqual(runQualificationHoldEnvironment({ executionQualification: true, qualificationHoldMs: 2400000 }),
      { GAIA_UNIFIED_QUALIFICATION_HOLD_MS: '2400000' });
    assert.throws(() => runQualificationHoldEnvironment({ qualificationHoldMs: 2400000 }), /isolated scripted/);
    assert.throws(() => runQualificationHoldEnvironment({ executionQualification: true, liveProvider: 'azure', qualificationHoldMs: 2400000 }), /isolated scripted/);
    const endurance = { scenario: 'endurance', round: 0, total: 1, workerId: '', phase: 'work' as const };

    assert(JSON.stringify(runQualificationCall(readRunQualificationState(endurance), 'parent')).includes('child-hold'));
    assert.equal(runQualificationCall({ ...endurance, round: 1, workerId: 'worker' }, 'parent').toolName, 'subagent_wait');
  });

  it('derives stable round identities and more than 100 assignments without process-local workflow counters', () => {
    const initial = { scenario: 'assignments', round: 0, total: 106, workerId: '', phase: 'work' as const };

    assert.equal(runQualificationCall(initial, 'run').toolName, 'subagent_spawn');

    for (let round = 1; round < 106; round++) {
      const state = readRunQualificationState(JSON.parse(JSON.stringify({ ...initial, round, workerId: 'worker' })));
      const first = runQualificationCall(state, 'run');

      assert.equal(first.toolName, 'subagent_message');
      assert.deepEqual(runQualificationCall(state, 'run'), first);
      assert.equal(first.providerCallId, `run:unified:${round}`);
    }

    assert.equal(runQualificationCall({ ...initial, round: 106, workerId: 'worker' }, 'run').toolName, 'subagent_wait');
    assert.throws(() => readRunQualificationState({ ...initial, total: 1000 }));
  });

  function maximumFixture() {
    const budgetPath = join(tmpdir(), 'owned-explicit-qualification-budget.json');
    const options = {
      liveRequestBudgetMaximum: { maximumPhysicalRequests: 64 as const, budgetPath },
      profile: 'standalone',
      liveProvider: 'azure',
      model: 'azure/gpt-6.1-sol',
      workerReplicas: 1,
      providerEnvironment: { AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH: budgetPath },
      liveVoice: { profile: 'voice-ws', sessionMs: 120000 }
    };
    const environment = {
      ...runLiveBudgetMaximumEnvironment(options),
      HOST: '127.0.0.1',
      GAIA_SUBAGENT_FIXTURE_PROCESS: 'true',
      GAIA_DEPLOYMENT_MODE: 'standalone',
      GAIA_PROCESS_ROLE: 'combined',
      GAIA_SUBAGENT_LIVE_PROVIDER: 'azure',
      GAIA_SUBAGENT_LIVE_PROVIDERS: 'azure',
      DEFAULT_MODEL: 'azure/gpt-6.1-sol',
      GAIA_SUBAGENT_VOICE_PROVIDER: 'openai',
      OPENAI_LLM_PROVIDER_ENABLED: 'false',
      VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: 'false',
      VOICE_MEDIA_WORKER_MODE: 'supervised',
      GAIA_CONFIG_ai_speech_live_sessionMs: '120000',
      GPT_LIVE_ENABLED: 'true',
      GPT_LIVE_CLIENT_TRANSPORT: 'websocket',
      VOICE_MEDIA_WORKER_MAX_SESSIONS: '1',
      AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH: budgetPath
    };

    return { options, environment, budgetPath };
  }

  it('requires the explicit owned standalone modern Azure/OpenAI voice fixture and matching ledger at the option boundary', () => {
    assert.deepEqual(runLiveBudgetMaximumEnvironment({}), {});
    const f = maximumFixture();

    assert.equal(runLiveBudgetMaximumEnvironment(f.options).GAIA_UNIFIED_LIVE_MAXIMUM_PHYSICAL_REQUESTS, '64');

    for (const invalid of [
      { profile: 'distributed' }, { workerReplicas: 2 }, { liveProvider: 'openai' }, { model: 'azure/other' },
      { additionalLiveProviders: [{}] }, { liveVoice: undefined }, { liveVoice: { profile: 'legacy-ws', sessionMs: 120000 } },
      { liveVoice: { profile: 'voice-ws', sessionMs: 120001 } }, { providerEnvironment: {} },
      { providerEnvironment: { AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH: join(tmpdir(), 'different.json') } },
      { liveRequestBudgetMaximum: { maximumPhysicalRequests: 65, budgetPath: f.budgetPath } },
      { liveRequestBudgetMaximum: { maximumPhysicalRequests: 64, budgetPath: 'relative.json' } }
    ])
      assert.throws(() => runLiveBudgetMaximumEnvironment({ ...f.options, ...invalid } as never));
  });

  it('revalidates the matching opt-in and fixture identity at the worker boundary without inheriting a larger default', () => {
    assert.deepEqual(runLiveBudgetMaximumFromEnvironment({}), { maximumPhysicalRequests: 32 });
    const f = maximumFixture();

    assert.deepEqual(runLiveBudgetMaximumFromEnvironment(f.environment, f.budgetPath), { maximumPhysicalRequests: 64 });

    for (const [key, value] of [
      ['GAIA_UNIFIED_LIVE_MAXIMUM_PHYSICAL_REQUESTS', undefined], ['GAIA_UNIFIED_LIVE_MAXIMUM_PHYSICAL_REQUESTS', '65'],
      ['GAIA_UNIFIED_LIVE_MAXIMUM_PHYSICAL_REQUESTS', '064'], ['GAIA_UNIFIED_LIVE_MAXIMUM_WORKER_REPLICAS', '2'],
      ['GAIA_SUBAGENT_FIXTURE_PROCESS', 'false'], ['HOST', '0.0.0.0'], ['GAIA_DEPLOYMENT_MODE', 'distributed'],
      ['GAIA_PROCESS_ROLE', 'worker'], ['GAIA_SUBAGENT_LIVE_PROVIDERS', 'azure,openai'], ['DEFAULT_MODEL', 'azure/other'],
      ['GAIA_SUBAGENT_VOICE_PROVIDER', undefined], ['VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK', 'true'],
      ['VOICE_MEDIA_WORKER_MODE', 'inline'], ['GAIA_CONFIG_ai_speech_live_sessionMs', '120001'],
      ['GPT_LIVE_ENABLED', 'false'], ['GPT_LIVE_CLIENT_TRANSPORT', 'legacy'], ['VOICE_MEDIA_WORKER_MAX_SESSIONS', '2'],
      ['GAIA_UNIFIED_LIVE_MAXIMUM_BUDGET_PATH', join(tmpdir(), 'different.json')], ['AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH', undefined],
      ['OPENAI_UNIFIED_QUALIFICATION_BUDGET_PATH', f.budgetPath]
    ])
      assert.throws(() => runLiveBudgetMaximumFromEnvironment({ ...f.environment, [key!]: value }, f.budgetPath));

    assert.throws(() => runLiveBudgetMaximumFromEnvironment(f.environment));
    assert.throws(() => runLiveBudgetMaximumFromEnvironment(f.environment, join(tmpdir(), 'different.json')));
  });
});
