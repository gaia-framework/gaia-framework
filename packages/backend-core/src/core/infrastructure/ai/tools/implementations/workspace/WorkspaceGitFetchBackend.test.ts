import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { WorkspaceTool } from './WorkspaceTool.js';
import { WorkspaceToolService } from './WorkspaceToolService.js';
import { WorkspaceRunAppServiceImpl } from '../../../../../../modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { WorkspaceCommandRecoveryService } from '../../../../../../modules/workspaces/application/services/WorkspaceCommandRecoveryService.js';
import { WorkspaceRunRepositoryImpl } from '../../../../../../modules/workspaces/infrastructure/persistence/repositories/WorkspaceRunRepositoryImpl.js';
import { DockerWorkspaceRunnerProviderService } from '../../../../../../modules/workspaces/infrastructure/providers/docker/DockerWorkspaceRunnerProviderService.js';
import { JwtServiceImpl } from '../../../../../../modules/auth/infrastructure/services/JwtServiceImpl.js';
import { VncPasswordCacheInMemory } from '../workspace-gui/cache/VncPasswordCacheInMemory.js';
import { LocalSocketInvocationRouter } from '../../../../../../infrastructure/routing/LocalSocketInvocationRouter.js';
import { RunRecoveryRequiredError } from '../../../../../domain/errors/RunRecoveryRequiredError.js';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import type { WorkspaceRun } from '../../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { workspaceCommandHash, workspaceCommandId } from '../../../../../../shared/utils/workspaceCommandIdentity.js';

describe('Managed fetch backend registration and durable recovery', () => {
  const repoUrl = 'https://github.com/owner/repository.git';
  const context = {
    userId: 'owner', runId: 'parent', execution: { durable: true },
    invocation: { providerToolCallId: 'fetch-call', functionName: 'workspace_git_fetch' },
  } as ToolExecutionContext;
  const commandId = workspaceCommandId('parent', 'fetch-call', 'git_fetch');
  const result = { stdout: '{"fetchedHeads":1,"updatedRef":"refs/remotes/origin/main"}', stderr: '', exitCode: 0 };
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<WorkspaceRunRepositoryImpl>;
  let router: sinon.SinonStubbedInstance<LocalSocketInvocationRouter>;
  let workspaces: WorkspaceRunAppServiceImpl;
  let tool: WorkspaceTool;
  let recovery: WorkspaceCommandRecoveryService;
  let run: WorkspaceRun;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    run = { id: 'workspace', userId: 'owner', parentRunId: 'parent', durable: true, status: 'running',
      runnerProvider: 'docker', runnerImage: 'sha256:fixture', createdAt: new Date() };
    repository = sandbox.createStubInstance(WorkspaceRunRepositoryImpl);
    repository.findById.resolves(run);
    router = sandbox.createStubInstance(LocalSocketInvocationRouter);
    router.isConnected.resolves(true);
    router.invoke.resolves(result);
    const config = sandbox.createStubInstance(ConfigService);
    // The real authority method runs; unrelated concrete collaborators never construct or execute.
    workspaces = new WorkspaceRunAppServiceImpl(repository, sandbox.createStubInstance(JwtServiceImpl), config,
      sandbox.createStubInstance(VncPasswordCacheInMemory), sandbox.createStubInstance(DockerWorkspaceRunnerProviderService));
    const logger: LoggerService = { info() {}, error() {}, debug() {}, warn() {} };
    tool = new WorkspaceTool(new WorkspaceToolService(workspaces, config, router, logger));
    recovery = new WorkspaceCommandRecoveryService(repository, router);
  });

  afterEach(() => sandbox.restore());

  for (const [cwd, directory, destination] of [
    ['nested/repo', undefined, 'nested/repo'], ['nested/repo', 'explicit', 'explicit'],
    ['/workspace', undefined, undefined], ['.', undefined, undefined], ['/workspace/', 'explicit', 'explicit'],
  ]) {
    it(`matches clone dispatch and journal recovery with cwd=${cwd}, directory=${directory}`, async () => {
      const toolName = 'workspace_git_clone';
      const args = { runId: 'workspace', repoUrl, branch: 'release/a+b', cwd, directory };
      const invocation = { providerToolCallId: 'clone-call', functionName: toolName };
      await tool.handle(toolName, args, 'owner', 'conversation', { ...context, invocation });
      const dispatch = router.invoke.firstCall.args[0];
      const id = workspaceCommandId('parent', invocation.providerToolCallId, 'git_clone');
      assert.equal(dispatch.idempotencyKey, id);
      assert.deepEqual(dispatch.payload, { repoUrl, branch: args.branch, ...(destination && { directory: destination }) });
      const requestHash = workspaceCommandHash('git_clone', dispatch.payload);
      const payload = { stdout: 'Cloned repository', stderr: '', exitCode: 0, success: true };
      router.invoke.reset();
      router.invoke.resolves({ status: 'completed', requestHash,
        response: { id, action: 'git_clone', success: true, payload } });
      assert.deepEqual(await recovery.reconcile({ ...recoveryInput(args), toolName, providerToolCallId: invocation.providerToolCallId }),
        { status: 'completed', executionStatus: 'succeeded', output: payload });
      sinon.assert.calledOnce(router.invoke);
      assert.deepEqual(router.invoke.firstCall.args[0].payload, { commandId: id, requestHash });
    });
  }

  it('issues a new single-use command identity for each ephemeral Git invocation without enabling replay', async () => {
    run.durable = false;
    for (const name of ['workspace_git_clone', 'workspace_git_fetch', 'workspace_git_push']) {
      await tool.handle(name, { runId: 'workspace', repoUrl }, 'owner', 'conversation');
      const dispatch = router.invoke.lastCall.args[0];
      assert.match(dispatch.idempotencyKey!, /^[a-f0-9]{64}$/);
      assert.equal(dispatch.replayOnReconnect, undefined);
    }
    assert.equal(new Set(router.invoke.getCalls().map(call => call.args[0].idempotencyKey)).size, 3);
  });

  it('exposes the real registered fetch schema without a broader credential or refspec interface', () => {
    const matches = tool.getSchemas().filter(schema => schema.name === 'workspace_git_fetch');
    assert.equal(matches.length, 1);
    const parameters = matches[0].parameters;
    assert.ok(parameters && 'properties' in parameters);
    assert.deepEqual(Object.keys(parameters.properties).sort(), ['branch', 'cwd', 'repoUrl', 'runId']);
    assert.deepEqual(parameters.required, ['runId', 'repoUrl']);
    assert.equal(parameters.properties.branch.type, 'string');
    assert.equal(parameters.properties.cwd.type, 'string');
    assert.equal(typeof tool.getFunctionMappings().workspace_git_fetch, 'function');
    sinon.assert.notCalled(router.invoke);
  });

  const cases: Array<{ name: string; options: { branch?: string; cwd?: string }; payload: Record<string, string> }> = [
    { name: 'omitted fields', options: {}, payload: { repoUrl } },
    { name: 'explicit undefined fields', options: { branch: undefined, cwd: undefined }, payload: { repoUrl } },
    { name: 'empty fields', options: { branch: '', cwd: '' }, payload: { repoUrl, branch: '', cwd: '' } },
    { name: 'branch only', options: { branch: 'feature/topic' }, payload: { repoUrl, branch: 'feature/topic' } },
    { name: 'cwd only', options: { cwd: 'nested/repository' }, payload: { repoUrl, cwd: 'nested/repository' } },
    { name: 'both defined fields', options: { branch: 'feature/topic', cwd: 'nested/repository' },
      payload: { repoUrl, branch: 'feature/topic', cwd: 'nested/repository' } },
  ];

  for (const item of cases) {
    it(`round-trips ${item.name} through real tool/service and recorded recovery mapping`, async () => {
      const checked = sandbox.spy(workspaces, 'requireActiveRun');
      const args = { runId: 'workspace', repoUrl, ...item.options };
      assert.deepEqual(await tool.handle('workspace_git_fetch', args, 'owner', 'conversation', context), result);
      sinon.assert.calledOnceWithExactly(checked, 'workspace', 'owner', 'parent');
      sinon.assert.calledOnceWithExactly(repository.findById, 'workspace');
      sinon.assert.calledOnce(router.invoke);
      const dispatch = router.invoke.firstCall.args[0];
      assert.equal(dispatch.targetId, 'workspace');
      assert.equal(dispatch.action, 'git_fetch');
      assert.deepEqual(dispatch.payload, item.payload);
      assert.equal(dispatch.idempotencyKey, commandId);
      assert.equal(dispatch.replayOnReconnect, true);
      const requestHash = workspaceCommandHash('git_fetch', dispatch.payload);
      router.invoke.reset();
      router.invoke.resolves({ status: 'completed', requestHash,
        response: { id: commandId, action: 'git_fetch', success: true, payload: result } });
      assert.deepEqual(await recovery.reconcile(recoveryInput(args)), {
        status: 'completed', executionStatus: 'succeeded', output: result,
      });
      assertJournalLookup(requestHash);
    });
  }

  const denied: Array<{ name: string; patch: Partial<WorkspaceRun> | null; error: RegExp }> = [
    { name: 'missing workspace', patch: null, error: /Workspace run not found/ },
    { name: 'foreign owner', patch: { userId: 'another-owner' }, error: /Workspace run not found/ },
    { name: 'another controlling Run', patch: { parentRunId: 'another-parent' }, error: /does not belong to this AI Run/ },
    { name: 'retained workspace', patch: { status: 'retained' }, error: /Workspace run is no longer active/ },
    { name: 'expired workspace', patch: { expiresAt: new Date(0) }, error: /has expired/ },
    { name: 'nonjournal workspace in a durable call', patch: { durable: false }, error: /journal-backed workspace/ },
  ];

  for (const item of denied) {
    it(`does not invoke fetch for ${item.name} under the real active-Run authority check`, async () => {
      repository.findById.resolves(item.patch === null ? null : { ...run, ...item.patch });
      await assert.rejects(tool.handle('workspace_git_fetch', { runId: 'workspace', repoUrl }, 'owner', 'conversation', context), item.error);
      sinon.assert.calledOnceWithExactly(repository.findById, 'workspace');
      sinon.assert.notCalled(router.isConnected);
      sinon.assert.notCalled(router.invoke);
    });
  }

  it('recovers a lost fetch reply from the exact journal result without dispatching fetch twice', async () => {
    const payload = { repoUrl, branch: '', cwd: '' };
    const requestHash = workspaceCommandHash('git_fetch', payload);
    router.invoke.onFirstCall().rejects(new Error('Lost fetch reply'));
    router.invoke.onSecondCall().resolves({ status: 'completed', requestHash,
      response: { id: commandId, action: 'git_fetch', success: true, payload: result } });
    assert.deepEqual(await tool.handle('workspace_git_fetch', { runId: 'workspace', ...payload }, 'owner', 'conversation', context), result);
    assert.deepEqual(router.invoke.getCalls().map(call => call.args[0].action), ['git_fetch', 'command_status']);
    assert.equal(router.invoke.firstCall.args[0].idempotencyKey, commandId);
    assert.deepEqual(router.invoke.secondCall.args[0].payload, { commandId, requestHash });
  });

  it('leaves an uncertain fetch recovery-required instead of repeating its mutation', async () => {
    const payload = { repoUrl };
    router.invoke.onFirstCall().rejects(new Error('Lost fetch outcome'));
    router.invoke.onSecondCall().resolves({ status: 'outcome_unknown', requestHash: workspaceCommandHash('git_fetch', payload) });
    await assert.rejects(tool.handle('workspace_git_fetch', { runId: 'workspace', repoUrl }, 'owner', 'conversation', context), error => {
      assert.ok(error instanceof RunRecoveryRequiredError);
      assert.equal(error.reason, 'workspace_command_unresolved');
      return true;
    });
    assert.deepEqual(router.invoke.getCalls().map(call => call.args[0].action), ['git_fetch', 'command_status']);
  });

  for (const status of ['not_found', 'outcome_unknown']) {
    it(`never treats a ${status} fetch as a safe repeat-read during checkpoint reconciliation`, async () => {
      const requestHash = workspaceCommandHash('git_fetch', { repoUrl });
      router.invoke.resolves({ status, ...(status === 'not_found' ? {} : { requestHash }) });
      assert.deepEqual(await recovery.reconcile(recoveryInput({ runId: 'workspace', repoUrl })), { status: 'unknown' });
      assertJournalLookup(requestHash);
    });
  }

  it('does not re-execute a still-running fetch after the bounded journal observation window', async () => {
    const requestHash = workspaceCommandHash('git_fetch', { repoUrl });
    const clock = sandbox.useFakeTimers({ toFake: ['Date'] });
    router.invoke.callsFake(async () => {
      clock.tick(15_001); // Advance past the existing 15-second journal observation window, without a real wait.
      return { status: 'running', requestHash };
    });
    assert.deepEqual(await recovery.reconcile(recoveryInput({ runId: 'workspace', repoUrl })), { status: 'unknown' });
    assertJournalLookup(requestHash);
  });

  it('does not consume another payload or action result as proof that fetch completed', async () => {
    const requestHash = workspaceCommandHash('git_fetch', { repoUrl, branch: '', cwd: '' });
    for (const response of [
      { requestHash: workspaceCommandHash('git_fetch', { repoUrl }), id: commandId, action: 'git_fetch' },
      { requestHash, id: 'another-command', action: 'git_fetch' },
      { requestHash, id: commandId, action: 'git_push' },
    ]) {
      router.invoke.reset();
      router.invoke.resolves({ status: 'completed', requestHash: response.requestHash,
        response: { id: response.id, action: response.action, success: true, payload: result } });
      assert.deepEqual(await recovery.reconcile(recoveryInput({ runId: 'workspace', repoUrl, branch: '', cwd: '' })), { status: 'unknown' });
      assertJournalLookup(requestHash);
    }
  });

  it('refuses checkpoint recovery for another owner, controlling Run or inactive workspace before journal lookup', async () => {
    for (const patch of [{ userId: 'another-owner' }, { parentRunId: 'another-parent' }, { status: 'retained' as const }]) {
      repository.findById.resolves({ ...run, ...patch });
      assert.deepEqual(await recovery.reconcile(recoveryInput({ runId: 'workspace', repoUrl })), { status: 'unknown' });
    }
    sinon.assert.notCalled(router.isConnected);
    sinon.assert.notCalled(router.invoke);
  });

  function recoveryInput(args: { runId: string; repoUrl: string; branch?: string; cwd?: string }) {
    return { userId: 'owner', parentRunId: 'parent', providerToolCallId: 'fetch-call',
      toolName: 'workspace_git_fetch', argumentsJson: JSON.stringify(args) };
  }

  function assertJournalLookup(requestHash: string): void {
    sinon.assert.calledOnce(router.invoke);
    const request = router.invoke.firstCall.args[0];
    assert.equal(request.targetId, 'workspace');
    assert.equal(request.action, 'command_status');
    assert.deepEqual(request.payload, { commandId, requestHash });
  }
});
