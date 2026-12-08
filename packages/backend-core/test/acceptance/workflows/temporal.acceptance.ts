import { verifyBuildRouting } from './TemporalUpgradeRouting.fixture.ts';
import { terminateOpenFixtureRuns } from './TemporalFixtureClosure.ts';
import { up as addJournal } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206000400_workflow_effect_journal.js';
import { up as occurrences } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206002200_workflow_recovery_occurrences.js';
import { up as resources } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206002000_workflow_version_resources.js';
import { WorkflowStepExecutor } from '../../../src/modules/workflows/application/WorkflowStepExecutor.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import knex from 'knex';
import { Connection, Client } from '@temporalio/client';
import { Worker } from '@temporalio/worker';
import { WorkflowService } from '../../../src/modules/workflows/application/WorkflowService.js';
import { TemporalProjectionActivities } from '../../../src/modules/workflows/application/TemporalProjectionActivities.js';
import { KnexWorkflowRepository } from '../../../src/modules/workflows/infrastructure/persistence/KnexWorkflowRepository.js';
import { up as createWorkflows } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206000300_create_workflows.js';
import { up as addRuntimeHold } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206001300_workflow_runtime_hold.js';
import { up as addAdmissionNonce } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206001400_temporal_admission_nonce.js';
import { up as addDispatchRetry } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206001600_temporal_dispatch_retry.js';
import { up as addLifecycle } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206002100_workflow_remote_lifecycle.js';
import { up as addRetention } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206001100_workflow_history_retention.js';
import { up as addTerminalReceipt } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261207000200_workflow_terminal_receipt.js';
import { up as addActivationReceipts } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206001000_workflow_activation_receipts.js';
import { up as addChildren } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206000900_workflow_children.js';
import { up as createDispatch } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206000500_workflow_bindings_and_dispatch.js';
import {
  connectTemporalHost,
  type TemporalHost,
} from '../../../src/modules/workflows/infrastructure/temporal/TemporalHost.js';
import { connectionOptions } from '../../../src/modules/workflows/infrastructure/temporal/TemporalConnection.js';

const cloud = process.argv.includes('--cloud');
const profile = {
  id: cloud ? 'temporal-cloud' : 'temporal-self-hosted',
  address:
    (cloud ? process.env.WORKFLOWS_TEMPORAL_CLOUD_ADDRESS : process.env.WORKFLOWS_TEMPORAL_ADDRESS) || 'localhost:7233',
  namespace:
    (cloud ? process.env.WORKFLOWS_TEMPORAL_CLOUD_NAMESPACE : process.env.WORKFLOWS_TEMPORAL_NAMESPACE) || 'default',
  apiKey: cloud ? process.env.WORKFLOWS_TEMPORAL_CLOUD_API_KEY : undefined,
  tls: cloud,
  taskQueue: 'gaia-qualification-' + randomUUID(),
};
if (cloud && !profile.apiKey) throw new Error('Set the Temporal Cloud acceptance credentials');
const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
let host: TemporalHost | undefined;
let observer: Connection | undefined;
let client: Client | undefined;
const owner = 'qualification-owner';
try {
  await db.schema.createTable('users', (t) => t.string('id').primary());
  await db('users').insert({ id: owner });
  await createWorkflows(db);
  await addJournal(db);
  await occurrences(db);
  await resources(db);
  await createDispatch(db);
  await addChildren(db);
  await addActivationReceipts(db);
  await addRetention(db);
  await addTerminalReceipt(db);
  await addRuntimeHold(db);
  await addAdmissionNonce(db);
  await addDispatchRetry(db);
  await addLifecycle(db);
  observer = await Connection.connect(await connectionOptions(profile));
  client = new Client({ connection: observer, namespace: profile.namespace });
  const repository = new KnexWorkflowRepository(db);
  let effectCalls = 0;
  const unused = async () => {
    effectCalls++;
    throw new Error('Unexpected external operation');
  };
  const effects = { execute: unused, reconcile: unused };
  const service = new WorkflowService(repository, effects, {
    defaultProfile: profile.id,
    profiles: { [profile.id]: 'temporal' },
    deploymentIds: { [profile.id]: 'qualification' },
  });
  const activities = new TemporalProjectionActivities(repository, new WorkflowStepExecutor(repository, effects));
  const definition = await service.create(owner, {
    name: 'Review a synthetic release',
    draft: {
      schemaVersion: 1,
      entry: 'decision',
      nodes: [
        { id: 'decision', kind: 'decision', prompt: 'Release?' },
        { id: 'approved', kind: 'output', value: { literal: 'approved' } },
        { id: 'rejected', kind: 'output', value: { literal: 'rejected' } },
      ],
      edges: [
        { id: 'yes', from: 'decision', outcome: 'approve', to: 'approved' },
        { id: 'no', from: 'decision', outcome: 'reject', to: 'rejected' },
      ],
    },
  });
  await service.publish(owner, definition.id, definition.revision, 'publish');
  const execution = await service.start(owner, definition.id, { input: {} }, 'start');
  const launch = (bundle?: string) => connectTemporalHost(profile, 'qualification', db, activities, undefined, bundle);
  const legacyBundle = fileURLToPath(new URL('./gaiaWorkflowReleaseV1.fixture.ts', import.meta.url));
  host = await launch(legacyBundle);
  async function waitFor(status: string, id = execution.id) {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      await host!.reconcile();
      const current = await service.execution(owner, id);
      if (current.status === status) return current;
      await delay(300);
    }
    throw new Error('Timed out waiting for ' + status);
  }
  await waitFor('waiting');
  const old = await service.start(owner, definition.id, {}, 'old-bundle-completion');
  await waitFor('waiting', old.id);
  const [oldStep] = await service.steps(owner, old.id);
  await service.signal(owner, old.id, { stepId: oldStep.id, decision: 'reject' }, 'closed-on-old');
  await waitFor('completed', old.id);
  const previous = client.workflow.getHandle('gaia-' + old.id);
  await previous.result();
  const previousHistory = await previous.fetchHistory();
  await host.stop();
  host = undefined;
  const replacementKey = process.env.GAIA_WORKFLOW_TEST_REPLACEMENT_CLOUD_KEY;
  if (cloud && replacementKey) profile.apiKey = replacementKey;
  const [step] = await service.steps(owner, execution.id);
  await service.signal(owner, execution.id, { stepId: step.id, decision: 'approve' }, 'decision-1');
  host = await launch();
  assert.equal((await waitFor('completed')).output, 'approved');

  const handle = client.workflow.getHandle('gaia-' + execution.id);
  await handle.result();
  const history = await handle.fetchHistory();
  const workflowsPath = fileURLToPath(
    new URL('../../../src/modules/workflows/infrastructure/temporal/gaiaWorkflow.ts', import.meta.url),
  );
  await Worker.runReplayHistory({ workflowsPath }, previousHistory);
  await Worker.runReplayHistory({ workflowsPath }, history);
  const final = (await repository.steps(owner, execution.id)).find((s) => s.nodeId === 'approved')!;
  // A local projection was restored to the persisted, pure output step. Reconstruct only when its digest matches.
  await db('workflow_executions')
    .where({ id: execution.id })
    .update({ status: 'running', currentNodeId: final.nodeId, output: null });
  await db('workflow_temporal_starts')
    .where({ executionId: execution.id })
    .update({ inspectAt: new Date(0).toISOString() });
  assert.equal((await waitFor('completed')).output, 'approved');
  assert.ok(
    (await repository.events(owner, execution.id, 0, 100)).some((e) => e.type === 'execution.projection_repaired'),
  );
  const echo = await service.create(owner, {
    name: 'Return workflow input',
    draft: {
      schemaVersion: 1,
      entry: 'end',
      nodes: [{ id: 'end', kind: 'output', value: { from: 'input' } }],
      edges: [],
    },
  });
  await service.publish(owner, echo.id, echo.revision, 'echo-publish');
  const map = await service.create(owner, {
    name: 'Map each item',
    draft: {
      schemaVersion: 1,
      entry: 'map',
      nodes: [
        { id: 'map', kind: 'forEach', items: { from: 'input' }, workflowId: echo.id, version: 1, maxConcurrency: 2 },
        { id: 'return', kind: 'output', value: { from: 'step', nodeId: 'map' } },
      ],
      edges: [{ id: 'done', from: 'map', outcome: 'success', to: 'return' }],
    },
  });
  await service.publish(owner, map.id, map.revision, 'map-publish');
  const fan = await service.create(owner, {
    name: 'Compare two branches',
    draft: {
      schemaVersion: 1,
      entry: 'fork',
      nodes: [
        {
          id: 'fork',
          kind: 'parallel',
          join: 'all',
          maxConcurrency: 2,
          branches: [
            { id: 'some', workflowId: map.id, version: 1, input: { literal: [7, 3] } },
            { id: 'one', workflowId: echo.id, version: 1, input: { literal: 8 } },
          ],
        },
        { id: 'return', kind: 'output', value: { from: 'step', nodeId: 'fork' } },
      ],
      edges: [{ id: 'done', from: 'fork', outcome: 'success', to: 'return' }],
    },
  });
  await service.publish(owner, fan.id, fan.revision, 'parallel-publish');
  const root = await service.create(owner, {
    name: 'Nested conformance',
    draft: {
      schemaVersion: 1,
      entry: 'nested',
      nodes: [
        { id: 'nested', kind: 'subworkflow', workflowId: fan.id, version: 1, input: { literal: {} } },
        { id: 'return', kind: 'output', value: { from: 'step', nodeId: 'nested' } },
      ],
      edges: [{ id: 'done', from: 'nested', outcome: 'success', to: 'return' }],
    },
  });
  await service.publish(owner, root.id, root.revision, 'root-publish');
  const tree = await service.start(owner, root.id, {}, 'tree-start');
  assert.deepEqual((await waitFor('completed', tree.id)).output, [[7, 3], 8]);
  const treeHandle = client.workflow.getHandle('gaia-' + tree.id);
  await treeHandle.result();
  await Worker.runReplayHistory({ workflowsPath }, await treeHandle.fetchHistory());
  const tamper = await service.create(owner, {
    name: 'Remote termination qualification',
    draft: {
      schemaVersion: 1,
      entry: 'wait',
      nodes: [
        { id: 'wait', kind: 'timer', delayMs: 3600000 },
        { id: 'write', kind: 'tool', function: { kind: 'registered', name: 'test_effect' }, arguments: {} },
        { id: 'done', kind: 'output' },
      ],
      edges: [
        { id: 'start', from: 'wait', outcome: 'success', to: 'write' },
        { id: 'end', from: 'write', outcome: 'success', to: 'done' },
      ],
    },
  });
  await service.publish(owner, tamper.id, tamper.revision, 'publish-tamper');
  const stopped = await service.start(owner, tamper.id, {}, 'tamper-test');
  await waitFor('waiting', stopped.id);
  // Model a dispatcher losing its initial acknowledgement after the service persisted the start.
  const receipt = await db('workflow_temporal_starts').where({ executionId: stopped.id }).first();
  await db('workflow_temporal_starts').where({ executionId: stopped.id }).update({ runId: null });
  await host.reconcile();
  const recovered = await db('workflow_temporal_starts').where({ executionId: stopped.id }).first();
  assert.equal(recovered.runId, receipt.runId);
  const stoppedHandle = client.workflow.getHandle('gaia-' + stopped.id);
  await stoppedHandle.terminate('GAIA isolated workflow qualification');
  // Make the periodic health sweep immediately due while keeping its real describe/inspection path.
  await db('workflow_temporal_starts')
    .where({ executionId: stopped.id })
    .update({ inspectAt: new Date(0).toISOString() });
  const held = await waitFor('needs_attention', stopped.id);
  assert.ok(held.runtimeHold);
  assert.equal(held.reason, 'temporal_service_terminated');
  assert.equal(
    (await service.events(owner, stopped.id)).filter((e) => e.type === 'execution.runtime_attention').length,
    1,
  );
  assert.equal(await repository.claim('temporal', stopped.id, 'wait'), null);
  assert.equal(effectCalls, 0);
  const buildRouting = await verifyBuildRouting(
    profile,
    db,
    repository,
    effects,
    activities,
    owner,
    definition.id,
    client,
  );
  const deleting = await service.start(owner, tamper.id, {}, 'delete-owner');
  await waitFor('waiting', deleting.id);
  const doomed = client.workflow.getHandle('gaia-' + deleting.id);
  await db('users').where({ id: owner }).del();
  await host.reconcile();
  const deletedRemoteStatus = (await doomed.describe()).status.name;
  if (deletedRemoteStatus === 'FAILED') {
    const closed = (await doomed.fetchHistory()).events?.at(-1)?.workflowExecutionFailedEventAttributes;
    assert.match(JSON.stringify(closed?.failure), /WorkflowOwnershipDeleted/);
  } else {
    assert.equal(deletedRemoteStatus, 'TERMINATED');
  }
  const details = await handle.describe();
  console.log(
    JSON.stringify({
      profile: profile.id,
      namespace: profile.namespace,
      workflowId: handle.workflowId,
      runId: details.runId,
      status: details.status.name,
      replayed: true,
      legacyBundleReplay: true,
      mixedBundleContinuation: true,
      buildRouting,
      terminalProjectionRepair: true,
      ownerTeardown: true,
      deletedRemoteStatus,
      credentialRotationTested: Boolean(cloud && replacementKey),
      nestedWorkflowTree: tree.id,
      terminatedWorkflow: stopped.id,
      held: true,
    }),
  );
} finally {
  try {
    if (client) {
      const queue = profile.taskQueue;
      await terminateOpenFixtureRuns(client, db, [queue, queue + '-roll--blue', queue + '-roll--green']);
    }
  } finally {
    await host?.stop();
    await observer?.close();
    await db.destroy();
  }
}
