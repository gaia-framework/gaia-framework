import sinon from "sinon";
import { BullMQWebhookJobQueue } from "./BullMQWebhookJobQueue.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { ConfigService } from "@gaia-framework/config";
import { Queue } from "bullmq";
import { expect } from "chai";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";

describe("BullMQWebhookJobQueue", () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let queueStub: sinon.SinonStubbedInstance<Queue>;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    loggerService = sinon.createStubInstance(WinstonLoggerService);

    configService.getString.returns("redis://localhost:6379");
    configService.getOptionalString.returns(undefined);
    configService.getOptionalNumber.returns(undefined);

    queueStub = sinon.createStubInstance(Queue);
    queueStub.add.resolves({ id: "job-id" } as any);
  });

  it("should add a job and return the job id", async () => {
    const queue = new BullMQWebhookJobQueue(configService, loggerService, queueStub);
    const jobId = await queue.addJob(
      { provider: "github", event: "push", payload: { foo: "bar" } },
      { jobId: "run-id" },
    );
    expect(jobId).to.equal("job-id");
    sinon.assert.calledWith(queueStub.add, "webhook", {
      provider: "github",
      event: "push",
      payload: { foo: "bar" }
    }, {
      jobId: "run-id",
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 1_000,
      },
    });
    sinon.assert.called(loggerService.info);
  });

  it("should throw if job cannot be added", async () => {
    queueStub.add.resolves(undefined as any);
    const queue = new BullMQWebhookJobQueue(configService, loggerService, queueStub);
    await expect(queue.addJob({ provider: "github", event: "push", payload: {} }))
      .to.be.rejectedWith("Failed to add job to queue");
    sinon.assert.called(loggerService.error);
  });

  it("recreates a retained failed job for an explicit durable rerun", async () => {
    const failedJob = {
      getState: sinon.stub().resolves("failed"),
      remove: sinon.stub().resolves(),
    };
    queueStub.getJob.resolves(failedJob as any);
    const queue = new BullMQWebhookJobQueue(
      configService,
      loggerService,
      queueStub,
    );

    await queue.addJob(
      { provider: "github", event: "push", payload: {} },
      { jobId: "run-id" },
    );

    sinon.assert.calledOnce(failedJob.remove);
    sinon.assert.callOrder(failedJob.remove, queueStub.add);
  });

  it("does not remove an active duplicate job", async () => {
    const activeJob = {
      getState: sinon.stub().resolves("active"),
      remove: sinon.stub().resolves(),
    };
    queueStub.getJob.resolves(activeJob as any);
    const queue = new BullMQWebhookJobQueue(
      configService,
      loggerService,
      queueStub,
    );

    await queue.addJob(
      { provider: "github", event: "push", payload: {} },
      { jobId: "run-id" },
    );

    sinon.assert.notCalled(activeJob.remove);
  });
});
