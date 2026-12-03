import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { ConfigDrivenRunSchedulingPolicy } from "./ConfigDrivenRunSchedulingPolicy.js";

describe("ConfigDrivenRunSchedulingPolicy", () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let policy: ConfigDrivenRunSchedulingPolicy;
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    clock = sinon.useFakeTimers(new Date("2026-03-23T01:00:00Z"));

    configService.getOptionalString.callsFake((key) => {
      switch (key) {
        case "queues.registry.runs.queueName":
          return "run-jobs";
        case "queues.registry.runs.bullmq.prefix":
          return "bull:{run-jobs}";
        case "queues.registry.runs.scheduling.recovery.queueName":
          return "run-jobs-recovery";
        case "queues.registry.runs.scheduling.recovery.bullmq.prefix":
          return "bull:{run-jobs-recovery}";
        default:
          return undefined;
      }
    });

    configService.getOptionalNumber.callsFake((key) => {
      switch (key) {
        case "queues.registry.runs.concurrency":
          return 4;
        case "queues.registry.runs.scheduling.recovery.concurrency":
          return 1;
        case "queues.registry.runs.scheduling.interactive.priority":
          return 1;
        case "queues.registry.runs.scheduling.recovery.priority":
          return 100;
        case "queues.registry.runs.scheduling.recovery.aging.intervalMs":
          return 30_000;
        case "queues.registry.runs.scheduling.recovery.aging.maxBoost":
          return 10;
        default:
          return undefined;
      }
    });

    configService.getOptionalBoolean.callsFake((key) => {
      switch (key) {
        case "queues.registry.runs.scheduling.recovery.aging.enabled":
          return true;
        default:
          return undefined;
      }
    });

    policy = new ConfigDrivenRunSchedulingPolicy(configService);
  });

  afterEach(() => {
    clock.restore();
  });

  it("lists interactive and recovery worker queues", () => {
    expect(policy.listWorkerQueues()).to.deep.equal([
      {
        dispatchClass: "interactive",
        enabled: true,
        queueName: "run-jobs",
        queuePrefix: "bull:{run-jobs}",
        concurrency: 4,
        priority: 1,
      },
      {
        dispatchClass: "recovery",
        enabled: true,
        queueName: "run-jobs-recovery",
        queuePrefix: "bull:{run-jobs-recovery}",
        concurrency: 1,
        priority: 100,
      },
    ]);
  });

  it("applies recovery aging as a bounded priority boost", () => {
    const target = policy.resolveDispatch({
      dispatchClass: "recovery",
      queuedAt: new Date("2026-03-23T00:55:00Z"),
    });

    expect(target).to.deep.equal({
      dispatchClass: "recovery",
      queueName: "run-jobs-recovery",
      queuePrefix: "bull:{run-jobs-recovery}",
      priority: 90,
    });
  });
});