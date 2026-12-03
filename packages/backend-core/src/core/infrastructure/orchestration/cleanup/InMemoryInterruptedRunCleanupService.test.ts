import type { RunExecutionSnapshotRepository } from '../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { Run } from "../../../domain/models/runs/Run.js";
import { RunEventRepository } from "../../../domain/ports/repositories/runs/RunEventRepository.js";
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RunEventSequenceGenerator } from "../../../domain/services/runs/RunEventSequenceGenerator.js";
import { RunRecoveryProjectionService } from "../../../domain/services/runs/RunRecoveryProjectionService.js";
import { InMemoryInterruptedRunCleanupService } from "./InMemoryInterruptedRunCleanupService.js";

const createRun = (overrides: Partial<Run> = {}): Run => ({
  id: "run-1",
  conversationId: "conversation-1",
  triggerMessageId: "message-1",
  userId: "user-1",
  status: "running",
  engineType: "native",
  createdAt: new Date("2026-05-01T00:00:00.000Z"),
  updatedAt: new Date("2026-05-01T00:01:00.000Z"),
  ...overrides,
});

describe("InMemoryInterruptedRunCleanupService", () => {
  let clock: sinon.SinonFakeTimers;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let runRepository: sinon.SinonStubbedInstance<RunRepository>;
  let runEventRepository: sinon.SinonStubbedInstance<RunEventRepository>;
  let runEventSequenceGenerator: sinon.SinonStubbedInstance<RunEventSequenceGenerator>;
  let runRecoveryProjectionService: sinon.SinonStubbedInstance<RunRecoveryProjectionService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let metricsService: sinon.SinonStubbedInstance<MetricsService>;
  let service: InMemoryInterruptedRunCleanupService;

  beforeEach(() => {
    clock = sinon.useFakeTimers(new Date("2026-05-01T00:02:30.000Z"));
    configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalBoolean.withArgs("runs.inMemory.failInterruptedRunsOnStartup.enabled").returns(true);
    configService.getOptionalBoolean.withArgs("cache.redis.enabled").returns(false);
    configService.getOptionalString.withArgs("queues.defaultProvider").returns("memory");
    configService.getOptionalNumber.withArgs("runs.inMemory.failInterruptedRunsOnStartup.staleAfterMs").returns(60_000);
    configService.getOptionalNumber.withArgs("runs.inMemory.failInterruptedRunsOnStartup.batchSize").returns(100);

    runRepository = {
      save: sinon.stub(),
      getById: sinon.stub(),
      update: sinon.stub(),
      listByConversation: sinon.stub(),
      listStaleInterruptedInMemoryRuns: sinon.stub(),
      failStaleInterruptedInMemoryRun: sinon.stub(),
      deleteTerminalRunsOlderThan: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunRepository>;

    runEventRepository = {
      append: sinon.stub().resolves(),
      list: sinon.stub().resolves([{ id: "event-1", runId: "run-1", sequence: 7, type: "run.created", payload: {}, createdAt: new Date() }]),
      deleteTerminalRunEventsOlderThan: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunEventRepository>;

    runEventSequenceGenerator = {
      initialize: sinon.stub().resolves(),
      next: sinon.stub().resolves(8),
      clear: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<RunEventSequenceGenerator>;

    runRecoveryProjectionService = {
      applyEvent: sinon.stub().resolves(),
      refreshFromSnapshot: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunRecoveryProjectionService>;

    loggerService = {
      debug: sinon.stub(),
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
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

    service = new InMemoryInterruptedRunCleanupService(
      configService,
      runRepository,
      runEventRepository,
      runEventSequenceGenerator,
      runRecoveryProjectionService,
      loggerService,
      metricsService,
    );
  });

  afterEach(() => {
    clock.restore();
  });

  it('preserves a durable Run during standalone startup cleanup', async () => {
    const candidate = createRun({ id: 'durable-run', status: 'running' });
    const snapshots = {
      getByRunId: sinon.stub().resolves({ input: { execution: { durable: true } } }),
    } as unknown as RunExecutionSnapshotRepository;
    const durableCleanup = new InMemoryInterruptedRunCleanupService(
      configService, runRepository, runEventRepository, runEventSequenceGenerator,
      runRecoveryProjectionService, loggerService, metricsService, snapshots,
    );
    runRepository.listStaleInterruptedInMemoryRuns.resolves([candidate]);

    expect(await durableCleanup.failInterruptedRunsOnStartup()).to.equal(0);
    sinon.assert.notCalled(runRepository.failStaleInterruptedInMemoryRun);
  });

  it("fails stale queued and running runs in in-memory mode", async () => {
    const runningRun = createRun({ id: "run-running", status: "running" });
    const queuedRun = createRun({ id: "run-queued", status: "queued" });
    const failedRunningRun = createRun({
      ...runningRun,
      status: "failed",
      errorMessage: "Run was interrupted by backend restart or worker loss.",
      completedAt: new Date(),
    });
    const failedQueuedRun = createRun({
      ...queuedRun,
      status: "failed",
      errorMessage: "Run was interrupted by backend restart or worker loss.",
      completedAt: new Date(),
    });

    runRepository.listStaleInterruptedInMemoryRuns.resolves([runningRun, queuedRun]);
    runRepository.failStaleInterruptedInMemoryRun
      .withArgs("run-running", sinon.match.date, sinon.match.string, sinon.match.date)
      .resolves(failedRunningRun);
    runRepository.failStaleInterruptedInMemoryRun
      .withArgs("run-queued", sinon.match.date, sinon.match.string, sinon.match.date)
      .resolves(failedQueuedRun);
    runEventRepository.list
      .withArgs("run-running")
      .resolves([{ id: "event-1", runId: "run-running", sequence: 2, type: "run.created", payload: {}, createdAt: new Date() }]);
    runEventRepository.list
      .withArgs("run-queued")
      .resolves([{ id: "event-2", runId: "run-queued", sequence: 4, type: "run.created", payload: {}, createdAt: new Date() }]);
    runEventSequenceGenerator.next.onFirstCall().resolves(3);
    runEventSequenceGenerator.next.onSecondCall().resolves(5);

    const failedCount = await service.failInterruptedRunsOnStartup();

    expect(failedCount).to.equal(2);
    sinon.assert.calledOnceWithExactly(runRepository.listStaleInterruptedInMemoryRuns, {
      updatedBefore: new Date("2026-05-01T00:01:30.000Z"),
      limit: 100,
    });
    sinon.assert.calledWithExactly(runEventSequenceGenerator.initialize, "run-running", 2);
    sinon.assert.calledWithExactly(runEventSequenceGenerator.initialize, "run-queued", 4);
    sinon.assert.calledTwice(runEventRepository.append);
    expect(runEventRepository.append.firstCall.args[0]).to.include({ runId: "run-running", sequence: 3, type: "run.failed" });
    expect(runEventRepository.append.firstCall.args[0].payload).to.deep.include({
      runId: "run-running",
      error: "Run was interrupted by backend restart or worker loss.",
      reason: "in_memory_startup_cleanup",
    });
    expect(runEventRepository.append.secondCall.args[0]).to.include({ runId: "run-queued", sequence: 5, type: "run.failed" });
    sinon.assert.calledTwice(runRecoveryProjectionService.applyEvent);
    sinon.assert.calledWithExactly(runEventSequenceGenerator.clear, "run-running");
    sinon.assert.calledWithExactly(runEventSequenceGenerator.clear, "run-queued");
  });

  for (const delayed of [false, true]) {
    it(`pages past preserved durable Runs before filling the ${delayed ? 'grace-period' : 'stale'} cleanup batch`, async () => {
      configService.getOptionalNumber.withArgs('runs.inMemory.failInterruptedRunsOnStartup.batchSize').returns(1);
      const updatedAt = new Date(Date.now() - (delayed ? 1_000 : 90_000));
      const preserved = createRun({ id: 'a-durable', updatedAt, statusDetail: 'waiting_for_recovery' });
      const interrupted = createRun({ id: 'b-legacy', updatedAt });
      const snapshotLookup = sinon.stub().resolves(null);
      snapshotLookup.withArgs(preserved.id).resolves({ input: { execution: { durable: true } } });
      const snapshots = { getByRunId: snapshotLookup } as unknown as RunExecutionSnapshotRepository;
      const cleanup = new InMemoryInterruptedRunCleanupService(configService, runRepository,
        runEventRepository, runEventSequenceGenerator, runRecoveryProjectionService, loggerService, metricsService, snapshots);
      runRepository.listStaleInterruptedInMemoryRuns.callsFake(async query =>
        [preserved, interrupted].filter(run => run.updatedAt <= query.updatedBefore
          && (!query.after || run.id > query.after.id)).slice(0, query.limit));
      runRepository.failStaleInterruptedInMemoryRun.withArgs(interrupted.id)
        .resolves({ ...interrupted, status: 'failed' });

      if (delayed) {
        const host = await cleanup.startStartupCleanup();
        sinon.assert.notCalled(runRepository.failStaleInterruptedInMemoryRun);
        await clock.tickAsync(60_000);
        await host.stop();
      } else {
        expect(await cleanup.failInterruptedRunsOnStartup()).to.equal(1);
      }
      sinon.assert.calledOnce(runRepository.failStaleInterruptedInMemoryRun);
      expect(runRepository.failStaleInterruptedInMemoryRun.firstCall.args[0]).to.equal(interrupted.id);
      sinon.assert.calledWithExactly(runRepository.listStaleInterruptedInMemoryRuns, {
        updatedBefore: delayed ? new Date(Date.now() - 60_001) : new Date(Date.now() - 60_000),
        limit: 1, after: { id: preserved.id },
      });
    });
  }

  it("does not run when durable BullMQ mode is enabled", async () => {
    configService.getOptionalBoolean.withArgs("cache.redis.enabled").returns(true);
    configService.getOptionalString.withArgs("queues.defaultProvider").returns("bullmq");

    const failedCount = await service.failInterruptedRunsOnStartup();

    expect(failedCount).to.equal(0);
    sinon.assert.notCalled(runRepository.listStaleInterruptedInMemoryRuns);
  });

  it("does not run when disabled by config", async () => {
    configService.getOptionalBoolean.withArgs("runs.inMemory.failInterruptedRunsOnStartup.enabled").returns(false);

    const failedCount = await service.failInterruptedRunsOnStartup();

    expect(failedCount).to.equal(0);
    sinon.assert.notCalled(runRepository.listStaleInterruptedInMemoryRuns);
  });

  it("does not emit events for candidates that no longer qualify", async () => {
    const candidate = createRun({ statusDetail: "waiting_for_approval" });
    runRepository.listStaleInterruptedInMemoryRuns.resolves([candidate]);
    runRepository.failStaleInterruptedInMemoryRun.resolves(null);

    const failedCount = await service.failInterruptedRunsOnStartup();

    expect(failedCount).to.equal(0);
    sinon.assert.calledOnce(runRepository.failStaleInterruptedInMemoryRun);
    sinon.assert.notCalled(runEventRepository.append);
    sinon.assert.notCalled(runRecoveryProjectionService.applyEvent);
  });

  it("clamps very small staleAfterMs values", async () => {
    configService.getOptionalNumber.withArgs("runs.inMemory.failInterruptedRunsOnStartup.staleAfterMs").returns(1);
    runRepository.listStaleInterruptedInMemoryRuns.resolves([]);

    await service.failInterruptedRunsOnStartup();

    sinon.assert.calledOnceWithExactly(runRepository.listStaleInterruptedInMemoryRuns, {
      updatedBefore: new Date("2026-05-01T00:02:25.000Z"),
      limit: 100,
    });
  });

  it("rechecks only captured startup candidates after the grace period", async () => {
    const candidate = createRun({ updatedAt: new Date(Date.now() - 1_000) });
    runRepository.listStaleInterruptedInMemoryRuns.onFirstCall().resolves([]);
    runRepository.listStaleInterruptedInMemoryRuns.onSecondCall().resolves([candidate]);
    runRepository.failStaleInterruptedInMemoryRun.resolves({ ...candidate, status: "failed" });

    const host = await service.startStartupCleanup();
    sinon.assert.calledWithExactly(runRepository.listStaleInterruptedInMemoryRuns, {
      updatedBefore: new Date("2026-05-01T00:02:29.999Z"), limit: 100,
    });
    await clock.tickAsync(59_999);
    sinon.assert.notCalled(runRepository.failStaleInterruptedInMemoryRun);
    await clock.tickAsync(1);
    sinon.assert.calledOnceWithExactly(runRepository.failStaleInterruptedInMemoryRun,
      candidate.id, candidate.updatedAt, sinon.match.string, sinon.match.date);
    sinon.assert.calledOnce(runRecoveryProjectionService.applyEvent);
    await clock.tickAsync(120_000);
    sinon.assert.calledTwice(runRepository.listStaleInterruptedInMemoryRuns);
    sinon.assert.calledOnce(runRepository.failStaleInterruptedInMemoryRun);
    await host.stop();
  });

  it("preserves candidates that were updated, completed or began waiting for approval", async () => {
    const candidate = createRun({ updatedAt: new Date(Date.now() - 1_000) });
    runRepository.listStaleInterruptedInMemoryRuns.onFirstCall().resolves([]);
    runRepository.listStaleInterruptedInMemoryRuns.onSecondCall().resolves([candidate]);
    runRepository.failStaleInterruptedInMemoryRun.resolves(null);

    const host = await service.startStartupCleanup();
    await clock.tickAsync(60_000);
    sinon.assert.calledOnceWithExactly(runRepository.failStaleInterruptedInMemoryRun,
      candidate.id, candidate.updatedAt, sinon.match.string, sinon.match.date);
    sinon.assert.notCalled(runEventRepository.append);
    await host.stop();
  });

  it("cancels the deferred recheck when the backend stops", async () => {
    runRepository.listStaleInterruptedInMemoryRuns.onFirstCall().resolves([]);
    runRepository.listStaleInterruptedInMemoryRuns.onSecondCall().resolves([createRun()]);
    const host = await service.startStartupCleanup();
    await host.stop();
    await clock.tickAsync(120_000);
    sinon.assert.notCalled(runRepository.failStaleInterruptedInMemoryRun);
  });

  it("awaits an in-flight recheck before services can be disconnected", async () => {
    runRepository.listStaleInterruptedInMemoryRuns.onFirstCall().resolves([]);
    runRepository.listStaleInterruptedInMemoryRuns.onSecondCall().resolves([createRun(), createRun({ id: "second" })]);
    let finish!: (value: null) => void;
    runRepository.failStaleInterruptedInMemoryRun.returns(new Promise(resolve => { finish = resolve; }));
    const host = await service.startStartupCleanup();
    await clock.tickAsync(60_000);
    let stopped = false;
    const stopping = host.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).to.equal(false);
    finish(null);
    await stopping;
    sinon.assert.calledOnce(runRepository.failStaleInterruptedInMemoryRun);
  });

  it("reports a deferred database failure without an unhandled rejection", async () => {
    runRepository.listStaleInterruptedInMemoryRuns.onFirstCall().resolves([]);
    runRepository.listStaleInterruptedInMemoryRuns.onSecondCall().resolves([createRun()]);
    runRepository.failStaleInterruptedInMemoryRun.rejects(new Error("private connection details"));
    const host = await service.startStartupCleanup();
    await clock.tickAsync(60_000);
    sinon.assert.calledOnceWithExactly(loggerService.error, sinon.match.string, { errorType: "Error" });
    await host.stop();
  });

  it("does not schedule a recheck for durable queues or disabled cleanup", async () => {
    for (const durable of [true, false]) {
      configService.getOptionalBoolean.withArgs("cache.redis.enabled").returns(durable);
      configService.getOptionalString.withArgs("queues.defaultProvider").returns(durable ? "bullmq" : "memory");
      configService.getOptionalBoolean.withArgs("runs.inMemory.failInterruptedRunsOnStartup.enabled").returns(durable);
      const host = await service.startStartupCleanup();
      await clock.tickAsync(120_000);
      await host.stop();
    }
    sinon.assert.notCalled(runRepository.listStaleInterruptedInMemoryRuns);
    sinon.assert.notCalled(runRepository.failStaleInterruptedInMemoryRun);
  });

});
