import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import type { RunApprovalDao } from '../../../../../src/core/infrastructure/persistence/dao/RunApprovalDao.js';

export interface SubagentJoinClaim {
  checkpointId: string;
  runId: string;
  kind: 'subagent_join';
  status: 'executing';
  workerId?: string;
  pid?: number;
}

/** Stop after the real commit, before the provider receives or consumes its continuation. */
export function installSubagentJoinClaimBarrier(dao: RunApprovalDao, path: string): void {
  assert.equal(dirname(resolve(path)), resolve(process.cwd()));
  assert.equal(basename(path), 'join-claim.json');
  const markExecuting = dao.markCheckpointExecuting.bind(dao);

  dao.markCheckpointExecuting = async (checkpointId, authority) => {
    const checkpoint = await markExecuting(checkpointId, authority);

    if (checkpoint?.kind !== 'subagent_join') return checkpoint;

    assert.equal(checkpoint.status, 'executing');
    const claim: SubagentJoinClaim = {
      checkpointId,
      runId: checkpoint.runId,
      kind: 'subagent_join',
      status: 'executing',
      workerId: process.env.GAIA_SUBAGENT_FIXTURE_WORKER_ID,
      pid: process.pid
    };

    try {
      // The persisted marker makes the fault one-shot across the actual process replacement.
      await writeFile(path, JSON.stringify(claim), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') return checkpoint;

      throw error;
    }

    return new Promise<never>(() => { /* The test kills this owning process at the committed boundary. */ });
  };
}
