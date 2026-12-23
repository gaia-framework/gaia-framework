import { WorkspaceGuiControlNotAdmittedError, markWorkspaceGuiControlBeforeSend } from '../../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { WorkspaceGuiControlError } from '../../../../../../modules/workspaces/domain/models/WorkspaceGuiControl.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import { WorkspaceToolService } from './WorkspaceToolService.js';
import { WorkspaceRunAppServiceImpl } from '../../../../../../modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { LocalSocketInvocationRouter } from '../../../../../../infrastructure/routing/LocalSocketInvocationRouter.js';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { workspaceCommandHash, workspaceCommandId } from '../../../../../../shared/utils/workspaceCommandIdentity.js';
import { ToolInvocationCoordinator } from '../../coordinator/ToolInvocationCoordinator.js';
import type { SocketWrapper } from '../../../../../../shared/types/SocketWrapper.js';
import { WebsocketRunnerAgentCommand } from '../../../../../../infrastructure/websockets/commands/runner/WebsocketRunnerAgentCommand.js';
import type { WebSocketHandlerContext } from '../../../../../../infrastructure/websockets/base/contexts/WebsocketHandlerContext.js';
import { DefaultToolExecutor } from '../../executors/DefaultToolExecutor.js';
import { FunctionToolExecutor } from '../../executors/FunctionToolExecutor.js';
import { RunRecoveryRequiredError } from '../../../../../domain/errors/RunRecoveryRequiredError.js';
import { poolHeldCapacityMessage, WorkspaceCapacityFullError } from '../../../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';

describe('WorkspaceToolService durable commands', () => {
  const context = {
    userId: 'owner', runId: 'parent', execution: { durable: true },
    invocation: { providerToolCallId: 'call-1', functionName: 'workspace_exec' },
  } as ToolExecutionContext;
  let service: WorkspaceToolService;
  let workspaces: sinon.SinonStubbedInstance<WorkspaceRunAppServiceImpl>;
  let router: sinon.SinonStubbedInstance<LocalSocketInvocationRouter>;

  beforeEach(() => {
    workspaces = sinon.createStubInstance(WorkspaceRunAppServiceImpl);
    workspaces.requireActiveRun.resolves({ durable: true } as Awaited<ReturnType<typeof workspaces.requireActiveRun>>);
    router = sinon.createStubInstance(LocalSocketInvocationRouter);
    router.isConnected.resolves(true);
    const config = { getOptionalString: () => undefined } as unknown as ConfigService;
    const logger: LoggerService = { info() {}, error() {}, debug() {}, warn() {} };
    service = new WorkspaceToolService(workspaces, config, router, logger);
  });

  afterEach(() => sinon.restore());

  it('reports only confirmed original human-control refusal for shell, file and Git and binds genuine journal recovery', async () => {
    const binding = { workspaceId: 'workspace', userId: 'owner', parentRunId: 'parent', generation: 2 };
    workspaces.requireActiveRun.resolves({ id: binding.workspaceId, userId: binding.userId, parentRunId: binding.parentRunId,
      generation: binding.generation, gui: true, durable: true } as Awaited<ReturnType<typeof workspaces.requireActiveRun>>);
    for (const invoke of [() => service.exec('workspace', 'printf denied', 'owner', context),
      () => service.writeFile('workspace', 'no.txt', 'no', 'owner', context),
      () => service.gitFetch('workspace', 'https://github.com/example/repo', 'owner', context)]) {
      router.invoke.resetHistory(); router.invoke.resetBehavior(); router.invoke.rejects(new WorkspaceGuiControlNotAdmittedError());
      await assert.rejects(invoke(), error => error instanceof ToolExecutionFailure && error.code === 'workspace_gui_control_held'
        && error.outcome === 'not_executed' && error.retryable === false);
      sinon.assert.calledOnce(router.invoke); assert.deepEqual(router.invoke.firstCall.args[0].workspaceExpectation, binding);
    }
    router.invoke.resetHistory(); router.invoke.resetBehavior();
    router.invoke.onFirstCall().rejects(markWorkspaceGuiControlBeforeSend(new WorkspaceGuiControlError('control_conflict')));
    router.invoke.onSecondCall().resolves({ status: 'not_found' });
    await assert.rejects(service.exec('workspace', 'printf unknown', 'owner', context), RunRecoveryRequiredError);
    assert.equal(router.invoke.secondCall.args[0].action, 'command_status');
    assert.deepEqual(router.invoke.secondCall.args[0].workspaceExpectation, binding);
    router.invoke.resetHistory(); router.invoke.resetBehavior();
    const payload = { command: 'printf completed', cwd: undefined }, commandId = workspaceCommandId('parent', 'call-1', 'exec');
    const response = { id: commandId, action: 'exec', success: true, payload: { stdout: 'completed' } };
    router.invoke.onFirstCall().rejects(new Error('Original transport response lost'));
    router.invoke.onSecondCall().resolves({ status: 'completed', requestHash: workspaceCommandHash('exec', payload), response });
    assert.deepEqual(await service.exec('workspace', payload.command, 'owner', context), response.payload);
    assert.deepEqual(router.invoke.secondCall.args[0].workspaceExpectation, binding);
    assert.equal(router.invoke.callCount, 2);
  });

  for (const action of ['git_fetch', 'git_push'] as const) {
    const fetchRequired = 'Remote branch objects unavailable. Run workspace_git_fetch before retrying the push.';
    for (const reason of ['Isolated remote Git refused before effects', fetchRequired, 'Isolated remote Git outcome is unknown']) {
      const knownRefusal = reason === 'Isolated remote Git refused before effects' || (action === 'git_push' && reason === fetchRequired);
      it(`settles only an exact pre-effect ${action} refusal through the actual router and durable executor (${reason})`, async () => {
        const coordinator = new ToolInvocationCoordinator();
        const routing = new LocalSocketInvocationRouter(coordinator, 'workspace-runner');
        Object.assign(service, { invocationRouter: routing });
        const handler = new WebsocketRunnerAgentCommand(coordinator, sinon.createStubInstance(WorkspaceRunAppServiceImpl));
        const toolName = `workspace_${action}`, callId = 'git-refusal-call';
        const payload = { repoUrl: 'https://github.com/owner/private.git', branch: 'main', cwd: 'repo' };
        const commandId = workspaceCommandId('parent', callId, action);
        const response = { id: commandId, action, success: false, error: reason };
        const sends: string[] = [];
        await routing.register('workspace', {
          connectionId: 'git-generation', userId: 'owner', route: 'runner', on() {}, close() {},
          send(message: string) {
            const request = JSON.parse(message); sends.push(request.action);
            if (request.action === action) {
              assert.equal(request.id, commandId);
              void handler.execute({ message: { data: response } } as WebSocketHandlerContext);
            } else {
              assert.equal(request.action, 'command_status');
              assert.deepEqual(request.payload, { commandId, requestHash: workspaceCommandHash(action, payload) });
              void handler.execute({ message: { data: { id: request.id, action: 'command_status', success: true,
                payload: { status: 'completed', requestHash: workspaceCommandHash(action, payload), response } } } } as WebSocketHandlerContext);
            }
          },
        } as SocketWrapper);
        const call = { providerCallId: callId, toolName, toolArgumentsHash: 'hash', executionStatus: 'pending' };
        const checkpoint = { id: 'checkpoint', runId: 'parent', durableExecution: true, toolCalls: [call] };
        const continuations = {
          getActiveCheckpointForRun: sinon.stub().resolves(checkpoint), hashToolArguments: sinon.stub().returns('hash'),
          claimCheckpointToolCallsForExecution: sinon.stub().resolves([call]), recordCheckpointToolCallResults: sinon.stub().resolves(checkpoint),
        };
        const functions = sinon.createStubInstance(FunctionToolExecutor);
        functions.execute.callsFake(params => action === 'git_fetch'
          ? service.gitFetch('workspace', payload.repoUrl, 'owner', params.context, payload.branch, payload.cwd)
          : service.gitPush('workspace', payload.repoUrl, 'owner', params.context, payload.branch, payload.cwd));
        const logger: LoggerService = { info() {}, error() {}, debug() {}, warn() {} };
        const executor = new DefaultToolExecutor(functions, logger, undefined, undefined, continuations as never);
        try {
          await assert.rejects(executor.execute({ toolName, providerToolCallId: callId, toolArguments: payload,
            context: { ...context, invocation: { providerToolCallId: callId, functionName: toolName },
              executionSession: { authority: { runId: 'parent', ownerId: 'worker' } } as never } }),
          (error: unknown) => knownRefusal
            ? error instanceof ToolExecutionFailure && error.code === 'managed_git_remote_refused'
              && error.retryable === false && error.outcome === 'not_executed'
            : error instanceof RunRecoveryRequiredError);
          assert.deepEqual(sends, [action, 'command_status'], 'No original remote command replay');
          if (!knownRefusal) sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
          else {
            sinon.assert.calledOnce(continuations.recordCheckpointToolCallResults);
            const saved = continuations.recordCheckpointToolCallResults.firstCall.args[1][0];
            assert.equal(saved.executionStatus, 'failed');
            assert.deepEqual(saved.output.error, { code: 'managed_git_remote_refused',
              message: reason === fetchRequired ? fetchRequired : 'Managed Git remote operation was refused before effects.',
              retryable: false, outcome: 'not_executed' });
          }
        } finally { await routing.stop(); }
      });
    }
  }

  it('does not classify malformed, payload-bearing or mismatched remote Git journal results as known refusals', async () => {
    const action = 'git_fetch', payload = { repoUrl: 'https://github.com/owner/private.git', branch: 'main', cwd: 'repo' };
    const id = workspaceCommandId('parent', 'call-1', action), requestHash = workspaceCommandHash(action, payload);
    const response = { id, action, success: false, error: 'Isolated remote Git refused before effects' };
    const cases = [
      { name: 'payload-null', state: { status: 'completed', requestHash, response: { ...response, payload: null } } },
      { name: 'payload-present-undefined', state: { status: 'completed', requestHash, response: { ...response, payload: undefined } } },
      { name: 'extra-key', state: { status: 'completed', requestHash, response: { ...response, effectEntered: false } } },
      { name: 'different-error', state: { status: 'completed', requestHash, response: { ...response, error: 'Repository access denied' } } },
      { name: 'missing-error', state: { status: 'completed', requestHash, response: { id, action, success: false } } },
      { name: 'wrong-id', state: { status: 'completed', requestHash, response: { ...response, id: 'different' } } },
      { name: 'wrong-action', state: { status: 'completed', requestHash, response: { ...response, action: 'git_push' } } },
      { name: 'wrong-request-hash', state: { status: 'completed', requestHash: 'different', response } },
      { name: 'outcome-unknown', state: { status: 'outcome_unknown', requestHash, response } },
      { name: 'missing-journal', state: { status: 'not_found' } },
      { name: 'missing-response', state: { status: 'completed', requestHash } },
      { name: 'nonboolean-success', state: { status: 'completed', requestHash, response: { ...response, success: 'false' } } },
    ];
    for (const item of cases) {
      router.invoke.reset(); router.invoke.onFirstCall().rejects(new Error('Original remote reply unavailable'));
      router.invoke.onSecondCall().resolves(item.state);
      await assert.rejects(service.gitFetch('workspace', payload.repoUrl, 'owner', context, payload.branch, payload.cwd),
        (error: unknown) => !(error instanceof ToolExecutionFailure), item.name);
      sinon.assert.calledTwice(router.invoke);
      assert.equal(router.invoke.secondCall.args[0].action, 'command_status');
    }
    // The exact text cannot confer a no-effect result to another action.
    router.invoke.reset(); router.invoke.onFirstCall().rejects(new Error('Original shell reply unavailable'));
    router.invoke.onSecondCall().resolves({ status: 'completed', requestHash: workspaceCommandHash('exec', { command: 'false' }),
      response: { ...response, id: workspaceCommandId('parent', 'call-1', 'exec'), action: 'exec' } });
    await assert.rejects(service.exec('workspace', 'false', 'owner', context),
      (error: unknown) => !(error instanceof ToolExecutionFailure));
  });

  it('keeps a still-running remote Git journal unresolved without replay at the original observation deadline', async () => {
    const clock = sinon.useFakeTimers({ now: Date.now() });
    const payload = { repoUrl: 'https://github.com/owner/private.git' };
    router.invoke.onFirstCall().rejects(new Error('Original remote reply unavailable'));
    router.invoke.resolves({ status: 'running', requestHash: workspaceCommandHash('git_fetch', payload) });
    try {
      const execution = service.gitFetch('workspace', payload.repoUrl, 'owner', context);
      const observed = assert.rejects(execution, (error: unknown) => error instanceof RunRecoveryRequiredError);
      await clock.tickAsync(15_001); await observed;
      assert.equal(router.invoke.firstCall.args[0].action, 'git_fetch');
      for (const call of router.invoke.getCalls().slice(1)) assert.equal(call.args[0].action, 'command_status');
    } finally { clock.restore(); }
  });

  it('reports a refused first capacity charge and preserves uncertain startup errors', async () => {
    workspaces.startRun.onFirstCall().rejects(new WorkspaceCapacityFullError());
    const unknown = new Error('Machine reply unavailable');
    workspaces.startRun.onSecondCall().rejects(unknown);
    await assert.rejects(service.startRun({}, 'owner', 'chat', context), (error: unknown) =>
      error instanceof ToolExecutionFailure && error.code === 'computer_capacity_full' && error.outcome === 'not_executed');
    await assert.rejects(service.startRun({}, 'owner', 'chat', context), (error: unknown) => error === unknown);
  });

  it('tells the holding Run it can finish an active workspace when an additional start was refused', async () => {
    workspaces.startRun.rejects(new WorkspaceCapacityFullError(true));
    await assert.rejects(service.startRun({}, 'owner', 'chat', context), (error: unknown) =>
      error instanceof ToolExecutionFailure && error.code === 'computer_capacity_full' && error.outcome === 'not_executed' &&
      !error.retryable && error.message === poolHeldCapacityMessage);
    sinon.assert.calledOnce(workspaces.startRun);
  });

  const failedProcess = { stdout: '2 tests failed: expected 825, got 1150', stderr: 'assertion details', exitCode: 1,
    signal: null, timedOut: false, cancelled: false, stdoutTruncated: false, stderrTruncated: false };

  for (const durable of [false, true]) {
    it(`returns failing tests through the real adapter, router and ${durable ? 'durable' : 'legacy'} tool executor`, async () => {
      const coordinator = new ToolInvocationCoordinator();
      const routing = new LocalSocketInvocationRouter(coordinator, 'workspace-runner');
      Object.assign(service, { invocationRouter: routing });
      const handler = new WebsocketRunnerAgentCommand(coordinator, sinon.createStubInstance(WorkspaceRunAppServiceImpl));
      let sends = 0;
      await routing.register('workspace', {
        connectionId: 'generation-2', userId: 'owner', route: 'runner', on() {}, close() {},
        send(message: string) {
          sends += 1;
          const request = JSON.parse(message);
          void handler.execute({ message: { data: { id: request.id, action: 'exec', success: false,
            payload: failedProcess, error: 'Shell command exited with code 1' } } } as WebSocketHandlerContext);
        },
      } as SocketWrapper);
      const call = { providerCallId: 'call-1', toolName: 'workspace_exec', toolArgumentsHash: 'hash', executionStatus: 'pending' };
      const checkpoint = { id: 'checkpoint', runId: 'parent', durableExecution: true, toolCalls: [call] };
      const continuations = {
        getActiveCheckpointForRun: sinon.stub().resolves(checkpoint), hashToolArguments: sinon.stub().returns('hash'),
        claimCheckpointToolCallsForExecution: sinon.stub().resolves([call]),
        recordCheckpointToolCallResults: sinon.stub().resolves({ ...checkpoint,
          toolCalls: [{ ...call, executionStatus: 'succeeded', output: failedProcess }] }),
        resolveToolResult: sinon.stub().callsFake(async value => value),
      };
      const functions = sinon.createStubInstance(FunctionToolExecutor);
      functions.execute.callsFake(params => service.exec('workspace', 'node --test test/*.test.ts', 'owner', params.context));
      const logger: LoggerService = { info() {}, error() {}, debug() {}, warn() {} };
      const executor = new DefaultToolExecutor(functions, logger, undefined, undefined, continuations as never);
      const result = await executor.execute({ toolName: 'workspace_exec', providerToolCallId: 'call-1', toolArguments: {},
        context: { ...context, execution: durable ? context.execution : undefined,
          executionSession: { authority: { runId: 'parent', ownerId: 'worker' } } as never } });
      assert.deepEqual(result, failedProcess);
      assert.equal(sends, 1);
      if (durable) {
        const recorded = continuations.recordCheckpointToolCallResults.firstCall.args[1][0];
        assert.equal(recorded.executionStatus, 'succeeded');
        assert.deepEqual(recorded.output, failedProcess);
        sinon.assert.calledOnceWithExactly(continuations.resolveToolResult, failedProcess, 'owner');
      } else {
        sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
        sinon.assert.notCalled(continuations.resolveToolResult);
      }
      await routing.stop();
    });
  }

  for (const [durable, async] of [[false, false], [true, false], [true, true]]) {
    it(`preserves a received nonzero process result for ${durable ? 'durable' : 'legacy'} ${async ? 'async' : 'sync'} commands`, async () => {
      const response = { id: workspaceCommandId('parent', 'call-1', 'exec'), action: 'exec', success: false,
        payload: failedProcess, error: 'Shell command exited with code 1' };
      router.invoke.resolves({ kind: 'workspace_shell_result', response });
      const result = await service.exec('workspace', 'node --test test/*.test.ts', 'owner', {
        ...context, execution: durable ? context.execution : undefined,
      }, undefined, async);
      assert.deepEqual(result, async ? { commandId: response.id, status: 'completed', response } : failedProcess);
      sinon.assert.calledOnce(router.invoke);
    });
  }

  for (const async of [false, true]) {
    it(`recovers the full nonzero ${async ? 'async' : 'sync'} process result from the journal without repeating it`, async () => {
      const payload = { command: 'node --test test/*.test.ts', ...(async ? { async: true } : {}) };
      const response = { id: workspaceCommandId('parent', 'call-1', 'exec'), action: 'exec', success: false,
        payload: failedProcess, error: 'Shell command exited with code 1' };
      router.invoke.onFirstCall().rejects(new Error('Lost command reply'));
      router.invoke.onSecondCall().resolves({ status: 'completed', requestHash: workspaceCommandHash('exec', payload), response });
      assert.deepEqual(await service.exec('workspace', payload.command, 'owner', context, undefined, async),
        async ? { commandId: response.id, status: 'completed', response } : failedProcess);
      sinon.assert.calledTwice(router.invoke);
      assert.equal(router.invoke.secondCall.args[0].action, 'command_status');
    });
  }

  it('uses a stable dispatch identity and recovers matching persisted results without replay', async () => {
    const id = workspaceCommandId('parent', 'call-1', 'exec');
    const requestHash = workspaceCommandHash('exec', { command: 'echo test' });
    router.invoke.onFirstCall().rejects(new Error('Reply cache expired'));
    router.invoke.onSecondCall().resolves({
      status: 'completed', requestHash,
      response: { id, action: 'exec', success: true, payload: { stdout: 'test' } },
    });

    assert.deepEqual(await service.exec('workspace', 'echo test', 'owner', context), { stdout: 'test' });
    assert.equal(router.invoke.firstCall.args[0].idempotencyKey, id);
    assert.equal(router.invoke.secondCall.args[0].action, 'command_status');
    sinon.assert.calledTwice(router.invoke);
  });

  it('rejects mismatched and uncertain journal results', async () => {
    router.invoke.onFirstCall().rejects(new Error('Original uncertain outcome'));
    router.invoke.onSecondCall().resolves({ status: 'completed', requestHash: 'different' });
    await assert.rejects(service.exec('workspace', 'echo test', 'owner', context), error => {
      assert(error instanceof RunRecoveryRequiredError);
      assert.equal(error.reason, 'workspace_command_unresolved');
      assert.equal((error.cause as Error).message, 'Original uncertain outcome');
      return true;
    });
    sinon.assert.calledTwice(router.invoke);
  });

  it('keeps the completed async command ID and response consistent after a lost acknowledgment', async () => {
    const commandId = workspaceCommandId('parent', 'call-1', 'exec');
    const payload = { command: 'echo finished', async: true };
    const response = { id: commandId, action: 'exec', success: true, payload: { stdout: 'finished' } };
    const expected = { commandId, status: 'completed', response };
    router.invoke.onFirstCall().rejects(new Error('Lost acknowledgment'));
    router.invoke.onSecondCall().resolves({ status: 'completed', requestHash: workspaceCommandHash('exec', payload), response });

    assert.deepEqual(await service.exec('workspace', payload.command, 'owner', context, undefined, true), expected);
    sinon.assert.calledTwice(router.invoke);
    router.invoke.reset();
    router.invoke.resolves(expected);
    assert.deepEqual(await service.exec('workspace', payload.command, 'owner', context, undefined, true), expected);
    sinon.assert.calledOnce(router.invoke);
  });

  it('binds the requested clone destination alias to a single journal intent', async () => {
    const repoUrl = 'https://github.com/example/repo';
    await service.gitClone('workspace', repoUrl, 'owner', undefined, undefined, undefined, 'project/work');
    assert.deepEqual(router.invoke.firstCall.args[0].payload, { repoUrl, directory: 'project/work' });
    await service.gitClone('workspace', repoUrl, 'owner', undefined, 'main', 'explicit', 'other');
    assert.deepEqual(router.invoke.secondCall.args[0].payload, { repoUrl, branch: 'main', directory: 'explicit' });
  });

  it('cancels ephemeral Git by its single-use command ID without enabling retries', async () => {
    const controller = new AbortController();
    router.invoke.onFirstCall().callsFake(async () => {
      controller.abort(new Error('Cancelled by user'));
      throw controller.signal.reason;
    });
    router.invoke.onSecondCall().resolves({ status: 'completed' });
    await assert.rejects(service.gitFetch('workspace', 'https://github.com/example/repo', 'owner', {
      ...context, execution: undefined, abortSignal: controller.signal,
    }), /Cancelled by user/);
    const id = router.invoke.firstCall.args[0].idempotencyKey;
    assert.match(id!, /^[a-f0-9]{64}$/);
    sinon.assert.calledTwice(router.invoke);
    assert.deepEqual(router.invoke.secondCall.args[0], {
      targetId: 'workspace', action: 'exec_cancel', payload: { commandId: id }, timeoutMs: 3000,
    });
  });

  it('requests process cancellation when the caller aborts', async () => {
    const controller = new AbortController();
    router.invoke.onFirstCall().callsFake(async () => {
      controller.abort(new Error('Cancelled by user'));
      throw controller.signal.reason;
    });
    router.invoke.onSecondCall().resolves({ status: 'completed' });

    await assert.rejects(service.exec('workspace', 'sleep 60', 'owner', {
      ...context, abortSignal: controller.signal,
    }), /Cancelled by user/);
    assert.equal(router.invoke.secondCall.args[0].action, 'exec_cancel');
    assert.equal(router.invoke.secondCall.args[0].abortSignal, undefined);
  });

  it('waits for a reconnected command route before dispatching one durable action', async () => {
    router.isConnected.onFirstCall().resolves(false);
    router.isConnected.onSecondCall().resolves(true);
    router.invoke.resolves({ stdout: 'once' });
    const result = service.exec('workspace', 'echo once', 'owner', context);
    await new Promise<void>(resolve => setImmediate(resolve));
    sinon.assert.notCalled(router.invoke);
    assert.deepEqual(await result, { stdout: 'once' });
    sinon.assert.calledOnce(router.invoke);
    assert.equal(router.invoke.firstCall.args[0].action, 'exec');
    assert.equal(router.invoke.firstCall.args[0].idempotencyKey, workspaceCommandId('parent', 'call-1', 'exec'));
  });

  it('never dispatches an action or cancellation when aborted while waiting for registration', async () => {
    router.isConnected.resolves(false);
    const controller = new AbortController();
    const execution = service.exec('workspace', 'echo never', 'owner', { ...context, abortSignal: controller.signal });
    await new Promise<void>(resolve => setImmediate(resolve));
    controller.abort(new Error('Cancelled before registration'));
    await assert.rejects(execution, { name: 'AbortError' });
    sinon.assert.notCalled(router.invoke);
  });

  it('dispatches exactly once through the actual local router after late runner registration', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const routing = new LocalSocketInvocationRouter(coordinator, 'workspace-runner');
    Object.assign(service, { invocationRouter: routing });
    const sent: string[] = [];
    const execution = service.exec('workspace', 'echo once', 'owner', context);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(sent.length, 0);
    await routing.register('workspace', {
      connectionId: 'new-generation', userId: 'owner', route: 'runner', on() {}, close() {},
      send(message: string) {
        sent.push(message);
        const request = JSON.parse(message);
        coordinator.settle(request.id, true, { stdout: 'once' }, 'workspace-runner');
      },
    } as SocketWrapper);
    assert.deepEqual(await execution, { stdout: 'once' });
    assert.equal(sent.length, 1);
    assert.equal(JSON.parse(sent[0]).id, workspaceCommandId('parent', 'call-1', 'exec'));
    await routing.stop();
  });
});
