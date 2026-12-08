import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { ConfigReader, ConfigService } from '@gaia-framework/config';
import type { Knex } from 'knex';
import type { Client } from '@temporalio/client';
import { awaitFixtureCompletions } from './TemporalFixtureClosure.ts';
import { WorkflowService } from '../../../src/modules/workflows/application/WorkflowService.js';
import type { WorkflowEffects } from '../../../src/modules/workflows/application/WorkflowEffects.js';
import type { TemporalProjectionActivities } from '../../../src/modules/workflows/application/TemporalProjectionActivities.js';
import type { KnexWorkflowRepository } from '../../../src/modules/workflows/infrastructure/persistence/KnexWorkflowRepository.js';
import {
  readWorkflowProfiles,
  type TemporalProfile,
} from '../../../src/modules/workflows/infrastructure/runtime/WorkflowProfiles.js';
import {
  connectTemporalHost,
  type TemporalHost,
} from '../../../src/modules/workflows/infrastructure/temporal/TemporalHost.js';

export async function verifyBuildRouting(
  profile: TemporalProfile,
  db: Knex,
  repo: KnexWorkflowRepository,
  effects: WorkflowEffects,
  activities: TemporalProjectionActivities,
  owner: string,
  workflowId: string,
  client: Client,
) {
  function configuration(admissionBuild: string, workerBuild: string, draining = false) {
    return new ConfigService(
      new ConfigReader({
        workflows: {
          defaultProfile: profile.id,
          [profile.id]: {
            ...profile,
            enabled: true,
            taskQueue: profile.taskQueue + '-roll',
            admissionBuild,
            workerBuild,
            draining,
          },
        },
      }),
    );
  }
  const blueConfig = configuration('blue', 'blue'),
    greenConfig = configuration('green', 'green');
  const blueService = new WorkflowService(repo, effects, readWorkflowProfiles(blueConfig));
  const greenService = new WorkflowService(repo, effects, readWorkflowProfiles(greenConfig));
  const drainedService = new WorkflowService(repo, effects, readWorkflowProfiles(configuration('blue', 'blue', true)));
  const blue = readWorkflowProfiles(blueConfig, 'connection').temporal[0];
  const green = readWorkflowProfiles(greenConfig, 'connection').temporal[0];
  let greenHost: TemporalHost | undefined;
  const blueHost = await connectTemporalHost(blue, blue.deploymentId!, db, activities);
  async function status(host: TemporalHost, id: string, expected: string) {
    const deadline = Date.now() + 75000;
    while (Date.now() < deadline) {
      await host.reconcile();
      const run = await blueService.execution(owner, id);
      if (run.status === expected) return run;
      await delay(200);
    }
    throw new Error('Timed out in worker routing qualification');
  }
  try {
    const old = await blueService.start(owner, workflowId, {}, 'routing-old');
    await status(blueHost, old.id, 'waiting');
    await assert.rejects(drainedService.start(owner, workflowId, {}, 'rejected'), {
      code: 'workflow_profile_draining',
    });
    const replay = await drainedService.start(owner, workflowId, {}, 'routing-old');
    assert.equal(replay.id, old.id);
    const next = await greenService.start(owner, workflowId, {}, 'routing-new');
    assert.notEqual(old.runtimeDeploymentId, next.runtimeDeploymentId);
    await blueHost.reconcile();
    assert.equal(await db('workflow_temporal_starts').where({ executionId: next.id }).first(), undefined);
    greenHost = await connectTemporalHost(green, green.deploymentId!, db, activities);
    await status(greenHost, next.id, 'waiting');
    const [s1] = await blueService.steps(owner, old.id),
      [s2] = await greenService.steps(owner, next.id);
    await drainedService.signal(owner, old.id, { stepId: s1.id, decision: 'approve' }, 'release-old');
    await greenService.signal(owner, next.id, { stepId: s2.id, decision: 'reject' }, 'release-new');
    assert.equal((await status(blueHost, old.id, 'completed')).output, 'approved');
    assert.equal((await status(greenHost, next.id, 'completed')).output, 'rejected');
    await awaitFixtureCompletions(client, [{ executionId: old.id, runId: null }], [blue.taskQueue]);
    await awaitFixtureCompletions(client, [{ executionId: next.id, runId: null }], [green.taskQueue]);
    return { previous: old.id, candidate: next.id, oldQueue: blue.taskQueue, newQueue: green.taskQueue };
  } finally {
    await greenHost?.stop();
    await blueHost.stop();
  }
}
