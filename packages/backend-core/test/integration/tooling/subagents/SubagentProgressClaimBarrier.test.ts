import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sinon from 'sinon';
import type { RunApprovalDao } from '../../../../src/core/infrastructure/persistence/dao/RunApprovalDao.js';
import type { RunApprovalCheckpoint } from '../../../../src/core/domain/models/runs/RunApproval.js';
import { installSubagentProgressClaimBarrier } from '../../subagents/support/barriers/SubagentProgressClaimBarrier.ts';

describe('Subagent progress claim crash boundary', () => {
  for (const existing of [false, true])
    it(`${existing ? 'forwards the owner after replacement at' : 'holds the durable execution checkpoint at'} the one-shot progress boundary`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'gaia-progress-claim-test-'));
      const originalDirectory = process.cwd();
      const authority = { runId: 'parent', ownerId: 'current-owner' };
      const checkpoint = {
        id: 'update',
        runId: 'parent',
        kind: 'execution',
        durableExecution: true,
        toolCalls: [{ providerCallId: 'update-call', toolName: 'subagent_update', executionStatus: 'executing' }],
      } as RunApprovalCheckpoint;
      const results = [{ providerCallId: 'update-call', executionStatus: 'succeeded' as const }];
      const recordResults = sinon.stub().callsFake(async (_id, _results, owner) => {
        assert.deepEqual(owner, authority, 'Durable results require the current execution owner');

        return checkpoint;
      });
      const dao = { getCheckpointById: async () => checkpoint, recordCheckpointToolCallResults: recordResults } as unknown as RunApprovalDao;

      try {
        process.chdir(directory);
        const path = join(directory, 'progress-update-claim.json');

        if (existing) await writeFile(path, 'original claim', { flag: 'wx' });

        installSubagentProgressClaimBarrier(dao, path);
        const result = dao.recordCheckpointToolCallResults('update', results, authority);

        if (existing) {
          assert.equal(await result, checkpoint);
          sinon.assert.calledOnceWithExactly(recordResults, 'update', results, authority);
        } else {
          let settled = false;

          void result.then(() => {
            settled = true;
          }, () => {
            settled = true;
          });

          for (let attempt = 0; attempt < 100; attempt++) {
            if (await readFile(path, 'utf8').catch(() => '') || settled) break;

            await delay(5);
          }

          const claim = JSON.parse(await readFile(path, 'utf8'));

          assert.equal(claim.runId, 'parent');
          assert.equal(claim.checkpointId, 'update');
          assert.equal(settled, false, 'The process must stop before persisting the tool outcome');
          sinon.assert.notCalled(recordResults);
        }
      } finally {
        process.chdir(originalDirectory);
        await rm(directory, { recursive: true, force: true });
      }
    });
});
