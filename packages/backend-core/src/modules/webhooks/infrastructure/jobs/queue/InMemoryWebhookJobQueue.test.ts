import { expect } from "chai";
import sinon from "sinon";
import { InMemoryWebhookJobQueue } from "./InMemoryWebhookJobQueue.js";
import { WebhookJobProcessor } from "../processor/WebhookJobProcessor.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { WebhookDeliveryAppService } from "../../../application/services/WebhookDeliveryAppService.js";
import { ExecutionRunAppService } from "../../../../executions/application/services/ExecutionRunAppService.js";
import { BlobStorageService } from "../../../../../core/domain/ports/services/storage/BlobStorageService.js";
import { ConfigService } from "@gaia-framework/config";
import { WebhookJob } from "../../types.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { WebhookDeliveryAppServiceImpl } from "../../../application/services/WebhookDeliveryAppServiceImpl.js";
import { ExecutionRunAppServiceImpl } from "../../../../executions/application/services/ExecutionRunAppServiceImpl.js";
import { AzureBlobStorageService } from "../../../../../core/infrastructure/services/storage/azure/AzureBlobStorageService.js";

function waitForQueueToDrain(queue: InMemoryWebhookJobQueue, timeout = 100) {
  return new Promise<void>((resolve, reject) => {
    const start = Date.now();
    function check() {
      if ((queue as any).processing === false) return resolve();
      if (Date.now() - start > timeout) return reject(new Error("Timeout waiting for queue to drain"));
      setTimeout(check, 5);
    }
    check();
  });
}

describe("InMemoryWebhookJobQueue", () => {
  let processor: sinon.SinonStubbedInstance<WebhookJobProcessor>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let webhookDeliveryAppService: sinon.SinonStubbedInstance<WebhookDeliveryAppService>;
  let executionRunAppService: sinon.SinonStubbedInstance<ExecutionRunAppService>;
  let blobStorageService: sinon.SinonStubbedInstance<BlobStorageService>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let queue: InMemoryWebhookJobQueue;
  let runWebhookJobStub: sinon.SinonStub;

  beforeEach(() => {
    processor = sinon.createStubInstance(WebhookJobProcessor);
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    webhookDeliveryAppService = sinon.createStubInstance(WebhookDeliveryAppServiceImpl);
    executionRunAppService = sinon.createStubInstance(ExecutionRunAppServiceImpl);
    blobStorageService = sinon.createStubInstance(AzureBlobStorageService);
    configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalString.returns(undefined);

    runWebhookJobStub = sinon.stub().resolves();

    queue = new InMemoryWebhookJobQueue(
      processor,
      loggerService,
      webhookDeliveryAppService,
      blobStorageService,
      executionRunAppService,
      configService,
      runWebhookJobStub
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  it("should set the queue name from config or default", () => {
    expect(queue.name).to.equal("webhook-jobs");
    configService.getOptionalString.returns("custom-queue");
    const customQueue = new InMemoryWebhookJobQueue(
      processor,
      loggerService,
      webhookDeliveryAppService,
      blobStorageService,
      executionRunAppService,
      configService
    );
    expect(customQueue.name).to.equal("custom-queue");
  });

  it("should add a job and return a string id", async () => {
    const job: WebhookJob = {
      provider: "github",
      event: "push",
      payload: { runId: "run1", deliveryId: "del1" }
    };
    const id = await queue.addJob(job);
    expect(id).to.be.a("string");
    await waitForQueueToDrain(queue);
  });

  it("should process jobs and call runWebhookJob with correct args", async () => {
    const job: WebhookJob = {
      provider: "github",
      event: "push",
      payload: { runId: "run1", deliveryId: "del1" }
    };
    await queue.addJob(job);
    await waitForQueueToDrain(queue);
    sinon.assert.called(runWebhookJobStub);
    sinon.assert.calledWithMatch(runWebhookJobStub, job.payload, sinon.match.object);
  });

  it("should process multiple jobs in order", async () => {
    const callOrder: string[] = [];
    runWebhookJobStub.callsFake(async (payload) => {
      callOrder.push(payload.runId);
    });

    await queue.addJob({
      provider: "github",
      event: "push",
      payload: { runId: "run1", deliveryId: "del1" }
    });
    await queue.addJob({
      provider: "github",
      event: "push",
      payload: { runId: "run2", deliveryId: "del2" }
    });

    await waitForQueueToDrain(queue);
    expect(callOrder).to.deep.equal(["run1", "run2"]);
  });

  it("should log error if job processing fails", async () => {
    runWebhookJobStub.rejects(new Error("fail!"));

    await queue.addJob({
      provider: "github",
      event: "push",
      payload: { runId: "run1", deliveryId: "del1" }
    });

    await waitForQueueToDrain(queue);
    sinon.assert.called(loggerService.error);
    const errorCall = loggerService.error.getCall(0);
    expect(errorCall.args[0]).to.include("InMemoryWebhookJobQueue: Job failed");
    expect(errorCall.args[1]).to.include({ provider: "github", event: "push" });
    expect(errorCall.args[1].error).to.equal("Error");
  });

  it("should not process jobs concurrently", async () => {
    let running = 0;
    let maxRunning = 0;
    runWebhookJobStub.callsFake(async () => {
      running++;
      if (running > maxRunning) maxRunning = running;
      await new Promise((resolve) => setTimeout(resolve, 10));
      running--;
    });

    await queue.addJob({
      provider: "github",
      event: "push",
      payload: { runId: "run1", deliveryId: "del1" }
    });
    await queue.addJob({
      provider: "github",
      event: "push",
      payload: { runId: "run2", deliveryId: "del2" }
    });

    await waitForQueueToDrain(queue, 200);
    expect(maxRunning).to.equal(1);
  });
});
