import { freshWorkspaceCommandClaim, markWorkspaceGuiControlBeforeSend } from '../../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { WorkspaceGuiControlError } from '../../../../../../modules/workspaces/domain/models/WorkspaceGuiControl.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { performance } from 'node:perf_hooks';
import { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { WorkspaceRunAppServiceImpl } from '../../../../../../modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { LocalSocketInvocationRouter } from '../../../../../../infrastructure/routing/LocalSocketInvocationRouter.js';
import { workspaceCommandId } from '../../../../../../shared/utils/workspaceCommandIdentity.js';
import { WorkspaceGuiToolService } from './WorkspaceGuiToolService.js';
import { WorkspaceGuiTool } from './WorkspaceGuiTool.js';
import { ZodError } from 'zod';
import { RunRecoveryRequiredError } from '../../../../../domain/errors/RunRecoveryRequiredError.js';
import { WorkspaceCapacityFullError } from '../../../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
import { WorkspaceCapabilityUnavailableError } from '../../../../../../shared/domain/errors/WorkspaceCapabilityUnavailableError.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';
import { WorkspaceGuiInputDispatcher } from '../../../../../../modules/workspaces/application/services/gui/WorkspaceGuiInputDispatcher.js';
import { MachineRouteUnavailableError } from '../../../../../../shared/domain/errors/MachineRouteUnavailableError.js';

describe('Workspace GUI journal recovery', () => {
  const context = { userId: 'owner', runId: 'parent', execution: { durable: true },
    invocation: { providerToolCallId: 'call', functionName: 'workspace_gui_click' } } as ToolExecutionContext;
  let service: WorkspaceGuiToolService;
  let workspaces: sinon.SinonStubbedInstance<WorkspaceRunAppServiceImpl>;
  let router: sinon.SinonStubbedInstance<LocalSocketInvocationRouter>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let gui: sinon.SinonStubbedInstance<WorkspaceGuiInputDispatcher>;

  beforeEach(() => {
    workspaces = sinon.createStubInstance(WorkspaceRunAppServiceImpl);
    workspaces.requireActiveRun.resolves({ id: 'workspace', userId: 'owner', parentRunId: 'parent', generation: 3,
      gui: true, durable: true } as Awaited<ReturnType<typeof workspaces.requireActiveRun>>);
    workspaces.readGuiControlWaitAuthority.callsFake(async (...args) => ({ run: await workspaces.requireActiveRun(...args) }));
    router = sinon.createStubInstance(LocalSocketInvocationRouter);
    router.isConnected.resolves(true);
    const logger: LoggerService = { debug() {}, info() {}, warn() {}, error() {} };
    config = sinon.createStubInstance(ConfigService);
    gui = sinon.createStubInstance(WorkspaceGuiInputDispatcher);
    service = new WorkspaceGuiToolService(workspaces, config, router, logger, gui);
  });
  afterEach(() => sinon.restore());

  for (const kind of ['type', 'screenshot'] as const) {
    it(`settles ${kind} human-control refusal only with authentic fresh claim and precise pre-router provenance`, async () => {
      const name = kind === 'type' ? 'workspace_gui_type' : 'workspace_gui_screenshot';
      const args = kind === 'type' ? { runId: 'workspace', text: 'denied' } : { runId: 'workspace' };
      for (const state of ['fresh', 'legacy', 'post-send'] as const) {
        const callContext = { ...context, invocation: { providerToolCallId: 'held', functionName: name },
          workspaceGuiFreshClaim: state === 'legacy' ? undefined : freshWorkspaceCommandClaim('checkpoint', 'parent', 'owner',
            { providerCallId: 'held', toolName: name, toolArguments: args, executionStatus: 'executing' }) };
        const error = new WorkspaceGuiControlError('control_conflict');
        if (state !== 'post-send') markWorkspaceGuiControlBeforeSend(error);
        gui.dispatchForRun.rejects(error); gui.observeForRun.rejects(error);
        const result = kind === 'type' ? service.type('workspace', 'denied', callContext) : service.screenshot('workspace', callContext);
        await assert.rejects(result, failure => state === 'fresh'
          ? failure instanceof ToolExecutionFailure && failure.code === 'workspace_gui_control_held' && failure.outcome === 'not_executed'
          : failure instanceof RunRecoveryRequiredError);
        sinon.assert.notCalled(router.invoke);
      }
    });
  }

  it('routes handback wait only to the bound backend control owner without dispatching a guest action', async () => {
    const result = { status: 'run_control' as const, generation: 3, epoch: 5, revision: 9 };
    gui.waitForRunControl.resolves(result);
    assert.deepEqual(await service.wait('workspace', 300_000, context, 'run_control'), result);
    sinon.assert.calledOnce(gui.waitForRunControl);
    assert.deepEqual(gui.waitForRunControl.firstCall.args[0],
      { workspaceId: 'workspace', userId: 'owner', parentRunId: 'parent', generation: 3 });
    assert(gui.waitForRunControl.firstCall.args[1] > 0 && gui.waitForRunControl.firstCall.args[1] <= 300_000);
    assert(gui.waitForRunControl.firstCall.args[2] instanceof AbortSignal);
    sinon.assert.notCalled(gui.observeForRun);
    sinon.assert.notCalled(gui.dispatchForRun);
    sinon.assert.notCalled(router.invoke);
  });

  it('passes the locally verified allocation pin into observation before any route-dependent lookup', async () => {
    const run = { id: 'workspace',userId: 'owner',parentRunId: 'parent',generation: 3,gui: true,durable: true } as Awaited<ReturnType<typeof workspaces.requireActiveRun>>;
    const authority = { run,machine: { machineId: 'machine',computerId: 'computer',userId: 'owner',assignmentGeneration: 1,credentialEpoch: 2,
      publicKeySha256: 'a'.repeat(64),architecture: 'linux/amd64',ensureOperationId: 'ensure',ensureRequestDigest: 'b'.repeat(64) } };
    workspaces.readGuiControlWaitAuthority.resolves(authority);
    workspaces.requireActiveRun.rejects(new MachineRouteUnavailableError());
    gui.waitForRunControl.resolves({ status: 'run_control',generation: 3,epoch: 3,revision: 3 });
    assert.equal((await service.wait('workspace',5000,context,'run_control') as { status: string }).status,'run_control');
    sinon.assert.calledOnceWithExactly(workspaces.readGuiControlWaitAuthority,'workspace','owner','parent');
    sinon.assert.notCalled(workspaces.requireActiveRun);
    assert.deepEqual(gui.waitForRunControl.firstCall.args[3],authority);
    sinon.assert.notCalled(router.invoke); sinon.assert.notCalled(gui.dispatchForRun);
  });

  it('refuses an empty authority from configured composition without falling back to route authorization', async () => {
    workspaces.readGuiControlWaitAuthority.callsFake(async () => undefined as never);
    await assert.rejects(service.wait('workspace',1000,context,'run_control'), error =>
      error instanceof ToolExecutionFailure && error.code === 'workspace_gui_control_wait_unavailable'
      && error.publicMessage === 'GUI control handback could not be verified.');
    sinon.assert.notCalled(workspaces.requireActiveRun);
    sinon.assert.notCalled(gui.waitForRunControl);
    sinon.assert.notCalled(router.invoke);
  });

  it('bounds the first authority lookup and never enters control observation when that lookup settles late', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const monotonic = sinon.stub(performance, 'now').callsFake(() => clock.now);
    let release!: (run: Awaited<ReturnType<typeof workspaces.requireActiveRun>>) => void;
    workspaces.requireActiveRun.returns(new Promise(resolve => { release = resolve; }));
    try {
      const waiting = service.wait('workspace', 1000, context, 'run_control');
      await clock.tickAsync(1000);
      assert.deepEqual(await waiting, { status: 'timed_out' });
      release({ id: 'workspace', userId: 'owner', parentRunId: 'parent', generation: 3,
        gui: true, durable: true } as Awaited<ReturnType<typeof workspaces.requireActiveRun>>);
      await clock.tickAsync(0);
      sinon.assert.notCalled(gui.waitForRunControl);
      sinon.assert.notCalled(router.invoke);
    } finally { monotonic.restore(); clock.restore(); }
  });

  it('passes only the original remaining budget after a delayed authority lookup', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const monotonic = sinon.stub(performance, 'now').callsFake(() => clock.now);
    let release!: (run: Awaited<ReturnType<typeof workspaces.requireActiveRun>>) => void;
    workspaces.requireActiveRun.returns(new Promise(resolve => { release = resolve; }));
    gui.waitForRunControl.resolves({ status: 'run_control', generation: 3, epoch: 5, revision: 9 });
    try {
      const waiting = service.wait('workspace', 1000, context, 'run_control');
      await clock.tickAsync(250);
      release({ id: 'workspace', userId: 'owner', parentRunId: 'parent', generation: 3,
        gui: true, durable: true } as Awaited<ReturnType<typeof workspaces.requireActiveRun>>);
      await clock.tickAsync(0);
      assert.equal((await waiting as { status: string }).status, 'run_control');
      assert.equal(gui.waitForRunControl.firstCall.args[1], 750);
    } finally { monotonic.restore(); clock.restore(); }
  });

  it('returns bounded handback timeout as an observation and preserves the original timed GUI wait', async () => {
    gui.waitForRunControl.resolves({ status: 'timed_out' });
    assert.deepEqual(await service.wait('workspace', 1000, context, 'run_control'), { status: 'timed_out' });
    gui.observeForRun.resolves({ id: 'delay', action: 'gui_wait', success: true, payload: { waited: 250 } });
    assert.deepEqual(await service.wait('workspace', 250, context), { waited: 250 });
    sinon.assert.calledOnceWithExactly(gui.observeForRun,
      { workspaceId: 'workspace', userId: 'owner', parentRunId: 'parent', generation: 3 },
      { providerToolCallId: 'call', action: 'gui_wait', payload: { ms: 250 }, timeoutMs: 5250, abortSignal: undefined });
  });

  it('refuses invalid or unbound handback waits before dispatch and preserves caller cancellation', async () => {
    for (const ms of [0, 300_001, 1.5]) {
      await assert.rejects(service.wait('workspace', ms, context, 'run_control'), error =>
        error instanceof ToolExecutionFailure && error.outcome === 'not_executed');
    }
    await assert.rejects(service.wait('workspace', 1000, { ...context, runId: undefined }, 'run_control'), error =>
      error instanceof ToolExecutionFailure && error.outcome === 'not_executed');
    sinon.assert.notCalled(workspaces.requireActiveRun);
    const abort = new AbortController(), reason = new Error('Original Run cancelled');
    abort.abort(reason);
    await assert.rejects(service.wait('workspace', 1000, { ...context, abortSignal: abort.signal }, 'run_control'), error => error === reason);
    gui.waitForRunControl.rejects(new Error('private backend details'));
    await assert.rejects(service.wait('workspace', 1000, context, 'run_control'), error => {
      assert(error instanceof ToolExecutionFailure);
      assert.equal(error.outcome, 'not_executed');
      assert(!error.message.includes('private'));
      return true;
    });
    sinon.assert.notCalled(router.invoke);
  });

  it('declares GUI capability intent even when the configured image is an opaque digest', async () => {
    const image = `sha256:${'a'.repeat(64)}`;
    config.getOptionalString.withArgs('workspace-executor.guiImage').returns(image);
    workspaces.startRun.resolves({ run: { id: 'workspace', runnerImage: image, runnerProvider: 'docker' } } as Awaited<ReturnType<typeof workspaces.startRun>>);
    await service.startGuiRun('owner', 'conversation', context);
    assert.equal(workspaces.startRun.firstCall.args[0].requiresGui, true);
    assert.equal(workspaces.startRun.firstCall.args[0].runnerImage, image);
    assert.equal(workspaces.startRun.firstCall.args[0].parentRunId, 'parent');
  });

  it('reports an authenticated capacity refusal before the GUI workspace was admitted', async () => {
    workspaces.startRun.rejects(new WorkspaceCapacityFullError());
    await assert.rejects(service.startGuiRun('owner', 'conversation', context), {
      code: 'computer_capacity_full', outcome: 'not_executed', retryable: false,
    });
  });

  it('reports only a typed pre-effect capability refusal as not executed', async () => {
    workspaces.startRun.rejects(new WorkspaceCapabilityUnavailableError('gui'));
    await assert.rejects(service.startGuiRun('owner', 'conversation', context), error => {
      assert(error instanceof ToolExecutionFailure);
      assert.equal(error.code, 'workspace_gui_unavailable');
      assert.equal(error.outcome, 'not_executed');
      assert.equal(error.retryable, false);
      return true;
    });
  });

  for (const error of [new Error('Workspace profile does not support GUI execution'), new RunRecoveryRequiredError()]) {
    it(`preserves ${error.name} uncertainty rather than inferring refusal from its message`, async () => {
      workspaces.startRun.rejects(error);
      await assert.rejects(service.startGuiRun('owner', 'conversation', context), actual => actual === error);
    });
  }

  it('routes a durable click through shared controller authority with its original Run invocation identity', async () => {
    const commandId = workspaceCommandId('parent', 'call', 'gui_click');
    gui.dispatchForRun.resolves({ id: commandId, action: 'gui_click', success: true, payload: { clicked: true } });
    assert.deepEqual(await service.click('workspace', 1, 2, 1, context), { clicked: true });
    sinon.assert.calledOnceWithExactly(gui.dispatchForRun,
      { workspaceId: 'workspace', userId: 'owner', parentRunId: 'parent', generation: 3 },
      { providerToolCallId: 'call', action: 'gui_click', payload: { x: 1, y: 2, button: 1 }, timeoutMs: 10000, abortSignal: undefined });
    sinon.assert.notCalled(router.invoke);
  });

  it('rejects explicit null pointer arguments before dispatch and applies defaults only to omissions', async () => {
    const functions = new WorkspaceGuiTool(service).getFunctions();
    const click = functions.find(spec => spec.schema.name === 'workspace_gui_click')!.handler;
    const scroll = functions.find(spec => spec.schema.name === 'workspace_gui_scroll')!.handler;
    const args = { runId: 'workspace', x: 1, y: 2 };
    const scrollContext = { ...context, invocation: { ...context.invocation!, functionName: 'workspace_gui_scroll' } };

    await assert.rejects(async () => click({ ...args, button: null }, 'owner', undefined, context), ZodError);
    await assert.rejects(async () => scroll({ ...args, scroll_x: null, scroll_y: 50 }, 'owner', undefined, scrollContext), ZodError);
    await assert.rejects(async () => scroll({ ...args, scroll_x: -50, scroll_y: null }, 'owner', undefined, scrollContext), ZodError);
    sinon.assert.notCalled(gui.dispatchForRun);
    sinon.assert.notCalled(router.invoke);

    gui.dispatchForRun.resolves({ id: 'accepted', action: 'gui_scroll', success: true });
    await scroll({ ...args, scroll_y: 50 }, 'owner', undefined, scrollContext);
    assert.deepEqual(gui.dispatchForRun.firstCall.args[1].payload, { x: 1, y: 2, scroll_x: 0, scroll_y: 50 });
  });

  it('preserves unknown outcomes and rejects non-journal executors', async () => {
    gui.dispatchForRun.rejects(new Error('reply lost'));
    await assert.rejects(service.click('workspace', 1, 2, 1, context), error => {
      assert(error instanceof RunRecoveryRequiredError);
      assert.equal(error.reason, 'workspace_command_unresolved');
      return true;
    });
    sinon.assert.calledOnce(gui.dispatchForRun);
    sinon.assert.notCalled(router.invoke);
    workspaces.requireActiveRun.resolves({ durable: false } as Awaited<ReturnType<typeof workspaces.requireActiveRun>>);
    router.invoke.resetHistory();
    await assert.rejects(service.click('legacy', 1, 2, 1, context), /journal-backed/);
    sinon.assert.notCalled(router.invoke);
  });

  it('uses actual durable workspace state even when the caller does not advertise durable execution', async () => {
    gui.dispatchForRun.resolves({ id: 'original', action: 'gui_click', success: true, payload: { clicked: true } });
    await service.click('workspace', 1, 2, 1, { ...context, execution: undefined });
    sinon.assert.calledOnce(gui.dispatchForRun); sinon.assert.notCalled(router.invoke);
  });

  it('refuses unavailable shared composition without falling back to a raw durable socket invocation', async () => {
    const unmounted = new WorkspaceGuiToolService(workspaces, config, router, { info() {}, debug() {}, warn() {}, error() {} });
    await assert.rejects(unmounted.click('workspace', 1, 2, 1, context), error => {
      assert(error instanceof RunRecoveryRequiredError); assert.equal(error.reason, 'workspace_command_unresolved'); return true;
    });
    sinon.assert.notCalled(router.invoke);
  });

  it('preserves resumed invocation uncertainty when current GUI generation or capability cannot be proved', async () => {
    for (const changed of [{ generation: undefined }, { generation: 0 }, { gui: false }]) {
      workspaces.requireActiveRun.resolves({ id: 'workspace', userId: 'owner', parentRunId: 'parent', durable: true,
        gui: true, generation: 3, ...changed } as Awaited<ReturnType<typeof workspaces.requireActiveRun>>);
      await assert.rejects(service.click('workspace', 1, 2, 1, context), error => {
        assert(error instanceof RunRecoveryRequiredError); assert.equal(error.reason, 'workspace_command_unresolved'); return true;
      });
    }
    sinon.assert.notCalled(gui.dispatchForRun); sinon.assert.notCalled(router.invoke);
  });

  it('delivers screenshots through the authenticated shared observation path', async () => {
    gui.observeForRun.resolves({ id: 'original', action: 'gui_screenshot', success: true, payload: { image: 'cGl4ZWxz' } });
    assert.deepEqual(await service.screenshot('workspace', context),
      [{ type: 'input_image', detail: 'high', image_url: 'data:image/png;base64,cGl4ZWxz' }]);
    sinon.assert.calledOnce(gui.observeForRun); sinon.assert.notCalled(gui.dispatchForRun); sinon.assert.notCalled(router.invoke);
  });

  it('preserves explicit original terminal failure without exposing executor diagnostics or replaying input', async () => {
    gui.dispatchForRun.resolves({ id: 'original', action: 'gui_click', success: false, error: 'private executor details' });
    await assert.rejects(service.click('workspace', 1, 2, 1, context), error => {
      assert(error instanceof ToolExecutionFailure); assert.equal(error.code, 'workspace_gui_action_failed');
      assert(!error.message.includes('private')); return true;
    });
    sinon.assert.calledOnce(gui.dispatchForRun); sinon.assert.notCalled(router.invoke);
  });

  it('preserves existing ephemeral GUI invocation behavior', async () => {
    workspaces.requireActiveRun.resolves({ durable: false } as Awaited<ReturnType<typeof workspaces.requireActiveRun>>);
    router.invoke.resolves({ clicked: true });
    assert.deepEqual(await service.click('legacy', 1, 2, 1, { ...context, execution: undefined }), { clicked: true });
    sinon.assert.calledOnce(router.invoke); sinon.assert.notCalled(gui.dispatchForRun);
  });
});
