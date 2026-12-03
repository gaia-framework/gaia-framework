import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceToolOperationServiceImpl } from './VoiceToolOperationServiceImpl.js';
import { RunExecutionSnapshotRepositoryImpl } from '../../../../infrastructure/persistence/repositories/runs/RunExecutionSnapshotRepositoryImpl.js';
import { KnexVoiceToolOperationRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceToolOperationRepository.js';

describe('Voice tool operation claims', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture(voice = true) {
    const snapshots = sandbox.createStubInstance(RunExecutionSnapshotRepositoryImpl);
    const operations = sandbox.createStubInstance(KnexVoiceToolOperationRepository);
    snapshots.getByRunId.resolves({
      runId: 'run',
      createdAt: new Date(),
      updatedAt: new Date(),
      input: {
        runId: 'run',
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        model: 'test/model',
        instructions: 'Test',
        trimmedMessageHistory: [],
        ...(voice ? {
          voice: {
            sessionId: 'session',
            taskId: 'task',
            contextRevision: 2,
            taskRevision: 2,
            reconcilesRunIds: ['prior']
          }
        } : {}),
      }
    });
    operations.claim.resolves(true);
    operations.list.resolves([]);

    return { snapshots, operations, service: new VoiceToolOperationServiceImpl(snapshots, operations) };
  }

  const input = {
    runId: 'run',
    userId: 'owner',
    functionName: 'lookup',
    providerCallId: 'call'
  };

  it('leaves ordinary text tools outside the voice ledger', async () => {
    const { service, operations } = fixture(false);

    assert.equal(await service.begin(input), undefined);
    sinon.assert.notCalled(operations.claim);
  });

  it('requires an owned snapshot and stable provider call identity', async () => {
    const { service, operations } = fixture();

    await assert.rejects(service.begin({ ...input, userId: 'foreign' }), /Review the saved task/);
    await assert.rejects(service.begin({ ...input, providerCallId: undefined }), /Review the saved task/);
    sinon.assert.notCalled(operations.claim);
  });

  it('does not execute a duplicate operation or proceed after an uncertain claim write', async () => {
    const { service, operations } = fixture();
    operations.claim.resolves(false);

    await assert.rejects(service.begin(input), /did not repeat/);

    operations.claim.rejects(new Error('claim acknowledgment lost'));

    await assert.rejects(service.begin(input), /acknowledgment lost/);
  });

  for (const state of ['started', 'uncertain', 'completed', 'not_executed'] as const)
    it(`reconciles ${state} prior task operations before another tool`, async () => {
      const { service, operations } = fixture();
      operations.list.resolves([
        {
          ...input,
          id: 'prior-op',
          sessionId: 'session',
          taskId: 'task',
          taskRevision: 1,
          state
        }
      ]);

      if (state === 'completed' || state === 'not_executed')
        assert.equal(typeof await service.begin(input), 'string');
      else {
        await assert.rejects(service.begin(input), /Review the saved task/);
        sinon.assert.notCalled(operations.claim);
      }
    });
});
