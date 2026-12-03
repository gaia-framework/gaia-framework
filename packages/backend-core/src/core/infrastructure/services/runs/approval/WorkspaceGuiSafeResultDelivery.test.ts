import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { RunApprovalCheckpoint, RunApprovalJsonValue, RunToolCallCheckpoint } from '../../../../domain/models/runs/RunApproval.js';
import { RunApprovalRepositoryImpl } from '../../../persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { RunRepositoryImpl } from '../../../persistence/repositories/runs/RunRepositoryImpl.js';
import { ToolRegistry } from '../../../ai/tools/registry/ToolRegistry.js';
import { DefaultContentMediaService } from '../../../../application/services/media/DefaultContentMediaService.js';
import { DefaultRunApprovalService } from './DefaultRunApprovalService.js';
import { ApprovalCheckpointToolExecutionCoordinator } from './ApprovalCheckpointToolExecutionCoordinator.js';
import { RunToolResultTool } from '../../../ai/tools/implementations/run-results/RunToolResultTool.js';
import { DefaultToolExecutor } from '../../../ai/tools/executors/DefaultToolExecutor.js';
import { FunctionToolExecutor } from '../../../ai/tools/executors/FunctionToolExecutor.js';
import { WinstonLoggerService } from '../../logging/WinstonLoggerService.js';

describe('GUI result delivery projections preserve private originals', () => {
  const secret = 'synthetic-private-gui-credential';
  const id = 'e3f13e08-1d67-4a2e-9865-32b9985facaa';
  const reference = { runId: 'run', checkpointId: 'checkpoint', providerCallId: 'call' };
  const context = { userId: 'owner', runId: 'run', execution: { durable: true, maxToolCallRounds: null } };
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<RunApprovalRepositoryImpl>;
  let runs: sinon.SinonStubbedInstance<RunRepositoryImpl>;
  let media: sinon.SinonStubbedInstance<DefaultContentMediaService>;
  let service: DefaultRunApprovalService;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = sandbox.createStubInstance(RunApprovalRepositoryImpl);
    runs = sandbox.createStubInstance(RunRepositoryImpl);
    runs.getById.resolves({ id: 'run', userId: 'owner' } as never);
    media = sandbox.createStubInstance(DefaultContentMediaService);
    media.resolveStructuredMedia.callsFake(async value => value);
    service = new DefaultRunApprovalService(sandbox.createStubInstance(ConfigService), repository,
      sandbox.createStubInstance(ToolRegistry), media, undefined, undefined, undefined, undefined, runs);
  });
  afterEach(() => sandbox.restore());

  const unsafe: Array<{ name: string; toolName: string; output?: RunApprovalJsonValue; error?: RunApprovalJsonValue }> = [
    { name: 'legacy startup sentence', toolName: 'workspace_gui_run_start', output: `Workspace GUI run started: {"vncPassword":"${secret}"}` },
    { name: 'structured password', toolName: 'workspace_gui_get_vnc_password', output: { vncPassword: secret } },
    { name: 'sensitive error alone', toolName: 'workspace_gui_get_vnc_password', error: { diagnostic: secret } },
    { name: 'extra key', toolName: 'workspace_gui_run_start', output: { version: 1, runId: id, status: 'running', credential: secret } },
    { name: 'invalid identifier', toolName: 'workspace_gui_run_start', output: { version: 1, runId: secret, status: 'running' } },
    { name: 'wrong UUID version', toolName: 'workspace_gui_run_start', output: { version: 1, runId: 'e3f13e08-1d67-1a2e-9865-32b9985facaa', status: 'running' } },
    { name: 'secret in status', toolName: 'workspace_gui_run_start', output: { version: 1, runId: id, status: secret } },
    { name: 'unknown version', toolName: 'workspace_gui_run_start', output: { version: 2, runId: id, status: 'running' } },
    { name: 'string version', toolName: 'workspace_gui_run_start', output: { version: '1', runId: id, status: 'running' } },
    { name: 'missing status', toolName: 'workspace_gui_run_start', output: { version: 1, runId: id } },
    { name: 'array result', toolName: 'workspace_gui_run_start', output: [{ version: 1, runId: id, status: 'running' }] },
    { name: 'nested shape', toolName: 'workspace_gui_run_start', output: { version: 1, runId: { credential: secret }, status: 'running' } },
    { name: 'safe output with sensitive error', toolName: 'workspace_gui_run_start', output: { version: 1, runId: id, status: 'running' }, error: secret },
    { name: 'password function pretending to be startup', toolName: 'workspace_gui_get_vnc_password', output: { version: 1, runId: id, status: 'running' } },
  ];
  for (const item of unsafe) {
    it(`withholds ${item.name} from safe delivery and model pages while retaining the private result`, async () => {
      const stored = install(item.toolName, item.output, item.error);
      const before = digest(stored);
      const privateResult = await service.getOwnedToolResult('run', 'owner', 'checkpoint', 'call', 'canonical');
      assert.equal(privateResult?.output, stored.toolCalls[0].output);
      assert.equal(privateResult?.error, stored.toolCalls[0].error);
      const delivery = await service.getOwnedToolResultForDelivery('run', 'owner', 'checkpoint', 'call');
      assert.equal(delivery?.kind, 'withheld');
      assert.equal(delivery?.result.providerCallId, 'call');
      assert.equal(delivery?.result.executionStatus, stored.toolCalls[0].executionStatus);
      assert.equal(delivery?.result.error, undefined);
      assert.equal(JSON.stringify(delivery).includes(secret), false);
      assert.deepEqual(delivery?.result.output, withheld());
      const tool = new RunToolResultTool(service.getOwnedToolResultForDelivery.bind(service));
      for (const offset of [0, 1, 123]) {
        assert.deepEqual(await tool.read({ ...reference, offset, limit: 7 }, 'owner', context),
          { error: 'sensitive_tool_result_withheld' });
      }
      assert.equal(digest(stored), before);
      sinon.assert.notCalled(media.resolveStructuredMedia);
      sinon.assert.notCalled(repository.recordCheckpointToolCallResults);
    });
  }

  it('pages strict safe v1 output without changing original key order or Unicode offsets', async () => {
    const output = { status: 'running', runId: id, version: 1 };
    const stored = install('workspace_gui_run_start', output);
    const before = digest(stored);
    assert.equal((await service.getOwnedToolResultForDelivery('run', 'owner', 'checkpoint', 'call', 'canonical'))?.result.output, output);
    assert.equal(await reconstruct(), JSON.stringify(output));
    assert.equal(digest(stored), before);
    sinon.assert.notCalled(media.resolveStructuredMedia);
  });

  it('passes the authenticated containing Run owner when resolving a legacy stored screenshot', async () => {
    const output = [{ type: 'input_image', mediaId: 'legacy-stored-image' }];
    const stored = install('workspace_gui_screenshot', output);
    const before = digest(stored);
    const image = [{ type: 'input_image', image_url: 'data:image/png;base64,aW1hZ2U=' }];
    media.resolveStructuredMedia.callsFake(async (value, purpose, userId) => {
      assert.deepEqual(value, output);
      assert.equal(purpose, 'delivery');
      assert.equal(userId, 'owner');
      return image;
    });
    assert.deepEqual((await service.getOwnedToolResultForDelivery('run', 'owner', 'checkpoint', 'call'))?.result.output, image);
    assert.equal(digest(stored), before);
    assert.equal(await service.getOwnedToolResultForDelivery('run', 'foreign', 'checkpoint', 'call'), null);
    sinon.assert.calledOnce(media.resolveStructuredMedia);
  });

  it('does not rewrite unrelated tools or ordinary user text that resembles a legacy GUI output', async () => {
    const output = { text: `Workspace GUI run started: {"vncPassword":"${secret}"}`, unicode: '🙂é\nretained' };
    const stored = install('ordinary_lookup', output);
    const before = digest(stored);
    assert.equal(await reconstruct(), JSON.stringify(output));
    assert.equal(digest(stored), before);
    sinon.assert.notCalled(media.resolveStructuredMedia);
  });

  it('denies a foreign owner, foreign checkpoint Run and nonterminal result before projection', async () => {
    const stored = install('workspace_gui_get_vnc_password', { vncPassword: secret });
    runs.getById.resolves({ userId: 'another-owner' } as never);
    assert.equal(await service.getOwnedToolResultForDelivery('run', 'owner', 'checkpoint', 'call'), null);
    sinon.assert.notCalled(repository.getCheckpointById);
    runs.getById.resolves({ userId: 'owner' } as never);
    repository.getCheckpointById.resolves({ ...stored, runId: 'another-run' });
    assert.equal(await service.getOwnedToolResultForDelivery('run', 'owner', 'checkpoint', 'call'), null);
    repository.getCheckpointById.resolves({ ...stored, toolCalls: [{ ...stored.toolCalls[0], executionStatus: 'executing' }] });
    assert.equal(await service.getOwnedToolResultForDelivery('run', 'owner', 'checkpoint', 'call'), null);
    sinon.assert.notCalled(media.resolveStructuredMedia);
  });

  it('projects cached executor output without invoking or claiming the original action again', async () => {
    const stored = install('workspace_gui_get_vnc_password', { vncPassword: secret }, { diagnostic: secret });
    const before = digest(stored);
    const continuations = sandbox.createStubInstance(DefaultRunApprovalService);
    continuations.getActiveCheckpointForRun.resolves(stored);
    continuations.hashToolArguments.returns(stored.toolCalls[0].toolArgumentsHash);
    continuations.resolveToolResult.callsFake(async value => value);
    const execute = sandbox.createStubInstance(FunctionToolExecutor);
    const executor = new DefaultToolExecutor(execute, sandbox.createStubInstance(WinstonLoggerService), undefined, undefined, continuations);
    const params = {
      toolName: 'workspace_gui_get_vnc_password', toolArguments: {}, providerToolCallId: 'call',
      context: { ...context, executionSession: { authority: { runId: 'run', ownerId: 'worker' } } as never }
    };
    assert.deepEqual(await executor.execute(params), withheld());
    assert.deepEqual(await executor.execute(params), withheld());
    assert.equal(digest(stored), before);
    sinon.assert.notCalled(execute.execute);
    sinon.assert.notCalled(continuations.claimCheckpointToolCallsForExecution);
    sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
    for (const call of continuations.resolveToolResult.getCalls()) assert.deepEqual(call.args[0], withheld());
  });

  it('persists a fresh original before projection and then recovers it without executing again', async () => {
    const output = deepFreeze({ vncPassword: secret });
    const completed = install('workspace_gui_get_vnc_password', output);
    const pending = deepFreeze({ ...completed, toolCalls: [{ ...completed.toolCalls[0], executionStatus: 'pending' as const }] });
    const before = digest(pending);
    const continuations = sandbox.createStubInstance(DefaultRunApprovalService);
    continuations.getActiveCheckpointForRun.resolves(pending);
    continuations.hashToolArguments.returns(pending.toolCalls[0].toolArgumentsHash);
    continuations.claimCheckpointToolCallsForExecution.resolves(pending.toolCalls);
    continuations.recordCheckpointToolCallResults.resolves(completed);
    continuations.resolveToolResult.callsFake(async value => value);
    const execute = sandbox.createStubInstance(FunctionToolExecutor);
    execute.execute.resolves(output);
    const executor = new DefaultToolExecutor(execute, sandbox.createStubInstance(WinstonLoggerService), undefined, undefined, continuations);
    const params = {
      toolName: 'workspace_gui_get_vnc_password', toolArguments: {}, providerToolCallId: 'call',
      context: { ...context, executionSession: { authority: { runId: 'run', ownerId: 'worker' } } as never }
    };
    assert.deepEqual(await executor.execute(params), withheld());
    assert.deepEqual(continuations.recordCheckpointToolCallResults.firstCall.args[1][0].output, output);
    continuations.getActiveCheckpointForRun.resolves(completed);
    assert.deepEqual(await executor.execute(params), withheld());
    assert.equal(digest(pending), before);
    sinon.assert.calledOnce(execute.execute);
    sinon.assert.calledOnce(continuations.claimCheckpointToolCallsForExecution);
    sinon.assert.calledOnce(continuations.recordCheckpointToolCallResults);
  });

  for (const durable of [false, true]) {
    it(`projects stored provider output and error without replay (${durable ? 'durable' : 'ordinary'} coordinator)`, async () => {
      const stored = install('workspace_gui_run_start', { version: 1, runId: id, status: 'running' }, { diagnostic: secret });
      const before = digest(stored);
      const execute = sandbox.createStubInstance(FunctionToolExecutor);
      const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service, execute);
      const first = await coordinator.resolveCheckpointToolCalls(stored, durable ? context : { userId: 'owner' });
      const second = await coordinator.resolveCheckpointToolCalls(stored, durable ? context : { userId: 'owner' });
      assert.deepEqual(first.results[0].output, withheld());
      assert.equal(first.results[0].error, undefined);
      assert.deepEqual(second.results, first.results);
      assert.equal(first.checkpoint, stored);
      assert.equal(digest(stored), before);
      sinon.assert.notCalled(execute.execute);
      sinon.assert.notCalled(repository.claimCheckpointToolCallsForExecution);
      sinon.assert.notCalled(repository.recordCheckpointToolCallResults);
    });
  }

  function install(toolName: string, output?: RunApprovalJsonValue, error?: RunApprovalJsonValue): RunApprovalCheckpoint {
    const call: RunToolCallCheckpoint = {
      providerCallId: 'call', toolName, toolArguments: {},
      toolArgumentsHash: service.hashToolArguments({}), approvalRequired: false, approvalStatus: 'not_required',
      executionStatus: error === undefined ? 'succeeded' : 'failed',
      ...(output === undefined ? {} : { output }), ...(error === undefined ? {} : { error })
    };
    const checkpoint: RunApprovalCheckpoint = deepFreeze({
      id: 'checkpoint', runId: 'run', approvalRequestId: null,
      provider: 'anthropic_messages', status: 'approved', durableExecution: true, baseSnapshotRunId: 'run',
      baseMessageCount: 0, continuationDelta: [], toolCalls: [call], createdAt: new Date(0), updatedAt: new Date(0)
    });
    repository.getCheckpointById.resolves(checkpoint);
    repository.getActiveCheckpointForRun.resolves(checkpoint);

    return checkpoint;
  }

  async function reconstruct(): Promise<string> {
    const tool = new RunToolResultTool(service.getOwnedToolResultForDelivery.bind(service));
    let value = '', offset = 0;
    for (; ;) {
      const page = await tool.read({ ...reference, offset, limit: 7 }, 'owner', context);
      assert.ok('content' in page);
      value += page.content;
      if (!page.hasMore) return value;
      offset = page.nextOffset;
    }
  }
});

function withheld() {
  return {
    kind: 'tool_result_withheld', code: 'sensitive_tool_result_withheld',
    message: 'GUI connection credential results are withheld from this delivery surface.'
  };
}

function digest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
