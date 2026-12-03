import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sinon from 'sinon';
import type { RunApprovalDao } from '../../../../src/core/infrastructure/persistence/dao/RunApprovalDao.js';
import type { RunApprovalCheckpoint } from '../../../../src/core/domain/models/runs/RunApproval.js';
import { installSubagentJoinClaimBarrier } from '../../subagents/support/barriers/SubagentJoinClaimBarrier.ts';

describe('Subagent join claim crash boundary', () => {
  it('preserves the execution owner when a replacement process encounters the existing one-shot barrier', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-join-claim-test-'));
    const originalDirectory = process.cwd();
    const authority = { runId: 'parent', ownerId: 'replacement-owner' };
    const checkpoint: RunApprovalCheckpoint = {
      id: 'join',
      runId: 'parent',
      kind: 'subagent_join',
      provider: 'openai_responses',
      approvalRequestId: null,
      status: 'executing',
      baseSnapshotRunId: 'parent',
      baseMessageCount: 0,
      continuationDelta: [],
      toolCalls: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const markExecuting = sinon.stub<Parameters<RunApprovalDao['markCheckpointExecuting']>, ReturnType<RunApprovalDao['markCheckpointExecuting']>>()
      .callsFake(async (_checkpointId, owner) => {
        assert.deepEqual(owner, authority, 'The real durable DAO requires the current execution owner');

        return checkpoint;
      });
    const dao = { markCheckpointExecuting: markExecuting } as Pick<RunApprovalDao, 'markCheckpointExecuting'>;

    try {
      process.chdir(directory);
      const path = join(directory, 'join-claim.json');

      await writeFile(path, 'original committed claim', { flag: 'wx' });
      installSubagentJoinClaimBarrier(dao as RunApprovalDao, path);

      assert.equal(await dao.markCheckpointExecuting('join', authority), checkpoint);
      sinon.assert.calledOnceWithExactly(markExecuting, 'join', authority);
      assert.equal(await readFile(path, 'utf8'), 'original committed claim');
    } finally {
      process.chdir(originalDirectory);
      await rm(directory, { recursive: true, force: true });
    }
  });
});
