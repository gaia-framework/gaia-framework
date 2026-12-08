import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ToolRegistry } from '../registry/ToolRegistry.js';
import { NewsTool } from '../implementations/search/NewsTool.js';
import { RunApprovalRepositoryImpl } from '../../../persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { DefaultRunApprovalService } from '../../../services/runs/approval/DefaultRunApprovalService.js';
import { FunctionToolExecutor } from './FunctionToolExecutor.js';
import { ConfigService } from '@gaia-framework/config';
import { RunRepositoryImpl } from '../../../persistence/repositories/runs/RunRepositoryImpl.js';
import type { RunApprovalCheckpoint, RunApprovalRequest } from '../../../../domain/models/runs/RunApproval.js';

describe('Mandatory tool admission', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('blocks both fixed workflow tools and restored child Run tools before the handler', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('workflows.suspendExternalWrites').returns(true);
    const registry = sandbox.createStubInstance(ToolRegistry);
    const runs = sandbox.createStubInstance(RunRepositoryImpl);
    const tool = sandbox.createStubInstance(NewsTool);
    registry.findToolForFunction.returns(tool);
    runs.getById.resolves({ id: 'r', userId: 'u', origin: 'workflow', conversationId: 'c', triggerMessageId: 'm',
      engineType: 'native', status: 'running', createdAt: new Date(), updatedAt: new Date() });
    runs.getById.withArgs('subagent').resolves({ id: 'subagent', userId: 'u', rootRunId: 'r', conversationId: 'c', triggerMessageId: 'm',
      engineType: 'native', status: 'running', createdAt: new Date(), updatedAt: new Date() });
    const executor = new FunctionToolExecutor(registry, undefined, undefined, undefined, config, runs);
    for (const identity of [{ workflowOperationId: 'op' }, { runId: 'r' }, { runId: 'subagent' }]) {
      await assert.rejects(executor.execute({ toolName: 'news', toolArguments: {}, context: { userId: 'u', ...identity } }),
        { code: 'workflow_external_writes_suspended' });
    }
    sinon.assert.notCalled(tool.handle);
  });

  function fixture() {
    const registry = sandbox.createStubInstance(ToolRegistry);
    const tool = sandbox.createStubInstance(NewsTool);
    const repository = sandbox.createStubInstance(RunApprovalRepositoryImpl);
    const approvals = sandbox.createStubInstance(DefaultRunApprovalService);
    registry.findToolForFunction.returns(tool);
    registry.getApprovalPolicyForFunction.returns({ mode: 'always', mandatory: true });
    approvals.hashToolArguments.returns('hash');
    tool.handle.resolves({ sent: true });
    const checkpoint: RunApprovalCheckpoint = {
      id: 'checkpoint', runId: 'run', approvalRequestId: 'approval', provider: 'openai_responses',
      status: 'executing', baseSnapshotRunId: 'run', baseMessageCount: 1, continuationDelta: [],
      createdAt: new Date(), updatedAt: new Date(),
      toolCalls: [{
        providerCallId: 'call', toolName: 'gmail_send', toolArguments: { digest: 'digest' },
        toolArgumentsHash: 'hash', approvalRequired: true, approvalStatus: 'approved', executionStatus: 'executing'
      }],
    };
    const request: RunApprovalRequest = {
      id: 'approval',
      runId: 'run',
      userId: 'user',
      checkpointId: 'checkpoint',
      approvalBatchHash: 'batch',
      status: 'approved',
      decidedByUserId: 'user',
      summary: 'Send email',
      createdAt: new Date(),
      gatedToolCalls: [{ providerCallId: 'call', toolName: 'gmail_send', toolArgumentsHash: 'hash', summary: 'Send email' }],
    };
    repository.getActiveCheckpointForRun.resolves(checkpoint);
    repository.getRequestById.resolves(request);
    const executor = new FunctionToolExecutor(registry, repository, approvals);
    const controller = new AbortController();
    const execute = () => executor.execute({
      toolName: 'gmail_send',
      toolArguments: { digest: 'digest' },
      providerToolCallId: 'call',
      context: { runId: 'run', userId: 'user', selectedFunctionNames: ['gmail_send'], abortSignal: controller.signal }
    });

    return { execute, tool, checkpoint, request, approvals, controller };
  }

  it('admits the exact owned, approved and atomically claimed invocation', async () => {
    const { execute, tool } = fixture();

    assert.deepEqual(await execute(), { sent: true });

    sinon.assert.calledOnce(tool.handle);
  });

  it('rechecks approval at dispatch after asynchronous preparation', async () => {
    const test = fixture();
    test.tool.handle.callsFake(async (_name, _args, _user, _conversation, context) => {
      test.request.status = 'rejected';

      await context?.authorizeDispatch?.();

      throw new Error('Dispatch should be rejected');
    });

    await assert.rejects(test.execute, { code: 'tool_approval_required' });
  });

  it('rejects cancellation that arrives after initial admission', async () => {
    const test = fixture();
    test.tool.handle.callsFake(async (_name, _args, _user, _conversation, context) => {
      test.controller.abort();

      await context?.authorizeDispatch?.();

      throw new Error('Dispatch should be rejected');
    });

    await assert.rejects(test.execute, { name: 'AbortError' });
  });

  for (const scenario of ['owner', 'decision', 'claim', 'payload', 'call'] as const) {
    it(`rejects mismatched ${scenario} authority before dispatch`, async () => {
      const test = fixture();

      if (scenario === 'owner') test.request.userId = 'other';

      if (scenario === 'decision') test.request.status = 'rejected';

      if (scenario === 'claim') test.checkpoint.toolCalls[0].executionStatus = 'pending';

      if (scenario === 'payload') test.approvals.hashToolArguments.returns('changed');

      if (scenario === 'call') test.request.gatedToolCalls[0].providerCallId = 'different-call';

      await assert.rejects(test.execute, { code: 'tool_approval_required' });

      sinon.assert.notCalled(test.tool.handle);
    });
  }
});
