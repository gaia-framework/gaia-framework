import { expect } from "chai";
import sinon from "sinon";
import { Queue } from "bullmq";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { RunSchedulingPolicy } from "../../../../domain/services/runs/RunSchedulingPolicy.js";
import { WinstonLoggerService } from "../../logging/WinstonLoggerService.js";
import { ConfigDrivenRunIntakePolicy } from "./ConfigDrivenRunIntakePolicy.js";

describe("ConfigDrivenRunIntakePolicy", () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let runSchedulingPolicy: sinon.SinonStubbedInstance<RunSchedulingPolicy>;
  let interactiveQueue: sinon.SinonStubbedInstance<Queue>;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    runSchedulingPolicy = {
      resolveDispatch: sinon.stub().returns({
        dispatchClass: "interactive",
        queueName: "run-jobs",
        queuePrefix: "bull:{run-jobs}",
        priority: 1,
      }),
      listWorkerQueues: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunSchedulingPolicy>;
    interactiveQueue = sinon.createStubInstance(Queue);
    configService.getOptionalNumber.callsFake((key) => {
      switch (key) {
        case "queues.registry.runs.intake.maxInteractiveQueueDepthBeforeDefer":
          return 100;
        case "queues.registry.runs.intake.maxInteractiveActiveCountBeforeDefer":
          return 20;
        case "queues.registry.runs.intake.maxOldestQueuedAgeMsBeforeDefer":
          return 30_000;
        default:
          return undefined;
      }
    });
    configService.getBoolean.withArgs("cache.redis.enabled").returns(true);
    configService.getOptionalString.withArgs("queues.defaultProvider").returns("bullmq");
  });

  it("dispatches immediately when queue pressure is below thresholds", async () => {
    interactiveQueue.getJobCounts.resolves({ waiting: 10, prioritized: 2, delayed: 1, active: 5 } as any);
    interactiveQueue.getJobs.resolves([{ timestamp: Date.now() - 5_000 }] as any);

    const policy = new ConfigDrivenRunIntakePolicy(
      configService,
      loggerService,
      runSchedulingPolicy,
      interactiveQueue,
    );

    const decision = await policy.evaluateInteractiveDispatch();

    expect(decision).to.deep.include({
      action: "dispatch",
      dispatchClass: "interactive",
      queueName: "run-jobs",
      observedQueueDepth: 13,
      observedActiveCount: 5,
    });
  });

  it("defers dispatch when queue pressure exceeds configured thresholds", async () => {
    interactiveQueue.getJobCounts.resolves({ waiting: 80, prioritized: 30, delayed: 5, active: 25 } as any);
    interactiveQueue.getJobs.resolves([{ timestamp: Date.now() - 45_000 }] as any);

    const policy = new ConfigDrivenRunIntakePolicy(
      configService,
      loggerService,
      runSchedulingPolicy,
      interactiveQueue,
    );

    const decision = await policy.evaluateInteractiveDispatch();

    expect(decision).to.deep.include({
      action: "defer",
      statusDetail: "queued_backpressure",
      reason: "queue_pressure",
      pressureLevel: "critical",
      queueName: "run-jobs",
      observedQueueDepth: 115,
      observedActiveCount: 25,
    });
  });
});
