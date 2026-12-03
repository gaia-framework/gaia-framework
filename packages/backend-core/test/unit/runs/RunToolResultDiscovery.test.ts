import assert from 'node:assert/strict';
import sinon from 'sinon';
import { RunApprovalRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { DefaultRunApprovalService } from '../../../src/core/infrastructure/services/runs/approval/DefaultRunApprovalService.js';
import { discoverRunToolResults } from '../../../src/core/infrastructure/services/runs/approval/RunToolResultDiscovery.js';
import { RunToolResultTool, runToolResultSchemas } from '../../../src/core/infrastructure/ai/tools/implementations/run-results/RunToolResultTool.js';

describe('Run tool result discovery boundaries', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  it('infers the current durable Run and carries the authenticated owner to listing', async () => {
    const service = sandbox.createStubInstance(DefaultRunApprovalService);
    const result = { results: [{
      runId: 'current', checkpointId: 'checkpoint', providerCallId: 'call', toolName: 'read', executionStatus: 'succeeded' as const,
    }] };
    service.listOwnedToolResults.resolves(result);
    const tool = new RunToolResultTool(service.getOwnedToolResultForDelivery, service.listOwnedToolResults);
    const context = { runId: 'current', userId: 'owner', execution: { durable: true, maxToolCallRounds: null } };

    assert.deepEqual(await tool.list({ limit: 3 }, 'owner', context), result);
    sinon.assert.calledOnceWithExactly(service.listOwnedToolResults, 'current', 'owner', { cursor: undefined, limit: 3 });
    assert.deepEqual(await tool.list({}, 'other', context), { error: 'tool_result_unavailable' });
    assert.deepEqual(await tool.list({}, 'owner', { ...context, execution: { ...context.execution, durable: false } }),
      { error: 'tool_result_unavailable' });
    assert.deepEqual(await tool.list({}, 'owner'), { error: 'tool_result_unavailable' });
    sinon.assert.calledOnce(service.listOwnedToolResults);
    assert.ok(!('runId' in runToolResultSchemas.run_tool_result_list.parameters.properties));
    assert.equal(tool.getFunctions().filter(item => item.schema.name === 'run_tool_result_list').length, 1);
  });

  it('rejects invalid limits and malformed or foreign cursors before reading checkpoints', async () => {
    const repository = sandbox.createStubInstance(RunApprovalRepositoryImpl);
    const foreign = Buffer.from(JSON.stringify({
      version: 1, runId: 'other', checkpointId: 'private', throughCheckpointId: 'private', callOffset: 0,
    })).toString('base64url');

    for (const options of [{ limit: 0 }, { limit: 51 }, { limit: 1.5 }, { cursor: 'malformed!' }, { cursor: foreign },
      { cursor: 'x'.repeat(2049) }, { cursor: Buffer.from('null').toString('base64url') }]) {
      assert.equal(await discoverRunToolResults(repository, 'current', 'owner', options), null);
    }

    sinon.assert.notCalled(repository.listOwnedToolResultCheckpoints);
  });

  it('projects only result references and terminal metadata even if storage supplies extra fields', async () => {
    const repository = sandbox.createStubInstance(RunApprovalRepositoryImpl);
    const call = {
      providerCallId: 'exact-call', toolName: 'read', executionStatus: 'succeeded' as const,
      output: 'private result', toolArguments: { token: 'private arguments' }, continuationDelta: 'private continuation',
    };
    repository.listOwnedToolResultCheckpoints.resolves({
      throughCheckpointId: 'last', checkpoints: [{ checkpointId: 'first', callOffset: 0, callCount: 2,
        calls: [call, { providerCallId: 'pending', toolName: 'write', executionStatus: 'executing' }] }],
    });

    assert.deepEqual(await discoverRunToolResults(repository, 'current', 'owner', {}), { results: [{
      runId: 'current', checkpointId: 'first', providerCallId: 'exact-call', toolName: 'read', executionStatus: 'succeeded',
    }] });
  });
});
