import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, Connection } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import knex from 'knex';
import { it } from 'mocha';
import sinon from 'sinon';
import { up as createDispatch } from '../persistence/db/knex/migrations/workflows/20261206000500_workflow_bindings_and_dispatch.js';
import { up as addReceipts } from '../persistence/db/knex/migrations/workflows/20261206001000_workflow_activation_receipts.js';
import { up as addNonce } from '../persistence/db/knex/migrations/workflows/20261206001400_temporal_admission_nonce.js';
import { up as addRetry } from '../persistence/db/knex/migrations/workflows/20261206001600_temporal_dispatch_retry.js';
import { up as addLifecycle } from '../persistence/db/knex/migrations/workflows/20261206002100_workflow_remote_lifecycle.js';
import type { TemporalProfile } from '../runtime/WorkflowProfiles.js';
import { TemporalHost } from './TemporalHost.js';
import { TemporalRunFence } from './TemporalRunFence.js';

it('dispatches other executions and durably defers a failing Temporal start', async () => {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  const profile: TemporalProfile = {
    id: 'temporal-self-hosted',
    address: 'localhost:7233',
    namespace: 'default',
    taskQueue: 'test',
    tls: false,
  };
  const [first, second] = [randomUUID(), randomUUID()];
  const starts: string[] = [];
  let rejectFirst = true;
  const workflow = {
    start: async (_type: string, { workflowId }: { workflowId: string }) => {
      starts.push(workflowId);
      if (rejectFirst && workflowId === 'gaia-' + first) throw new Error('Temporary start failure');
      return { firstExecutionRunId: randomUUID() };
    },
    getHandle: () => ({ signal: async () => {} }),
  };

  try {
    await db.schema.createTable('workflow_executions', (table) => {
      table.uuid('id').primary();
      for (const name of ['status', 'runtimeKind', 'runtimeDeploymentId', 'runtimeProfile', 'createdAt', 'updatedAt']) {
        table.string(name).notNullable();
      }
      table.boolean('runtimeHold').defaultTo(false);
      table.integer('sequence').defaultTo(1);
    });
    await createDispatch(db);
    await addReceipts(db);
    await addNonce(db);
    await addRetry(db);
    await addLifecycle(db);
    for (const [index, id] of [first, second].entries()) {
      const createdAt = new Date(index).toISOString();
      await db('workflow_executions').insert({
        id,
        status: 'pending',
        runtimeKind: 'temporal',
        runtimeDeploymentId: 'test',
        runtimeProfile: profile.id,
        createdAt,
        updatedAt: createdAt,
      });
    }

    const worker = sinon.createStubInstance(Worker);
    worker.run.resolves();
    const createHost = () =>
      new TemporalHost(
        profile,
        'test',
        db,
        { workflow } as unknown as Client,
        worker,
        sinon.createStubInstance(NativeConnection),
        sinon.createStubInstance(Connection),
        sinon.createStubInstance(TemporalRunFence),
      );
    await createHost().reconcile();
    assert.deepEqual(starts, ['gaia-' + first, 'gaia-' + second]);

    const receipt = () => db('workflow_temporal_starts').where({ executionId: first }).first();
    assert.ok(Date.parse((await receipt()).retryAfter) > Date.now());
    await createHost().reconcile();
    assert.equal(starts.length, 2);

    rejectFirst = false;
    await db('workflow_temporal_starts')
      .where({ executionId: first })
      .update({ retryAfter: new Date(0).toISOString() });
    await createHost().reconcile();
    assert.equal(starts.at(-1), 'gaia-' + first);
    assert.ok((await receipt()).runId);
    assert.equal((await receipt()).retryAfter, null);
  } finally {
    await db.destroy();
  }
});
