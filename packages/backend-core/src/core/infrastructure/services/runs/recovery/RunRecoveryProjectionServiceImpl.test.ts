import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { RunRecoveryProjectionRepository } from '../../../../domain/ports/repositories/runs/RunRecoveryProjectionRepository.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { RunEventTimingTracker } from '../../../../domain/services/runs/RunEventTimingTracker.js';
import { RunRecoveryProjectionServiceImpl } from './RunRecoveryProjectionServiceImpl.js';

describe('RunRecoveryProjectionServiceImpl', () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let metricsService: sinon.SinonStubbedInstance<MetricsService>;
  let runEventTimingTracker: sinon.SinonStubbedInstance<RunEventTimingTracker>;
  let runRecoveryProjectionRepository: sinon.SinonStubbedInstance<RunRecoveryProjectionRepository>;
  let service: RunRecoveryProjectionServiceImpl;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalBoolean.returns(true);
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
    runEventTimingTracker = {
      recordAppendCompleted: sinon.stub(),
      getAppendCompletedAt: sinon.stub().returns(100),
    } as unknown as sinon.SinonStubbedInstance<RunEventTimingTracker>;
    runRecoveryProjectionRepository = {
      getByRunId: sinon.stub(),
      saveIfSequenceAdvances: sinon.stub().resolves(true),
      saveIfSequenceIsCurrentOrNewer: sinon.stub().resolves(true),
      deleteTerminalProjectionsOlderThan: sinon.stub().resolves(0),
    } as unknown as sinon.SinonStubbedInstance<RunRecoveryProjectionRepository>;

    service = new RunRecoveryProjectionServiceImpl(
      configService,
      loggerService,
      metricsService,
      runEventTimingTracker,
      runRecoveryProjectionRepository,
    );
  });

  it('folds contiguous delta events into the persisted recovery projection', async () => {
    runRecoveryProjectionRepository.getByRunId.resolves({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 1,
      partialMessageId: null,
      partialContentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Hello' }],
      resultMessageId: null,
      errorMessage: null,
      createdAt: new Date('2026-04-12T12:00:00.000Z'),
      updatedAt: new Date('2026-04-12T12:00:01.000Z'),
      terminalAt: null,
    } as any);

    await service.applyEvent(
      {
        id: 'run-1',
        conversationId: 'conversation-1',
        triggerMessageId: 'message-1',
        userId: 'user-1',
        status: 'running',
        engineType: 'native',
        createdAt: new Date('2026-04-12T12:00:00.000Z'),
        updatedAt: new Date('2026-04-12T12:00:02.000Z'),
      } as any,
      {
        id: 'event-2',
        runId: 'run-1',
        sequence: 2,
        type: 'message.delta',
        payload: { delta: ' world' },
        createdAt: new Date('2026-04-12T12:00:02.000Z'),
      } as any,
    );

    sinon.assert.calledOnce(runRecoveryProjectionRepository.saveIfSequenceAdvances);
    expect(runRecoveryProjectionRepository.saveIfSequenceAdvances.getCall(0).args[0]).to.deep.include({
      runId: 'run-1',
      latestSequence: 2,
    });
    expect(runRecoveryProjectionRepository.saveIfSequenceAdvances.getCall(0).args[0].partialContentItems).to.deep.equal([
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Hello world' },
    ]);
    sinon.assert.calledWith(
      metricsService.recordHistogram,
      'run_event_append_to_projection_ms',
      sinon.match.number,
      sinon.match({ event_type: 'message.delta', engine_type: 'native', projection_mode: 'incremental' }),
    );
    sinon.assert.calledWith(
      metricsService.recordHistogram,
      'run_recovery_projection_repository_read_ms',
      sinon.match.number,
      sinon.match({ stage: 'event', event_type: 'message.delta', result: 'hit' }),
    );
    sinon.assert.calledWith(
      metricsService.recordHistogram,
      'run_recovery_projection_fold_ms',
      sinon.match.number,
      sinon.match({ stage: 'event', event_type: 'message.delta', source: 'update' }),
    );
    sinon.assert.calledWith(
      metricsService.recordHistogram,
      'run_recovery_projection_write_ms',
      sinon.match.number,
      sinon.match({ stage: 'event', event_type: 'message.delta', outcome: 'applied' }),
    );
  });

  it('refuses to advance the projection when a sequence gap is detected', async () => {
    runRecoveryProjectionRepository.getByRunId.resolves({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 2,
      partialMessageId: null,
      partialContentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Hello' }],
      resultMessageId: null,
      errorMessage: null,
      createdAt: new Date('2026-04-12T12:00:00.000Z'),
      updatedAt: new Date('2026-04-12T12:00:02.000Z'),
      terminalAt: null,
    } as any);

    await service.applyEvent(
      {
        id: 'run-1',
        conversationId: 'conversation-1',
        triggerMessageId: 'message-1',
        userId: 'user-1',
        status: 'running',
        engineType: 'native',
        createdAt: new Date('2026-04-12T12:00:00.000Z'),
        updatedAt: new Date('2026-04-12T12:00:04.000Z'),
      } as any,
      {
        id: 'event-4',
        runId: 'run-1',
        sequence: 4,
        type: 'message.delta',
        payload: { delta: ' world' },
        createdAt: new Date('2026-04-12T12:00:04.000Z'),
      } as any,
    );

    sinon.assert.notCalled(runRecoveryProjectionRepository.saveIfSequenceAdvances);
    sinon.assert.calledWith(
      metricsService.incrementCounter,
      'run_recovery_projection_gaps_total',
      1,
      sinon.match({ reason: 'sequence_gap' }),
    );
    sinon.assert.neverCalledWith(
      metricsService.recordHistogram,
      'run_event_append_to_projection_ms',
      sinon.match.any,
      sinon.match.any,
    );
  });

  it('records an upsert conflict metric when an event write loses a race', async () => {
    runRecoveryProjectionRepository.getByRunId.resolves({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 1,
      partialMessageId: null,
      partialContentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Hello' }],
      resultMessageId: null,
      errorMessage: null,
      createdAt: new Date('2026-04-12T12:00:00.000Z'),
      updatedAt: new Date('2026-04-12T12:00:01.000Z'),
      terminalAt: null,
    } as any);
    runRecoveryProjectionRepository.saveIfSequenceAdvances.resolves(false);

    await service.applyEvent(
      {
        id: 'run-1',
        conversationId: 'conversation-1',
        triggerMessageId: 'message-1',
        userId: 'user-1',
        status: 'running',
        engineType: 'native',
        createdAt: new Date('2026-04-12T12:00:00.000Z'),
        updatedAt: new Date('2026-04-12T12:00:02.000Z'),
      } as any,
      {
        id: 'event-2',
        runId: 'run-1',
        sequence: 2,
        type: 'message.delta',
        payload: { delta: ' world' },
        createdAt: new Date('2026-04-12T12:00:02.000Z'),
      } as any,
    );

    sinon.assert.calledWith(
      metricsService.incrementCounter,
      'run_recovery_projection_upsert_conflicts_total',
      1,
      sinon.match({ stage: 'event', type: 'message.delta', reason: 'sequence_race' }),
    );
    sinon.assert.calledWith(
      metricsService.recordHistogram,
      'run_recovery_projection_write_ms',
      sinon.match.number,
      sinon.match({ stage: 'event', event_type: 'message.delta', outcome: 'skipped' }),
    );
    sinon.assert.neverCalledWith(
      metricsService.recordHistogram,
      'run_event_append_to_projection_ms',
      sinon.match.any,
      sinon.match.any,
    );
  });

  it('records an upsert conflict metric when a refresh is skipped because projection is newer', async () => {
    runRecoveryProjectionRepository.saveIfSequenceIsCurrentOrNewer.resolves(false);

    await service.refreshFromSnapshot(
      {
        id: 'run-1',
        conversationId: 'conversation-1',
        triggerMessageId: 'message-1',
        userId: 'user-1',
        status: 'running',
        engineType: 'native',
        createdAt: new Date('2026-04-12T12:00:00.000Z'),
        updatedAt: new Date('2026-04-12T12:00:02.000Z'),
      } as any,
      {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'running',
        latestSequence: 4,
        partialMessageId: null,
        partialContentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Hello world' }],
        resultMessageId: null,
        errorMessage: null,
        createdAt: new Date('2026-04-12T12:00:00.000Z'),
        updatedAt: new Date('2026-04-12T12:00:02.000Z'),
        terminalAt: null,
      } as any,
    );

    sinon.assert.calledWith(
      metricsService.incrementCounter,
      'run_recovery_projection_upsert_conflicts_total',
      1,
      sinon.match({ stage: 'refresh', reason: 'newer_projection_exists' }),
    );
    sinon.assert.calledWith(
      metricsService.recordHistogram,
      'run_recovery_projection_fold_ms',
      sinon.match.number,
      sinon.match({ stage: 'refresh', source: 'snapshot' }),
    );
    sinon.assert.calledWith(
      metricsService.recordHistogram,
      'run_recovery_projection_write_ms',
      sinon.match.number,
      sinon.match({ stage: 'refresh', outcome: 'skipped' }),
    );
  });
});