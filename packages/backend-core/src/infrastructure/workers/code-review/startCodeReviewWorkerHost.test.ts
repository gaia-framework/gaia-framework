import { expect } from "chai";
import sinon from "sinon";
import type { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import type { CodeReviewWorker } from "../../../modules/code-review/application/services/CodeReviewWorker.js";
import type { CodeReviewRuntimeConfig } from "../../../modules/code-review/application/ports/CodeReviewRuntimeConfig.js";
import { createCodeReviewWorkerHostStarter } from "./startCodeReviewWorkerHost.js";

describe("startCodeReviewWorkerHost", () => {
  afterEach(() => sinon.restore());

  for (const testCase of [
    { mode: "inline" as const, expectedUnref: true },
    { mode: "dedicated-worker" as const, expectedUnref: false },
  ]) {
    it(`${testCase.expectedUnref ? "unrefs" : "keeps"} the ${testCase.mode} polling timer`, async () => {
      const unref = sinon.spy();
      const timer = { unref } as unknown as ReturnType<typeof setInterval>;
      const clearScheduledInterval = sinon.spy();
      const starter = createCodeReviewWorkerHostStarter({
        initializeRuntime: sinon.stub().resolves(),
        getConfigService: () => ({}) as never,
        getRuntimeConfig: () => ({
          isEnabled: () => true,
          worker: () => ({
            hostMode: testCase.mode,
            pollIntervalMs: 5_000,
            leaseDurationMs: 10_000,
          }),
        }) as CodeReviewRuntimeConfig,
        getLoggerService: () => ({
          info: sinon.spy(),
          debug: sinon.spy(),
          error: sinon.spy(),
        }) as unknown as LoggerService,
        getWorker: () => ({
          runCycle: sinon.stub().resolves({ processed: 0, failed: 0 }),
        }) as unknown as CodeReviewWorker,
        scheduleInterval: sinon.stub().returns(timer),
        clearScheduledInterval,
      });

      const handle = await starter({ initializeRuntime: false, mode: testCase.mode });

      expect(handle).not.to.be.null;
      expect(unref.called).to.equal(testCase.expectedUnref);
      await handle?.stop();
      sinon.assert.calledOnceWithExactly(clearScheduledInterval, timer);
    });
  }

  it("returns the host before the first worker cycle completes", async () => {
    let finishCycle: (() => void) | undefined;
    const cycle = new Promise<{ processed: number; failed: number }>(resolve => {
      finishCycle = () => resolve({ processed: 0, failed: 0 });
    });
    const timer = { unref: sinon.spy() } as unknown as ReturnType<typeof setInterval>;
    const starter = createCodeReviewWorkerHostStarter({
      initializeRuntime: sinon.stub().resolves(),
      getConfigService: () => ({}) as never,
      getRuntimeConfig: () => ({
        isEnabled: () => true,
        worker: () => ({ hostMode: "inline", pollIntervalMs: 5_000, leaseDurationMs: 10_000 }),
      }) as CodeReviewRuntimeConfig,
      getLoggerService: () => ({ info: sinon.spy(), debug: sinon.spy(), error: sinon.spy() }) as never,
      getWorker: () => ({ runCycle: sinon.stub().returns(cycle) }) as unknown as CodeReviewWorker,
      scheduleInterval: sinon.stub().returns(timer),
      clearScheduledInterval: sinon.spy(),
    });

    const handle = await starter({ initializeRuntime: false, mode: "inline" });
    expect(handle).not.to.be.null;
    finishCycle?.();
    await handle?.stop();
  });

  it("aborts an active cycle and bounds shutdown by the lease duration", async () => {
    const clock = sinon.useFakeTimers();
    let signal: AbortSignal | undefined;
    const timer = { unref: sinon.spy() } as unknown as ReturnType<typeof setInterval>;
    const starter = createCodeReviewWorkerHostStarter({
      initializeRuntime: sinon.stub().resolves(),
      getConfigService: () => ({}) as never,
      getRuntimeConfig: () => ({
        isEnabled: () => true,
        worker: () => ({ hostMode: "inline", pollIntervalMs: 5_000, leaseDurationMs: 100 }),
      }) as CodeReviewRuntimeConfig,
      getLoggerService: () => ({ info: sinon.spy(), debug: sinon.spy(), error: sinon.spy() }) as never,
      getWorker: () => ({
        runCycle: sinon.stub().callsFake(async (value?: AbortSignal) => {
          signal = value;
          await new Promise(() => undefined);
        }),
      }) as unknown as CodeReviewWorker,
      scheduleInterval: sinon.stub().returns(timer),
      clearScheduledInterval: sinon.spy(),
    });

    const handle = await starter({ initializeRuntime: false, mode: "inline" });
    const stopped = handle?.stop();
    expect(signal?.aborted).to.equal(true);
    let settled = false;
    void stopped?.then(() => { settled = true; });
    await clock.tickAsync(99);
    expect(settled).to.equal(false);
    await clock.tickAsync(1);
    expect(settled).to.equal(true);
  });
});
