import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { ScheduledTaskWakeupService } from "../../../application/services/tasks/ScheduledTaskWakeupService.js";
import { ScheduledTaskWorkerService } from "../../../application/services/tasks/ScheduledTaskWorkerService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { InMemoryScheduledTaskWakeupScheduler } from "../../services/tasks/InMemoryScheduledTaskWakeupScheduler.js";
import { WinstonLoggerService } from "../../services/logging/WinstonLoggerService.js";
import {
  createSchedulerWorkerHostStarter,
  resolveSchedulerHostMode,
  SchedulerWorkerHostDependencies,
} from "./startSchedulerWorkerHost.js";

describe("startSchedulerWorkerHost", () => {
  let sandbox: sinon.SinonSandbox;
  let clock: sinon.SinonFakeTimers;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let workerService: sinon.SinonStubbedInstance<ScheduledTaskWorkerService>;
  let wakeupService: sinon.SinonStubbedInstance<ScheduledTaskWakeupService>;
  let wakeupScheduler: sinon.SinonStubbedInstance<InMemoryScheduledTaskWakeupScheduler>;

  const buildDependencies = (): SchedulerWorkerHostDependencies => ({
    initializeRuntime: sinon.stub().resolves(),
    getConfigService: () => configService,
    getLoggerService: () => loggerService,
    getWorkerService: () => workerService,
    getWakeupService: () => wakeupService,
    getWakeupScheduler: () => wakeupScheduler,
  });

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    clock = sandbox.useFakeTimers({
      now: new Date("2026-04-02T14:28:43.000Z"),
      shouldAdvanceTime: false,
    });

    configService = sandbox.createStubInstance(ConfigService);
    configService.getString.withArgs("cache.redis.url").returns("redis://unused");
    configService.getString.withArgs("cache.redis.mode").returns("standalone");
    configService.getOptionalString.withArgs("cache.redis.password").returns(undefined);
    configService.getOptionalString.withArgs("cache.redis.servername").returns(undefined);
    configService.getOptionalString.withArgs("queues.defaultProvider").returns(undefined);
    configService.getOptionalBoolean.callsFake((key) => {
      if (key === "scheduledTasks.enabled") {
        return true;
      }

      if (key === "cache.redis.enabled") {
        return false;
      }

      return undefined;
    });
    configService.getOptionalNumber.withArgs("scheduledTasks.pollIntervalMs").returns(1_000);

    loggerService = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    workerService = sandbox.createStubInstance(ScheduledTaskWorkerService);
    wakeupService = sandbox.createStubInstance(ScheduledTaskWakeupService);
    wakeupService.rehydrateActiveTasks.resolves(0);
    wakeupScheduler = sandbox.createStubInstance(InMemoryScheduledTaskWakeupScheduler);
    wakeupScheduler.start.resolves();
    wakeupScheduler.stop.resolves();
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("defaults scheduler host mode to inline when BullMQ durability is disabled", () => {
    expect(resolveSchedulerHostMode(configService)).to.equal("inline");
  });

  it("tracks consecutive cycle failures and logs recovery when polling resumes", async () => {
    workerService.runCycle.onCall(0).rejects(new Error("Connection terminated unexpectedly"));
    workerService.runCycle.onCall(1).rejects(new Error("Connection terminated unexpectedly"));
    workerService.runCycle.onCall(2).resolves();

    const start = createSchedulerWorkerHostStarter(buildDependencies());
    const host = await start({ initializeRuntime: false, mode: "inline" });

    await clock.tickAsync(1_000);
    await clock.tickAsync(1_000);

    const errorCalls = (loggerService.error as sinon.SinonStub).getCalls()
      .filter((call) => call.args[0] === "[ScheduledTaskWorker] Scheduled task cycle failed");
    expect(errorCalls).to.have.length(2);
    expect(errorCalls[0].args[1]).to.include({
      trigger: "startup",
      mode: "inline",
      consecutiveFailureCount: 1,
      category: "Error",
    });
    expect(errorCalls[1].args[1]).to.include({
      trigger: "interval",
      mode: "inline",
      consecutiveFailureCount: 2,
      category: "Error",
    });
    expect(errorCalls[0].args[1]).not.to.have.property("error");
    expect(errorCalls[1].args[1]).not.to.have.property("error");
    expect(errorCalls[0].args[1].degradedSince).to.equal("2026-04-02T14:28:43.000Z");
    expect(errorCalls[1].args[1].degradedSince).to.equal("2026-04-02T14:28:43.000Z");

    const recoveryCalls = (loggerService.info as sinon.SinonStub).getCalls()
      .filter((call) => call.args[0] === "[ScheduledTaskWorker] Scheduled task polling recovered");
    expect(recoveryCalls).to.have.length(1);
    expect(recoveryCalls[0].args[1]).to.include({
      trigger: "interval",
      mode: "inline",
      consecutiveFailureCount: 2,
      degradedSince: "2026-04-02T14:28:43.000Z",
      recoveredAt: "2026-04-02T14:28:45.000Z",
      recoveryDurationMs: 2_000,
    });

    await host?.stop();
  });

  it("resets degraded tracking after recovery so later failures start a new streak", async () => {
    workerService.runCycle.onCall(0).rejects(new Error("db down"));
    workerService.runCycle.onCall(1).resolves();
    workerService.runCycle.onCall(2).rejects(new Error("db down again"));

    const start = createSchedulerWorkerHostStarter(buildDependencies());
    const host = await start({ initializeRuntime: false, mode: "inline" });

    await clock.tickAsync(1_000);
    await clock.tickAsync(1_000);

    const errorCalls = (loggerService.error as sinon.SinonStub).getCalls()
      .filter((call) => call.args[0] === "[ScheduledTaskWorker] Scheduled task cycle failed");
    expect(errorCalls).to.have.length(2);
    expect(errorCalls[0].args[1]).to.include({
      trigger: "startup",
      consecutiveFailureCount: 1,
      degradedSince: "2026-04-02T14:28:43.000Z",
    });
    expect(errorCalls[1].args[1]).to.include({
      trigger: "interval",
      consecutiveFailureCount: 1,
      degradedSince: "2026-04-02T14:28:45.000Z",
    });

    const recoveryCalls = (loggerService.info as sinon.SinonStub).getCalls()
      .filter((call) => call.args[0] === "[ScheduledTaskWorker] Scheduled task polling recovered");
    expect(recoveryCalls).to.have.length(1);
    expect(recoveryCalls[0].args[1]).to.include({
      consecutiveFailureCount: 1,
      degradedSince: "2026-04-02T14:28:43.000Z",
      recoveredAt: "2026-04-02T14:28:44.000Z",
      recoveryDurationMs: 1_000,
    });

    await host?.stop();
  });
});
