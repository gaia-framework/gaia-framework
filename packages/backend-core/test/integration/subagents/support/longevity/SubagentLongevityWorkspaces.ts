import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Knex } from 'knex';
import type { WorkspaceRunAppService } from '../../../../../src/shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { WorkspaceRun } from '../../../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import { longevityTimestampMs } from './SubagentLongevityTimestamp.ts';

export function assertLongevityWorkspaceDeleted(workspace: Pick<WorkspaceRun, 'status' | 'runnerId'> | null): void {
  assert.equal(workspace?.status, 'deleted', 'Successful deletion must retain its canonical deleted tombstone');
  assert(!workspace.runnerId, 'Deleted workspace compute must be absent');
}

/** Observe only successful production renewal responses; never retain tokens. */
export function observeLongevityWorkspaceRenewals(service: WorkspaceRunAppService, directory: string): void {
  const renew = service.renewCredentials?.bind(service);

  if (!renew) return;

  service.renewCredentials = async (...args) => {
    const response = await renew(...args);

    await appendFile(join(directory, 'longevity-workspace-renewals.jsonl'), JSON.stringify({
      workspaceId: args[0],
      generation: response.generation,
      expiresAt: response.expiresAt,
      observedAt: new Date().toISOString(),
    }) + '\n');

    return response;
  };
}

export async function readLongevityWorkspaceInventory(db: Knex) {
  const owned = await db('workspace_runs').select('id', 'runnerId', 'storageId', 'stateStorageId');

  assert(owned.length <= 16, 'Only bounded disposable fixture workspaces may be cleaned');

  return owned.map(row => ({
    id: String(row.id),
    priorRunnerId: row.runnerId as string | null,
    storageId: row.storageId as string | null,
    stateStorageId: row.stateStorageId as string | null
  }));
}

/** Leave thirty seconds of the unchanged 180-second IPC budget for serialization and teardown. */
export async function cleanupLongevityWorkspaces(db: Knex, service: WorkspaceRunAppService, preserveArtifacts: boolean) {
  const owned = await readLongevityWorkspaceInventory(db);
  const deadlineAt = Date.now() + 150_000;
  const inventory = [];

  for (const row of owned) {
    assert(/^[a-f0-9-]{36}$/.test(row.id));
    await waitForLongevityWorkspaceLease(db, row.id, deadlineAt);
    await service.finishRun(row.id);
    const stopped = await waitForLongevityWorkspaceStopped(db, service, row.id, deadlineAt);

    if (!preserveArtifacts) {
      assert(service.deleteRetainedRun, 'Exact owned storage cleanup is required');
      await service.deleteRetainedRun(row.id, stopped!.userId);
      assertLongevityWorkspaceDeleted(await service.getRun(row.id));
    }

    inventory.push({
      ...row,
      computeStopped: true, artifactsPreserved: preserveArtifacts
    });
  }

  return inventory;
}

export async function waitForLongevityWorkspaceStopped(db: Knex,
  service: Pick<WorkspaceRunAppService, 'getRun' | 'reconcileDurableRuns'>, id: string, deadlineAt: number) {
  while (Date.now() < deadlineAt) {
    const run = await service.getRun(id);

    assert(run, 'Owned workspace must retain its canonical row');

    if (!run.runnerId) return run;

    await waitForLongevityWorkspaceLease(db, id, deadlineAt);
    const current = await service.getRun(id);

    if (current && !current.runnerId) return current;

    assert.equal(current?.status, 'retained', 'Owned cleanup may reconcile only stopped assignment intent');
    assert(service.reconcileDurableRuns, 'Production durable reconciliation is required to stop retained compute');
    await service.reconcileDurableRuns(AbortSignal.timeout(Math.max(1, deadlineAt - Date.now())));
    await delay(100);
  }

  throw new Error('Owned workspace compute did not settle within the cleanup budget');
}

async function waitForLongevityWorkspaceLease(db: Knex, id: string, deadlineAt: number) {
  while (Date.now() < deadlineAt) {
    const row = await db('workspace_runs').where({ id }).first('lifecycleLeaseOwner', 'lifecycleLeaseExpiresAt');

    assert(row, 'Owned workspace must exist before cleanup');

    if (!row.lifecycleLeaseOwner || longevityTimestampMs(row.lifecycleLeaseExpiresAt) <= Date.now()) return;

    await delay(100);
  }

  throw new Error('Owned workspace lifecycle did not settle within the cleanup budget');
}
