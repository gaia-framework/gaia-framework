import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import type { RunApprovalDao } from '../../../../../src/core/infrastructure/persistence/dao/RunApprovalDao.js';

/** Crash after the stable interim event exists, before its tool outcome is committed. */
export function installSubagentProgressClaimBarrier(dao: RunApprovalDao, path: string): void {
  assert.equal(dirname(resolve(path)), resolve(process.cwd()));
  assert.equal(basename(path), 'progress-update-claim.json');
  const recordResults = dao.recordCheckpointToolCallResults.bind(dao);

  dao.recordCheckpointToolCallResults = async (checkpointId, results, authority) => {
    const checkpoint = await dao.getCheckpointById(checkpointId);
    const interrupted = (checkpoint?.kind === 'subagent' || checkpoint?.kind === 'execution') && checkpoint.toolCalls.find(call =>
      call.toolName === 'subagent_update' && call.executionStatus === 'executing'
      && results.some(result => result.providerCallId === call.providerCallId && result.executionStatus === 'succeeded'));

    if (interrupted && checkpoint) {
      try {
        await writeFile(path, JSON.stringify({
          checkpointId,
          runId: checkpoint.runId,
          providerCallId: interrupted.providerCallId,
          workerId: process.env.GAIA_SUBAGENT_FIXTURE_WORKER_ID
        }),
          { flag: 'wx', mode: 0o600 });

        return new Promise<never>(() => { /* The owning test replaces this process at the durable boundary. */ });
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST') throw error;
      }
    }

    return recordResults(checkpointId, results, authority);
  };
}
