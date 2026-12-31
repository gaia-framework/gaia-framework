import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { RunExecutionSnapshotRepository } from "../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js";
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RunOrchestrator } from "../../../domain/services/runs/RunOrchestrator.js";
import { WinstonLoggerService } from "../../services/logging/WinstonLoggerService.js";
import { PersistentRunRecoveryService } from "./PersistentRunRecoveryService.js";
import { VoiceContextSuspended } from '../../../domain/errors/VoiceContextSuspended.js';
import { RunApprovalRepositoryImpl } from '../../persistence/repositories/runs/RunApprovalRepositoryImpl.js';

describe("PersistentRunRecoveryService", () => {
  afterEach(() => sinon.restore());
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let runExecutionSnapshotRepository: sinon.SinonStubbedInstance<RunExecutionSnapshotRepository>;
  let runRepository: sinon.SinonStubbedInstance<RunRepository>;
  let runOrchestrator: sinon.SinonStubbedInstance<RunOrchestrator>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let metricsService: sinon.SinonStubbedInstance<MetricsService>;
  let service: PersistentRunRecoveryService;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    runExecutionSnapshotRepository = {
      save: sinon.stub(),
      getByRunId: sinon.stub(),
      listRecoverableRuns: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunExecutionSnapshotRepository>;
    runRepository = {
      save: sinon.stub(),
      getById: sinon.stub(),
      update: sinon.stub(),
      recordDispatchState: sinon.stub().resolves(true),
      listByConversation: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunRepository>;
    runOrchestrator = {
      dispatchRun: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunOrchestrator>;
    loggerService = sinon.createStubInstance(WinstonLoggerService);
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

    configService.getOptionalNumber.withArgs("queues.registry.runs.recovery.batchSize").returns(50);
    service = new PersistentRunRecoveryService(
      configService,
      runExecutionSnapshotRepository,
      runRepository,
      runOrchestrator,
      loggerService,
      metricsService,
    );
  });

  it('advances past a full page of parked Runs and resets after the final page', async () => {
    configService.getOptionalNumber.withArgs('queues.registry.runs.recovery.batchSize').returns(1);
    const updatedAt = new Date();
    const run = {
      id: 'parked',
      conversationId: 'conversation',
      triggerMessageId: 'message',
      userId: 'owner',
      status: 'running' as const,
      statusDetail: 'waiting_for_approval' as const,
      engineType: 'native' as const,
      createdAt: updatedAt,
      updatedAt,
    };

    runExecutionSnapshotRepository.listRecoverableRuns.onFirstCall().resolves([{
      run,
      input: {
        runId: run.id,
        conversationId: run.conversationId,
        triggerMessageId: run.triggerMessageId,
        userId: run.userId,
        model: 'fixture',
        instructions: '',
        trimmedMessageHistory: [],
      },
    }]);
    runExecutionSnapshotRepository.listRecoverableRuns.onSecondCall().resolves([]);
    runExecutionSnapshotRepository.listRecoverableRuns.onThirdCall().resolves([]);
    runRepository.getById.resolves(run);

    await service.recoverStaleRuns();
    await service.recoverStaleRuns();
    await service.recoverStaleRuns();

    expect(runExecutionSnapshotRepository.listRecoverableRuns.secondCall.args[2])
      .to.deep.equal({ updatedAt, runId: 'parked' });
    expect(runExecutionSnapshotRepository.listRecoverableRuns.thirdCall.args[2]).to.be.undefined;
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  for (const queue of ['inline', 'bullmq'] as const) {
    it(`routes ordinary legacy recovery through the guarded engine in ${queue} mode without upgrading its snapshot`, async () => {
      configService.getOptionalBoolean.withArgs('cache.redis.enabled').returns(queue === 'bullmq');
      configService.getOptionalString.withArgs('queues.defaultProvider').returns(queue);
      const run = {
        id: 'legacy',
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        status: 'running' as const,
        engineType: 'native' as const,
        createdAt: new Date(),
        updatedAt: new Date()
      };
      const input = {
        runId: run.id,
        userId: run.userId,
        conversationId: run.conversationId,
        triggerMessageId: run.triggerMessageId,
        model: 'fixture',
        instructions: '',
        trimmedMessageHistory: []
      };

      runExecutionSnapshotRepository.listRecoverableRuns.resolves([{ run, input }]);
      runRepository.getById.resolves(run);
      runOrchestrator.dispatchRun.resolves({});
      expect(await service.recoverStaleRuns()).to.equal(1);
      sinon.assert.calledOnceWithExactly(runOrchestrator.dispatchRun, input, { dispatchClass: 'recovery', queuedAt: run.updatedAt });
      expect('execution' in input).to.equal(false);
      sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    });
  }

  describe('approval handoff after API or worker restart', () => {
    let active: sinon.SinonStub;
    let request: sinon.SinonStub;
    let assertCurrent: sinon.SinonStub;
    const run = {
      id: 'parked', userId: 'owner', conversationId: 'conversation', triggerMessageId: 'input',
      status: 'running' as const, statusDetail: 'waiting_for_approval' as const,
      engineType: 'native' as const, createdAt: new Date(), updatedAt: new Date(),
    };
    const input = {
      runId: run.id, userId: run.userId, conversationId: run.conversationId,
      triggerMessageId: run.triggerMessageId, model: 'fixture', instructions: '', trimmedMessageHistory: [],
    };
    const decision = { id: 'consent', runId: run.id, userId: run.userId, checkpointId: 'checkpoint', status: 'approved' };

    beforeEach(() => {
      const approvals = sinon.createStubInstance(RunApprovalRepositoryImpl);
      active = approvals.getActiveCheckpointForRun;
      request = approvals.getRequestById;
      assertCurrent = sinon.stub().resolves();
      service = new PersistentRunRecoveryService(configService, runExecutionSnapshotRepository,
        runRepository, runOrchestrator, loggerService, metricsService, { assertCurrent }, undefined, approvals);
      runExecutionSnapshotRepository.listRecoverableRuns.resolves([{ run, input }]);
      runRepository.getById.resolves(run);
      runOrchestrator.dispatchRun.resolves({});
      active.resolves({ id: 'checkpoint', approvalRequestId: 'consent', status: 'approved' });
      request.resolves(decision);
    });

    for (const status of ['approved', 'rejected']) {
      it(`redelivers only the matching ${status} decision`, async () => {
        active.resolves({ id: 'checkpoint', approvalRequestId: 'consent', status });
        request.resolves({ ...decision, status });
        expect(await service.recoverStaleRuns()).to.equal(1);
        sinon.assert.calledOnceWithExactly(runOrchestrator.dispatchRun, input, {
          dispatchClass: 'interactive', approvalRequestId: 'consent', queuedAt: run.updatedAt,
        });
      });
    }

    for (const status of ['waiting', 'context_wait', 'executing', 'consumed']) {
      it(`keeps a ${status} checkpoint parked`, async () => {
        active.resolves({ id: 'checkpoint', approvalRequestId: 'consent', status });
        expect(await service.recoverStaleRuns()).to.equal(0);
        sinon.assert.notCalled(runOrchestrator.dispatchRun);
      });
    }

    it('leaves a fresh decision to the API and recovers it after a missed dispatch', async () => {
      configService.getOptionalNumber.withArgs('queues.registry.runs.recovery.intervalMs').returns(5000);
      request.resolves({ ...decision, decidedAt: new Date() });
      expect(await service.recoverStaleRuns()).to.equal(0);
      request.resolves({ ...decision, decidedAt: new Date(Date.now() - 6000) });
      expect(await service.recoverStaleRuns()).to.equal(1);
      sinon.assert.calledOnce(runOrchestrator.dispatchRun);
    });

    it('does not bypass a voice hold or report it as a dispatch error', async () => {
      runExecutionSnapshotRepository.listRecoverableRuns.resolves([{ run, input: {
        ...input, voice: { sessionId: 'session', taskId: 'task', contextRevision: 1 },
      } }]);
      assertCurrent.rejects(new VoiceContextSuspended('task', 'hold', 'question'));
      expect(await service.recoverStaleRuns()).to.equal(0);
      sinon.assert.notCalled(runOrchestrator.dispatchRun);
      sinon.assert.notCalled(loggerService.error);
    });

    it('ignores a stale decision for a different checkpoint', async () => {
      request.resolves({ ...decision, checkpointId: 'previous' });
      expect(await service.recoverStaleRuns()).to.equal(0);
      sinon.assert.notCalled(runOrchestrator.dispatchRun);
    });

    it('requires the final voice child authorization before redelivery', async () => {
      runRepository.getById.resolves({ ...run, parentRunId: 'parent' });
      for (const ready of [undefined, false, true]) {
        request.resolves({ ...decision, metadata: { decisionAudit: { source: 'realtime' }, voiceChildDispatchReady: ready } });
        expect(await service.recoverStaleRuns()).to.equal(ready ? 1 : 0);
      }
      sinon.assert.calledOnce(runOrchestrator.dispatchRun);
    });
  });

  for (const statusDetail of ['waiting_for_approval', 'waiting_for_recovery'] as const) {
    it(`dispatches expired ${statusDetail} Runs only to enforce their persisted deadline`, async () => {
      const run = {
        id: 'expired',
        conversationId: 'conversation',
        triggerMessageId: 'message',
        userId: 'owner',
        status: 'running' as const,
        statusDetail,
        engineType: 'native' as const,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      runExecutionSnapshotRepository.listRecoverableRuns.resolves([{
        run,
        input: {
          runId: run.id,
          conversationId: run.conversationId,
          triggerMessageId: run.triggerMessageId,
          userId: run.userId,
          model: 'fixture',
          instructions: '',
          trimmedMessageHistory: [],
          execution: { durable: true, maxToolCallRounds: null, deadlineAt: new Date(Date.now() - 1).toISOString() },
        },
      }]);
      runRepository.getById.resolves(run);
      runOrchestrator.dispatchRun.resolves({});

      expect(await service.recoverStaleRuns()).to.equal(1);
      sinon.assert.calledOnce(runOrchestrator.dispatchRun);
    });
  }

  for (const cancelRequested of [false, true]) {
    it(`${cancelRequested ? 'dispatches cancellation for' : 'does not automatically retry'} a budget-paused Run`, async () => {
      const run = {
        id: 'paused-budget',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        userId: 'owner',
        status: 'running' as const,
        statusDetail: 'waiting_for_budget' as const,
        engineType: 'native' as const,
        cancelRequestedAt: cancelRequested ? new Date() : undefined,
        createdAt: new Date(),
        updatedAt: new Date()
      };
      const input = {
        runId: run.id,
        userId: run.userId,
        conversationId: run.conversationId,
        triggerMessageId: run.triggerMessageId,
        model: 'fixture',
        instructions: '',
        trimmedMessageHistory: [],
        execution: {
          version: 1 as const,
          durable: true,
          maxToolCallRounds: 1,
          deadlineAt: new Date(Date.now() - 1).toISOString()
        }
      };
      const original = structuredClone(input);

      runExecutionSnapshotRepository.listRecoverableRuns.resolves([{ run, input }]);
      runRepository.getById.resolves(run);
      runOrchestrator.dispatchRun.resolves({});
      expect(await service.recoverStaleRuns()).to.equal(cancelRequested ? 1 : 0);
      expect(input).to.deep.equal(original);

      if (cancelRequested) sinon.assert.calledOnceWithExactly(runOrchestrator.dispatchRun, input,
        { dispatchClass: 'recovery', queuedAt: run.updatedAt });
      else sinon.assert.notCalled(runOrchestrator.dispatchRun);

      sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    });
  }

  it('does not reopen a historical terminal deadline failure as a resumable budget wait', async () => {
    const run = {
      id: 'old-failure',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'failed' as const,
      errorCode: 'execution_deadline_exceeded',
      engineType: 'native' as const,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    runExecutionSnapshotRepository.listRecoverableRuns.resolves([{
      run,
      input: {
        runId: run.id,
        userId: run.userId,
        conversationId: run.conversationId,
        triggerMessageId: run.triggerMessageId,
        model: 'fixture',
        instructions: '',
        trimmedMessageHistory: [],
        execution: { durable: true, maxToolCallRounds: 1 }
      }
    }]);
    runRepository.getById.resolves(run);
    expect(await service.recoverStaleRuns()).to.equal(0);
    sinon.assert.notCalled(runRepository.update);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it("re-dispatches recoverable runs and updates execution ids", async () => {
    runExecutionSnapshotRepository.listRecoverableRuns.resolves([
      {
        run: {
          id: "run-1",
          conversationId: "conversation-1",
          triggerMessageId: "message-1",
          userId: "user-1",
          status: "queued",
          engineType: "native",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        input: {
          runId: "run-1",
          userId: "user-1",
          conversationId: "conversation-1",
          triggerMessageId: "message-1",
          model: "gpt-4.1",
          instructions: "Be helpful",
          trimmedMessageHistory: [],
          execution: { version: 1, durable: true, maxToolCallRounds: null },
        },
        leaseOwnerId: null,
        leaseExpiresAt: null,
      },
    ] as any);
    runRepository.getById.resolves({
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    runOrchestrator.dispatchRun.resolves({ executionId: "job-1" });

    const recoveredCount = await service.recoverStaleRuns();

    expect(recoveredCount).to.equal(1);
    sinon.assert.calledWith(
      runOrchestrator.dispatchRun,
      sinon.match.any,
      sinon.match({ dispatchClass: "recovery" }),
    );
    sinon.assert.calledOnce(runRepository.recordDispatchState!);
    expect(runRepository.recordDispatchState!.firstCall.args[1].executionId).to.equal("job-1");
    sinon.assert.notCalled(runRepository.update);
    sinon.assert.calledWith(metricsService.incrementCounter, "runs_recovered_total", 1, sinon.match.object);
  });

  for (const detail of ['queued_subagent', 'waiting_for_subagents'] as const)
    it(`does not dispatch ${detail} before durable admission or wait readiness`, async () => {
      const run = {
        id: 'parent',
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        status: 'running' as const,
        statusDetail: detail,
        engineType: 'native' as const,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      runExecutionSnapshotRepository.listRecoverableRuns.resolves([{
        run,
        input: {
          runId: run.id,
          userId: run.userId,
          conversationId: run.conversationId,
          triggerMessageId: 'input',
          model: 'test/model',
          instructions: '',
          trimmedMessageHistory: [],
          execution: { version: 1, durable: true, maxToolCallRounds: null }
        },
      }]);
      runRepository.getById.resolves(run);
      expect(await service.recoverStaleRuns()).to.equal(0);
      sinon.assert.notCalled(runOrchestrator.dispatchRun);
    });

  for (const cancelRequested of [false, true])
    it(`recovers a subagent wait when ${cancelRequested ? 'cancellation overrides readiness' : 'children are terminal'}`, async () => {
      const run = {
        id: 'parent',
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        status: 'running' as const,
        statusDetail: 'waiting_for_subagents' as const,
        engineType: 'native' as const,
        cancelRequestedAt: cancelRequested ? new Date() : undefined,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const isReadyToResume = sinon.stub().resolves(!cancelRequested);

      Object.assign(service, { subagents: { isReadyToResume } });
      runExecutionSnapshotRepository.listRecoverableRuns.resolves([{
        run,
        input: {
          runId: run.id,
          userId: run.userId,
          conversationId: run.conversationId,
          triggerMessageId: 'input',
          model: 'test/model',
          instructions: '',
          trimmedMessageHistory: [],
          execution: { version: 1, durable: true, maxToolCallRounds: null }
        },
      }]);
      runRepository.getById.resolves(run);
      runOrchestrator.dispatchRun.resolves({});
      expect(await service.recoverStaleRuns()).to.equal(1);
      sinon.assert.calledOnce(runOrchestrator.dispatchRun);

      if (cancelRequested)
        sinon.assert.notCalled(isReadyToResume);
    });

  it("skips runs that have already become terminal before recovery executes", async () => {
    runExecutionSnapshotRepository.listRecoverableRuns.resolves([
      {
        run: {
          id: "run-1",
          conversationId: "conversation-1",
          triggerMessageId: "message-1",
          userId: "user-1",
          status: "queued",
          engineType: "native",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        input: {
          runId: "run-1",
          userId: "user-1",
          conversationId: "conversation-1",
          triggerMessageId: "message-1",
          model: "gpt-4.1",
          instructions: "Be helpful",
          trimmedMessageHistory: [],
          execution: { version: 1, durable: true, maxToolCallRounds: null },
        },
      },
    ] as any);
    runRepository.getById.resolves({
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "completed",
      engineType: "native",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);

    const recoveredCount = await service.recoverStaleRuns();

    expect(recoveredCount).to.equal(0);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
    sinon.assert.notCalled(runRepository.update);
  });

  it("re-dispatches intentionally deferred queued runs through the interactive lane", async () => {
    runExecutionSnapshotRepository.listRecoverableRuns.resolves([
      {
        run: {
          id: "run-2",
          conversationId: "conversation-1",
          triggerMessageId: "message-1",
          userId: "user-1",
          status: "queued",
          statusDetail: "queued_backpressure",
          engineType: "native",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        input: {
          runId: "run-2",
          userId: "user-1",
          conversationId: "conversation-1",
          triggerMessageId: "message-1",
          model: "gpt-4.1",
          instructions: "Be helpful",
          trimmedMessageHistory: [],
          execution: { version: 1, durable: true, maxToolCallRounds: null },
        },
      },
    ] as any);
    runRepository.getById.resolves({
      id: "run-2",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "queued",
      statusDetail: "queued_backpressure",
      engineType: "native",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    runOrchestrator.dispatchRun.resolves({ executionId: "job-2", dispatchClass: "interactive" });

    const recoveredCount = await service.recoverStaleRuns();

    expect(recoveredCount).to.equal(1);
    sinon.assert.calledWith(
      runOrchestrator.dispatchRun,
      sinon.match.any,
      sinon.match({ dispatchClass: "interactive" }),
    );
    sinon.assert.calledOnce(runRepository.recordDispatchState!);
    const dispatchState = runRepository.recordDispatchState!.firstCall.args[1];

    expect(dispatchState.clearDeferredStatus).to.equal(true);
    expect(dispatchState.executionId).to.equal("job-2");
    sinon.assert.notCalled(runRepository.update);
  });
});
