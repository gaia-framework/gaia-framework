import assert from 'node:assert/strict';
import { startSubagentBackendFixture } from '../../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { subagentRunLeaseEnvironment } from '../../../integration/subagents/support/backend/SubagentDistributedResources.ts';

describe('Disposable deployment fixture bounds', () => {
  it('keeps fast restart timing by default and omits overrides for production lease timing', () => {
    assert.deepEqual(subagentRunLeaseEnvironment(), {
      GAIA_CONFIG_queues_registry_runs_leaseDurationMs: '3000',
      GAIA_CONFIG_queues_registry_runs_recovery_intervalMs: '500',
    });
    assert.deepEqual(subagentRunLeaseEnvironment('production'), {});
  });
  it('rejects unbounded replicas and multiple standalone workers before resource creation', async () => {
    for (const workerReplicas of [0, 6, 1.5, Number.NaN])
      await assert.rejects(startSubagentBackendFixture({ profile: 'distributed', workerReplicas }), /Bounded distributed worker replicas/);

    await assert.rejects(startSubagentBackendFixture({ workerReplicas: 3 }), /Bounded distributed worker replicas/);
  });

  it('limits fast queue recovery to synthetic distributed fixtures with fast Run leases', async () => {
    const message = /Fast queue recovery requires a synthetic distributed fixture with fast Run leases/;

    await assert.rejects(startSubagentBackendFixture({ fastQueueRecovery: true }), message);
    await assert.rejects(startSubagentBackendFixture({
      profile: 'distributed', runLeaseTiming: 'production', fastQueueRecovery: true,
    }), message);
    await assert.rejects(startSubagentBackendFixture({
      profile: 'distributed', liveProvider: 'azure', fastQueueRecovery: true,
    }), message);
  });
});
