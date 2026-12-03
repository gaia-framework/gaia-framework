import { expect } from "chai";
import sinon from "sinon";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { CodeReview } from "../../domain/models/CodeReview.js";
import type { CodeReviewRepository } from "../../domain/ports/CodeReviewRepository.js";
import type { CodeReviewRuntimeConfig } from "../ports/CodeReviewRuntimeConfig.js";
import type { ProcessCodeReviewAppService } from "./ProcessCodeReviewAppService.js";
import { CodeReviewWorkerImpl } from "./CodeReviewWorkerImpl.js";

describe("CodeReviewWorkerImpl", () => {
  afterEach(() => sinon.restore());

  it("contains lease-acquisition failures at the worker-cycle boundary", async () => {
    const repository = {
      leaseNext: sinon.stub().rejects(new Error("database unavailable")),
    } as unknown as CodeReviewRepository;
    const processor = { process: sinon.stub() } as unknown as ProcessCodeReviewAppService;
    const logger = { warn: sinon.stub() } as unknown as LoggerService;
    const worker = new CodeReviewWorkerImpl(repository, processor, createRuntime(), logger);

    expect(await worker.runCycle()).to.deep.equal({ processed: 0, failed: 1 });
    sinon.assert.notCalled(processor.process as sinon.SinonStub);
    sinon.assert.calledWith(
      logger.warn as sinon.SinonStub,
      "[CodeReviewWorker] Review lease acquisition failed",
    );
  });

  it("tolerates an isolated heartbeat transport failure while the confirmed lease is valid", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    let heartbeatCalls = 0;
    let capturedSignal: AbortSignal | undefined;
    let finishProcessing: (() => void) | undefined;
    const repository = createRepository(async () => {
      heartbeatCalls += 1;
      if (heartbeatCalls === 1) throw new Error("temporary database outage");
      return true;
    });
    const processor = {
      process: async (_lease: unknown, signal?: AbortSignal) => {
        capturedSignal = signal;
        await new Promise<void>(resolve => {
          finishProcessing = resolve;
        });
      },
    } as unknown as ProcessCodeReviewAppService;
    const logger = { warn: sinon.stub() } as unknown as LoggerService;
    const worker = new CodeReviewWorkerImpl(repository, processor, createRuntime(), logger);

    const cycle = worker.runCycle();
    await clock.tickAsync(1_000);
    expect(capturedSignal?.aborted).to.equal(false);
    expect(heartbeatCalls).to.equal(1);
    expect((logger.warn as sinon.SinonStub).calledOnce).to.equal(true);
    await clock.tickAsync(1_000);
    expect(capturedSignal?.aborted).to.equal(false);
    expect(heartbeatCalls).to.equal(2);
    finishProcessing?.();

    expect(await cycle).to.deep.equal({ processed: 1, failed: 0 });
  });

  it("renews the minimum supported lease before its first deadline", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    let heartbeatCalls = 0;
    let capturedSignal: AbortSignal | undefined;
    let finishProcessing: (() => void) | undefined;
    const repository = createRepository(async () => {
      heartbeatCalls += 1;
      return true;
    }, 1_000);
    const processor = {
      process: async (_lease: unknown, signal?: AbortSignal) => {
        capturedSignal = signal;
        await new Promise<void>(resolve => { finishProcessing = resolve; });
      },
    } as unknown as ProcessCodeReviewAppService;
    const worker = new CodeReviewWorkerImpl(
      repository,
      processor,
      createRuntime(1_000),
      { warn: sinon.stub() } as unknown as LoggerService,
    );

    const cycle = worker.runCycle();
    await clock.tickAsync(999);

    expect(heartbeatCalls).to.equal(3);
    expect(capturedSignal?.aborted).to.equal(false);
    finishProcessing?.();
    expect(await cycle).to.deep.equal({ processed: 1, failed: 0 });
  });

  it("aborts processing after heartbeat confirmation expires without a successful renewal", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    let heartbeatCalls = 0;
    let capturedSignal: AbortSignal | undefined;
    const repository = createRepository(async () => {
      heartbeatCalls += 1;
      throw new Error("database unavailable");
    });
    const processor = {
      process: async (_lease: unknown, signal?: AbortSignal) => {
        capturedSignal = signal;
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    } as unknown as ProcessCodeReviewAppService;
    const logger = { warn: sinon.stub() } as unknown as LoggerService;
    const worker = new CodeReviewWorkerImpl(repository, processor, createRuntime(), logger);

    const cycle = worker.runCycle();
    await clock.tickAsync(2_000);
    expect(capturedSignal?.aborted).to.equal(false);
    expect(heartbeatCalls).to.equal(2);
    await clock.tickAsync(1_000);

    expect(capturedSignal?.aborted).to.equal(true);
    expect(await cycle).to.deep.equal({ processed: 0, failed: 1 });
  });

  it("uses the repository-confirmed expiry after a slow lease acquisition", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    let capturedSignal: AbortSignal | undefined;
    let finishProcessing: (() => void) | undefined;
    const repository = {
      async leaseNext() {
        await new Promise(resolve => setTimeout(resolve, 2_000));
        return Object.freeze({
          review: createReview(),
          leaseToken: "review-lease",
          attemptCount: 1,
          leaseExpiresAt: new Date(Date.now() + 3_000),
        });
      },
      async heartbeat() { throw new Error("database unavailable"); },
    } as unknown as CodeReviewRepository;
    const processor = {
      process: async (_lease: unknown, signal?: AbortSignal) => {
        capturedSignal = signal;
        await new Promise<void>(resolve => { finishProcessing = resolve; });
      },
    } as unknown as ProcessCodeReviewAppService;
    const worker = new CodeReviewWorkerImpl(
      repository,
      processor,
      createRuntime(),
      { warn: sinon.stub() } as unknown as LoggerService,
    );

    const cycle = worker.runCycle();
    await clock.tickAsync(4_000);
    expect(capturedSignal?.aborted).to.equal(false);
    finishProcessing?.();
    expect(await cycle).to.deep.equal({ processed: 1, failed: 0 });
  });

  it("does not begin processing when the acquired lease is already expired", async () => {
    const process = sinon.stub();
    const leaseNext = sinon.stub().resolves(Object.freeze({
      review: createReview(),
      leaseToken: "expired-review-lease",
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() - 1),
    }));
    const repository = {
      leaseNext,
    } as unknown as CodeReviewRepository;
    const logger = { warn: sinon.stub() } as unknown as LoggerService;
    const worker = new CodeReviewWorkerImpl(
      repository,
      { process } as unknown as ProcessCodeReviewAppService,
      createRuntime(3_000, 3),
      logger,
    );

    expect(await worker.runCycle()).to.deep.equal({ processed: 0, failed: 1 });
    sinon.assert.calledOnce(leaseNext);
    sinon.assert.notCalled(process);
    sinon.assert.calledWith(
      logger.warn as sinon.SinonStub,
      "[CodeReviewWorker] Refusing to process an already-expired lease",
    );
  });

  it("aborts at the exact confirmed lease deadline between heartbeat ticks", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    let capturedSignal: AbortSignal | undefined;
    const repository = createRepository(async () => {
      throw new Error("database unavailable");
    }, 1_500);
    const processor = {
      process: async (_lease: unknown, signal?: AbortSignal) => {
        capturedSignal = signal;
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    } as unknown as ProcessCodeReviewAppService;
    const worker = new CodeReviewWorkerImpl(
      repository,
      processor,
      createRuntime(1_500),
      { warn: sinon.stub() } as unknown as LoggerService,
    );

    const cycle = worker.runCycle();
    await clock.tickAsync(1_499);
    expect(capturedSignal?.aborted).to.equal(false);
    await clock.tickAsync(1);
    expect(capturedSignal?.aborted).to.equal(true);
    expect(await cycle).to.deep.equal({ processed: 0, failed: 1 });
  });

  it("propagates host shutdown into the active invocation without counting a failure", async () => {
    const hostAbort = new AbortController();
    let capturedSignal: AbortSignal | undefined;
    const repository = createRepository(async () => true);
    const processor = {
      process: async (_lease: unknown, signal?: AbortSignal) => {
        capturedSignal = signal;
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    } as unknown as ProcessCodeReviewAppService;
    const worker = new CodeReviewWorkerImpl(
      repository,
      processor,
      createRuntime(),
      { warn: sinon.stub() } as unknown as LoggerService,
    );

    const cycle = worker.runCycle(hostAbort.signal);
    for (let index = 0; index < 10 && !capturedSignal; index += 1) {
      await Promise.resolve();
    }
    expect(capturedSignal).to.not.be.undefined;
    hostAbort.abort(new Error("host stopping"));

    expect(capturedSignal?.aborted).to.equal(true);
    expect(await cycle).to.deep.equal({ processed: 0, failed: 0 });
    sinon.assert.calledOnceWithExactly(
      repository.releaseReviewLease as sinon.SinonStub,
      "review-1",
      "review-lease",
    );
  });

  it("does not count work as processed when lease cancellation races with a successful return", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    let capturedSignal: AbortSignal | undefined;
    const repository = createRepository(async () => {
      throw new Error("database unavailable");
    }, 1_000);
    const processor = {
      process: async (_lease: unknown, signal?: AbortSignal) => {
        capturedSignal = signal;
        await new Promise(resolve => setTimeout(resolve, 1_000));
      },
    } as unknown as ProcessCodeReviewAppService;
    const worker = new CodeReviewWorkerImpl(
      repository,
      processor,
      createRuntime(1_000),
      { warn: sinon.stub() } as unknown as LoggerService,
    );

    const cycle = worker.runCycle();
    await clock.tickAsync(1_000);

    expect(capturedSignal?.aborted).to.equal(true);
    expect(await cycle).to.deep.equal({ processed: 0, failed: 1 });
  });

  it("aborts active processing as soon as a heartbeat confirms lease loss", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    let capturedSignal: AbortSignal | undefined;
    const repository = createRepository(async () => false);
    const processor = {
      process: async (_lease: unknown, signal?: AbortSignal) => {
        capturedSignal = signal;
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    } as unknown as ProcessCodeReviewAppService;
    const worker = new CodeReviewWorkerImpl(
      repository,
      processor,
      createRuntime(),
      { warn: sinon.stub() } as unknown as LoggerService,
    );

    const cycle = worker.runCycle();
    await clock.tickAsync(1_000);

    expect(capturedSignal?.aborted).to.equal(true);
    expect(await cycle).to.deep.equal({ processed: 0, failed: 1 });
  });

  it("does not begin processing when shutdown occurs while a lease is acquired", async () => {
    const hostAbort = new AbortController();
    let resolveLease!: (value: Awaited<ReturnType<CodeReviewRepository["leaseNext"]>>) => void;
    const repository = {
      leaseNext: () => new Promise(resolve => { resolveLease = resolve; }),
      releaseReviewLease: sinon.stub().resolves(true),
    } as unknown as CodeReviewRepository;
    const process = sinon.stub();
    const worker = new CodeReviewWorkerImpl(
      repository,
      { process } as unknown as ProcessCodeReviewAppService,
      createRuntime(),
      { warn: sinon.stub() } as unknown as LoggerService,
    );

    const cycle = worker.runCycle(hostAbort.signal);
    hostAbort.abort(new Error("host stopping"));
    resolveLease(Object.freeze({
      review: createReview(),
      leaseToken: "review-lease",
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() + 3_000),
    }));

    expect(await cycle).to.deep.equal({ processed: 0, failed: 0 });
    sinon.assert.notCalled(process);
    sinon.assert.calledOnceWithExactly(
      repository.releaseReviewLease as sinon.SinonStub,
      "review-1",
      "review-lease",
    );
  });

  it("returns promptly when shutdown occurs while lease acquisition never settles", async () => {
    const hostAbort = new AbortController();
    const repository = {
      leaseNext: () => new Promise(() => undefined),
      releaseReviewLease: sinon.stub().resolves(true),
    } as unknown as CodeReviewRepository;
    const process = sinon.stub();
    const worker = new CodeReviewWorkerImpl(
      repository,
      { process } as unknown as ProcessCodeReviewAppService,
      createRuntime(),
      { warn: sinon.stub() } as unknown as LoggerService,
    );

    const cycle = worker.runCycle(hostAbort.signal);
    hostAbort.abort(new Error("host stopping"));

    expect(await cycle).to.deep.equal({ processed: 0, failed: 0 });
    sinon.assert.notCalled(process);
    sinon.assert.notCalled(repository.releaseReviewLease as sinon.SinonStub);
  });

  it("does not reschedule a lease deadline after processing has finished", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    let resolveHeartbeat!: (retained: boolean) => void;
    let capturedSignal: AbortSignal | undefined;
    const repository = createRepository(() => new Promise(resolve => {
      resolveHeartbeat = resolve;
    }));
    const worker = new CodeReviewWorkerImpl(
      repository,
      {
        process: async (_lease: unknown, signal?: AbortSignal) => {
          capturedSignal = signal;
          await clock.tickAsync(1_000);
        },
      } as unknown as ProcessCodeReviewAppService,
      createRuntime(),
      { warn: sinon.stub() } as unknown as LoggerService,
    );

    const cycle = worker.runCycle();
    await clock.tickAsync(1_000);
    resolveHeartbeat(true);
    await Promise.resolve();
    expect(await cycle).to.deep.equal({ processed: 1, failed: 0 });
    await clock.tickAsync(3_000);
    expect(capturedSignal?.aborted).to.equal(false);
  });

  it("does not treat terminal review completion as lease loss", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    let resolveHeartbeat!: (retained: boolean) => void;
    const repository = createRepository(() => new Promise(resolve => {
      resolveHeartbeat = resolve;
    }));
    let finishProcessing!: () => void;
    const worker = new CodeReviewWorkerImpl(
      repository,
      {
        process: () => new Promise<void>(resolve => { finishProcessing = resolve; }),
      } as unknown as ProcessCodeReviewAppService,
      createRuntime(),
      { warn: sinon.stub() } as unknown as LoggerService,
    );

    const cycle = worker.runCycle();
    await clock.tickAsync(1_000);
    finishProcessing();
    expect(await cycle).to.deep.equal({ processed: 1, failed: 0 });
    resolveHeartbeat(false);
    await Promise.resolve();
  });

  it("does not warn when an in-flight heartbeat rejects after invocation completion", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    let rejectHeartbeat!: (error: Error) => void;
    const repository = createRepository(() => new Promise((_resolve, reject) => {
      rejectHeartbeat = reject;
    }));
    let finishProcessing!: () => void;
    const logger = { warn: sinon.stub() } as unknown as LoggerService;
    const worker = new CodeReviewWorkerImpl(
      repository,
      {
        process: () => new Promise<void>(resolve => { finishProcessing = resolve; }),
      } as unknown as ProcessCodeReviewAppService,
      createRuntime(),
      logger,
    );

    const cycle = worker.runCycle();
    await clock.tickAsync(1_000);
    finishProcessing();
    expect(await cycle).to.deep.equal({ processed: 1, failed: 0 });
    rejectHeartbeat(new Error("late heartbeat failure"));
    await Promise.resolve();

    sinon.assert.notCalled(logger.warn as sinon.SinonStub);
  });
});

function createRepository(
  heartbeat: () => Promise<boolean>,
  leaseDurationMs = 3_000,
): CodeReviewRepository {
  let leased = false;
  return {
    async leaseNext() {
      if (leased) return undefined;
      leased = true;
      return Object.freeze({
        review: createReview(),
        leaseToken: "review-lease",
        attemptCount: 1,
        leaseExpiresAt: new Date(Date.now() + leaseDurationMs),
      });
    },
    heartbeat: async () => heartbeat(),
    releaseReviewLease: sinon.stub().resolves(true),
  } as unknown as CodeReviewRepository;
}

function createRuntime(leaseDurationMs = 3_000, batchSize = 1): CodeReviewRuntimeConfig {
  return {
    worker: () => Object.freeze({
      hostMode: "inline" as const,
      pollIntervalMs: 2_000,
      leaseDurationMs,
      maxAttempts: 5,
      batchSize,
    }),
  } as unknown as CodeReviewRuntimeConfig;
}

function createReview(): CodeReview {
  return Object.freeze({
    id: "review-1",
    provider: "github",
    repositoryId: "repository-1",
    pullRequestNumber: 1,
    revision: Object.freeze({
      baseRevision: "base",
      headRevision: "head",
      mergeBaseRevision: "merge-base",
    }),
    effectivePolicyHash: "a".repeat(64),
    reviewGeneration: 1,
    status: "reviewing",
    coverageStatus: "complete",
    mode: "advisory",
    model: "openai/gpt-5.6-terra",
    createdAt: new Date("2026-07-21T00:00:00.000Z"),
    updatedAt: new Date("2026-07-21T00:00:00.000Z"),
  });
}
