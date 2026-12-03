import { expect } from 'chai';
import sinon from 'sinon';
import createKnex, { type Knex } from 'knex';
import { ConfigService } from '@gaia-framework/config';
import { DefaultContentMediaService } from '../../../../application/services/media/DefaultContentMediaService.js';
import type { RunApprovalCheckpoint, RunApprovalRequest } from '../../../../domain/models/runs/RunApproval.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import type { RunEvent } from '../../../../domain/models/runs/RunEvent.js';
import type { MediaReferenceRecorder } from '../../../persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { createBaseRunRecoveryProjection, buildRunRecoverySnapshotFromProjection } from '../../../../domain/services/runs/RunRecoveryProjectionSupport.js';
import { KnexRunApprovalDao } from '../../../persistence/dao/knex/KnexRunApprovalDao.js';
import { KnexToolInvocationDao } from '../../../persistence/dao/knex/KnexToolInvocationDao.js';
import { up as createApprovalTables } from '../../../persistence/db/knex/migrations/runs/20260427120000_create_run_approvals_tables.js';
import { RunApprovalRepositoryImpl } from '../../../persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { RunRepositoryImpl } from '../../../persistence/repositories/runs/RunRepositoryImpl.js';
import { RunEventRepositoryImpl } from '../../../persistence/repositories/runs/RunEventRepositoryImpl.js';
import { ToolInvocationRepositoryImpl } from '../../../persistence/repositories/tools/ToolInvocationRepositoryImpl.js';
import { ToolRegistry } from '../../../ai/tools/registry/ToolRegistry.js';
import { InMemoryRunEventSequenceGenerator } from '../../../events/run-events/InMemoryRunEventSequenceGenerator.js';
import { InMemoryRunEventBus } from '../../../events/run-events/InMemoryRunEventBus.js';
import { WinstonLoggerService } from '../../logging/WinstonLoggerService.js';
import { RunRecoveryProjectionServiceImpl } from '../recovery/RunRecoveryProjectionServiceImpl.js';
import { DefaultRunApprovalService } from './DefaultRunApprovalService.js';
import { RunToolInvocationLifecycleImpl } from './RunToolInvocationLifecycleImpl.js';
import { ApprovalCheckpointToolExecutionCoordinator } from './ApprovalCheckpointToolExecutionCoordinator.js';

describe('Tool lifecycle execution failure boundaries', () => {
  const sandbox = sinon.createSandbox();
  let knex: Knex;
  let fixture: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => { fixture = await setup(); });
  afterEach(async () => { sandbox.restore(); await knex.destroy(); });

  async function setup() {
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await knex.schema.createTable('runs', table => { table.string('id').primary(); });
    await createApprovalTables(knex);
    await knex.schema.createTable('tool_invocations', table => {
      table.string('id').primary();
      for (const name of ['runId', 'conversationId', 'messageId', 'contentItemId', 'toolId', 'functionName',
        'status', 'displayArguments', 'displayResult', 'providerRefs']) table.text(name).nullable();
      table.timestamp('createdAt'); table.timestamp('updatedAt');
    });
    const references = { addReferences: sandbox.stub().resolves(), replaceReferences: sandbox.stub().resolves(),
      deleteReferences: sandbox.stub().resolves(), deleteReferencesForOwners: sandbox.stub().resolves() } satisfies MediaReferenceRecorder;
    const approvalDao = new KnexRunApprovalDao(knex, references);
    const invocationDao = new KnexToolInvocationDao(knex, references);
    const approvals = new RunApprovalRepositoryImpl(approvalDao);
    const invocations = new ToolInvocationRepositoryImpl(invocationDao);
    const runs = sandbox.createStubInstance(RunRepositoryImpl);
    const events = sandbox.createStubInstance(RunEventRepositoryImpl);
    const bus = sandbox.createStubInstance(InMemoryRunEventBus);
    const projections = sandbox.createStubInstance(RunRecoveryProjectionServiceImpl);
    const registry = sandbox.createStubInstance(ToolRegistry);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    media.storeStructuredMedia.callsFake(async value => value);
    const sequences = new InMemoryRunEventSequenceGenerator();
    const savedEvents: RunEvent[] = [];
    events.append.callsFake(async event => { savedEvents.push(event); });
    events.list.callsFake(async () => savedEvents);
    events.findById.callsFake(async (runId, id) => savedEvents.find(event => event.runId === runId && event.id === id) ?? null);
    const now = new Date();
    const run: Run = { id: 'run', userId: 'user', conversationId: 'conversation', triggerMessageId: 'trigger',
      engineType: 'native', status: 'running', createdAt: now, updatedAt: now };
    runs.getById.resolves(run);
    const lifecycle = new RunToolInvocationLifecycleImpl(invocations, runs, approvals, events, sequences, bus, projections, registry, logger);
    const service = new DefaultRunApprovalService(sandbox.createStubInstance(ConfigService), approvals, registry, media, undefined, lifecycle, logger);
    const checkpoint: RunApprovalCheckpoint = {
      id: 'checkpoint', runId: run.id, approvalRequestId: 'approval', provider: 'openai_responses', status: 'executing',
      baseSnapshotRunId: run.id, baseMessageCount: 1, continuationDelta: [], createdAt: now, updatedAt: now,
      toolCalls: [{ providerCallId: 'call', toolName: 'snapshot', toolArguments: {}, toolArgumentsHash: service.hashToolArguments({}),
        approvalRequired: true, approvalStatus: 'approved', executionStatus: 'pending' }],
    };
    const request: RunApprovalRequest = { id: 'approval', runId: run.id, checkpointId: checkpoint.id, userId: run.userId,
      approvalBatchHash: 'hash', gatedToolCalls: [], status: 'approved', summary: 'Approved', createdAt: now };
    await knex('runs').insert({ id: run.id });
    await approvals.createApprovalWithCheckpoint({ request, checkpoint });
    await invocations.upsert({ id: 'invocation', runId: run.id, contentItemId: 'original-content', toolId: 'camera',
      functionName: 'snapshot', status: 'approved', displayArguments: { value: { source: 'camera' } },
      providerRefs: [{ provider: 'openai_responses', providerToolCallId: 'call' }] });
    const execute = sandbox.stub().resolves({ ok: true });
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service, { execute });
    const resolve = (value = checkpoint) => coordinator.resolveCheckpointToolCalls(value, { userId: run.userId, runId: run.id });
    const recover = () => lifecycle.recover(buildRunRecoverySnapshotFromProjection(createBaseRunRecoveryProjection(run)));
    return { approvalDao, invocationDao, approvals, invocations, events, bus, projections, logger, sequences, savedEvents,
      service, checkpoint, execute, resolve, recover, lifecycle };
  }

  const failure = () => new Error('storage failure with credential-secret');

  for (const boundary of ['checkpoint_read', 'invocation_read', 'invocation_status', 'sequence', 'event_append'] as const) {
    it(`fails closed at ${boundary}, settles only known claims, and never retries execution`, async () => {
      const f = fixture;
      const error = failure();
      switch (boundary) {
        case 'checkpoint_read': sandbox.stub(f.approvals, 'getCheckpointById').callThrough().onFirstCall().rejects(error); break;
        case 'invocation_read': sandbox.stub(f.invocationDao, 'getByRunId').callThrough().onFirstCall().rejects(error); break;
        case 'invocation_status': sandbox.stub(f.invocationDao, 'updateStatus').callThrough().onFirstCall().rejects(error); break;
        case 'sequence': sandbox.stub(f.sequences, 'next').callThrough().onFirstCall().rejects(error); break;
        case 'event_append': f.events.append.onFirstCall().rejects(error); break;
      }
      await expectFailure(f.resolve(), error);
      sinon.assert.notCalled(f.execute);
      const stored = (await f.approvals.getCheckpointById('checkpoint'))!;
      expect(stored.toolCalls[0]).to.include({ executionStatus: 'failed', error: 'tool_execution_not_started' });
      expect(stored.toolCalls[0].output).to.have.nested.property('error.outcome', 'not_executed');
      expect(await f.service.claimCheckpointToolCallsForExecution('checkpoint', ['call'])).to.deep.equal([]);
      await f.resolve(stored);
      sinon.assert.notCalled(f.execute);
      const invocation = await f.invocations.getById('invocation');
      expect(invocation).to.include({ status: 'failed', contentItemId: 'original-content' });
      expect(invocation!.displayResult).to.have.nested.property('value.error.outcome', 'not_executed');
      expect(f.savedEvents).to.have.length(1);
      expect(JSON.stringify({ stored, invocation, events: f.savedEvents, logs: f.logger.warn.args })).to.not.contain('credential-secret');
    });
  }

  for (const boundary of ['event_bus', 'projection'] as const) {
    it(`executes exactly once after durable append despite ${boundary} failure`, async () => {
      const f = fixture;
      if (boundary === 'event_bus') f.bus.publish.rejects(failure());
      else f.projections.applyEvent.rejects(failure());
      await f.resolve();
      sinon.assert.calledOnce(f.execute);
      const stored = (await f.approvals.getCheckpointById('checkpoint'))!;
      expect(stored.toolCalls[0].executionStatus).to.equal('succeeded');
      await f.resolve(stored);
      sinon.assert.calledOnce(f.execute);
      expect(f.savedEvents).to.have.length(2);
      expect(f.savedEvents.map(event => (event.payload as { toolInvocation: { status: string } }).toolInvocation.status))
        .to.deep.equal(['executing', 'completed']);
      sinon.assert.callOrder(f.events.append, f.bus.publish, f.execute);
      sinon.assert.calledTwice(f.logger.warn);
      expect(f.logger.warn.firstCall.args[1]).to.include({ stage: boundary, code: 'tool_lifecycle_notification_failed' });
      expect(JSON.stringify(f.logger.warn.args)).to.not.contain('credential-secret');
      await f.service.markCheckpointConsumed('checkpoint');
      const recovered = await f.recover();
      expect(recovered.partialMessage!.contentItems![0]).to.include({ status: 'completed', toolInvocationId: 'invocation' });
      expect(recovered.partialMessage!.contentItems![0]).to.have.nested.property('displayResult.value.ok', true);
    });
  }

  it('does not settle a claim whose commit acknowledgement was lost', async () => {
    const f = fixture;
    const claim = f.approvalDao.claimCheckpointToolCallsForExecution.bind(f.approvalDao);
    sandbox.stub(f.approvalDao, 'claimCheckpointToolCallsForExecution').callsFake(async (...args) => {
      await claim(...args);
      throw failure();
    });
    const settle = sandbox.spy(f.approvalDao, 'recordCheckpointToolCallResults');
    await expectFailure(f.resolve());
    sinon.assert.notCalled(f.execute);
    sinon.assert.notCalled(settle);
    expect((await f.approvals.getCheckpointById('checkpoint'))!.toolCalls[0].executionStatus).to.equal('executing');
    expect(f.savedEvents).to.deep.equal([]);
  });

  it('leaves unrelated already-executing calls untouched when settling this handoff', async () => {
    const f = fixture;
    const otherCall = { ...f.checkpoint.toolCalls[0], providerCallId: 'other', executionStatus: 'executing' as const };
    await f.approvals.updateCheckpoint({ ...f.checkpoint, toolCalls: [...f.checkpoint.toolCalls, otherCall] });
    f.events.append.onFirstCall().rejects(failure());
    await expectFailure(f.resolve());
    const stored = (await f.approvals.getCheckpointById('checkpoint'))!;
    expect(stored.toolCalls.map(call => call.executionStatus)).to.deep.equal(['failed', 'executing']);
    sinon.assert.notCalled(f.execute);
  });

  it('recovers the durable failure if invocation persistence remains unavailable during settlement', async () => {
    const f = fixture;
    sandbox.stub(f.invocationDao, 'updateStatus').rejects(failure());
    sandbox.stub(f.invocationDao, 'upsert').rejects(failure());
    await expectFailure(f.resolve());
    sinon.assert.notCalled(f.execute);
    expect((await f.invocations.getById('invocation'))!.status).to.equal('approved');
    const recovered = await f.recover();
    expect(recovered.partialMessage!.contentItems![0]).to.include({ status: 'failed', toolInvocationId: 'invocation' });
    expect(recovered.partialMessage!.contentItems![0]).to.have.nested.property('displayResult.value.error.outcome', 'not_executed');
    expect(f.logger.warn.firstCall.args[1]).to.have.property('code', 'tool_start_failure_display_unavailable');
  });

  it('keeps execution blocked and the original error when failure settlement also cannot persist', async () => {
    const f = fixture;
    const error = failure();
    sandbox.stub(f.invocationDao, 'updateStatus').rejects(error);
    sandbox.stub(f.approvalDao, 'recordCheckpointToolCallResults').rejects(new Error('second-secret'));
    await expectFailure(f.resolve(), error);
    sinon.assert.notCalled(f.execute);
    expect((await f.approvals.getCheckpointById('checkpoint'))!.toolCalls[0].executionStatus).to.equal('executing');
    expect(f.logger.warn.firstCall.args[1]).to.have.property('code', 'tool_start_failure_settlement_unavailable');
    expect(JSON.stringify(f.logger.warn.args)).to.not.contain('secret');
    expect(await f.service.claimCheckpointToolCallsForExecution('checkpoint', ['call'])).to.deep.equal([]);
  });

  it('never overwrites a conflicting terminal result during failure settlement', async () => {
    const f = fixture;
    const error = failure();
    f.events.append.onFirstCall().callsFake(async () => {
      await f.approvals.recordCheckpointToolCallResults('checkpoint', [{ providerCallId: 'call', executionStatus: 'succeeded', output: 'existing' }]);
      throw error;
    });
    await expectFailure(f.resolve(), error);
    sinon.assert.notCalled(f.execute);
    const stored = (await f.approvals.getCheckpointById('checkpoint'))!;
    expect(stored.toolCalls[0]).to.include({ executionStatus: 'succeeded', output: 'existing' });
    expect(f.logger.warn.firstCall.args[1]).to.have.property('code', 'tool_start_failure_settlement_unavailable');
  });

  async function expectFailure(promise: Promise<unknown>, expected?: Error): Promise<void> {
    let thrown: unknown;
    try { await promise; } catch (error) { thrown = error; }
    expect(thrown).to.be.instanceOf(Error);
    if (expected) expect(thrown).to.equal(expected);
  }
});
