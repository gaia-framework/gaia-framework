import { expect } from "chai";
import sinon from "sinon";
import { Queue } from "bullmq";
import { ConfigService } from "@gaia-framework/config";
import { MetricsService } from "../../domain/ports/metrics/MetricsService.js";
import { LoggerService } from "../../domain/ports/services/LoggerService.js";
import { RunSchedulingPolicy } from "../../domain/services/runs/RunSchedulingPolicy.js";
import { WinstonLoggerService } from "../services/logging/WinstonLoggerService.js";
import { BullMQRunOrchestrator } from "./BullMQRunOrchestrator.js";

describe("BullMQRunOrchestrator", () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let metricsService: sinon.SinonStubbedInstance<MetricsService>;
  let interactiveQueueStub: sinon.SinonStubbedInstance<Queue>;
  let recoveryQueueStub: sinon.SinonStubbedInstance<Queue>;
  let runSchedulingPolicy: RunSchedulingPolicy;
  const input = {
    runId: "run-1",
    userId: "user-1",
    conversationId: "conversation-1",
    triggerMessageId: "message-1",
    model: "gpt-4.1",
    instructions: "Be helpful",
    trimmedMessageHistory: [],
  };

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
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
    interactiveQueueStub = sinon.createStubInstance(Queue);
    recoveryQueueStub = sinon.createStubInstance(Queue);
    interactiveQueueStub.getJobCounts.resolves({ waiting: 0, prioritized: 0, delayed: 0, active: 0 } as any);
    recoveryQueueStub.getJobCounts.resolves({ waiting: 0, prioritized: 0, delayed: 0, active: 0 } as any);
    interactiveQueueStub.getJobs.resolves([] as any);
    recoveryQueueStub.getJobs.resolves([] as any);
    configService.getOptionalString.returns(undefined);
    configService.getString.returns("redis://localhost:6379");
    configService.getOptionalNumber.returns(undefined);
    runSchedulingPolicy = {
      resolveDispatch: sinon.stub().callsFake(({ dispatchClass, queuedAt }: any = {}) => {
        if (dispatchClass === "recovery") {
          return {
            dispatchClass: "recovery",
            queueName: "run-jobs-recovery",
            queuePrefix: "bull:{run-jobs-recovery}",
            priority: queuedAt ? 75 : 100,
          };
        }

        return {
          dispatchClass: "interactive",
          queueName: "run-jobs",
          queuePrefix: "bull:{run-jobs}",
          priority: 1,
        };
      }),
      listWorkerQueues: sinon.stub().returns([
        {
          dispatchClass: "interactive",
          enabled: true,
          queueName: "run-jobs",
          queuePrefix: "bull:{run-jobs}",
          concurrency: 2,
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
      ]),
    };
  });

  it("adds a new job using the run id as the stable BullMQ job id", async () => {
    interactiveQueueStub.getJob.resolves(null as any);
    recoveryQueueStub.getJob.resolves(null as any);
    interactiveQueueStub.add.resolves({ id: "run-1" } as any);

    const orchestrator = new BullMQRunOrchestrator(
      configService,
      loggerService,
      metricsService,
      runSchedulingPolicy,
      {
        interactive: interactiveQueueStub,
        recovery: recoveryQueueStub,
      },
    );
    const result = await orchestrator.dispatchRun(input);

    expect(result).to.deep.equal({
      executionId: "interactive:run-jobs:run-1",
      queueName: "run-jobs",
      dispatchClass: "interactive",
      priority: 1,
    });
    sinon.assert.calledWith(interactiveQueueStub.add, "run", { payload: input }, { jobId: "run-1", priority: 1 });
  });

  it("reuses an existing waiting job instead of enqueueing a duplicate", async () => {
    interactiveQueueStub.getJob.resolves({
      id: "run-1",
      getState: sinon.stub().resolves("waiting"),
    } as any);
    recoveryQueueStub.getJob.resolves(null as any);

    const orchestrator = new BullMQRunOrchestrator(
      configService,
      loggerService,
      metricsService,
      runSchedulingPolicy,
      {
        interactive: interactiveQueueStub,
        recovery: recoveryQueueStub,
      },
    );
    const result = await orchestrator.dispatchRun(input);

    expect(result).to.deep.equal({
      executionId: "interactive:run-jobs:run-1",
      queueName: "run-jobs",
      dispatchClass: "interactive",
    });
    sinon.assert.notCalled(interactiveQueueStub.add);
  });

  it("retries an existing failed job instead of enqueueing a duplicate", async () => {
    const retry = sinon.stub().resolves();
    interactiveQueueStub.getJob.resolves({
      id: "run-1",
      getState: sinon.stub().resolves("failed"),
      retry,
    } as any);
    recoveryQueueStub.getJob.resolves(null as any);

    const orchestrator = new BullMQRunOrchestrator(
      configService,
      loggerService,
      metricsService,
      runSchedulingPolicy,
      {
        interactive: interactiveQueueStub,
        recovery: recoveryQueueStub,
      },
    );
    const result = await orchestrator.dispatchRun(input);

    expect(result).to.deep.equal({
      executionId: "interactive:run-jobs:run-1",
      queueName: "run-jobs",
      dispatchClass: "interactive",
    });
    sinon.assert.calledOnce(retry);
    sinon.assert.notCalled(interactiveQueueStub.add);
  });

  it("moves a recoverable waiting job from interactive to recovery queue", async () => {
    const remove = sinon.stub().resolves();
    interactiveQueueStub.getJob.resolves({
      id: "run-1",
      getState: sinon.stub().resolves("waiting"),
      remove,
    } as any);
    recoveryQueueStub.getJob.resolves(null as any);
    recoveryQueueStub.add.resolves({ id: "run-1" } as any);

    const orchestrator = new BullMQRunOrchestrator(
      configService,
      loggerService,
      metricsService,
      runSchedulingPolicy,
      {
        interactive: interactiveQueueStub,
        recovery: recoveryQueueStub,
      },
    );

    const result = await orchestrator.dispatchRun(input, {
      dispatchClass: "recovery",
      queuedAt: new Date("2026-03-23T00:00:00Z"),
    });

    expect(result).to.deep.equal({
      executionId: "recovery:run-jobs-recovery:run-1",
      queueName: "run-jobs-recovery",
      dispatchClass: "recovery",
      priority: 75,
    });
    sinon.assert.calledOnce(remove);
    sinon.assert.calledWith(recoveryQueueStub.add, "run", { payload: input }, { jobId: "run-1", priority: 75 });
  });
});
