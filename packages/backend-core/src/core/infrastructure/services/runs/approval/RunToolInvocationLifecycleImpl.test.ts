import { personalContextScopes } from '../../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { expect } from 'chai';
import sinon from 'sinon';
import { RunToolInvocationLifecycleImpl } from './RunToolInvocationLifecycleImpl.js';
import { ToolInvocationRepositoryImpl } from '../../../persistence/repositories/tools/ToolInvocationRepositoryImpl.js';
import { RunRepositoryImpl } from '../../../persistence/repositories/runs/RunRepositoryImpl.js';
import { RunApprovalRepositoryImpl } from '../../../persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { RunEventRepositoryImpl } from '../../../persistence/repositories/runs/RunEventRepositoryImpl.js';
import { InMemoryRunEventBus } from '../../../events/run-events/InMemoryRunEventBus.js';
import { InMemoryRunEventSequenceGenerator } from '../../../events/run-events/InMemoryRunEventSequenceGenerator.js';
import { RunRecoveryProjectionServiceImpl } from '../recovery/RunRecoveryProjectionServiceImpl.js';
import type { ToolInvocation } from '../../../../domain/models/tools/ToolInvocation.js';
import type { RunApprovalCheckpointToolCalls, RunToolCallCheckpoint } from '../../../../domain/models/runs/RunApproval.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import type { RunEvent } from '../../../../domain/models/runs/RunEvent.js';
import { ToolRegistry } from '../../../ai/tools/registry/ToolRegistry.js';
import { WinstonLoggerService } from '../../logging/WinstonLoggerService.js';
import { createBaseRunRecoveryProjection, foldRunRecoveryProjection, buildRunRecoverySnapshotFromProjection } from '../../../../domain/services/runs/RunRecoveryProjectionSupport.js';
import { projectWebResultDisplay } from '../../../ai/tools/implementations/web/WebResultDisplay.js';
import { ConfigService } from '@gaia-framework/config';
import { WebTool } from '../../../ai/tools/implementations/web/WebTool.js';
import { WebRetrievalService } from '../../../../application/services/web/WebRetrievalService.js';

describe('Run tool lifecycle publication and recovery', () => {
  const sandbox = sinon.createSandbox();
  const now = new Date();
  const run = { id: 'run', conversationId: 'conversation', triggerMessageId: 'trigger', userId: 'user',
    engineType: 'native', status: 'queued', createdAt: now, updatedAt: now } as Run;
  const invocation: ToolInvocation = { id: 'canonical-id', contentItemId: 'canonical-content', runId: run.id,
    toolId: 'camera', functionName: 'snapshot', status: 'requires_approval', createdAt: now, updatedAt: now,
    displayArguments: { value: { deviceId: 'device' } }, providerRefs: [{ provider: 'openai_responses', providerToolCallId: 'provider-call' }] };

  function setup() {
    const invocations = sandbox.createStubInstance(ToolInvocationRepositoryImpl);
    const runs = sandbox.createStubInstance(RunRepositoryImpl);
    const approvals = sandbox.createStubInstance(RunApprovalRepositoryImpl);
    const events = sandbox.createStubInstance(RunEventRepositoryImpl);
    const projections = sandbox.createStubInstance(RunRecoveryProjectionServiceImpl);
    const bus = sandbox.createStubInstance(InMemoryRunEventBus);
    const registry = sandbox.createStubInstance(ToolRegistry);
    const logger = sandbox.createStubInstance(WinstonLoggerService);

    runs.getById.resolves(run);
    invocations.getByRunId.resolves([invocation]);
    invocations.updateStatus.callsFake((_runId, _id, status) => Promise.resolve({ ...invocation, status }));
    invocations.upsert.callsFake(async value => ({ ...invocation, ...value }));
    approvals.getToolCallCheckpointsForRun.resolves([]);
    events.append.resolves(); events.list.resolves([]); events.findById.resolves(null); projections.applyEvent.resolves(); bus.publish.resolves();
    const lifecycle = new RunToolInvocationLifecycleImpl(invocations, runs, approvals, events,
      new InMemoryRunEventSequenceGenerator(), bus, projections, registry, logger);

    return { lifecycle, invocations, runs, approvals, events, projections, bus, registry, logger };
  }
  function checkpoint(call: Partial<RunToolCallCheckpoint> = {}): RunApprovalCheckpointToolCalls {
    return { id: 'checkpoint', runId: run.id, provider: 'openai_responses', toolCalls: [{
      providerCallId: 'provider-call', toolName: 'snapshot', toolArguments: {}, toolArgumentsHash: 'hash',
      approvalRequired: true, approvalStatus: 'approved', executionStatus: 'pending', ...call,
    }] };
  }

  const snapshot = () => buildRunRecoverySnapshotFromProjection(createBaseRunRecoveryProjection(run));

  afterEach(() => sandbox.restore());

  it('publishes completed structured GUI start output once with the original invocation identity and durable replay', async () => {
    const f = setup();
    const output = { version: 1, runId: 'df6152a4-60be-414e-bc5f-97dff18e28d0', status: 'running' };
    f.invocations.getByRunId.resolves([{ ...invocation, functionName: 'workspace_gui_run_start', status: 'executing' }]);
    const terminal = checkpoint({ toolName: 'workspace_gui_run_start', executionStatus: 'succeeded', output });
    const persisted = new Map<string, RunEvent>();
    f.events.append.callsFake(async event => {
      if (persisted.has(event.id)) throw new Error('duplicate event identity');
      persisted.set(event.id, event);
    });
    f.events.list.callsFake(async () => [...persisted.values()]);
    f.events.findById.callsFake(async (runId, id) => {
      const stored = persisted.get(id);
      return stored?.runId === runId ? stored : null;
    });
    await f.lifecycle.publishCheckpointResults(terminal, ['provider-call']);
    await f.lifecycle.publishCheckpointResults(terminal, ['provider-call']);
    expect(persisted.size).to.equal(1);
    sinon.assert.calledOnce(f.events.append);
    sinon.assert.notCalled(f.events.list);
    sinon.assert.calledOnce(f.bus.publish);
    const event = [...persisted.values()][0];
    const content = (event.payload as { toolInvocation: { toolInvocationId: string; status: string; displayResult: { value: unknown } } }).toolInvocation;
    expect(content).to.include({ toolInvocationId: invocation.id, status: 'completed' });
    expect(content.displayResult.value).to.deep.equal(output);
    const replay = foldRunRecoveryProjection(createBaseRunRecoveryProjection(run), run, event);
    expect(replay.partialContentItems[0]).to.deep.equal(content);
  });

  it('repairs a post-upsert event append failure without inventing another terminal outcome', async () => {
    const f = setup();
    const terminal = checkpoint({ executionStatus: 'failed', output: { ok: false, token: 'hidden' } });
    f.events.append.onFirstCall().rejects(new Error('append unavailable'));
    let failure: unknown;
    try { await f.lifecycle.publishCheckpointResults(terminal, ['provider-call']); } catch (error) { failure = error; }
    expect((failure as Error).message).to.equal('append unavailable');
    sinon.assert.notCalled(f.bus.publish);
    const saved = f.invocations.upsert.firstCall.args[0];
    f.invocations.getByRunId.resolves([{ ...invocation, ...saved }]);
    await f.lifecycle.publishCheckpointResults(terminal, ['provider-call']);
    expect(f.events.append.firstCall.args[0].id).to.equal(f.events.append.secondCall.args[0].id);
    sinon.assert.calledOnce(f.bus.publish);
    expect(JSON.stringify(f.bus.publish.firstCall.args[0].payload)).not.to.contain('hidden');
  });

  it('withholds credential-bearing GUI results before terminal event storage', async () => {
    const f = setup();
    f.invocations.getByRunId.resolves([{ ...invocation, functionName: 'workspace_gui_get_vnc_password', status: 'executing' }]);
    await f.lifecycle.publishCheckpointResults(checkpoint({ toolName: 'workspace_gui_get_vnc_password',
      executionStatus: 'succeeded', output: 'private-connection-credential' }), ['provider-call']);
    const payload = JSON.stringify(f.events.append.firstCall.args[0].payload);
    expect(payload).not.to.contain('private-connection-credential');
    expect(payload).to.contain('sensitive_tool_result_withheld');
  });

  it('refuses a mismatched checkpoint function before invocation or event mutation', async () => {
    const f = setup();
    let failure: unknown;
    try { await f.lifecycle.publishCheckpointResults(checkpoint({ toolName: 'other', executionStatus: 'succeeded' }), ['provider-call']); }
    catch (error) { failure = error; }
    expect((failure as Error).message).to.contain('matching terminal result');
    sinon.assert.notCalled(f.invocations.upsert);
    sinon.assert.notCalled(f.events.append);
  });

  it('projects compact web results before checkpoint event persistence and recovery', async () => {
    const { lifecycle, registry, approvals, events, invocations } = setup();
    const savedCheckpoint = checkpoint({ executionStatus: 'succeeded', output: {
        sourceRef: 'source', url: 'https://example.com/', content: 'CAPTURE_TEXT_MUST_NOT_LEAK',
        matches: [{ line: 4, text: 'FIND_PASSAGE_MUST_NOT_LEAK' }],
      } });

    registry.getResultDisplayProjectorForFunction.returns(projectWebResultDisplay);
    approvals.getToolCallCheckpointsForRun.resolves([savedCheckpoint]);

    await lifecycle.publishCheckpointResults(savedCheckpoint, ['provider-call']);

    const recovered = await lifecycle.recover(snapshot());

    expect(JSON.stringify(events.append.firstCall.args)).not.to.contain('MUST_NOT_LEAK');
    expect(JSON.stringify(invocations.upsert.firstCall.args)).not.to.contain('MUST_NOT_LEAK');
    expect(JSON.stringify(recovered)).not.to.contain('MUST_NOT_LEAK');
  });

  it('keeps checkpoint publication and recovery compact after web is disabled', async () => {
    const { lifecycle, registry, approvals, events, invocations } = setup();
    const config = sandbox.createStubInstance(ConfigService);

    config.getOptionalBoolean.withArgs('tools.capabilities.web.enabled').returns(false);

    const web = new WebTool(config, sandbox.createStubInstance(WebRetrievalService));
    const realRegistry = new ToolRegistry(config,
      [web],
      personalContextScopes);

    registry.getResultDisplayProjectorForFunction.callsFake(name => realRegistry.getResultDisplayProjectorForFunction(name));
    invocations.getByRunId.resolves([{ ...invocation, toolId: 'web', functionName: 'web_open' }]);

    const savedCheckpoint = checkpoint({ toolName: 'web_open', executionStatus: 'succeeded', output: {
        sourceRef: 'source', url: 'https://example.com/', content: 'PRIVATE_CAPTURE_PASSAGE',
        matches: [{ line: 4, text: 'PRIVATE_FIND_PASSAGE' }],
      } });

    approvals.getToolCallCheckpointsForRun.resolves([savedCheckpoint]);

    await lifecycle.publishCheckpointResults(savedCheckpoint, ['provider-call']);

    const recovered = await lifecycle.recover(snapshot());

    expect(realRegistry.findToolForFunction('web_open')).to.be.undefined;
    expect(JSON.stringify(events.append.firstCall.args)).not.to.contain('PRIVATE_');
    expect(JSON.stringify(invocations.upsert.firstCall.args)).not.to.contain('PRIVATE_');
    expect(JSON.stringify(recovered)).not.to.contain('PRIVATE_');
    expect(recovered.partialMessage!.contentItems[0]).to.have.nested.property('displayResult.value.sourceRef', 'source');
  });

  it('publishes approved and executing for the exact invocation, with durable replay', async () => {
    const { lifecycle, events, bus, invocations } = setup();

    await lifecycle.publish('run', ['provider-call'], 'approved');
    await lifecycle.publish('run', ['provider-call'], 'executing');

    expect(invocations.updateStatus.args).to.deep.equal([
      ['run', 'canonical-id', 'approved'],
      ['run', 'canonical-id', 'executing'],
    ]);
    sinon.assert.notCalled(invocations.upsert);

    const emitted = events.append.getCalls().map(call => call.args[0]);

    expect(emitted.map(event => event.sequence)).to.deep.equal([1, 2]);
    expect(emitted.map(event => event.type)).to.deep.equal(['message.tool_invocation.updated', 'message.tool_invocation.updated']);
    sinon.assert.callOrder(events.append, bus.publish);

    const projection = emitted.reduce((state, event) => foldRunRecoveryProjection(state, run, event), createBaseRunRecoveryProjection(run));

    expect(projection.partialContentItems[0]).to.include({ status: 'executing', toolInvocationId: 'canonical-id' });
  });

  it('does not select a call by function name, change other calls, or act on terminal Runs', async () => {
    const { lifecycle, invocations, runs, events } = setup();

    await lifecycle.publish('run', ['snapshot'], 'approved');

    sinon.assert.notCalled(invocations.updateStatus);
    sinon.assert.notCalled(invocations.upsert);
    runs.getById.resolves({ ...run, status: 'completed' });
    await lifecycle.publish('run', ['provider-call'], 'executing');

    sinon.assert.notCalled(events.append);
  });

  it('fails closed on ambiguous provider-call identity', async () => {
    const { lifecycle, invocations, events } = setup();

    invocations.getByRunId.resolves([invocation, { ...invocation, id: 'other' }]);

    try { await lifecycle.publish('run', ['provider-call'], 'approved'); expect.fail('Expected ambiguity failure'); }
    catch (error) { expect((error as Error).message).to.equal('Ambiguous approval tool invocation identity.'); }

    sinon.assert.notCalled(events.append);
  });

  it('recovers accepted approval from a checkpoint even before a display event was stored', async () => {
    const { lifecycle, approvals } = setup();

    approvals.getToolCallCheckpointsForRun.resolves([checkpoint()]);

    const result = await lifecycle.recover(snapshot());

    expect(result.partialMessage?.contentItems[0]).to.include({ status: 'approved', toolInvocationId: 'canonical-id' });
  });

  it('does not publish an event whose durable append failed', async () => {
    const { lifecycle, events, bus } = setup();

    events.append.rejects(new Error('durable storage unavailable'));

    try { await lifecycle.publish('run', ['provider-call'], 'executing'); expect.fail('Expected persistence failure'); }
    catch (error) { expect((error as Error).message).to.equal('durable storage unavailable'); }

    sinon.assert.notCalled(bus.publish);
  });

  for (const [executionStatus, status] of [['succeeded', 'completed'], ['failed', 'failed'], ['skipped', 'failed']] as const) {
    it(`recovers ${executionStatus} with sanitized results and original row identity`, async () => {
      const { lifecycle, approvals, invocations, registry } = setup();

      invocations.getByRunId.resolves([{ ...invocation, status: 'executing' }]);
      registry.getArgumentDisplayPolicyForFunction.returns({ fields: { confidential: { visibility: 'secret' } } });
      approvals.getToolCallCheckpointsForRun.resolves([checkpoint({ executionStatus,
        output: { ok: true, token: 'secret-token', confidential: 'secret-policy', media: { mediaId: 'durable-media' } },
      })]);

      const initial = snapshot();

      initial.partialMessage = { contentItems: [
        { type: 'text', contentItemId: 'before', text: 'before' },
        { type: 'tool_invocation', toolInvocationId: invocation.id, contentItemId: invocation.contentItemId!,
          toolId: 'camera', functionName: 'snapshot', status: 'executing' },
      ] };

      const result = await lifecycle.recover(initial);
      const items = result.partialMessage!.contentItems!;

      expect(items).to.have.length(2);
      expect(items[0]).to.equal(initial.partialMessage.contentItems![0]);
      expect(items[1]).to.include({ status, toolInvocationId: invocation.id, contentItemId: invocation.contentItemId });
      expect(items[1]).to.have.property('displayArguments').deep.equal(invocation.displayArguments);

      const serialized = JSON.stringify(items[1]);

      expect(serialized).to.not.contain('secret-token').and.not.contain('secret-policy');
      expect(serialized).to.contain('durable-media').and.contain('[REDACTED]');
      sinon.assert.notCalled(invocations.upsert);
    });
  }

  it('recovers rejected skipped calls without changing a conflicting terminal status', async () => {
    const { lifecycle, approvals, invocations } = setup();

    approvals.getToolCallCheckpointsForRun.resolves([checkpoint({ approvalStatus: 'rejected', executionStatus: 'skipped', output: 'rejected' })]);

    const rejected = await lifecycle.recover(snapshot());

    expect(rejected.partialMessage!.contentItems![0]).to.have.property('status', 'rejected');
    invocations.getByRunId.resolves([{ ...invocation, status: 'completed', displayResult: { value: 'first terminal' } }]);

    const unchanged = await lifecycle.recover(snapshot());

    expect(unchanged.partialMessage!.contentItems![0]).to.include({ status: 'completed' });
    expect(unchanged.partialMessage!.contentItems![0]).to.have.property('displayResult').deep.equal({ value: 'first terminal' });
  });

  it('publishes cancellation and recovers the same invocation after checkpoint consumption', async () => {
    const { lifecycle, approvals, invocations, events, projections, bus } = setup();
    const cancelled = checkpoint({ executionStatus: 'skipped', error: { code: 'tool_call_cancelled_before_execution' } });

    approvals.getToolCallCheckpointsForRun.resolves([cancelled]);
    await lifecycle.publishCheckpointResults(cancelled, ['provider-call']);

    expect(invocations.upsert.firstCall.args[0]).to.include({ id: invocation.id, status: 'cancelled' });
    expect((events.append.firstCall.args[0].payload as { toolInvocation: unknown }).toolInvocation).to.include({ toolInvocationId: invocation.id, status: 'cancelled' });
    sinon.assert.callOrder(invocations.upsert, events.append, projections.applyEvent, bus.publish);

    const recovered = await lifecycle.recover(snapshot());

    expect(recovered.partialMessage!.contentItems[0]).to.include({ toolInvocationId: invocation.id, status: 'cancelled' });
    expect(recovered.partialMessage!.contentItems[0]).not.to.have.property('pendingApproval');
  });

  for (const status of ['executing', 'completed', 'failed', 'rejected', 'denied'] as const)
    it(`never overwrites ${status} with cancellation`, async () => {
      const { lifecycle, approvals, invocations } = setup();

      invocations.getByRunId.resolves([{
        ...invocation,
        status
      }]);
      approvals.getToolCallCheckpointsForRun.resolves([checkpoint({
        executionStatus: 'skipped',
        error: { code: 'tool_call_cancelled_before_execution' }
      })]);

      expect((await lifecycle.recover(snapshot())).partialMessage!.contentItems[0]).to.include({ status });
    });

  it('enriches the same terminal status with a result', async () => {
    const { lifecycle, approvals, invocations } = setup();

    invocations.getByRunId.resolves([{ ...invocation, status: 'completed' }]);
    approvals.getToolCallCheckpointsForRun.resolves([checkpoint({ executionStatus: 'succeeded', output: { count: 0 } })]);

    const result = await lifecycle.recover(snapshot());

    expect(result.partialMessage!.contentItems![0]).to.have.property('displayResult').deep.include({ value: { count: 0 } });
  });

  for (const [provider, checkpointProvider] of [
    ['google', 'google_generate_content'], ['anthropic', 'anthropic_messages'],
    ['azure_anthropic', 'anthropic_messages'], ['external:fixture', 'external:fixture'],
    ['chat_completions', 'chat_completions'],
  ] as const) {
    it(`matches the ${provider} adapter's exact checkpoint call identity`, async () => {
      const { lifecycle, approvals, invocations } = setup();

      invocations.getByRunId.resolves([{ ...invocation, providerRefs: [{ provider, providerToolCallId: 'provider-call' }] }]);
      approvals.getToolCallCheckpointsForRun.resolves([{ ...checkpoint({ executionStatus: 'succeeded' }), provider: checkpointProvider }]);

      const result = await lifecycle.recover(snapshot());

      expect(result.partialMessage!.contentItems![0]).to.have.property('status', 'completed');
    });
  }

  it('does not match another Run, provider, or a same-name different call', async () => {
    const { lifecycle, approvals } = setup();

    approvals.getToolCallCheckpointsForRun.resolves([
      { ...checkpoint({ executionStatus: 'succeeded' }), runId: 'other-run' },
      { ...checkpoint({ executionStatus: 'succeeded' }), provider: 'external:other' },
      checkpoint({ providerCallId: 'other-call', executionStatus: 'succeeded' }),
    ]);

    const result = await lifecycle.recover(snapshot());

    expect(result.partialMessage!.contentItems![0]).to.have.property('status', 'requires_approval');
  });

  it('fails closed when multiple retained checkpoints claim the same invocation identity', async () => {
    const { lifecycle, approvals } = setup();

    approvals.getToolCallCheckpointsForRun.resolves([checkpoint(), { ...checkpoint(), id: 'other' }]);

    try { await lifecycle.recover(snapshot()); expect.fail('Expected ambiguity failure'); }
    catch (error) { expect((error as Error).message).to.equal('Ambiguous approval checkpoint tool call identity.'); }
  });

  it('does not project one checkpoint result onto two canonical invocation rows', async () => {
    const { lifecycle, approvals, invocations } = setup();

    invocations.getByRunId.resolves([invocation, { ...invocation, id: 'other' }]);
    approvals.getToolCallCheckpointsForRun.resolves([checkpoint({ executionStatus: 'succeeded' })]);

    try { await lifecycle.recover(snapshot()); expect.fail('Expected ambiguity failure'); }
    catch (error) { expect((error as Error).message).to.equal('Ambiguous approval tool invocation identity.'); }
  });
});
