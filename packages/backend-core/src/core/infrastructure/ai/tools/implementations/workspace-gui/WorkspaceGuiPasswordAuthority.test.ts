import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import type { WorkspaceRun } from '../../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { WorkspaceRunAppServiceImpl } from '../../../../../../modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { DurableWorkspaceService } from '../../../../../../modules/workspaces/application/services/DurableWorkspaceService.js';
import { WorkspaceRunRepositoryImpl } from '../../../../../../modules/workspaces/infrastructure/persistence/repositories/WorkspaceRunRepositoryImpl.js';
import { DockerWorkspaceRunnerProviderService } from '../../../../../../modules/workspaces/infrastructure/providers/docker/DockerWorkspaceRunnerProviderService.js';
import { JwtServiceImpl } from '../../../../../../modules/auth/infrastructure/services/JwtServiceImpl.js';
import { LocalSocketInvocationRouter } from '../../../../../../infrastructure/routing/LocalSocketInvocationRouter.js';
import { VncPasswordCacheInMemory } from './cache/VncPasswordCacheInMemory.js';
import { WorkspaceGuiTool } from './WorkspaceGuiTool.js';
import { WorkspaceGuiToolService } from './WorkspaceGuiToolService.js';
import { ToolExecutionFailure, toModelVisibleToolFailure } from '../../executors/ToolExecutionFailure.js';

describe('Workspace GUI password tool controlling-Run authority', () => {
  const context = { userId: 'owner', runId: 'parent', execution: { durable: true } } as ToolExecutionContext;
  const password = 'synthetic-password-fixture';
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<WorkspaceRunRepositoryImpl>;
  let cache: sinon.SinonStubbedInstance<VncPasswordCacheInMemory>;
  let router: sinon.SinonStubbedInstance<LocalSocketInvocationRouter>;
  let durableWorkspaces: sinon.SinonStubbedInstance<DurableWorkspaceService>;
  let workspaces: WorkspaceRunAppServiceImpl;
  let tool: WorkspaceGuiTool;
  let run: WorkspaceRun;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    run = { id: 'workspace', userId: 'owner', parentRunId: 'parent', durable: true, gui: true,
      status: 'running', runnerProvider: 'docker', runnerImage: 'gui-fixture', createdAt: new Date() };
    repository = sandbox.createStubInstance(WorkspaceRunRepositoryImpl);
    repository.findById.resolves(run);
    cache = sandbox.createStubInstance(VncPasswordCacheInMemory);
    cache.get.resolves(password);
    router = sandbox.createStubInstance(LocalSocketInvocationRouter);
    durableWorkspaces = sandbox.createStubInstance(DurableWorkspaceService);
    durableWorkspaces.requireMachineGuiAccess.resolves();
    const config = sandbox.createStubInstance(ConfigService);
    workspaces = new WorkspaceRunAppServiceImpl(repository, sandbox.createStubInstance(JwtServiceImpl), config,
      cache, sandbox.createStubInstance(DockerWorkspaceRunnerProviderService), durableWorkspaces);
    const logger: LoggerService = { info() {}, error() {}, debug() {}, warn() {} };
    tool = new WorkspaceGuiTool(new WorkspaceGuiToolService(workspaces, config, router, logger));
  });

  afterEach(() => sandbox.restore());

  it('checks the real active Run before reporting typed credential-tool deprecation without password lookup', async () => {
    const authority = sandbox.spy(workspaces, 'requireActiveRun');
    const lookup = sandbox.spy(workspaces, 'getVncPassword');
    await assert.rejects(invoke(context), isDeprecatedFailure);
    sinon.assert.calledOnceWithExactly(authority, 'workspace', 'owner', 'parent');
    sinon.assert.calledOnceWithExactly(repository.findById, 'workspace');
    sinon.assert.calledOnceWithExactly(durableWorkspaces.requireMachineGuiAccess, run);
    sinon.assert.notCalled(lookup);
    sinon.assert.notCalled(cache.get);
    sinon.assert.notCalled(router.invoke);
  });

  it('reports the same deliberate deprecation for an authenticated legacy non-durable controlling Run', async () => {
    repository.findById.resolves({ ...run, durable: false });
    const authority = sandbox.spy(workspaces, 'requireActiveRun');
    const lookup = sandbox.spy(workspaces, 'getVncPassword');
    await assert.rejects(invoke({ userId: 'owner', runId: 'parent' }), isDeprecatedFailure);
    sinon.assert.calledOnceWithExactly(authority, 'workspace', 'owner', 'parent');
    sinon.assert.notCalled(lookup);
    sinon.assert.notCalled(cache.get);
    sinon.assert.notCalled(router.invoke);
  });

  it('keeps the saved password function name and parameter contract with an explicit deprecated description', () => {
    const schema = tool.getSchemas().find(item => item.name === 'workspace_gui_get_vnc_password');
    assert.ok(schema);
    assert.match(schema.description, /Deprecated compatibility function/);
    assert.match(schema.description, /not-executed unavailable/);
    assert.ok(schema.parameters && 'properties' in schema.parameters);
    assert.deepEqual(Object.keys(schema.parameters.properties), ['runId']);
    assert.deepEqual(schema.parameters.required, ['runId']);
    assert.equal(typeof tool.getFunctionMappings().workspace_gui_get_vnc_password, 'function');
    sinon.assert.notCalled(cache.get);
  });

  it('returns only versioned workspace metadata from actual startup tool even when the app result contains secrets', async () => {
    const original = Object.freeze({ run: Object.freeze({ ...run, runnerImage: `private-image-${password}`,
      metadata: { privateValue: password } }), vncPassword: password, vncHostPort: 'synthetic-private-port' });
    const before = JSON.stringify(original);
    const start = sandbox.stub(workspaces, 'startRun').resolves(original);
    const result = await tool.handle('workspace_gui_run_start', { userId: 'ignored-argument-actor' }, 'owner', 'conversation', context);
    assert.deepEqual(result, { version: 1, runId: 'workspace', status: 'running' });
    assert.equal(JSON.stringify(result).includes(password), false);
    assert.equal(JSON.stringify(result).includes('synthetic-private-port'), false);
    assert.equal(JSON.stringify(original), before);
    sinon.assert.calledOnce(start);
    assert.equal(start.firstCall.args[0].userId, 'owner');
    assert.equal(start.firstCall.args[0].parentRunId, 'parent');
    assert.equal(start.firstCall.args[0].conversationId, 'conversation');
    assert.equal(start.firstCall.args[0].requiresGui, true);
    assert.equal(start.firstCall.args[0].durable, true);
    sinon.assert.notCalled(cache.get);
    sinon.assert.notCalled(router.invoke);
  });

  it('does not retrieve optional connection-secret properties while constructing startup output', async () => {
    const original = Object.defineProperties({ run }, {
      vncPassword: { get() { throw new Error('Connection credential must not be read'); } },
      vncHostPort: { get() { throw new Error('Connection port must not be read'); } },
    });
    const start = sandbox.stub(workspaces, 'startRun').resolves(original);
    assert.deepEqual(await tool.handle('workspace_gui_run_start', {}, 'owner', 'conversation', context),
      { version: 1, runId: 'workspace', status: 'running' });
    sinon.assert.calledOnce(start);
    sinon.assert.notCalled(cache.get);
  });

  const missingAuthority: Array<{ name: string; context?: ToolExecutionContext; actor?: string }> = [
    { name: 'missing context' },
    { name: 'missing authenticated user', context: { userId: '', runId: 'parent' } },
    { name: 'missing controlling Run', context: { userId: 'owner' } },
    { name: 'empty controlling Run', context: { userId: 'owner', runId: '' } },
    { name: 'actor/context mismatch', context: { userId: 'different-actor', runId: 'parent' } },
    { name: 'separate handler actor mismatch', context, actor: 'different-actor' },
  ];
  for (const item of missingAuthority) {
    it(`refuses ${item.name} before any workspace or password lookup`, async () => {
      const lookup = sandbox.spy(workspaces, 'getVncPassword');
      await assert.rejects(invoke(item.context, item.actor), /requires an authenticated Run/);
      sinon.assert.notCalled(repository.findById);
      sinon.assert.notCalled(lookup);
      sinon.assert.notCalled(cache.get);
      sinon.assert.notCalled(router.invoke);
    });
  }

  const denied: Array<{ name: string; patch: Partial<WorkspaceRun> | null; error: RegExp }> = [
    { name: 'missing workspace', patch: null, error: /Workspace run not found/ },
    { name: 'foreign workspace owner', patch: { userId: 'another-owner' }, error: /Workspace run not found/ },
    { name: 'same owner but another controlling Run', patch: { parentRunId: 'another-parent' }, error: /does not belong to this AI Run/ },
    { name: 'workspace with no controlling Run', patch: { parentRunId: undefined }, error: /does not belong to this AI Run/ },
    { name: 'retained workspace', patch: { status: 'retained' }, error: /no longer active/ },
    { name: 'deleting workspace', patch: { status: 'deleting' }, error: /no longer active/ },
    { name: 'deleted workspace', patch: { status: 'deleted' }, error: /no longer active/ },
    { name: 'completed workspace', patch: { status: 'completed' }, error: /no longer active/ },
    { name: 'failed workspace', patch: { status: 'failed' }, error: /no longer active/ },
    { name: 'cancelled workspace', patch: { status: 'cancelled' }, error: /no longer active/ },
    { name: 'timed-out workspace', patch: { status: 'timeout' }, error: /no longer active/ },
    { name: 'starting durable workspace', patch: { status: 'starting' }, error: /executor is not ready/ },
    { name: 'queued durable workspace', patch: { status: 'queued' }, error: /executor is not ready/ },
    { name: 'explicitly expired workspace', patch: { expiresAt: new Date(0) }, error: /has expired/ },
    { name: 'expired durable duration', patch: { createdAt: new Date(0), maxDurationMs: 1 }, error: /has expired/ },
    { name: 'nonjournal workspace in durable context', patch: { durable: false }, error: /journal-backed workspace/ },
  ];
  for (const item of denied) {
    it(`denies ${item.name} through actual Run authority without reading a cached password`, async () => {
      repository.findById.resolves(item.patch === null ? null : { ...run, ...item.patch });
      const lookup = sandbox.spy(workspaces, 'getVncPassword');
      await assert.rejects(invoke(context), item.error);
      sinon.assert.calledOnceWithExactly(repository.findById, 'workspace');
      sinon.assert.notCalled(lookup);
      sinon.assert.notCalled(cache.get);
      sinon.assert.notCalled(router.invoke);
    });
  }

  it('denies a self-consistent foreign actor/context against the actual workspace owner', async () => {
    await assert.rejects(invoke({ userId: 'intruder', runId: 'parent' }, 'intruder'), /Workspace run not found/);
    sinon.assert.calledOnceWithExactly(repository.findById, 'workspace');
    sinon.assert.notCalled(cache.get);
  });

  it('does not consult an empty credential cache after legitimate authority', async () => {
    cache.get.resolves(undefined);
    const lookup = sandbox.spy(workspaces, 'getVncPassword');
    await assert.rejects(invoke(context), isDeprecatedFailure);
    sinon.assert.calledOnceWithExactly(durableWorkspaces.requireMachineGuiAccess, run);
    sinon.assert.notCalled(lookup);
    sinon.assert.notCalled(cache.get);
  });

  it('does not consult a failing credential cache or dispatch GUI input for a deprecated request', async () => {
    const error = new Error('Synthetic cache unavailable');
    cache.get.rejects(error);
    const lookup = sandbox.spy(workspaces, 'getVncPassword');
    await assert.rejects(invoke(context), isDeprecatedFailure);
    sinon.assert.calledOnceWithExactly(durableWorkspaces.requireMachineGuiAccess, run);
    sinon.assert.notCalled(lookup);
    sinon.assert.notCalled(cache.get);
    sinon.assert.notCalled(router.invoke);
  });

  it('preserves a denied machine GUI authority before reporting deprecation or consulting credentials', async () => {
    const denied = new Error('Synthetic machine GUI authority denied');
    durableWorkspaces.requireMachineGuiAccess.rejects(denied);
    const lookup = sandbox.spy(workspaces, 'getVncPassword');
    await assert.rejects(invoke(context), error => error === denied);
    sinon.assert.calledOnceWithExactly(durableWorkspaces.requireMachineGuiAccess, run);
    sinon.assert.notCalled(lookup);
    sinon.assert.notCalled(cache.get);
    sinon.assert.notCalled(router.invoke);
  });

  it('leaves the separate owner-only application API unchanged', async () => {
    repository.findById.resolves({ ...run, parentRunId: 'another-parent' });
    assert.equal(await workspaces.getVncPassword('workspace', 'owner'), password);
    sinon.assert.calledOnceWithExactly(cache.get, 'workspace');
  });

  function invoke(currentContext?: ToolExecutionContext, actor = 'owner'): Promise<unknown> {
    return tool.handle('workspace_gui_get_vnc_password', { runId: 'workspace' }, actor, 'conversation', currentContext);
  }

  function isDeprecatedFailure(error: unknown): boolean {
    assert.ok(error instanceof ToolExecutionFailure);
    assert.equal(error.code, 'workspace_gui_unavailable');
    assert.equal(error.retryable, false);
    assert.equal(error.outcome, 'not_executed');
    assert.deepEqual(toModelVisibleToolFailure(error), { ok: false, error: {
      code: 'workspace_gui_unavailable', retryable: false, outcome: 'not_executed',
      message: 'GUI connection credentials are not available through AI tools',
    } });

    return true;
  }
});
