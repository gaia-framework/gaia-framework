import assert from 'node:assert/strict';
import type { Knex } from 'knex';
import type { Client } from '@temporalio/client';
import type { TemporalProfile } from '../../../src/modules/workflows/infrastructure/runtime/WorkflowProfiles.js';
import { connectionOptions } from '../../../src/modules/workflows/infrastructure/temporal/TemporalConnection.js';

type FixtureStart = { executionId: string; runId: string | null };

async function ownedHandle(client: Client, start: FixtureStart, queues: readonly string[]) {
  const id = 'gaia-' + start.executionId;
  const handle = client.workflow.getHandle(id, start.runId ?? undefined);
  const info = await handle.describe();
  assert.ok(queues.includes(info.taskQueue), 'Temporal run belongs to a different fixture queue');
  assert.equal(info.type, 'gaiaWorkflowV1');
  return { handle: client.workflow.getHandle(id, info.runId), status: info.status.name };
}

export async function awaitFixtureCompletions(client: Client, starts: FixtureStart[], queues: readonly string[]) {
  await Promise.all(
    starts.map(async (start) => {
      const { handle } = await ownedHandle(client, start, queues);
      await client.connection.withDeadline(Date.now() + 60_000, () => handle.result());
      assert.equal((await handle.describe()).status.name, 'COMPLETED');
    }),
  );
}

export async function terminateOpenFixtureRuns(client: Client, db: Knex, queues: readonly string[]) {
  const starts: FixtureStart[] = await db('workflow_temporal_starts').select('executionId', 'runId');
  for (const start of starts) {
    try {
      const { handle, status } = await ownedHandle(client, start, queues);
      if (status === 'RUNNING') await handle.terminate('GAIA isolated test ended before its worker could finish');
    } catch (error) {
      if (!(error instanceof Error && error.name === 'WorkflowNotFoundError')) throw error;
    }
  }
}

export async function finishReviewFixture(db: Knex, profile: TemporalProfile, succeeded: boolean) {
  const { Client, Connection } = await import('@temporalio/client');
  const connection = await Connection.connect(await connectionOptions(profile));
  const client = new Client({ connection, namespace: profile.namespace });
  try {
    if (succeeded) {
      const starts = await db('workflow_temporal_starts').select('executionId', 'runId');
      assert.equal(starts.length, 3);
      await awaitFixtureCompletions(client, starts, [profile.taskQueue]);
    }
  } finally {
    try {
      await terminateOpenFixtureRuns(client, db, [profile.taskQueue]);
    } finally {
      await connection.close();
    }
  }
}
