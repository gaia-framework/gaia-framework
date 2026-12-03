import { expect, use } from "chai";
import chaiAsPromised from 'chai-as-promised';
import sinon from "sinon";
import { MaintenanceTask } from "./MaintenanceTask.js";
import { startMaintenanceHost } from "./startMaintenanceHost.js";

use(chaiAsPromised);

describe("startMaintenanceHost", () => {
  const createLogger = () => ({
    info: sinon.stub(),
    warn: sinon.stub(),
    error: sinon.stub(),
    debug: sinon.stub(),
  });

  it('runs fast recovery independently while preserving the ordinary retention cadence', async () => {
    const clock = sinon.useFakeTimers();
    const recovery = {
      name: 'voice.recovery',
      enabled: true,
      intervalMs: 15_000,
      run: sinon.stub().resolves()
    };
    const retention = { name: 'runs.retention', enabled: true, run: sinon.stub().resolves() };

    try {
      const host = await startMaintenanceHost({ logger: createLogger(), tasks: [recovery, retention], intervalMs: 3_600_000 });

      await clock.tickAsync(45_000);

      expect(recovery.run.callCount).to.equal(4);
      sinon.assert.calledOnce(retention.run);

      await host.stop();
      await clock.tickAsync(60_000);

      expect(recovery.run.callCount).to.equal(4);
    } finally {
      clock.restore();
    }
  });

  it('stops already-started cadence groups if another startup group fails', async () => {
    const clock = sinon.useFakeTimers();
    const recovery = {
      name: 'voice.recovery',
      enabled: true,
      intervalMs: 15_000,
      run: sinon.stub().resolves()
    };
    const failed = { name: 'broken', enabled: true, run: sinon.stub().rejects(new Error('startup failed')) };

    try {
      await expect(startMaintenanceHost({ logger: createLogger(), tasks: [recovery, failed], intervalMs: 3_600_000 })).to.be.rejected;

      await clock.tickAsync(60_000);

      sinon.assert.calledOnce(recovery.run);
    } finally {
      clock.restore();
    }
  });

  it("runs maintenance tasks on startup and on each interval", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T00:00:00Z"));
    const logger = createLogger();
    const task: MaintenanceTask = {
      name: "runs.retention",
      enabled: true,
      run: sinon.stub().resolves(),
    };

    try {
      const host = await startMaintenanceHost({
        logger,
        tasks: [task],
        intervalMs: 1_000,
      });

      sinon.assert.calledOnce(task.run as sinon.SinonStub);

      await clock.tickAsync(1_000);

      sinon.assert.calledTwice(task.run as sinon.SinonStub);

      await host.stop();
    } finally {
      clock.restore();
    }
  });

  it("skips overlapping maintenance cycles", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T00:00:00Z"));
    const logger = createLogger();
    let resolveTask: (() => void) | undefined;

    const task: MaintenanceTask = {
      name: "runs.retention",
      enabled: true,
      run: sinon.stub().callsFake(
        () =>
          new Promise<void>((resolve) => {
            resolveTask = resolve;
          }),
      ),
    };

    try {
      const host = await startMaintenanceHost({
        logger,
        tasks: [task],
        intervalMs: 1_000,
        runOnStartup: false,
      });

      await clock.tickAsync(1_000);

      sinon.assert.calledOnce(task.run as sinon.SinonStub);

      await clock.tickAsync(1_000);

      sinon.assert.calledOnce(task.run as sinon.SinonStub);
      sinon.assert.calledOnce(logger.warn);

      resolveTask?.();

      await clock.tickAsync(0);
      await clock.tickAsync(1_000);

      sinon.assert.calledTwice(task.run as sinon.SinonStub);

      resolveTask?.();

      await clock.tickAsync(0);
      await host.stop();
    } finally {
      clock.restore();
    }
  });

  it("aborts and drains an active task during shutdown", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T00:00:00Z"));
    const logger = createLogger();
    let observedSignal: AbortSignal | undefined;
    const task: MaintenanceTask = {
      name: "runs.retention",
      enabled: true,
      run: sinon.stub().callsFake(async context => {
        observedSignal = context.abortSignal;

        await new Promise<void>(resolve => {
          context.abortSignal?.addEventListener("abort", () => resolve(), {
            once: true,
          });
        });
      }),
    };

    try {
      const host = await startMaintenanceHost({
        logger,
        tasks: [task],
        intervalMs: 1_000,
        runOnStartup: false,
      });

      await clock.tickAsync(1_000);

      await host.stop();

      expect(observedSignal?.aborted).to.equal(true);
      sinon.assert.calledOnce(task.run as sinon.SinonStub);
    } finally {
      clock.restore();
    }
  });

  it("observes interval failures and continues with the next cycle", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T00:00:00Z"));
    const logger = createLogger();
    const task: MaintenanceTask = {
      name: "runs.retention",
      enabled: true,
      run: sinon.stub().onFirstCall().rejects(new Error("transient failure")).resolves(),
    };

    try {
      const host = await startMaintenanceHost({
        logger,
        tasks: [task],
        intervalMs: 1_000,
        runOnStartup: false,
      });

      await clock.tickAsync(1_000);

      sinon.assert.calledOnce(logger.error);

      await clock.tickAsync(1_000);

      sinon.assert.calledTwice(task.run as sinon.SinonStub);

      await host.stop();
    } finally {
      clock.restore();
    }
  });

  it("does not reject shutdown when the active cycle fails", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T00:00:00Z"));
    const logger = createLogger();
    let rejectTask: ((reason?: unknown) => void) | undefined;
    const task: MaintenanceTask = {
      name: "runs.retention",
      enabled: true,
      run: sinon.stub().returns(new Promise<void>((_resolve, reject) => {
        rejectTask = reject;
      })),
    };

    try {
      const host = await startMaintenanceHost({
        logger,
        tasks: [task],
        intervalMs: 1_000,
        runOnStartup: false,
      });

      await clock.tickAsync(1_000);

      const stopPromise = host.stop();
      rejectTask?.(new Error("task failed while stopping"));

      await expect(stopPromise).to.be.fulfilled;
    } finally {
      clock.restore();
    }
  });
});
