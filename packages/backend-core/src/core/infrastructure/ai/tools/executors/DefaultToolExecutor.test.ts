import { MachineRouteUnavailableError } from '../../../../../shared/domain/errors/MachineRouteUnavailableError.js';
import { WorkspaceGuiToolService } from '../implementations/workspace-gui/WorkspaceGuiToolService.js';
import { WorkspaceRunAppServiceImpl } from '../../../../../modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { WorkspaceGuiInputDispatcher } from '../../../../../modules/workspaces/application/services/gui/WorkspaceGuiInputDispatcher.js';
import { LocalSocketInvocationRouter } from '../../../../../infrastructure/routing/LocalSocketInvocationRouter.js';
import { ConfigService } from '@gaia-framework/config';
import { consumeFreshGuiActivityClaim, freshWorkspaceCommandClaim, markWorkspaceRouteUnavailableBeforeCommand } from '../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { workspaceCommandId } from '../../../../../shared/utils/workspaceCommandIdentity.js';
import { SubagentBudgetAdmissionSuspended } from '../../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { SubagentStateError } from '../../../../domain/models/subagents/Subagent.js';
import { withinRun, type OperationBatch } from '../../../../../shared/utils/diagnostics/RunOperations.js';
import { flushLatencyDiagnostics } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { expect, use } from "chai";
import chaiAsPromised from 'chai-as-promised';
import sinon from "sinon";
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { TelemetryMetricsService } from '../../../services/telemetry/TelemetryMetricsService.js';
import { DefaultToolExecutor } from "./DefaultToolExecutor.js";
import { ToolExecutor } from "../base/ToolExecutor.js";
import { FunctionToolExecutor } from "./FunctionToolExecutor.js";
import { WinstonLoggerService } from "../../../services/logging/WinstonLoggerService.js";
import { ToolExecutionFailure } from "./ToolExecutionFailure.js";
import { VoiceToolOperationServiceImpl } from '../../../../application/services/voice/runs/VoiceToolOperationServiceImpl.js';
import { VoiceRunGuardImpl } from '../../../../application/services/voice/runs/VoiceRunGuardImpl.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { DefaultRunApprovalService } from '../../../services/runs/approval/DefaultRunApprovalService.js';
import { SubagentWaitSuspended } from '../../../../domain/errors/SubagentWaitSuspended.js';
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';
import type { RunApprovalCheckpoint } from '../../../../domain/models/runs/RunApproval.js';
import { SubagentRunCoordinatorImpl } from '../../../../application/services/subagents/SubagentRunCoordinatorImpl.js';
import { OperationCancelledError } from '../../../../domain/errors/OperationCancelledError.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';

use(chaiAsPromised);

describe("DefaultToolExecutor", () => {
  let sandbox: sinon.SinonSandbox;
  let functionToolExecutorStub: sinon.SinonStubbedInstance<ToolExecutor>;
  let loggerServiceStub: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let executor: DefaultToolExecutor;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    functionToolExecutorStub = sandbox.createStubInstance<ToolExecutor>(FunctionToolExecutor);
    loggerServiceStub = sandbox.createStubInstance(WinstonLoggerService);
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub);
  });

  afterEach(() => sandbox.restore());

  it('marks replays as observations without fabricating duration, counting calls or flagging loops', async () => {
    const records: OperationBatch[] = [];
    await withinRun(async () => {
      for (let n = 0; n < 4; n++) executor.observeReplay('private-custom-tool', 'succeeded');
    }, batch => records.push(batch));

    expect(records[0].operations.slice(1).map(row => row.status)).to.deep.equal(Array(4).fill('replayed_succeeded'));
    expect(records[0].operations[1]).not.to.have.property('durationMs');
    expect(records[0].warnings).to.be.empty;
    expect(JSON.stringify(records)).not.to.include('private-custom-tool');
    sinon.assert.notCalled(functionToolExecutorStub.execute);
  });

  it('mints one-use workspace custody only for a genuinely new pending claim across shell, file, Git and GUI actions', async () => {
    const examples = [
      { name: 'workspace_exec', args: { runId: 'workspace', command: 'printf no' }, action: 'exec', payload: { command: 'printf no' } },
      { name: 'workspace_write_file', args: { runId: 'workspace', path: 'no.txt', content: 'no' }, action: 'write_file', payload: { filePath: 'no.txt', content: 'no' } },
      { name: 'workspace_git_fetch', args: { runId: 'workspace', repoUrl: 'https://github.com/example/repo', branch: '', cwd: '' }, action: 'git_fetch', payload: { repoUrl: 'https://github.com/example/repo', branch: '', cwd: '' } },
      { name: 'workspace_gui_type', args: { runId: 'workspace', text: 'no' }, action: 'gui_type', payload: { text: 'no' } },
      { name: 'workspace_gui_screenshot', args: { runId: 'workspace' }, action: 'gui_screenshot', payload: {} },
    ];
    for (const item of examples) {
      const call = { providerCallId: item.name, toolName: item.name, toolArguments: item.args,
        toolArgumentsHash: 'hash', executionStatus: 'pending' };
      const checkpoint = { id: 'checkpoint', runId: 'run', durableExecution: true, toolCalls: [call] };
      const continuations = { getActiveCheckpointForRun: sandbox.stub().resolves(checkpoint), hashToolArguments: sandbox.stub().returns('hash'),
        claimCheckpointToolCallsForExecution: sandbox.stub().resolves([{ ...call, executionStatus: 'executing' }]), recordCheckpointToolCallResults: sandbox.stub() };
      functionToolExecutorStub.execute.callsFake(async params => {
        const request = { targetId: 'workspace', action: item.action, payload: item.payload, timeoutMs: 1000,
          idempotencyKey: workspaceCommandId('run', item.name, item.action),
          workspaceExpectation: { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run', generation: 2 },
          workspaceGuiFreshClaim: params.context.workspaceGuiFreshClaim };
        expect(consumeFreshGuiActivityClaim({ ...request, workspaceGuiFreshClaim: {} })).to.equal(false);
        expect(consumeFreshGuiActivityClaim(request)).to.equal(true);
        expect(consumeFreshGuiActivityClaim(request)).to.equal(false);
        throw new RunRecoveryRequiredError();
      });
      executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations as never);
      await expect(executor.execute({ toolName: item.name, providerToolCallId: item.name, toolArguments: item.args,
        context: { userId: 'owner', runId: 'run', execution: { durable: true, maxToolCallRounds: null },
          executionSession: { authority: { runId: 'run', ownerId: 'worker' } } as never } })).to.be.rejectedWith(RunRecoveryRequiredError);
      sinon.assert.calledOnce(continuations.claimCheckpointToolCallsForExecution);
    }
    const recovered = { providerCallId: 'old', toolName: 'workspace_exec', toolArguments: { runId: 'workspace', command: 'old' },
      toolArgumentsHash: 'hash', executionStatus: 'executing' };
    const continuations = { getActiveCheckpointForRun: sandbox.stub().resolves({ id: 'checkpoint', runId: 'run', durableExecution: true, toolCalls: [recovered] }),
      hashToolArguments: sandbox.stub().returns('hash'), claimCheckpointToolCallsForExecution: sandbox.stub(), recordCheckpointToolCallResults: sandbox.stub() };
    functionToolExecutorStub.execute.callsFake(async params => { expect(params.context.workspaceGuiFreshClaim).to.be.undefined; throw new RunRecoveryRequiredError(); });
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations as never);
    await expect(executor.execute({ toolName: recovered.toolName, providerToolCallId: recovered.providerCallId, toolArguments: recovered.toolArguments,
      context: { userId: 'owner', runId: 'run', checkpointClaimId: 'checkpoint', execution: { durable: true, maxToolCallRounds: null },
        executionSession: { authority: { runId: 'run', ownerId: 'worker' } } as never } })).to.be.rejectedWith(RunRecoveryRequiredError);
    sinon.assert.notCalled(continuations.claimCheckpointToolCallsForExecution);
  });

  function renewalExecution(name: string, args: Record<string, unknown>) {
    const call = { providerCallId: 'renewal-call', toolName: name, toolArguments: args,
      toolArgumentsHash: 'hash', executionStatus: 'pending' };
    const checkpoint = { id: 'checkpoint', runId: 'run', durableExecution: true, toolCalls: [call] };
    const continuations = { getActiveCheckpointForRun: sandbox.stub().resolves(checkpoint),
      hashToolArguments: sandbox.stub().returns('hash'),
      claimCheckpointToolCallsForExecution: sandbox.stub().resolves([{ ...call, executionStatus: 'executing' }]),
      recordCheckpointToolCallResults: sandbox.stub().resolves(checkpoint), resolveToolArguments: sandbox.stub() };
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations as never);
    const params = { toolName: name, providerToolCallId: call.providerCallId, toolArguments: args,
      context: { userId: 'owner', runId: 'run', invocation: { providerToolCallId: call.providerCallId, functionName: name },
        execution: { durable: true, maxToolCallRounds: null },
        executionSession: { authority: { runId: 'run', ownerId: 'worker' } } as never } };

    return { call, checkpoint, continuations, params };
  }

  it('records only genuinely fresh direct renewal refusals as retryable not-executed across command actions', async () => {
    const cases = [
      { name: 'workspace_exec', args: { runId: 'workspace', command: 'printf no' } },
      { name: 'workspace_write_file', args: { runId: 'workspace', path: 'no', content: 'no' } },
      { name: 'workspace_git_fetch', args: { runId: 'workspace', repoUrl: 'https://github.com/example/repo', cwd: '' } },
      { name: 'workspace_gui_type', args: { runId: 'workspace', text: 'no' } },
      { name: 'workspace_gui_screenshot', args: { runId: 'workspace' } },
    ];
    for (const item of cases) {
      const { continuations, params } = renewalExecution(item.name, item.args);
      functionToolExecutorStub.execute.callsFake(async () => { throw markWorkspaceRouteUnavailableBeforeCommand(
        new MachineRouteUnavailableError('observation'), { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run' }); });
      let caught: unknown;
      try { await executor.execute(params); } catch (error) { caught = error; }
      expect(caught).to.be.instanceOf(ToolExecutionFailure);
      expect(caught).to.include({ code: 'computer_unavailable', retryable: true, outcome: 'not_executed' });
      sinon.assert.calledOnce(continuations.recordCheckpointToolCallResults);
      expect(continuations.recordCheckpointToolCallResults.firstCall.args[1][0]).to.include({ executionStatus: 'failed' });
      expect(continuations.recordCheckpointToolCallResults.firstCall.args[1][0].output.error)
        .to.include({ code: 'computer_unavailable', retryable: true, outcome: 'not_executed' });
    }
  });

  it('keeps recovered, spent, unmarked, foreign and wrapped renewal refusals unresolved', async () => {
    for (const state of ['recovered', 'spent', 'unmarked', 'foreign', 'wrapped', 'wrong-command'] as const) {
      const { call, checkpoint, continuations, params } = renewalExecution('workspace_exec', { runId: 'workspace', command: 'printf no' });
      if (state === 'recovered') {
        call.executionStatus = 'executing';
        continuations.getActiveCheckpointForRun.resolves(checkpoint);
      }
      functionToolExecutorStub.execute.callsFake(async current => {
        const raw = new MachineRouteUnavailableError('observation');
        const error = state === 'unmarked' ? raw : markWorkspaceRouteUnavailableBeforeCommand(raw,
          { workspaceId: state === 'foreign' ? 'foreign' : 'workspace', userId: 'owner', parentRunId: 'run' });
        if (state === 'spent') expect(consumeFreshGuiActivityClaim({
          targetId: 'workspace', action: 'exec', payload: { command: 'printf no' }, timeoutMs: 1000,
          idempotencyKey: workspaceCommandId('run', call.providerCallId, 'exec'),
          workspaceExpectation: { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run', generation: 1 },
          workspaceGuiFreshClaim: current.context.workspaceGuiFreshClaim,
        })).to.equal(true);
        if (state === 'wrapped') throw new RunRecoveryRequiredError('workspace_command_unresolved', { cause: error });
        throw error;
      });
      const current = state === 'recovered' ? { ...params, context: { ...params.context, checkpointClaimId: checkpoint.id } }
        : state === 'wrong-command' ? { ...params, toolArguments: { runId: 'workspace', command: 'different' } } : params;
      await expect(executor.execute(current)).to.be.rejectedWith(RunRecoveryRequiredError);
      sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
    }
  });

  it('binds approved canonical markers to the actual resolved command without granting recovered or mismatched custody', async () => {
    for (const state of ['approved', 'foreign-target', 'no-token', 'foreign-claim', 'wrong-stored'] as const) {
      const stored = { runId: 'workspace', command: { type: 'stored-text', id: 'owned-command' } };
      const { call, checkpoint, continuations, params } = renewalExecution('workspace_exec', stored);
      const canonical = { ...call, executionStatus: 'executing', toolArgumentsStoredHash: 'stored' };
      continuations.getActiveCheckpointForRun.resolves({ ...checkpoint, toolCalls: [canonical] });
      continuations.hashToolArguments.returns('stored');
      const resolved = { runId: state === 'foreign-target' ? 'foreign' : 'workspace', command: 'printf resolved' };
      continuations.resolveToolArguments.resolves(resolved);
      functionToolExecutorStub.execute.callsFake(async current => {
        expect(current.toolArguments).to.deep.equal(resolved);
        throw markWorkspaceRouteUnavailableBeforeCommand(new MachineRouteUnavailableError(),
          { workspaceId: resolved.runId, userId: 'owner', parentRunId: 'run' });
      });
      const token = state === 'no-token' ? undefined : freshWorkspaceCommandClaim(checkpoint.id, checkpoint.runId, 'owner', {
        ...canonical, ...(state === 'foreign-claim' ? { providerCallId: 'foreign' } : {}),
        ...(state === 'wrong-stored' ? { toolArguments: { ...stored, command: 'unapproved' } } : {}),
      });
      let caught: unknown;
      try { await executor.execute({ ...params, context: { ...params.context, checkpointClaimId: checkpoint.id, workspaceGuiFreshClaim: token } }); }
      catch (error) { caught = error; }
      expect(caught).to.be.instanceOf(state === 'approved' ? ToolExecutionFailure : RunRecoveryRequiredError);
      if (state === 'approved') expect(caught).to.include({ code: 'computer_unavailable', retryable: true, outcome: 'not_executed' });
      sinon.assert.notCalled(continuations.claimCheckpointToolCallsForExecution);
      sinon.assert.notCalled(continuations.recordCheckpointToolCallResults); // The original coordinator records this claimed call.
    }
  });

  it('preserves late GUI receipt uncertainty with an authentic still-unspent fresh token', async () => {
    const { call, continuations, params } = renewalExecution('workspace_gui_type', { runId: 'workspace', text: 'no' });
    const workspaces = sandbox.createStubInstance(WorkspaceRunAppServiceImpl);
    workspaces.requireActiveRun.resolves({ id: 'workspace', userId: 'owner', parentRunId: 'run', generation: 1,
      durable: true, gui: true } as Awaited<ReturnType<typeof workspaces.requireActiveRun>>);
    const router = sandbox.createStubInstance(LocalSocketInvocationRouter), config = sandbox.createStubInstance(ConfigService);
    const gui = sandbox.createStubInstance(WorkspaceGuiInputDispatcher);
    const late = markWorkspaceRouteUnavailableBeforeCommand(new MachineRouteUnavailableError(),
      { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run' });
    gui.dispatchForRun.rejects(late);
    const service = new WorkspaceGuiToolService(workspaces, config, router, loggerServiceStub, gui);
    let lateToken: object | undefined;
    functionToolExecutorStub.execute.callsFake(async current => {
      lateToken = current.context.workspaceGuiFreshClaim;
      try { return await service.type('workspace', 'no', current.context); }
      catch (error) {
        expect(error).to.be.instanceOf(RunRecoveryRequiredError);
        expect((error as Error).cause).to.equal(late);
        throw error;
      }
    });
    await expect(executor.execute(params)).to.be.rejectedWith(RunRecoveryRequiredError);
    // Still unspent AFTER the outer durable catch: cause traversal would have falsely consumed/promoted it.
    expect(consumeFreshGuiActivityClaim({ targetId: 'workspace', action: 'gui_type', payload: { text: 'no' }, timeoutMs: 1000,
      idempotencyKey: workspaceCommandId('run', call.providerCallId, 'gui_type'),
      workspaceExpectation: { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run', generation: 1 },
      workspaceGuiFreshClaim: lateToken })).to.equal(true);
    sinon.assert.calledOnce(gui.dispatchForRun); sinon.assert.notCalled(router.invoke);
    sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
  });

  it('uses canonical resolved arguments for a durable voice checkpoint without applying legacy restoration again', async () => {
    const prepared = { providerAccountId: 'selected-account', body: 'approved message' };
    const stored = { mediaReference: 'canonical-arguments' };
    const continuations = sandbox.createStubInstance(DefaultRunApprovalService);
    continuations.hashToolArguments.callsFake(value => JSON.stringify(value));
    continuations.resolveToolArguments.resolves(prepared);
    const checkpoint: RunApprovalCheckpoint = {
      id: 'checkpoint', runId: 'run', kind: 'voice_context', durableExecution: true,
      approvalRequestId: null, provider: 'openai_responses', status: 'executing',
      baseSnapshotRunId: 'run', baseMessageCount: 0, continuationDelta: [],
      createdAt: new Date('2026-10-23T12:00:00Z'), updatedAt: new Date('2026-10-23T12:00:00Z'),
      toolCalls: [{
        providerCallId: 'call', toolName: 'outlook_send', argumentsPrepared: true,
        toolArguments: stored, toolArgumentsHash: JSON.stringify(prepared),
        toolArgumentsStoredHash: JSON.stringify(stored), approvalRequired: false,
        approvalStatus: 'not_required', executionStatus: 'executing'
      }],
    };
    continuations.getActiveCheckpointForRun.resolves(checkpoint);
    functionToolExecutorStub.execute.resolves({ accepted: true });
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations);

    const result = await executor.execute({
      toolName: 'outlook_send', toolArguments: stored, providerToolCallId: 'call',
      context: {
        userId: 'owner', runId: 'run', voiceTaskCoordination: true, checkpointClaimId: 'checkpoint',
        execution: { durable: true, maxToolCallRounds: null },
        executionSession: { authority: { runId: 'run', ownerId: 'worker' } } as never
      },
    });

    expect(result).to.deep.equal({ accepted: true });
    expect(functionToolExecutorStub.execute.firstCall.args[0].toolArguments).to.deep.equal(prepared);
    sinon.assert.calledOnce(continuations.resolveToolArguments);
    sinon.assert.notCalled(continuations.claimCheckpointToolCallsForExecution);
    sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
  });

  for (const toolName of ['gmail_send', 'outlook_send', 'onedrive_read', 'google_calendar_create', 'microsoft_calendar_update']) {
    it(`keeps ${toolName} payloads, credentials and provider failures out of logs`, async () => {
      const privateValue = 'private-integration-payload';
      const payload = {
        to: [`${privateValue}@example.test`], subject: privateValue, body: privateValue,
        accessToken: privateValue, serializedCache: privateValue,
        downloadUrl: `https://download.example.test/file?tempauth=${privateValue}`
      };
      functionToolExecutorStub.execute.resolves(payload);

      expect(await executor.execute({ toolName, toolArguments: payload, context: { userId: 'owner' } })).to.equal(payload);

      functionToolExecutorStub.execute.rejects(new Error(JSON.stringify(payload)));

      await expect(executor.execute({ toolName, toolArguments: payload, context: { userId: 'owner' } })).to.be.rejected;

      const logs = JSON.stringify([loggerServiceStub.info.args, loggerServiceStub.warn.args, loggerServiceStub.error.args]);

      expect(logs).to.include(toolName);
      expect(logs).not.to.include(privateValue);
      expect(logs).not.to.include('serializedCache');
      expect(logs).not.to.include('downloadUrl');
    });
  }
  it('defers only proven pre-admission budget failure under the current fence, then replays the exact checkpoint call', async () => {
    const continuations = sandbox.createStubInstance(DefaultRunApprovalService);
    const call = {
      providerCallId: 'call',
      toolName: 'subagent_spawn',
      toolArguments: {},
      toolArgumentsHash: 'hash',
      executionStatus: 'pending' as 'pending' | 'executing'
    };
    const checkpoint = { id: 'checkpoint', runId: 'parent', kind: 'subagent', durableExecution: true, toolCalls: [call] } as RunApprovalCheckpoint;
    const authority = { runId: 'parent', ownerId: 'worker-owner' };

    continuations.getActiveCheckpointForRun.resolves(checkpoint);
    continuations.hashToolArguments.returns('hash');
    continuations.claimCheckpointToolCallsForExecution.callsFake(async () => {
      call.executionStatus = 'executing';

      return [call] as never;
    });
    continuations.deferCheckpointToolCalls.callsFake(async () => {
      call.executionStatus = 'pending';
    });
    continuations.recordCheckpointToolCallResults.callsFake(async (_id, results) => ({
      ...checkpoint, toolCalls: [{ ...checkpoint.toolCalls[0], ...results[0] }],
    }));
    continuations.resolveToolResult.callsFake(async result => result);
    const coordinator = sandbox.createStubInstance(SubagentRunCoordinatorImpl);

    coordinator.assertToolAllowed.resolves();
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations, coordinator);
    const params = {
      toolName: 'subagent_spawn',
      toolArguments: {},
      providerToolCallId: 'call',
      context: {
        runId: 'parent',
        userId: 'owner',
        subagentCoordination: true as const,
        execution: { durable: true, maxToolCallRounds: null },
        executionSession: { authority } as never
      }
    };

    functionToolExecutorStub.execute.rejects(new SubagentBudgetAdmissionSuspended('budget_exhausted'));

    await expect(executor.execute(params)).to.be.rejectedWith(SubagentBudgetAdmissionSuspended);
    sinon.assert.calledOnceWithExactly(continuations.deferCheckpointToolCalls, 'checkpoint', ['call'], authority);
    sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
    expect(call.executionStatus).to.equal('pending');
    functionToolExecutorStub.execute.resolves({ id: 'same-assignment-worker' });
    await executor.execute(params);

    sinon.assert.calledWithMatch(functionToolExecutorStub.execute, { toolName: 'subagent_spawn', providerToolCallId: 'call' });
    expect(continuations.recordCheckpointToolCallResults.getCalls().every(call => call.args[1][0].executionStatus === 'succeeded')).to.equal(true);
    continuations.deferCheckpointToolCalls.resetHistory();
    functionToolExecutorStub.execute.rejects(new SubagentStateError('budget_exhausted'));

    await expect(executor.execute(params)).to.be.rejectedWith(RunRecoveryRequiredError);
    sinon.assert.notCalled(continuations.deferCheckpointToolCalls);
  });

  it('defers a claimed call when voice admission pauses before the handler, and executes it once after review', async () => {
    const continuations = sandbox.createStubInstance(DefaultRunApprovalService);
    const operations = sandbox.createStubInstance(VoiceToolOperationServiceImpl);
    const authority = { runId: 'run', ownerId: 'worker' };
    const call = { providerCallId: 'call', toolName: 'lookup', toolArgumentsHash: 'hash', executionStatus: 'pending' } as const;
    const checkpoint = { id: 'checkpoint', runId: 'run', kind: 'voice_context', durableExecution: true, toolCalls: [call] } as RunApprovalCheckpoint;
    continuations.getActiveCheckpointForRun.resolves(checkpoint);
    continuations.hashToolArguments.returns('hash');
    continuations.claimCheckpointToolCallsForExecution.callsFake(async () => {
      expect(checkpoint.toolCalls[0].executionStatus).to.equal('pending');
      checkpoint.toolCalls[0].executionStatus = 'executing';
      return checkpoint.toolCalls;
    });
    continuations.deferCheckpointToolCalls.callsFake(async () => {
      checkpoint.toolCalls[0].executionStatus = 'pending';
    });
    continuations.recordCheckpointToolCallResults.callsFake(async (_id, results) => {
      Object.assign(checkpoint.toolCalls[0], results[0]);
      return checkpoint;
    });
    continuations.resolveToolResult.callsFake(async result => result);
    operations.begin.onFirstCall().rejects(new VoiceContextSuspended('task', 'review', 'Updated caption'));
    operations.begin.onSecondCall().resolves('operation');
    functionToolExecutorStub.execute.resolves({ result: 'verified' });
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, operations, continuations);
    const onFreshToolResult = sandbox.spy();
    const params = { toolName: 'lookup', providerToolCallId: 'call', toolArguments: {}, onFreshToolResult,
      context: { runId: 'run', userId: 'owner', voiceTaskCoordination: true as const,
        execution: { durable: true, maxToolCallRounds: null }, executionSession: { authority } as never } };

    await expect(executor.execute(params)).to.be.rejectedWith(VoiceContextSuspended);
    sinon.assert.calledOnceWithExactly(continuations.deferCheckpointToolCalls, 'checkpoint', ['call'], authority);
    sinon.assert.notCalled(functionToolExecutorStub.execute);
    sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
    sinon.assert.notCalled(onFreshToolResult);
    await executor.execute(params);
    sinon.assert.calledOnce(functionToolExecutorStub.execute);
    sinon.assert.calledOnceWithExactly(continuations.recordCheckpointToolCallResults, 'checkpoint',
      [{ providerCallId: 'call', executionStatus: 'succeeded', output: { result: 'verified' } }], authority);
    sinon.assert.calledOnceWithExactly(onFreshToolResult, {});
    sinon.assert.callOrder(continuations.recordCheckpointToolCallResults, onFreshToolResult);
    checkpoint.toolCalls[0].executionStatus = 'succeeded';
    checkpoint.toolCalls[0].output = { result: 'verified' };
    continuations.resolveToolResult.resolves(checkpoint.toolCalls[0].output);
    await executor.execute(params);
    sinon.assert.calledOnce(onFreshToolResult);
    sinon.assert.calledOnce(functionToolExecutorStub.execute);
  });

  it('claims subagent calls before side effects and persists each sibling before returning its output', async () => {
    const continuations = sandbox.createStubInstance(DefaultRunApprovalService);
    const call = { providerCallId: 'call', toolName: 'write', executionStatus: 'pending' as const };
    const checkpoint = { id: 'checkpoint', kind: 'subagent', toolCalls: [call] } as RunApprovalCheckpoint;

    continuations.getActiveCheckpointForRun.resolves(checkpoint);
    continuations.claimCheckpointToolCallsForExecution.callsFake(async () => {
      call.executionStatus = 'executing' as never;

      return [call] as never;
    });
    continuations.recordCheckpointToolCallResults.resolves(checkpoint);
    functionToolExecutorStub.execute.resolves({ saved: true });
    const coordinator = sandbox.createStubInstance(SubagentRunCoordinatorImpl);

    coordinator.assertToolAllowed.resolves();
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations, coordinator);
    const value = await executor.execute({
      toolName: 'write',
      toolArguments: {},
      providerToolCallId: 'call',
      context: { runId: 'parent', userId: 'owner', subagentCoordination: true },
    });

    expect(value).to.deep.equal({ saved: true });
    sinon.assert.callOrder(coordinator.assertToolAllowed, continuations.claimCheckpointToolCallsForExecution, functionToolExecutorStub.execute, continuations.recordCheckpointToolCallResults);
  });

  for (const voiceTaskCoordination of [undefined, true] as const)
    it(`defers a durable ${voiceTaskCoordination ? 'voice' : 'text'} subagent wait without admitting an external side effect`, async () => {
      const continuations = sandbox.createStubInstance(DefaultRunApprovalService);
      const checkpoint = {
        id: 'checkpoint',
        kind: 'subagent',
        toolCalls: [{ providerCallId: 'call', executionStatus: 'executing' }]
      } as RunApprovalCheckpoint;

      continuations.getActiveCheckpointForRun.resolves(checkpoint);
      continuations.deferCheckpointToolCalls.resolves();
      const suspension = new SubagentWaitSuspended(['child']);

      functionToolExecutorStub.execute.rejects(suspension);
      const guard = sandbox.createStubInstance(VoiceRunGuardImpl);

      guard.assertCurrent.resolves();
      const operations = sandbox.createStubInstance(VoiceToolOperationServiceImpl);
      const coordinator = sandbox.createStubInstance(SubagentRunCoordinatorImpl);

      coordinator.assertToolAllowed.resolves();
      executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, guard, operations, continuations, coordinator);

      await expect(executor.execute({
        toolName: 'subagent_wait',
        toolArguments: {},
        providerToolCallId: 'call',
        context: { runId: 'parent', userId: 'owner', subagentCoordination: true, voiceTaskCoordination },
      })).to.be.rejectedWith(SubagentWaitSuspended);
      sinon.assert.calledOnceWithExactly(continuations.deferCheckpointToolCalls, 'checkpoint', ['call']);
      sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
      sinon.assert.calledOnce(guard.assertCurrent);
      sinon.assert.notCalled(operations.begin);
    });

  it('rejects a hallucinated unselected child tool before claiming or invoking it', async () => {
    const coordinator = sandbox.createStubInstance(SubagentRunCoordinatorImpl);

    coordinator.assertToolAllowed.rejects(new AppError(403, 'Tool scope denied'));
    const continuations = sandbox.createStubInstance(DefaultRunApprovalService);

    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations, coordinator);

    await expect(executor.execute({
      toolName: 'memory_write',
      toolArguments: {},
      providerToolCallId: 'call',
      context: { runId: 'child', userId: 'owner', subagentBudget: true },
    })).to.be.rejected;
    sinon.assert.notCalled(functionToolExecutorStub.execute);
    sinon.assert.notCalled(continuations.claimCheckpointToolCallsForExecution);
  });

  it('rechecks parent cancellation after the durable claim yields and before invoking a side effect', async () => {
    const coordinator = sandbox.createStubInstance(SubagentRunCoordinatorImpl);

    coordinator.assertToolAllowed.onFirstCall().resolves();
    coordinator.assertToolAllowed.onSecondCall().rejects(new OperationCancelledError());
    const continuations = sandbox.createStubInstance(DefaultRunApprovalService);
    const call = { providerCallId: 'call', toolName: 'write', executionStatus: 'pending' };

    continuations.getActiveCheckpointForRun.resolves({ id: 'checkpoint', kind: 'subagent', toolCalls: [call] } as RunApprovalCheckpoint);
    continuations.claimCheckpointToolCallsForExecution.resolves([call] as never);
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations, coordinator);

    await expect(executor.execute({
      toolName: 'write',
      toolArguments: {},
      providerToolCallId: 'call',
      context: { runId: 'child', userId: 'owner', subagentBudget: true },
    })).to.be.rejectedWith(OperationCancelledError);
    sinon.assert.calledOnce(continuations.claimCheckpointToolCallsForExecution);
    sinon.assert.calledTwice(coordinator.assertToolAllowed);
    sinon.assert.notCalled(functionToolExecutorStub.execute);
  });

  it('rejects a stale coordinator claim before executing or recording any result', async () => {
    const continuations = {
      getActiveCheckpointForRun: sandbox.stub().resolves({
        id: 'current',
        runId: 'run',
        durableExecution: true,
        toolCalls: [{ providerCallId: 'call', toolName: 'lookup', executionStatus: 'pending' }],
      }),
      claimCheckpointToolCallsForExecution: sandbox.stub(),
      recordCheckpointToolCallResults: sandbox.stub(),
    };

    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations as never);

    await expect(executor.execute({
      toolName: 'lookup',
      toolArguments: {},
      providerToolCallId: 'call',
      context: {
        userId: 'owner',
        runId: 'run',
        checkpointClaimId: 'previous',
        execution: { durable: true, maxToolCallRounds: null },
        executionSession: { authority: { runId: 'run', ownerId: 'worker' } } as never,
      },
    })).to.be.rejectedWith(RunRecoveryRequiredError);

    sinon.assert.notCalled(functionToolExecutorStub.execute);
    sinon.assert.notCalled(continuations.claimCheckpointToolCallsForExecution);
    sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
  });

  it('preserves a trusted unresolved-workspace reason through the durable tool boundary without recording a result', async () => {
    const error = new RunRecoveryRequiredError('workspace_command_unresolved');
    const call = {
      providerCallId: 'call',
      toolName: 'workspace_exec',
      toolArgumentsHash: 'hash',
      executionStatus: 'pending'
    };
    const checkpoint = { id: 'checkpoint', runId: 'run', durableExecution: true, toolCalls: [call] };
    const continuations = {
      getActiveCheckpointForRun: sandbox.stub().resolves(checkpoint),
      hashToolArguments: sandbox.stub().returns('hash'),
      claimCheckpointToolCallsForExecution: sandbox.stub().resolves([call]),
      recordCheckpointToolCallResults: sandbox.stub(),
    };

    functionToolExecutorStub.execute.rejects(error);
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations as never);

    await expect(executor.execute({
      toolName: 'workspace_exec', toolArguments: {}, providerToolCallId: 'call',
      context: {
        userId: 'owner', runId: 'run', execution: { durable: true, maxToolCallRounds: null },
        executionSession: { authority: { runId: 'run', ownerId: 'worker' } } as never
      },
    })).to.be.rejectedWith(error);

    sinon.assert.calledOnce(functionToolExecutorStub.execute);
    sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
  });

  it('projects fresh and cached durable images from the canonical receipt without rerunning the action', async () => {
    const image = [{ type: 'input_image', image_url: `data:image/png;base64,${Buffer.alloc(40_000, 7).toString('base64')}` }];
    const canonical = [{ type: 'input_image', mediaId: 'owned-stored-image' }];
    const call = { providerCallId: 'call', toolName: 'workspace_gui_screenshot', toolArgumentsHash: 'hash', executionStatus: 'pending' };
    let saved = { id: 'checkpoint', runId: 'run', durableExecution: true, toolCalls: [call] };
    const continuations = {
      getActiveCheckpointForRun: sandbox.stub().callsFake(async () => saved), hashToolArguments: sandbox.stub().returns('hash'),
      claimCheckpointToolCallsForExecution: sandbox.stub().resolves([call]),
      recordCheckpointToolCallResults: sandbox.stub().callsFake(async (_id, results) => {
        expect(results[0].output).to.deep.equal(image);
        saved = { ...saved, toolCalls: [{ ...call, executionStatus: 'succeeded', output: canonical } as typeof call] };
        return saved;
      }),
      resolveToolResult: sandbox.stub().callsFake(async (value, userId) => {
        expect(value).to.deep.equal(canonical); expect(userId).to.equal('owner'); return image;
      }),
    };
    functionToolExecutorStub.execute.resolves(image);
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations as never);
    const params = { toolName: call.toolName, toolArguments: {}, providerToolCallId: call.providerCallId,
      context: { userId: 'owner', runId: 'run', execution: { durable: true, maxToolCallRounds: null },
        executionSession: { authority: { runId: 'run', ownerId: 'worker' } } as never } };
    expect(await executor.execute(params)).to.deep.equal(image);
    const receipt = JSON.stringify(saved);
    expect(await executor.execute(params)).to.deep.equal(image);
    expect(JSON.stringify(saved)).to.equal(receipt);
    sinon.assert.calledOnce(functionToolExecutorStub.execute);
    sinon.assert.calledOnce(continuations.recordCheckpointToolCallResults);
    sinon.assert.calledTwice(continuations.resolveToolResult);
  });

  for (const coordinated of [false, true]) {
    it(`preserves full durable output for ${coordinated ? 'coordinator persistence' : 'persistence before model projection'}`, async () => {
      const output = { text: 'x'.repeat(100_000) };
      const call = {
        providerCallId: 'call',
        toolName: 'lookup',
        toolArgumentsHash: 'hash',
        executionStatus: coordinated ? 'executing' : 'pending',
      };
      const checkpoint = { id: 'checkpoint', runId: 'run', durableExecution: true, toolCalls: [call] };
      const continuations = {
        getActiveCheckpointForRun: sandbox.stub().resolves(checkpoint),
        hashToolArguments: sandbox.stub().returns('hash'),
        claimCheckpointToolCallsForExecution: sandbox.stub().resolves([call]),
        recordCheckpointToolCallResults: sandbox.stub().resolves({ ...checkpoint,
          toolCalls: [{ ...call, executionStatus: 'succeeded', output }] }),
        resolveToolResult: sandbox.stub().callsFake(async value => value),
      };

      functionToolExecutorStub.execute.resolves(output);
      executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations as never);

      const result = await executor.execute({
        toolName: 'lookup',
        toolArguments: {},
        providerToolCallId: 'call',
        context: {
          userId: 'owner',
          runId: 'run',
          execution: { durable: true, maxToolCallRounds: null },
          executionSession: { authority: { runId: 'run', ownerId: 'worker' } } as never,
          checkpointClaimId: coordinated ? 'checkpoint' : undefined,
        },
      });

      if (coordinated) {
        sinon.assert.notCalled(continuations.recordCheckpointToolCallResults);
        expect(result).to.equal(output);
      } else {
        expect(continuations.recordCheckpointToolCallResults.firstCall.args[1][0].output).to.deep.equal(output);
        expect(result).to.have.property('truncated', true);
      }
    });
  }

  it('measures operation admission and completion separately without exposing arguments or results', async () => {
    loggerServiceStub.isDebugEnabled.returns(true);

    const clock = sandbox.useFakeTimers();

    const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

    const operations = sandbox.createStubInstance(VoiceToolOperationServiceImpl);

    operations.begin.callsFake(async () => {
      await delay(40);

      return 'operation';
    });
    operations.finish.callsFake(() => delay(30));
    functionToolExecutorStub.execute.callsFake(async () => {
      await delay(20);

      return 'private-result';
    });
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, operations);

    try {
      const executing = executor.execute({
        toolName: 'lookup',
        toolArguments: { secret: 'private-argument' },
        providerToolCallId: 'call',
        context: { userId: 'owner', runId: 'run' }
      });

      await clock.tickAsync(200);

      expect(await executing).to.equal('private-result');

      flushLatencyDiagnostics();

      const observations = loggerServiceStub.debug.args.filter(([message]) => message === 'Latency observation')
        .map(([, fields]) => fields as Record<string, unknown>).filter(fields => fields.phase === 'finished');

      for (const [stage, elapsedMs] of [['tool.operation.admit', 40], ['tool.invoke', 20], ['tool.operation.complete', 30]]) {
        const fields = observations.find(item => item.stage === stage);

        expect(fields).to.include({
          elapsedMs,
          outcome: 'completed',
          runId: 'run',
          toolCallId: 'call'
        });
      }

      expect(JSON.stringify(observations)).not.to.contain('private-argument');
      expect(JSON.stringify(observations)).not.to.contain('private-result');
      sinon.assert.callOrder(operations.begin, functionToolExecutorStub.execute, operations.finish);
    } finally {
      flushLatencyDiagnostics();
    }
  });

  describe('tool telemetry', () => {
    let metrics: sinon.SinonStubbedInstance<TelemetryMetricsService>;
    let exporter: InMemorySpanExporter;
    let provider: TracerProvider;
    const invoke = (toolName: string) => executor.execute({
      toolName, providerToolCallId: 'private-call', toolArguments: { topic: 'private-input' }, context: { userId: 'private-owner' },
    });

    beforeEach(() => {
      exporter = new InMemorySpanExporter();
      provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
      sandbox.stub(trace, 'getTracer').returns(provider.getTracer('test'));
      metrics = sandbox.createStubInstance(TelemetryMetricsService);
      metrics.isEnabled.returns(true);
      executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub,
        undefined, undefined, undefined, undefined, metrics);
    });

    afterEach(async () => { await provider.shutdown(); });

    it('names only reviewed functions in traces and keeps metrics grouped by category', async () => {
      functionToolExecutorStub.execute.resolves({ value: 'private-output' });
      const cases = [
        ['approval_safe_context_lookup', 'approval_demo'], ['approval_required_calculator', 'approval_demo'],
        ['get_video_models', 'media'], ['workspace_exec', 'workspace'], ['subagent_message', 'subagent'],
        ['web_search', 'web'], ['workspace_private', 'other'], ['personal_mcp_call_private', 'other'], ['constructor', 'other'],
      ];
      for (const [name] of cases) await invoke(name);

      const spans = exporter.getFinishedSpans();
      expect(spans).to.have.length(cases.length);
      cases.forEach(([name, category], index) => {
        expect(spans[index].name).to.equal('execute_tool');
        expect(spans[index].attributes).to.deep.equal({
          'gen_ai.operation.name': 'execute_tool', 'gaia.tool.category': category, 'gaia.outcome': 'completed',
          ...(category === 'other' ? {} : { 'gen_ai.tool.name': name }),
        });
        const labels = { category, outcome: 'completed' };
        expect(metrics.incrementCounter.getCall(index).args).to.deep.equal(['run_tool_invocations_total', 1, labels]);
        expect(metrics.recordHistogram.getCall(index).args[2]).to.deep.equal(labels);
      });
    });

    it('identifies replayed built-ins without counting another invocation', () => {
      const parent = provider.getTracer('test').startSpan('attempt');
      sandbox.stub(trace, 'getActiveSpan').returns(parent);
      executor.observeReplay('approval_required_calculator', 'succeeded');
      executor.observeReplay('subagent_private', 'failed');
      parent.end();

      expect(exporter.getFinishedSpans()[0].events.map(event => event.attributes)).to.deep.equal([
        { category: 'approval_demo', status: 'succeeded', 'gen_ai.tool.name': 'approval_required_calculator' },
        { category: 'other', status: 'failed' },
      ]);
      expect(metrics.incrementCounter.args).to.deep.equal([
        ['run_tool_replays_total', 1, { category: 'approval_demo', status: 'succeeded' }],
        ['run_tool_replays_total', 1, { category: 'other', status: 'failed' }],
      ]);
      sinon.assert.notCalled(functionToolExecutorStub.execute);
    });

    it('records GAIA error results without changing responses or interpreting custom results', async () => {
      const result = { error: 'private-error' };
      functionToolExecutorStub.execute.resolves(result);
      expect(await invoke('approval_required_calculator')).to.equal(result);
      expect(await invoke('private')).to.equal(result);

      const [failure, custom] = exporter.getFinishedSpans();
      expect(failure.status).to.deep.equal({ code: SpanStatusCode.ERROR });
      expect(failure.attributes['gaia.outcome']).to.equal('error');
      expect(custom.attributes['gaia.outcome']).to.equal('completed');
      expect(metrics.incrementCounter.firstCall.args[2]).to.deep.equal({ category: 'approval_demo', outcome: 'error' });
    });

    it('distinguishes suspension, cancellation and thrown failures without exporting the exception', async () => {
      for (const error of [new VoiceContextSuspended('task', 'hold', 'Cancelled a private event?'),
        new OperationCancelledError(), new Error('private-error')]) {
        functionToolExecutorStub.execute.rejects(error);
        await expect(invoke('get_current_weather')).to.be.rejectedWith(error);
      }
      const spans = exporter.getFinishedSpans();
      expect(spans.map(span => span.attributes['gaia.outcome'])).to.deep.equal(['suspended', 'cancelled', 'error']);
      expect(spans.map(span => span.status)).to.deep.equal([
        { code: SpanStatusCode.UNSET }, { code: SpanStatusCode.UNSET }, { code: SpanStatusCode.ERROR },
      ]);
    });
  });

  it('preserves fresh side effects when the meter fails during completion', async () => {
    const metrics = { incrementCounter: sandbox.stub().throws(new Error('Telemetry offline')) };
    const observed = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub,
      undefined, undefined, undefined, undefined, metrics as never);

    functionToolExecutorStub.execute.resolves('committed');
    const result = await observed.execute({ toolName: 'custom', toolArguments: {}, context: { userId: 'owner' } });

    expect(result).to.equal('committed');
    sinon.assert.calledOnce(functionToolExecutorStub.execute);
    sinon.assert.calledOnceWithExactly(metrics.incrementCounter, 'run_tool_invocations_total', 1,
      { category: 'other', outcome: 'completed' });
  });

  it("logs and executes a tool with its trusted context", async () => {
    functionToolExecutorStub.execute.resolves("tool result");

    const context = { userId: "user1", conversation: { id: "conv1" } };

    const result = await executor.execute({
      toolName: "toolName",
      toolArguments: JSON.stringify({ foo: "bar" }),
      context,
    });

    expect(result).to.equal("tool result");
    expect(loggerServiceStub.info.calledWith(
      "Executing trusted function tool.",
      { toolName: "toolName" },
    )).to.equal(true);
    expect(functionToolExecutorStub.execute.calledWithMatch({
      toolName: "toolName",
      toolArguments: { foo: "bar" },
      context,
    })).to.equal(true);
  });

  it('executes only after a durable voice claim and preserves uncertain failures', async () => {
    const operations = sandbox.createStubInstance(VoiceToolOperationServiceImpl);

    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, operations);

    const params = {
      toolName: 'lookup',
      toolArguments: {},
      providerToolCallId: 'call',
      context: { userId: 'owner', runId: 'run' }
    };

    operations.begin.rejects(new Error('Claim write failed'));

    await expect(executor.execute(params)).to.be.rejectedWith('Claim write failed');

    sinon.assert.notCalled(functionToolExecutorStub.execute);

    operations.begin.resolves('operation');
    functionToolExecutorStub.execute.rejects(new Error('Outcome not confirmed'));

    await expect(executor.execute(params)).to.be.rejectedWith('Outcome not confirmed');

    sinon.assert.calledWithExactly(operations.finish, 'operation', 'uncertain');
    sinon.assert.callOrder(operations.begin, functionToolExecutorStub.execute, operations.finish);
  });

  it('uses the persisted voice arguments on the initial call and after suspension', async () => {
    const continuations = sandbox.createStubInstance(DefaultRunApprovalService);
    const guard = sandbox.createStubInstance(VoiceRunGuardImpl);
    const checkpoint: RunApprovalCheckpoint = {
      id: 'checkpoint', runId: 'run', kind: 'voice_context', approvalRequestId: null,
      provider: 'openai_responses', status: 'executing', baseSnapshotRunId: 'run',
      baseMessageCount: 0, continuationDelta: [], createdAt: new Date(), updatedAt: new Date(),
      toolCalls: [{
        providerCallId: 'read', toolName: 'gmail_search',
        toolArguments: { query: 'report', providerAccountId: 'account-a' }, toolArgumentsHash: 'hash',
        argumentsPrepared: true, approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'pending'
      }],
    };
    continuations.getActiveCheckpointForRun.resolves(checkpoint);
    continuations.hashToolArguments.returns('hash');
    functionToolExecutorStub.execute.resolves({ ok: true });
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, guard, undefined, continuations);
    const params = {
      toolName: 'gmail_search', toolArguments: { query: 'report' }, providerToolCallId: 'read',
      context: { userId: 'owner', runId: 'run', voiceTaskCoordination: true as const }
    };

    await executor.execute(params);

    checkpoint.toolCalls[0].executionStatus = 'executing';

    await executor.execute(params);

    for (const call of functionToolExecutorStub.execute.getCalls())
      expect(call.args[0].toolArguments).to.deep.equal({ query: 'report', providerAccountId: 'account-a' });

    sinon.assert.calledTwice(functionToolExecutorStub.execute);
    sinon.assert.calledWithExactly(continuations.getActiveCheckpointForRun, 'run');
    expect(params.toolArguments).to.deep.equal({ query: 'report' });

    continuations.hashToolArguments.returns('changed');

    await expect(executor.execute(params)).to.be.rejectedWith('checkpoint arguments changed');

    sinon.assert.calledTwice(functionToolExecutorStub.execute);
  });

  it('preserves original voice arguments when the checkpoint has no preparation marker', async () => {
    const continuations = sandbox.createStubInstance(DefaultRunApprovalService);
    continuations.getActiveCheckpointForRun.resolves({
      id: 'checkpoint', runId: 'run', kind: 'voice_context', approvalRequestId: null,
      provider: 'openai_responses', status: 'executing', baseSnapshotRunId: 'run',
      baseMessageCount: 0, continuationDelta: [], createdAt: new Date(), updatedAt: new Date(),
      toolCalls: [{
        providerCallId: 'read', toolName: 'inspect_image',
        toolArguments: { image: { mediaId: 'image', type: 'image' } }, toolArgumentsHash: 'hash',
        approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'pending'
      }],
    });
    functionToolExecutorStub.execute.resolves({ ok: true });
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, undefined, continuations);

    const args = { image: { mediaId: 'image', type: 'image', url: 'https://example.test/current-signed-url' } };

    await executor.execute({
      toolName: 'inspect_image', toolArguments: args, providerToolCallId: 'read',
      context: { userId: 'owner', runId: 'run', voiceTaskCoordination: true }
    });

    expect(functionToolExecutorStub.execute.firstCall.args[0].toolArguments).to.equal(args);
    sinon.assert.notCalled(continuations.hashToolArguments);
  });

  it('does not repeat a completed function when saving its operation outcome fails', async () => {
    const operations = sandbox.createStubInstance(VoiceToolOperationServiceImpl);

    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, undefined, operations);
    operations.begin.resolves('operation');
    operations.finish.rejects(new Error('Database unavailable'));
    functionToolExecutorStub.execute.resolves({ ok: true });

    await expect(executor.execute({
      toolName: 'lookup',
      toolArguments: {},
      providerToolCallId: 'call',
      context: { runId: 'run', userId: 'owner' }
    })).to.be.rejectedWith('Database unavailable');

    sinon.assert.calledOnce(functionToolExecutorStub.execute);
    sinon.assert.calledWithExactly(operations.finish, 'operation', 'completed');
    sinon.assert.calledWithExactly(operations.finish, 'operation', 'uncertain');
  });

  it('rejects a correction accepted during claim persistence without invoking or marking the action uncertain', async () => {
    const operations = sandbox.createStubInstance(VoiceToolOperationServiceImpl);
    const guard = sandbox.createStubInstance(VoiceRunGuardImpl);

    operations.begin.resolves('operation');
    guard.assertCurrent.onFirstCall().resolves();
    guard.assertCurrent.onSecondCall().rejects(new AppError(409, 'Task superseded', { code: 'voice_task_superseded' }));
    executor = new DefaultToolExecutor(functionToolExecutorStub, loggerServiceStub, guard, operations);

    await expect(executor.execute({
      toolName: 'lookup',
      toolArguments: {},
      providerToolCallId: 'call',
      context: { runId: 'run', userId: 'owner' }
    })).to.be.rejectedWith('Task superseded');

    sinon.assert.notCalled(functionToolExecutorStub.execute);
    sinon.assert.calledOnceWithExactly(operations.finish, 'operation', 'not_executed');
  });

  it("handles an empty string result", async () => {
    functionToolExecutorStub.execute.resolves("");

    const result = await executor.execute({
      toolName: "toolName",
      toolArguments: JSON.stringify({ foo: "bar" }),
      context: { userId: "user1" },
    });

    expect(result).to.equal("Function tool executed successfully, no response...");
  });

  it("throws if the tool result is missing", async () => {
    functionToolExecutorStub.execute.resolves(undefined);

    await expect(executor.execute({
      toolName: "toolName",
      toolArguments: JSON.stringify({ foo: "bar" }),
      context: { userId: "user1" },
    })).to.be.rejectedWith("Failed to execute function toolName");
  });

  it("logs and rethrows tool errors", async () => {
    functionToolExecutorStub.execute.rejects(new Error("fail"));

    await expect(executor.execute({
      toolName: "toolName",
      toolArguments: JSON.stringify({ foo: "bar" }),
      context: { userId: "user1" },
    })).to.be.rejectedWith("fail");

    expect(loggerServiceStub.error.calledWithMatch(
      "Function tool execution failed.",
      { toolName: "toolName", category: "Error" },
    )).to.equal(true);
  });

  it("rejects invalid JSON before executing the tool", async () => {
    functionToolExecutorStub.execute.resolves("tool result");

    const context = { userId: "user1" };
    let failure: unknown;

    try {
      await executor.execute({
        toolName: "toolName",
        toolArguments: "{invalid json}",
        context,
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(ToolExecutionFailure);
    expect(failure).to.include({
      code: "invalid_tool_arguments",
      retryable: true,
      outcome: "not_executed",
    });
    expect(loggerServiceStub.warn.calledWithMatch(
      "Tool arguments could not be parsed.",
      { toolName: "toolName", category: "invalid_tool_arguments" },
    )).to.equal(true);
    sinon.assert.notCalled(functionToolExecutorStub.execute);
  });

  it("preserves already-parsed provider argument objects", async () => {
    functionToolExecutorStub.execute.resolves("tool result");

    const toolArguments = { query: "weather" };

    const result = await executor.execute({
      toolName: "toolName",
      toolArguments,
      context: { userId: "user1" },
    });

    expect(result).to.equal("tool result");
    expect(functionToolExecutorStub.execute.firstCall.args[0].toolArguments).to.equal(toolArguments);
  });

  it("adds image data to the legacy video tool argument context", async () => {
    functionToolExecutorStub.execute.resolves("tool result");

    const imageData = { img: "data" };

    const result = await executor.execute({
      toolName: "generate_video",
      toolArguments: JSON.stringify({ foo: "bar" }),
      context: { userId: "user1", conversation: { id: "conv1" } },
      imageData,
    });

    expect(result).to.equal("tool result");

    const callArgs = functionToolExecutorStub.execute.getCall(0).args[0];

    expect(callArgs.toolArguments._context.imageData).to.equal(imageData);
  });

  it("keeps image data out of model arguments for other tool functions", async () => {
    functionToolExecutorStub.execute.resolves("tool result");

    const imageData = { img: "data" };
    const toolArguments = Object.freeze({ query: "weather" });

    await executor.execute({ toolName: "lookup", toolArguments, context: { userId: "owner" }, imageData });

    const call = functionToolExecutorStub.execute.firstCall.args[0];

    expect(call.toolArguments).to.equal(toolArguments);
    expect(call.toolArguments).not.to.have.property("_context");
    expect(call.imageData).to.equal(imageData);
  });
});
