import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { RunEventRepository } from '../../../../domain/ports/repositories/runs/RunEventRepository.js';
import { RunRecoveryProjectionRepository } from '../../../../domain/ports/repositories/runs/RunRecoveryProjectionRepository.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { RunRecoveryProjectionService } from '../../../../domain/services/runs/RunRecoveryProjectionService.js';
import { EventSourcedRunRecoverySnapshotService } from './EventSourcedRunRecoverySnapshotService.js';
import { ProjectionRunRecoverySnapshotService } from './ProjectionRunRecoverySnapshotService.js';

describe('ProjectionRunRecoverySnapshotService', () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let metricsService: sinon.SinonStubbedInstance<MetricsService>;
  let runEventRepository: sinon.SinonStubbedInstance<RunEventRepository>;
  let runRecoveryProjectionRepository: sinon.SinonStubbedInstance<RunRecoveryProjectionRepository>;
  let runRecoveryProjectionService: sinon.SinonStubbedInstance<RunRecoveryProjectionService>;
  let replaySnapshotService: sinon.SinonStubbedInstance<EventSourcedRunRecoverySnapshotService>;
  let service: ProjectionRunRecoverySnapshotService;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalBoolean.callsFake((path) => {
      if (path === 'queues.registry.runs.recovery.projection.enabled') {
        return true;
      }

      if (path === 'queues.registry.runs.recovery.projection.refreshOnStaleRead') {
        return true;
      }

      return undefined;
    });
    loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    metricsService = {
      incrementRouteRequest: sinon.stub(),
      incrementModelRequest: sinon.stub(),
      recordRequestDuration: sinon.stub(),
      incrementError: sinon.stub(),
      incrementActiveRequests: sinon.stub(),
      decrementActiveRequests: sinon.stub(),
      recordRequestSize: sinon.stub(),
      recordResponseSize: sinon.stub(),
      incrementCounter: sinon.stub(),
      recordHistogram: sinon.stub(),
      addUpDownCounter: sinon.stub(),
      setGauge: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<MetricsService>;
    runEventRepository = {
      append: sinon.stub(),
      list: sinon.stub().resolves([]),
      deleteTerminalRunEventsOlderThan: sinon.stub().resolves(0),
    } as unknown as sinon.SinonStubbedInstance<RunEventRepository>;
    runRecoveryProjectionRepository = {
      getByRunId: sinon.stub(),
      saveIfSequenceAdvances: sinon.stub(),
      saveIfSequenceIsCurrentOrNewer: sinon.stub(),
      deleteTerminalProjectionsOlderThan: sinon.stub().resolves(0),
    } as unknown as sinon.SinonStubbedInstance<RunRecoveryProjectionRepository>;
    runRecoveryProjectionService = {
      applyEvent: sinon.stub(),
      refreshFromSnapshot: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<RunRecoveryProjectionService>;
    replaySnapshotService = {
      getReplayResult: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<EventSourcedRunRecoverySnapshotService>;

    service = new ProjectionRunRecoverySnapshotService(
      configService,
      loggerService,
      metricsService,
      runEventRepository,
      runRecoveryProjectionRepository,
      runRecoveryProjectionService,
      replaySnapshotService,
    );
  });

  it('revalidates an older gapped active projection and includes a lower event arriving after that refresh', async () => {
    const run = { id: 'run-gap', conversationId: 'conversation', triggerMessageId: 'trigger',
      userId: 'user', status: 'running' as const, engineType: 'native' as const,
      createdAt: new Date(), updatedAt: new Date() };
    const event = (sequence: number, delta: string) => ({ id: `event-${sequence}`,
      runId: run.id, sequence, type: 'message.delta', payload: { delta }, createdAt: new Date() });
    let events = [event(1, 'first'), event(3, 'last')];

    runEventRepository.list.callsFake(async (_runId, after = 0) => events.filter(event => event.sequence > after));
    runRecoveryProjectionRepository.getByRunId.resolves({ ...run, runId: run.id,
      latestSequence: 3, partialMessageId: null,
      partialContentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'firstlast' }],
      resultMessageId: null, errorMessage: null, terminalAt: null } as any);

    const replay = new EventSourcedRunRecoverySnapshotService(runEventRepository);

    service = new ProjectionRunRecoverySnapshotService(configService, loggerService, metricsService,
      runEventRepository, runRecoveryProjectionRepository, runRecoveryProjectionService, replay);

    const incomplete = await service.getSnapshot(run);

    expect(incomplete.latestSequence).to.equal(1);
    expect(incomplete.partialMessage?.contentItems).to.deep.equal([
      { type: 'text', contentItemId: 'gaia_text_1', text: 'first' },
    ]);
    sinon.assert.notCalled(runRecoveryProjectionService.refreshFromSnapshot);
    events = [event(1, 'first'), event(2, 'second'), event(3, 'last')];

    const recovered = await service.getSnapshot(run);

    expect(recovered.latestSequence).to.equal(3);
    expect(recovered.partialMessage?.contentItems).to.deep.equal([
      { type: 'text', contentItemId: 'gaia_text_1', text: 'firstsecondlast' },
    ]);
    sinon.assert.calledOnce(runRecoveryProjectionService.refreshFromSnapshot);
  });

  it('does not save a terminal replay with sequence gaps as a complete projection', async () => {
    const run = { id: 'run-gap', conversationId: 'conversation', triggerMessageId: 'trigger',
      userId: 'user', status: 'completed' as const, engineType: 'native' as const,
      resultMessageId: 'saved', createdAt: new Date(), updatedAt: new Date() };

    runRecoveryProjectionRepository.getByRunId.resolves(null);
    runEventRepository.list.resolves([{ id: 'event-3', runId: run.id, sequence: 3,
      type: 'message.completed', payload: { message: { id: 'saved', content: [
            { type: 'text', contentItemId: 'gaia_text_1', text: 'Canonical saved answer' },
          ] } }, createdAt: new Date() }]);

    const replay = new EventSourcedRunRecoverySnapshotService(runEventRepository);

    service = new ProjectionRunRecoverySnapshotService(configService, loggerService, metricsService,
      runEventRepository, runRecoveryProjectionRepository, runRecoveryProjectionService, replay);

    const snapshot = await service.getSnapshot(run);

    expect(snapshot.resultMessageId).to.equal('saved');
    expect(snapshot.partialMessage?.contentItems).to.deep.equal([
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Canonical saved answer' },
    ]);
    sinon.assert.notCalled(runRecoveryProjectionService.refreshFromSnapshot);
  });

  it('repairs a legacy terminal projection when a lower event completed its retained history', async () => {
    const run = { id: 'run-gap', conversationId: 'conversation', triggerMessageId: 'trigger',
      userId: 'user', status: 'failed' as const, engineType: 'native' as const,
      createdAt: new Date(), updatedAt: new Date() };
    const events = [1, 2, 3, 4].map(sequence => ({ id: `event-${sequence}`, runId: run.id, sequence,
      type: sequence === 4 ? 'run.failed' : 'message.delta',
      payload: sequence === 4 ? {} : { delta: ['first', 'second', 'third'][sequence - 1] }, createdAt: new Date() }));

    runEventRepository.list.callsFake(async (_runId, after = 0) => events.filter(event => event.sequence > after));
    runRecoveryProjectionRepository.getByRunId.resolves({ ...run, runId: run.id,
      latestSequence: 4, partialMessageId: null,
      partialContentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'firstthird' }],
      resultMessageId: null, errorMessage: null, terminalAt: new Date() } as any);
    service = new ProjectionRunRecoverySnapshotService(configService, loggerService, metricsService,
      runEventRepository, runRecoveryProjectionRepository, runRecoveryProjectionService,
      new EventSourcedRunRecoverySnapshotService(runEventRepository));

    const snapshot = await service.getSnapshot(run);

    expect(snapshot.partialMessage?.contentItems).to.deep.equal([
      { type: 'text', contentItemId: 'gaia_text_1', text: 'firstsecondthird' },
    ]);
    sinon.assert.calledOnce(runRecoveryProjectionService.refreshFromSnapshot);
  });

  it('preserves a terminal projection when contiguous retained history ends before its cursor', async () => {
    const run = { id: 'run-pruned', conversationId: 'conversation', triggerMessageId: 'trigger',
      userId: 'user', status: 'failed' as const, engineType: 'native' as const,
      createdAt: new Date(), updatedAt: new Date() };
    const events = [1, 2].map(sequence => ({ id: `event-${sequence}`, runId: run.id, sequence,
      type: 'message.delta', payload: { delta: 'Fragment' }, createdAt: new Date() }));

    runEventRepository.list.callsFake(async (_runId, after = 0) => events.filter(event => event.sequence > after));
    runRecoveryProjectionRepository.getByRunId.resolves({ ...run, runId: run.id,
      latestSequence: 4, partialMessageId: null,
      partialContentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Retained full partial' }],
      resultMessageId: null, errorMessage: null, terminalAt: new Date() } as any);

    const snapshot = await service.getSnapshot(run);

    expect(snapshot.latestSequence).to.equal(4);
    expect(snapshot.partialMessage?.contentItems).to.deep.equal([
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Retained full partial' },
    ]);
    sinon.assert.notCalled(replaySnapshotService.getReplayResult);
    sinon.assert.notCalled(runRecoveryProjectionService.refreshFromSnapshot);
  });

  it('returns the stored projection snapshot after terminal history has been pruned', async () => {
    runRecoveryProjectionRepository.getByRunId.resolves({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'completed',
      latestSequence: 2,
      partialMessageId: null,
      partialContentItems: [
        { type: 'reasoning_text', text: 'Thinking' },
        { type: 'text', contentItemId: 'gaia_text_1', text: 'Hello' },
      ],
      resultMessageId: null,
      errorMessage: null,
      errorCode: null,
      errorRetryable: null,
      createdAt: new Date('2026-04-12T12:00:00.000Z'),
      updatedAt: new Date('2026-04-12T12:00:02.000Z'),
      terminalAt: null,
    } as any);

    const snapshot = await service.getSnapshot({
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'completed',
      engineType: 'native',
      createdAt: new Date('2026-04-12T12:00:00.000Z'),
      updatedAt: new Date('2026-04-12T12:00:02.000Z'),
    } as any);

    expect(snapshot).to.deep.equal({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'completed',
      latestSequence: 2,
      partialMessage: {
        messageId: null,
        contentItems: [
          { type: 'reasoning_text', text: 'Thinking' },
          { type: 'text', contentItemId: 'gaia_text_1', text: 'Hello' },
        ],
      },
      resultMessageId: null,
      errorMessage: null,
      errorCode: null,
      errorRetryable: null,
    });
    sinon.assert.notCalled(replaySnapshotService.getReplayResult);
    sinon.assert.calledWith(metricsService.incrementCounter, 'run_recovery_projection_hits_total', 1, sinon.match.object);
  });

  it('replays active recovery even when a stored projection exists', async () => {
    runRecoveryProjectionRepository.getByRunId.resolves({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'queued',
      latestSequence: 1,
      partialMessageId: null,
      partialContentItems: [],
      resultMessageId: null,
      errorMessage: null,
      createdAt: new Date('2026-04-12T12:00:00.000Z'),
      updatedAt: new Date('2026-04-12T12:00:00.000Z'),
      terminalAt: null,
    } as any);
    replaySnapshotService.getReplayResult.resolves({ hasSequenceGaps: false, snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'running',
        latestSequence: 1,
        partialMessage: null,
        resultMessageId: null,
        errorMessage: null,
      } } as any);

    const snapshot = await service.getSnapshot({
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'running',
      engineType: 'native',
      createdAt: new Date('2026-04-12T12:00:00.000Z'),
      updatedAt: new Date('2026-04-12T12:00:01.000Z'),
    } as any);

    expect(snapshot.status).to.equal('running');
    sinon.assert.calledOnce(replaySnapshotService.getReplayResult);
    sinon.assert.calledOnce(runRecoveryProjectionService.refreshFromSnapshot);
    sinon.assert.calledWith(metricsService.incrementCounter, 'run_recovery_projection_fallbacks_total', 1, sinon.match({ reason: 'active_run' }));
  });

  it('returns a minimal snapshot when replay fails', async () => {
    runRecoveryProjectionRepository.getByRunId.resolves(null);
    replaySnapshotService.getReplayResult.rejects(new Error('boom'));

    const snapshot = await service.getSnapshot({
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'failed',
      engineType: 'native',
      errorMessage: 'provider failed',
      resultMessageId: 'message-2',
      createdAt: new Date('2026-04-12T12:00:00.000Z'),
      updatedAt: new Date('2026-04-12T12:00:02.000Z'),
    } as any);

    expect(snapshot).to.deep.equal({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'failed',
      latestSequence: 0,
      partialMessage: null,
      resultMessageId: 'message-2',
      errorMessage: 'provider failed',
      errorCode: null,
      errorRetryable: null,
    });
    sinon.assert.calledWith(metricsService.incrementCounter, 'run_recovery_replay_failures_total', 1, sinon.match({ reason: 'projection_missing' }));
  });
});
