import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { WorkspaceCommandRecoveryService } from './WorkspaceCommandRecoveryService.js';
import type { WorkspaceRun } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { LocalSocketInvocationRouter } from '../../../../infrastructure/routing/LocalSocketInvocationRouter.js';
import { workspaceCommandHash, workspaceCommandId } from '../../../../shared/utils/workspaceCommandIdentity.js';
import { WorkspaceGuiInputDispatcher } from './gui/WorkspaceGuiInputDispatcher.js';

describe('Workspace command recovery', () => {
  const input = {
    userId: 'owner', parentRunId: 'parent', providerToolCallId: 'provider-call',
    toolName: 'workspace_exec', argumentsJson: JSON.stringify({ runId: 'workspace', command: 'echo recorded' }),
  };
  let run: WorkspaceRun;
  let router: sinon.SinonStubbedInstance<LocalSocketInvocationRouter>;
  let recovery: WorkspaceCommandRecoveryService;
  let gui: sinon.SinonStubbedInstance<WorkspaceGuiInputDispatcher>;

  beforeEach(() => {
    run = {
      id: 'workspace', userId: 'owner', parentRunId: 'parent', status: 'running',
      durable: true, gui: true, generation: 3, runnerImage: 'sha256:fixture', runnerProvider: 'docker', createdAt: new Date(),
    };
    const repository = { findById: async () => run };
    router = sinon.createStubInstance(LocalSocketInvocationRouter);
    router.isConnected.resolves(true);
    gui = sinon.createStubInstance(WorkspaceGuiInputDispatcher);
    recovery = new WorkspaceCommandRecoveryService(repository, router, () => gui);
  });

  afterEach(() => sinon.restore());

  it('cannot substitute a completed legacy gui_wait receipt for backend human handback observation', async () => {
    const commandId = workspaceCommandId(input.parentRunId, input.providerToolCallId, 'gui_wait');
    router.invoke.resolves({ status: 'completed', requestHash: workspaceCommandHash('gui_wait', { ms: 1000 }),
      response: { id: commandId, action: 'gui_wait', success: true, payload: { waited: 1000 } } });
    assert.deepEqual(await recovery.reconcile({ ...input, toolName: 'workspace_gui_wait',
      argumentsJson: JSON.stringify({ runId: 'workspace', ms: 1000, until: 'run_control' }) }), { status: 'unknown' });
    sinon.assert.notCalled(router.invoke);
    sinon.assert.notCalled(gui.recoverForRun);
  });

  it('returns only the exact completed result and never dispatches the action again', async () => {
    const commandId = workspaceCommandId('parent', 'provider-call', 'exec');
    const requestHash = workspaceCommandHash('exec', { command: 'echo recorded' });
    router.invoke.resolves({
      status: 'completed', requestHash,
      response: { id: commandId, action: 'exec', success: true, payload: { stdout: 'recorded' } },
    });

    assert.deepEqual(await recovery.reconcile(input), { status: 'completed', executionStatus: 'succeeded', output: { stdout: 'recorded' } });
    sinon.assert.calledOnce(router.invoke);
    assert.equal(router.invoke.firstCall.args[0].action, 'command_status');
    assert.deepEqual(router.invoke.firstCall.args[0].payload, { commandId, requestHash });
  });

  it('refuses other owners, other controlling Runs, stopped compute and malformed arguments', async () => {
    for (const changed of [{ userId: 'other' }, { parentRunId: 'other' }, { argumentsJson: 'invalid' }]) {
      assert.deepEqual(await recovery.reconcile({ ...input, ...changed }), { status: 'unknown' });
    }

    run.status = 'retained';
    assert.deepEqual(await recovery.reconcile(input), { status: 'unknown' });
    sinon.assert.notCalled(router.invoke);
  });

  it('keeps mismatched and uncertain journal records unresolved', async () => {
    const commandId = workspaceCommandId('parent', 'provider-call', 'exec');
    const requestHash = workspaceCommandHash('exec', { command: 'echo recorded' });
    const response = { id: commandId, action: 'exec', success: true, payload: 'result' };

    for (const record of [
      { status: 'outcome_unknown', requestHash, response },
      { status: 'completed', requestHash: 'different', response },
      { status: 'completed', requestHash, response: { ...response, id: 'different' } },
    ]) {
      router.invoke.resolves(record);
      assert.deepEqual(await recovery.reconcile(input), { status: 'unknown' });
    }
  });

  it('preserves fetch guidance for an exact push refusal after restart, without replaying the push', async () => {
    const action = 'git_push', toolName = 'workspace_git_push';
    const payload = { repoUrl: 'https://github.com/example/repo', branch: 'main', cwd: 'repo' };
    const argumentsJson = JSON.stringify({ ...payload, runId: 'workspace' });
    const id = workspaceCommandId(input.parentRunId, input.providerToolCallId, action);
    const requestHash = workspaceCommandHash(action, payload);
    const error = 'Remote branch objects unavailable. Run workspace_git_fetch before retrying the push.';
    const response = { id, action, success: false, error };
    router.invoke.resolves({ status: 'completed', requestHash, response });
    assert.deepEqual(await recovery.reconcile({ ...input, toolName, argumentsJson }), {
      status: 'completed', executionStatus: 'failed', output: { error, code: 'managed_git_remote_refused' },
    });
    sinon.assert.calledOnce(router.invoke);
    assert.equal(router.invoke.firstCall.args[0].action, 'command_status');
    router.invoke.resolves({ status: 'completed', requestHash, response: { ...response, payload: null } });
    assert.deepEqual(await recovery.reconcile({ ...input, toolName, argumentsJson }), {
      status: 'completed', executionStatus: 'failed', output: { error: 'Workspace command failed', code: 'workspace_command_failed' },
    });
  });

  it('imports a proven failed outcome without replaying it or exposing raw executor errors', async () => {
    const commandId = workspaceCommandId('parent', 'provider-call', 'exec');
    const requestHash = workspaceCommandHash('exec', { command: 'echo recorded' });
    router.invoke.resolves({
      status: 'completed', requestHash,
      response: { id: commandId, action: 'exec', success: false, error: 'Sensitive executor diagnostics' },
    });

    assert.deepEqual(await recovery.reconcile(input), {
      status: 'completed', executionStatus: 'failed',
      output: { error: 'Workspace command failed', code: 'workspace_command_failed' },
    });
    sinon.assert.calledOnce(router.invoke);
  });

  for (const async of [false, true]) {
    it(`recovers full completed nonzero ${async ? 'async' : 'sync'} shell output after a worker interruption`, async () => {
      const payload = { command: 'node --test test/*.test.ts', ...(async ? { async: true } : {}) };
      const commandId = workspaceCommandId('parent', 'provider-call', 'exec');
      const output = { stdout: '2 failed tests', stderr: 'assertion details', exitCode: 1, signal: null,
        timedOut: false, cancelled: false, stdoutTruncated: false, stderrTruncated: false };
      const response = { id: commandId, action: 'exec', success: false, payload: output, error: 'Shell command exited with code 1' };
      router.invoke.resolves({ status: 'completed', requestHash: workspaceCommandHash('exec', payload), response });
      assert.deepEqual(await recovery.reconcile({ ...input, argumentsJson: JSON.stringify({ runId: 'workspace', ...payload }) }), {
        status: 'completed', executionStatus: 'succeeded',
        output: async ? { commandId, status: 'completed', response } : output,
      });
      sinon.assert.calledOnce(router.invoke);
      assert.equal(router.invoke.firstCall.args[0].action, 'command_status');
    });
  }

  it('preserves the asynchronous command ID when recovering a completed shell result', async () => {
    const payload = { command: 'echo finished', async: true };
    const commandId = workspaceCommandId('parent', 'provider-call', 'exec');
    const response = { id: commandId, action: 'exec', success: true, payload: { stdout: 'finished' } };
    router.invoke.resolves({ status: 'completed', requestHash: workspaceCommandHash('exec', payload), response });

    assert.deepEqual(await recovery.reconcile({ ...input, argumentsJson: JSON.stringify({ runId: 'workspace', ...payload }) }), {
      status: 'completed', executionStatus: 'succeeded', output: { commandId, status: 'completed', response },
    });
    sinon.assert.calledOnce(router.invoke);
  });

  it('preserves GUI defaults and screenshot tool output when reconciling recorded commands', async () => {
    const args = { runId: 'workspace', x: 10, y: 20 };
    const commandId = workspaceCommandId('parent', 'provider-call', 'gui_click');
    gui.recoverForRun.resolves({ id: commandId, action: 'gui_click', success: true, payload: { clicked: true } });
    assert.equal((await recovery.reconcile({ ...input, toolName: 'workspace_gui_click', argumentsJson: JSON.stringify(args) })).status, 'completed');
    assert.deepEqual(gui.recoverForRun.firstCall.args,
      [{ workspaceId: 'workspace', userId: 'owner', parentRunId: 'parent', generation: 3 },
        { providerToolCallId: 'provider-call', action: 'gui_click', payload: { x: 10, y: 20, button: 1 }, timeoutMs: 5000, abortSignal: undefined }]);

    gui.recoverForRun.resolves({ id: workspaceCommandId('parent', 'provider-call', 'gui_screenshot'),
      action: 'gui_screenshot', success: true, payload: { image: 'cGl4ZWxz' } });
    assert.deepEqual(await recovery.reconcile({ ...input, toolName: 'workspace_gui_screenshot' }), {
      status: 'completed', executionStatus: 'succeeded',
      output: [{ type: 'input_image', detail: 'high', image_url: 'data:image/png;base64,cGl4ZWxz' }],
    });
    sinon.assert.notCalled(router.invoke); sinon.assert.notCalled(gui.dispatchForRun); sinon.assert.notCalled(gui.observeForRun);
  });

  it('keeps GUI recovery closed without the composed shared service and never uses raw router fallback', async () => {
    const unmounted = new WorkspaceCommandRecoveryService({ findById: async () => run }, router);
    assert.deepEqual(await unmounted.reconcile({ ...input, toolName: 'workspace_gui_screenshot' }), { status: 'unknown' });
    sinon.assert.notCalled(router.invoke);
  });

  it('resolves the GUI factory lazily and preserves unknown original results without resubmitting input', async () => {
    const factory = sinon.spy(() => gui);
    const lazy = new WorkspaceCommandRecoveryService({ findById: async () => run }, router, factory);
    sinon.assert.notCalled(factory); gui.recoverForRun.resolves(null);
    assert.deepEqual(await lazy.reconcile({ ...input, toolName: 'workspace_gui_click',
      argumentsJson: JSON.stringify({ runId: 'workspace', x: 1, y: 2 }) }), { status: 'unknown' });
    sinon.assert.calledOnce(factory); sinon.assert.notCalled(gui.dispatchForRun); sinon.assert.notCalled(router.invoke);
  });

  it('recovers published artifacts with the normal file result shape without publishing again', async () => {
    const artifacts = [{ path: 'artifacts/result.txt' }];
    const commandId = workspaceCommandId('parent', 'provider-call', 'publish_artifacts');
    router.invoke.resolves({
      status: 'completed', requestHash: workspaceCommandHash('publish_artifacts', { artifacts }),
      response: { id: commandId, action: 'publish_artifacts', success: true, payload: { artifacts: [{ mediaId: 'published' }] } },
    });

    assert.deepEqual(await recovery.reconcile({
      ...input, toolName: 'workspace_artifacts_publish', argumentsJson: JSON.stringify({ runId: 'workspace', artifacts }),
    }), {
      status: 'completed', executionStatus: 'succeeded', output: { artifacts: [{ type: 'file', mediaId: 'published' }] },
    });
    sinon.assert.calledOnce(router.invoke);
    assert.equal(router.invoke.firstCall.args[0].action, 'command_status');
  });

  for (const [toolName, action] of [
    ['workspace_command_status', 'exec_status'],
    ['workspace_command_output', 'exec_output'],
    ['workspace_command_cancel', 'exec_cancel'],
  ]) {
    it(`recovers the recorded ${toolName} result without dispatching it again`, async () => {
      const payload = { commandId: 'background-command' };
      const id = workspaceCommandId('parent', 'provider-call', action);
      router.invoke.resolves({
        status: 'completed', requestHash: workspaceCommandHash(action, payload),
        response: { id, action, success: true, payload: { commandId: payload.commandId, status: 'running' } },
      });

      assert.deepEqual(await recovery.reconcile({
        ...input, toolName, argumentsJson: JSON.stringify({ runId: 'workspace', ...payload }),
      }), {
        status: 'completed', executionStatus: 'succeeded', output: { commandId: payload.commandId, status: 'running' },
      });
      sinon.assert.calledOnce(router.invoke);
      assert.equal(router.invoke.firstCall.args[0].action, 'command_status');
    });
  }

  for (const [toolName, action] of [['workspace_command_status', 'exec_status'], ['workspace_command_output', 'exec_output']]) {
    it(`can safely observe ${toolName} again when its previous read was interrupted`, async () => {
      const payload = { commandId: 'background-command' };
      const requestHash = workspaceCommandHash(action, payload);
      const observed = { commandId: payload.commandId, status: 'completed', response: { payload: { stdout: 'finished' } } };
      router.invoke.onFirstCall().resolves({ status: 'outcome_unknown', requestHash });
      router.invoke.onSecondCall().resolves(observed);

      assert.deepEqual(await recovery.reconcile({
        ...input, toolName, argumentsJson: JSON.stringify({ runId: 'workspace', ...payload }),
      }), { status: 'completed', executionStatus: 'succeeded', output: observed });
      sinon.assert.calledTwice(router.invoke);
      assert.deepEqual(router.invoke.secondCall.args[0], { targetId: 'workspace', action, payload, timeoutMs: 5_000 });
    });
  }

  it('never retries uncertain cancellation or conflicting reads', async () => {
    const payload = { commandId: 'background-command' };
    const args = JSON.stringify({ runId: 'workspace', ...payload });
    for (const [toolName, state] of [
      ['workspace_command_cancel', { status: 'outcome_unknown', requestHash: workspaceCommandHash('exec_cancel', payload) }],
      ['workspace_command_status', { status: 'outcome_unknown', requestHash: 'different' }],
      ['workspace_command_output', { status: 'completed', requestHash: workspaceCommandHash('exec_output', payload) }],
    ] as const) {
      router.invoke.resetHistory();
      router.invoke.resolves(state);
      assert.deepEqual(await recovery.reconcile({ ...input, toolName, argumentsJson: args }), { status: 'unknown' });
      sinon.assert.calledOnce(router.invoke);
      assert.equal(router.invoke.firstCall.args[0].action, 'command_status');
    }
  });

  it('uses the bounded observation window for an unavailable journal without retrying the original action', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['Date'] });
    router.invoke.callsFake(async () => { clock.tick(5_000); throw new Error('journal transport unavailable'); });
    assert.deepEqual(await recovery.reconcile({ ...input, toolName: 'workspace_command_status',
      argumentsJson: JSON.stringify({ runId: 'workspace', commandId: 'background-command' }),
    }), { status: 'unknown' });
    sinon.assert.calledThrice(router.invoke);
    assert(router.invoke.getCalls().every(call => call.args[0].action === 'command_status'));
  });
});
