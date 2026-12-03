import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { RunApprovalCheckpoint, RunApprovalJsonValue, RunApprovalRequest, RunToolCallCheckpoint } from '../../../../domain/models/runs/RunApproval.js';
import { RunApprovalRepositoryImpl } from '../../../persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { ToolRegistry } from '../../../ai/tools/registry/ToolRegistry.js';
import { DefaultContentMediaService } from '../../../../application/services/media/DefaultContentMediaService.js';
import { DefaultRunApprovalService } from './DefaultRunApprovalService.js';

// Source-only draft. The real service runs only after the root's separate review and test gate.
describe('GUI completed approval previews project before media delivery', () => {
  const secret = 'synthetic-private-approval-gui-credential';
  const workspaceId = 'e3f13e08-1d67-4a2e-9865-32b9985facaa';
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<RunApprovalRepositoryImpl>;
  let media: sinon.SinonStubbedInstance<DefaultContentMediaService>;
  let service: DefaultRunApprovalService;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = sandbox.createStubInstance(RunApprovalRepositoryImpl);
    media = sandbox.createStubInstance(DefaultContentMediaService);
    media.resolveStructuredMedia.callsFake(async value => value);
    media.resolveDisplayMedia.callsFake(async value => value);
    service = new DefaultRunApprovalService(sandbox.createStubInstance(ConfigService), repository,
      sandbox.createStubInstance(ToolRegistry), media);
  });
  afterEach(() => sandbox.restore());

  const unsafe: Array<{ name: string; toolName: string; output?: RunApprovalJsonValue; error?: RunApprovalJsonValue }> = [
    { name: 'legacy startup sentence', toolName: 'workspace_gui_run_start', output: `Workspace GUI run started: {"vncPassword":"${secret}"}` },
    { name: 'legacy structured startup', toolName: 'workspace_gui_run_start', output: { runId: workspaceId, vncPassword: secret, hostPort: 5901 } },
    { name: 'password output', toolName: 'workspace_gui_get_vnc_password', output: { vncPassword: secret } },
    { name: 'password error without output', toolName: 'workspace_gui_get_vnc_password', error: { diagnostic: secret } },
    { name: 'startup error without output', toolName: 'workspace_gui_run_start', error: secret },
    { name: 'safe-shaped output plus error', toolName: 'workspace_gui_run_start', output: { version: 1, runId: workspaceId, status: 'running' }, error: { credential: secret } },
    { name: 'secret in status', toolName: 'workspace_gui_run_start', output: { version: 1, runId: workspaceId, status: secret } },
    { name: 'password tool pretending to be safe startup', toolName: 'workspace_gui_get_vnc_password', output: { version: 1, runId: workspaceId, status: 'running' } },
  ];

  for (const fixture of unsafe) {
    it(`withholds ${fixture.name} without changing checkpoint or request and without secret media resolution`, async () => {
      const stored = install([call(fixture.toolName, fixture.output, fixture.error)]);
      const before = digest(stored);
      const built = service.buildCompletedToolCalls(stored.checkpoint);
      assert.deepEqual(built[0].outputPreview, withheld());
      assert.equal(built[0].errorPreview, undefined);
      sinon.assert.notCalled(media.resolveStructuredMedia);
      sinon.assert.notCalled(media.resolveDisplayMedia);

      const first = await service.getPendingApprovalForRun('run');
      const second = await service.getPendingApprovalForRun('run');
      assert.deepEqual(second, first);
      assertPendingIdentity(first, stored.request);
      const preview = first?.completedToolCalls?.[0];
      assert.equal(preview?.providerCallId, 'call');
      assert.equal(preview?.toolName, fixture.toolName);
      assert.equal(preview?.executionStatus, stored.checkpoint.toolCalls[0].executionStatus);
      assert.deepEqual(preview?.outputPreview, withheld());
      assert.equal(preview?.errorPreview, undefined);
      assert.equal(JSON.stringify(first).includes(secret), false);
      for (const invocation of media.resolveStructuredMedia.getCalls()) {
        assert.equal(JSON.stringify(invocation.args[0]).includes(secret), false);
        assert.equal(invocation.args[1], 'delivery');
      }
      for (const invocation of media.resolveDisplayMedia.getCalls()) {
        assert.equal(JSON.stringify(invocation.args[0]).includes(secret), false);
      }
      assert.equal(digest(stored), before);
      assertNoWrites();
    });
  }

  it('preserves strict safe v1 output, arguments, request identity and delivery media behavior', async () => {
    const output = { status: 'running', runId: workspaceId, version: 1 };
    const stored = install([call('workspace_gui_run_start', output)]);
    const before = digest(stored);
    const built = service.buildCompletedToolCalls(stored.checkpoint);
    assert.equal(built[0].outputPreview, output);
    const pending = await service.getPendingApprovalForRun('run');
    const preview = pending?.completedToolCalls?.[0];
    assert.equal(preview?.outputPreview, output);
    assert.equal(JSON.stringify(preview?.outputPreview), JSON.stringify(output));
    assert.equal(preview?.errorPreview, undefined);
    assert.deepEqual(preview?.displayArguments, { value: { query: 'visible 🙂é' }, redactions: [], collapsed: [] });
    assert.deepEqual(preview?.requestedPayloadPreview, { query: 'visible 🙂é' });
    assert.deepEqual(pending?.gatedToolCalls, [{ providerCallId: 'gated', toolName: 'write_action',
      toolArgumentsHash: 'gated-hash', summary: 'Approve action', approvalCategory: 'write',
      displayArguments: stored.request.gatedToolCalls[0].displayArguments,
      requestedPayloadPreview: { target: 'visible-target' } }]);
    sinon.assert.calledWithExactly(media.resolveStructuredMedia, output, 'delivery', stored.request.userId);
    assert.equal(digest(stored), before);
    assertNoWrites();
  });

  it('preserves unrelated tool output and error, including ordinary secret-looking Unicode text', async () => {
    const output = { text: `Workspace GUI run started: {"vncPassword":"${secret}"}`, unicode: '🙂é\nunchanged' };
    const error = { diagnostic: `ordinary error ${secret}` };
    const stored = install([call('ordinary_lookup', output, error)]);
    const before = digest(stored);
    const pending = await service.getPendingApprovalForRun('run');
    assert.equal(pending?.completedToolCalls?.[0].outputPreview, output);
    assert.equal(pending?.completedToolCalls?.[0].errorPreview, error);
    assert.equal(pending?.completedToolCalls?.[0].executionStatus, 'failed');
    sinon.assert.calledWithExactly(media.resolveStructuredMedia, output, 'delivery', stored.request.userId);
    sinon.assert.calledWithExactly(media.resolveStructuredMedia, error, 'delivery', stored.request.userId);
    assert.equal(digest(stored), before);
    assertNoWrites();
  });

  it('retains nongated terminal filtering, skipped status and call order', async () => {
    const stored = install([
      { ...call('ordinary_lookup', 'first'), providerCallId: 'first' },
      { ...call('workspace_gui_get_vnc_password', secret), providerCallId: 'executing', executionStatus: 'executing' },
      { ...call('workspace_gui_get_vnc_password', secret), providerCallId: 'gated', approvalRequired: true },
      { ...call('workspace_gui_get_vnc_password', secret), providerCallId: 'skipped', executionStatus: 'skipped' },
      { ...call('ordinary_lookup', 'pending'), providerCallId: 'pending', executionStatus: 'pending' },
    ]);
    const before = digest(stored);
    const pending = await service.getPendingApprovalForRun('run');
    assert.deepEqual(pending?.completedToolCalls?.map(value => [value.providerCallId, value.executionStatus]),
      [['first', 'succeeded'], ['skipped', 'skipped']]);
    assert.deepEqual(pending?.completedToolCalls?.[1].outputPreview, withheld());
    assert.equal(JSON.stringify(pending).includes(secret), false);
    assert.equal(digest(stored), before);
    assertNoWrites();
  });

  it('returns null without reading a checkpoint or resolving media when no request exists', async () => {
    repository.getPendingRequestForRun.resolves(null);
    assert.equal(await service.getPendingApprovalForRun('run'), null);
    sinon.assert.notCalled(repository.getCheckpointById);
    sinon.assert.notCalled(media.resolveStructuredMedia);
    sinon.assert.notCalled(media.resolveDisplayMedia);
    assertNoWrites();
  });

  it('preserves an existing request with an absent checkpoint and no completed previews', async () => {
    const stored = install([]);
    const before = digest(stored);
    repository.getCheckpointById.resolves(null);
    const pending = await service.getPendingApprovalForRun('run');
    assert.equal(pending?.approvalRequestId, 'approval');
    assert.deepEqual(pending?.completedToolCalls, []);
    assert.equal(digest(stored), before);
    assertNoWrites();
  });

  function call(toolName: string, output?: RunApprovalJsonValue, error?: RunApprovalJsonValue): RunToolCallCheckpoint {
    return { providerCallId: 'call', toolName, toolArguments: { query: 'visible 🙂é' }, toolArgumentsHash: 'original-hash',
      approvalRequired: false, approvalStatus: 'not_required', executionStatus: error === undefined ? 'succeeded' : 'failed',
      ...(output === undefined ? {} : { output }), ...(error === undefined ? {} : { error }) };
  }

  function install(calls: RunToolCallCheckpoint[]) {
    const request: RunApprovalRequest = { id: 'approval', runId: 'run', userId: 'owner', checkpointId: 'checkpoint',
      approvalBatchHash: 'original-batch-hash', gatedToolCalls: [{ providerCallId: 'gated', toolName: 'write_action',
        toolArgumentsHash: 'gated-hash', summary: 'Approve action', approvalCategory: 'write',
        displayArguments: { value: { target: 'visible-target' }, redactions: [], collapsed: [] },
        requestedPayloadPreview: { target: 'visible-target' } }], status: 'pending', summary: 'Approve action',
      metadata: null, createdAt: new Date(0), decidedAt: null, decidedByUserId: null };
    const checkpoint: RunApprovalCheckpoint = { id: 'checkpoint', runId: 'run', approvalRequestId: 'approval',
      provider: 'anthropic_messages', status: 'waiting', durableExecution: true, baseSnapshotRunId: 'run',
      baseMessageCount: 3, continuationDelta: [{ privateOriginal: secret }], toolCalls: calls,
      createdAt: new Date(0), updatedAt: new Date(0) };
    const stored = deepFreeze({ request, checkpoint });
    repository.getPendingRequestForRun.resolves(stored.request);
    repository.getCheckpointById.resolves(stored.checkpoint);

    return stored;
  }

  function assertPendingIdentity(
    pending: Awaited<ReturnType<DefaultRunApprovalService['getPendingApprovalForRun']>>,
    request: RunApprovalRequest,
  ): void {
    assert.equal(pending?.approvalRequestId, 'approval');
    assert.equal(pending?.checkpointId, 'checkpoint');
    assert.equal(pending?.status, 'pending');
    assert.equal(pending?.createdAt, new Date(0).toISOString());
    assert.equal(pending?.summary, request.summary);
  }

  function assertNoWrites(): void {
    sinon.assert.notCalled(repository.updateCheckpoint);
    sinon.assert.notCalled(repository.recordCheckpointToolCallResults);
    sinon.assert.notCalled(repository.claimCheckpointToolCallsForExecution);
    sinon.assert.notCalled(repository.markRequestDecided);
    sinon.assert.notCalled(repository.markCheckpointExecuting);
    sinon.assert.notCalled(repository.markCheckpointConsumedAndClearContinuation);
    sinon.assert.notCalled(repository.cancelActiveCheckpointAndClearContinuation);
    sinon.assert.notCalled(repository.createApprovalWithCheckpoint);
  }
});

function withheld() {
  return { kind: 'tool_result_withheld', code: 'sensitive_tool_result_withheld',
    message: 'GUI connection credential results are withheld from this delivery surface.' };
}

function digest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
