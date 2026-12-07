import { expect } from "chai";
import sinon from "sinon";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { ConnectedDeviceEvent } from "../../domain/entities/ConnectedDevice.js";
import type { ConnectedDeviceRepository } from "../../domain/ports/repositories/ConnectedDeviceRepository.js";
import { ConnectedDeviceEventEvaluationWorkerService } from "./ConnectedDeviceEventEvaluationWorkerService.js";
import { ConnectedDeviceEventWatcherService } from "./ConnectedDeviceEventWatcherService.js";

describe("ConnectedDeviceEventEvaluationWorkerService", () => {
  const event: ConnectedDeviceEvent = {
    id: "event-1",
    userId: "user-1",
    deviceId: "device-1",
    sessionId: "session-1",
    eventType: "device.motion",
    ingressTransport: "local_agent_websocket",
    severity: "info",
    occurredAt: new Date("2026-07-28T12:00:00.000Z"),
    receivedAt: new Date("2026-07-28T12:00:00.000Z"),
  };
  const logger: LoggerService = {
    debug: sinon.stub(),
    error: sinon.stub(),
    info: sinon.stub(),
    warn: sinon.stub(),
  };

  afterEach(() => {
    sinon.restore();
  });

  it("completes a durably claimed event after successful evaluation", async () => {
    const repository = createRepository();
    const watcherService = sinon.createStubInstance(
      ConnectedDeviceEventWatcherService,
    );
    repository.claimEventEvaluations.resolves({
      leaseToken: "lease-1",
      items: [{ event, attempts: 1 }],
    });
    repository.renewEventEvaluationLease.resolves(1);
    repository.completeEventEvaluations.resolves(1);
    watcherService.evaluateEvent.resolves();
    const worker = new ConnectedDeviceEventEvaluationWorkerService(
      repository,
      watcherService,
      logger,
    );

    expect(await worker.runCycle("worker-1", 10, 30_000)).to.equal(1);
    sinon.assert.calledOnceWithExactly(
      watcherService.evaluateEvent,
      event,
      sinon.match.instanceOf(AbortSignal),
    );
    sinon.assert.calledOnceWithExactly(
      repository.completeEventEvaluations,
      ["event-1"],
      "lease-1",
      sinon.match.date,
    );
    sinon.assert.notCalled(repository.deferEventEvaluation);
  });

  it("durably hands events to Watchers before native evaluation and acknowledgement, retrying failed handoff", async () => {
    const repository = createRepository();
    const native = sinon.createStubInstance(ConnectedDeviceEventWatcherService);
    const intake = { ingestEvent: sinon.stub() };
    intake.ingestEvent.onFirstCall().rejects(new Error("temporary storage failure"));
    intake.ingestEvent.onSecondCall().resolves();
    repository.claimEventEvaluations.resolves({ leaseToken: "lease", items: [{ event, attempts: 1 }] });
    repository.renewEventEvaluationLease.resolves(1);
    repository.deferEventEvaluation.resolves(1);
    repository.completeEventEvaluations.resolves(1);
    const worker = new ConnectedDeviceEventEvaluationWorkerService(repository, native, logger, undefined, intake);

    expect(await worker.runCycle("worker", 10, 30_000)).to.equal(0);
    sinon.assert.notCalled(native.evaluateEvent);
    sinon.assert.notCalled(repository.completeEventEvaluations);
    expect(await worker.runCycle("worker", 10, 30_000)).to.equal(1);
    sinon.assert.callOrder(intake.ingestEvent, native.evaluateEvent, repository.completeEventEvaluations);
  });

  it("completes an expired event without executing device rules", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-07-28T12:05:00.000Z"));
    const repository = createRepository();
    const watcherService = sinon.createStubInstance(
      ConnectedDeviceEventWatcherService,
    );
    const metricsService = { incrementCounter: sinon.stub() };
    const intake = { ingestEvent: sinon.stub().resolves() };
    const expiredEvent = {
      ...event,
      expiresAt: new Date("2026-07-28T12:04:59.000Z"),
    };
    repository.claimEventEvaluations.resolves({
      leaseToken: "lease-1",
      items: [{ event: expiredEvent, attempts: 1 }],
    });
    repository.renewEventEvaluationLease.resolves(1);
    repository.completeEventEvaluations.resolves(1);
    const worker = new ConnectedDeviceEventEvaluationWorkerService(
      repository,
      watcherService,
      logger,
      metricsService as never,
      intake,
    );

    expect(await worker.runCycle("worker-1", 10, 30_000)).to.equal(1);
    sinon.assert.calledOnceWithExactly(intake.ingestEvent, expiredEvent, sinon.match.instanceOf(AbortSignal));
    sinon.assert.callOrder(intake.ingestEvent, repository.completeEventEvaluations);
    sinon.assert.notCalled(watcherService.evaluateEvent);
    sinon.assert.calledWithExactly(
      metricsService.incrementCounter,
      "connected_device_event_evaluation_expired_total",
    );
    sinon.assert.calledOnceWithExactly(
      repository.completeEventEvaluations,
      ["event-1"],
      "lease-1",
      sinon.match.date,
    );
    clock.restore();
  });

  it("defers a failed evaluation with a sanitized retry record", async () => {
    sinon.useFakeTimers(
      new Date("2026-07-28T12:00:00.000Z"),
    );
    const repository = createRepository();
    const watcherService = sinon.createStubInstance(
      ConnectedDeviceEventWatcherService,
    );
    repository.claimEventEvaluations.resolves({
      leaseToken: "lease-1",
      items: [{ event, attempts: 3 }],
    });
    repository.renewEventEvaluationLease.resolves(1);
    repository.deferEventEvaluation.resolves(1);
    watcherService.evaluateEvent.rejects(new TypeError("private payload"));
    const worker = new ConnectedDeviceEventEvaluationWorkerService(
      repository,
      watcherService,
      logger,
    );

    expect(await worker.runCycle("worker-1", 10, 30_000)).to.equal(0);
    sinon.assert.calledOnceWithExactly(
      repository.deferEventEvaluation,
      sinon.match({
        eventId: "event-1",
        leaseToken: "lease-1",
        nextAttemptAt: new Date("2026-07-28T12:00:04.000Z"),
        sanitizedError: "TypeError",
      }),
    );
  });

  it("renews the evaluation lease while a rule is still running", async () => {
    const clock = sinon.useFakeTimers();
    const repository = createRepository();
    const watcherService = sinon.createStubInstance(
      ConnectedDeviceEventWatcherService,
    );
    let finishEvaluation!: () => void;
    repository.claimEventEvaluations.resolves({
      leaseToken: "lease-1",
      items: [{ event, attempts: 1 }],
    });
    repository.renewEventEvaluationLease.resolves(1);
    repository.completeEventEvaluations.resolves(1);
    watcherService.evaluateEvent.returns(new Promise<void>(resolve => {
      finishEvaluation = resolve;
    }));
    const worker = new ConnectedDeviceEventEvaluationWorkerService(
      repository,
      watcherService,
      logger,
    );

    const cycle = worker.runCycle("worker-1", 10, 3_000);
    await clock.tickAsync(1_000);

    sinon.assert.calledOnceWithExactly(
      repository.renewEventEvaluationLease,
      ["event-1"],
      "lease-1",
      sinon.match.date,
    );
    finishEvaluation();
    expect(await cycle).to.equal(1);
    clock.restore();
  });

  it("keeps renewing until successful completion is durably acknowledged", async () => {
    const clock = sinon.useFakeTimers();
    const repository = createRepository();
    const watcherService = sinon.createStubInstance(
      ConnectedDeviceEventWatcherService,
    );
    let finishCompletion!: (count: number) => void;
    repository.claimEventEvaluations.resolves({
      leaseToken: "lease-1",
      items: [{ event, attempts: 1 }],
    });
    repository.renewEventEvaluationLease.resolves(1);
    repository.completeEventEvaluations.returns(new Promise<number>(resolve => {
      finishCompletion = resolve;
    }));
    watcherService.evaluateEvent.resolves();
    const worker = new ConnectedDeviceEventEvaluationWorkerService(
      repository,
      watcherService,
      logger,
    );

    const cycle = worker.runCycle("worker-1", 10, 3_000);
    await Promise.resolve();
    await Promise.resolve();
    await clock.tickAsync(1_000);

    sinon.assert.calledOnceWithExactly(
      repository.renewEventEvaluationLease,
      ["event-1"],
      "lease-1",
      sinon.match.date,
    );
    finishCompletion(1);
    expect(await cycle).to.equal(1);
    clock.restore();
  });

  it("aborts evaluation when lease renewal loses ownership", async () => {
    const clock = sinon.useFakeTimers();
    const repository = createRepository();
    const watcherService = sinon.createStubInstance(
      ConnectedDeviceEventWatcherService,
    );
    let observedSignal: AbortSignal | undefined;
    repository.claimEventEvaluations.resolves({
      leaseToken: "lease-1",
      items: [{ event, attempts: 1 }],
    });
    repository.renewEventEvaluationLease.resolves(0);
    watcherService.evaluateEvent.callsFake(async (_event, abortSignal) => {
      observedSignal = abortSignal;
      await new Promise<void>((_resolve, reject) => {
        abortSignal?.addEventListener(
          "abort",
          () => reject(abortSignal.reason),
          { once: true },
        );
      });
    });
    const worker = new ConnectedDeviceEventEvaluationWorkerService(
      repository,
      watcherService,
      logger,
    );

    const cycle = worker.runCycle("worker-1", 10, 3_000);
    const rejected = expectRejected(
      cycle,
      "connected_device_event_evaluation_lease_lost",
    );
    await clock.tickAsync(1_000);

    await rejected;
    expect(observedSignal?.aborted).to.equal(true);
    sinon.assert.notCalled(repository.completeEventEvaluations);
    sinon.assert.notCalled(repository.deferEventEvaluation);
    clock.restore();
  });

  it("leaves the durable event leased when host shutdown aborts evaluation", async () => {
    const repository = createRepository();
    const watcherService = sinon.createStubInstance(
      ConnectedDeviceEventWatcherService,
    );
    const abortController = new AbortController();
    repository.claimEventEvaluations.resolves({
      leaseToken: "lease-1",
      items: [{ event, attempts: 1 }],
    });
    repository.renewEventEvaluationLease.resolves(1);
    watcherService.evaluateEvent.callsFake(async (_event, signal) => {
      abortController.abort(new Error("host_stopping"));
      signal?.throwIfAborted();
    });
    const worker = new ConnectedDeviceEventEvaluationWorkerService(
      repository,
      watcherService,
      logger,
    );

    await expectRejected(
      worker.runCycle("worker-1", 10, 30_000, abortController.signal),
      "host_stopping",
    );

    sinon.assert.notCalled(repository.completeEventEvaluations);
    sinon.assert.notCalled(repository.deferEventEvaluation);
  });

  function createRepository(): sinon.SinonStubbedInstance<ConnectedDeviceRepository> {
    return {
      claimEventEvaluations: sinon.stub(),
      renewEventEvaluationLease: sinon.stub(),
      completeEventEvaluations: sinon.stub(),
      deferEventEvaluation: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<ConnectedDeviceRepository>;
  }
});

async function expectRejected(
  promise: Promise<unknown>,
  message: string,
): Promise<void> {
  try {
    await promise;
    expect.fail("Expected promise to reject");
  } catch (error) {
    expect(String(error)).to.contain(message);
  }
}
