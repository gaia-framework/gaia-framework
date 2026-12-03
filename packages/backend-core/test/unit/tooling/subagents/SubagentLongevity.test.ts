import assert from 'node:assert/strict';
import { assertLongevityElapsed, assertUnlimitedDurableExecution, durableLongevityPolicy, durableLongevityProfile, validateLongevityFixtureConfiguration, exactArtifactText } from '../../../acceptance/deployment/SubagentLongevityPolicy.ts';
import { assertLongevityPreparedState, longevityCall, readLongevityState } from '../../../integration/subagents/support/longevity/SubagentLongevityProvider.ts';
import { BackendConfigSchema } from '../../../../src/config/schema.ts';
import { startSubagentBackendFixture } from '../../../integration/subagents/support/backend/SubagentBackendFixture.ts';

describe('Controlled durable subagent longevity evidence', () => {
  it('selects only supported topologies before allocating any fixture resources', () => {
    assert.equal(durableLongevityProfile().workerReplicas, 3);
    assert.equal(durableLongevityProfile('standalone', 'owned-image').workerReplicas, 1);

    for (const [profile, image] of [['other', undefined], ['standalone', undefined], ['distributed', 'owned-image']])
      assert.throws(() => durableLongevityProfile(profile, image));

    const distributed = {
      profile: 'distributed',
      workerReplicas: 3,
      modelRequestLimit: 1000,
      durableLongevity: { pacingMs: 2500 }
    };
    const standalone = { ...distributed, profile: 'standalone', workerReplicas: 1, workspaceImage: 'owned-image' };

    for (const valid of [distributed, standalone])
      assert.doesNotThrow(() => validateLongevityFixtureConfiguration(valid));

    for (const invalid of [{ ...distributed, profile: undefined }, { ...distributed, modelRequestLimit: 4096 }, { ...distributed, modelRequestLimit: 0 },
    { ...distributed, workerReplicas: 1 }, { ...standalone, workerReplicas: 3 }, { ...standalone, workspaceImage: undefined },
    { ...distributed, workspaceImage: 'owned-image' }, { ...distributed, liveProvider: 'openai' },
    { ...distributed, durableLongevity: { pacingMs: 0 } }])
      assert.throws(() => validateLongevityFixtureConfiguration(invalid));
  });
  it('keeps the shared request bound compatible with the actual production schema', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' }
    };
    const selected = durableLongevityProfile('standalone', 'owned-image');
    const config = BackendConfigSchema.parse({
      ...base,
      runs: {
        subagents: {
          maxModelRequests: selected.maxModelRequests,
          maxReservedOutputTokens: selected.maxReservedOutputTokens
        }
      }
    });

    assert.equal(config.runs?.subagents?.maxModelRequests, 1000);
    assert.equal(selected.reservedOutputTokensPerRequest, 8192);
    assert.equal(config.runs?.subagents?.maxReservedOutputTokens, selected.maxModelRequests * selected.reservedOutputTokensPerRequest);
    assert.equal(config.runs?.subagents?.maxReservedOutputTokens, 8_192_000);
    assert.equal(BackendConfigSchema.parse({ ...base, runs: { subagents: { maxModelRequests: 1001 } } }).runs?.subagents?.maxModelRequests, 1001,
      'The production schema accepts explicit limits beyond the old ceiling; this frozen fixture remains bounded at 1000');
    const dockerDistributed = BackendConfigSchema.safeParse({
      ...base,
      runtime: { deploymentMode: 'distributed', processRole: 'api' },
      'workspace-executor': { enabled: true, provider: 'docker', jwtSecret: 'owned-test-secret' }
    });

    assert.equal(dockerDistributed.success, false);

    if (!dockerDistributed.success) assert(dockerDistributed.error.issues.some(issue =>
      issue.code === 'custom' && issue.path.join('.') === 'workspace-executor.provider' && issue.message.includes('Docker')));
  });
  it('runs topology and budget preflight before fixture startup', async () => {
    const common = { modelRequestLimit: 1000, durableLongevity: { pacingMs: 2500 } };

    await assert.rejects(startSubagentBackendFixture({
      ...common, profile: 'distributed', workerReplicas: 3,
      workspaceImage: 'forbidden-image'
    }), /distributed longevity forbids Docker workspaces/);
    await assert.rejects(startSubagentBackendFixture({ ...common, profile: 'standalone' }), /Standalone longevity requires a Docker image/);
    await assert.rejects(startSubagentBackendFixture({
      ...common, profile: 'distributed', workerReplicas: 3,
      modelRequestLimit: 4096
    }), /production schema limit/);
  });
  it('keeps smoke and the real readiness-relative hour distinct', () => {
    const full = durableLongevityPolicy();
    const smoke = durableLongevityPolicy(true);

    assert.equal(full.durationMs, 3_600_000);
    assert.equal(smoke.durationMs, 20_000);
    assert.throws(() => assertLongevityElapsed(10_000, 3_609_999, full.durationMs, false));
    assert.doesNotThrow(() => assertLongevityElapsed(10_000, 3_610_000, full.durationMs, false));
    assert.throws(() => assertLongevityElapsed(0, smoke.durationMs, smoke.durationMs, false));
    assert.doesNotThrow(() => assertLongevityElapsed(0, smoke.durationMs, smoke.durationMs, true));
  });
  it('refuses to certify capped, legacy or deadline-bearing persisted Runs as unlimited durable execution', () => {
    const valid = { durable: true, maxToolCallRounds: null, maxDurationMs: null };

    assert.doesNotThrow(() => assertUnlimitedDurableExecution(valid));
    assert.throws(() => assertUnlimitedDurableExecution(undefined));
    assert.throws(() => assertUnlimitedDurableExecution({ ...valid, durable: false }));
    assert.throws(() => assertUnlimitedDurableExecution({ ...valid, maxToolCallRounds: 100 }));
    assert.throws(() => assertUnlimitedDurableExecution({ ...valid, maxDurationMs: 3_600_000 }));
    assert.throws(() => assertUnlimitedDurableExecution({ ...valid, deadlineAt: '2026-10-23T00:00:00Z' }));
  });
  it('requires actual returned workspace bytes instead of accepting a successful model statement', () => {
    assert.equal(exactArtifactText({ content: 'retained-bytes' }), 'retained-bytes');
    assert.equal(exactArtifactText('retained-bytes'), 'retained-bytes');
    assert.throws(() => exactArtifactText({ success: true, message: 'I wrote the file' }));
    assert.throws(() => exactArtifactText({ content: ['retained-bytes'] }));
  });
  it('preserves original operation identity and retained worker through continuation serialization', () => {
    const state = readLongevityState({ turn: 73, phase: 'wait', workerId: 'retained-worker', workspaceId: 'workspace', final: false });
    const recovered = readLongevityState(JSON.parse(JSON.stringify(state)));

    assert.deepEqual(assertLongevityPreparedState(state, recovered), state);

    for (const changed of [{ ...state, turn: 72 }, { ...state, phase: 'spawn' }, { ...state, workerId: 'other' }, { ...state, workspaceId: 'other' }])
      assert.throws(() => assertLongevityPreparedState(state, changed));

    assert.deepEqual(longevityCall(recovered, 'original-parent', false), {
      providerCallId: 'original-parent:longevity:73',
      toolName: 'subagent_wait',
      arguments: { subagentIds: ['retained-worker'] },
    });
    assert.throws(() => readLongevityState({ ...state, turn: -1 }));
    assert.throws(() => readLongevityState({ ...state, workspaceId: null }));
  });
});
