import { expect } from "chai";
import sinon from "sinon";
import { runWebhookJob } from "./runner.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { ExecutionRunAppService } from "../../../executions/application/services/ExecutionRunAppService.js";
import { WebhookDeliveryAppService } from "../../application/services/WebhookDeliveryAppService.js";
import { BlobStorageService } from "../../../../core/domain/ports/services/storage/BlobStorageService.js";
import { WebhookJobProcessor } from "../jobs/processor/WebhookJobProcessor.js";
import { WebhookDelivery } from "../../domain/models/WebhookDelivery.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { ExecutionRunAppServiceImpl } from "../../../executions/application/services/ExecutionRunAppServiceImpl.js";
import { WebhookDeliveryAppServiceImpl } from "../../application/services/WebhookDeliveryAppServiceImpl.js";
import { AzureBlobStorageService } from "../../../../core/infrastructure/services/storage/azure/AzureBlobStorageService.js";

describe("runWebhookJob", () => {
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let executionRunAppService: sinon.SinonStubbedInstance<ExecutionRunAppService>;
  let webhookDeliveryAppService: sinon.SinonStubbedInstance<WebhookDeliveryAppService>;
  let blobStorageService: sinon.SinonStubbedInstance<BlobStorageService>;
  let webhookJobProcessor: sinon.SinonStubbedInstance<WebhookJobProcessor>;

  beforeEach(() => {
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    executionRunAppService = sinon.createStubInstance(ExecutionRunAppServiceImpl);
    webhookDeliveryAppService = sinon.createStubInstance(WebhookDeliveryAppServiceImpl);
    blobStorageService = sinon.createStubInstance(AzureBlobStorageService);
    webhookJobProcessor = sinon.createStubInstance(WebhookJobProcessor);
    webhookDeliveryAppService.claimProcessing.resolves(true);
    webhookDeliveryAppService.renewProcessing.resolves(true);
    webhookDeliveryAppService.completeProcessing.resolves(true);
  });

  it("should process a job with inline payload", async () => {
    const delivery: WebhookDelivery = {
      id: "delivery-id",
      provider: "github",
      externalId: "ext-1",
      event: "push",
      status: "received",
      receivedAt: new Date(),
      attempts: 0,
      payload: { foo: "bar" }
    };
    webhookDeliveryAppService.getById.resolves(delivery);

    await runWebhookJob(
      { runId: "run-id", deliveryId: "delivery-id" },
      {
        loggerService,
        executionRunAppService,
        webhookDeliveryAppService,
        blobStorageService,
        webhookJobProcessor
      }
    );

    sinon.assert.calledWithMatch(webhookDeliveryAppService.claimProcessing, {
      runId: "run-id",
      deliveryId: "delivery-id",
      attempts: 0,
    });
    sinon.assert.calledWith(webhookJobProcessor.process, "push", {
      provider: "github",
      event: "push",
      payload: { foo: "bar" }
    });
    sinon.assert.calledWithMatch(webhookDeliveryAppService.completeProcessing, {
      runId: "run-id",
      deliveryId: "delivery-id",
      runStatus: "succeeded",
      deliveryStatus: "processed",
    });
  });

  it("should process a job with payload from blob", async () => {
    const delivery: WebhookDelivery = {
      id: "delivery-id",
      provider: "github",
      externalId: "ext-1",
      event: "push",
      status: "received",
      receivedAt: new Date(),
      attempts: 0,
      payload: undefined,
      payloadRef: "blob-ref"
    };
    webhookDeliveryAppService.getById.resolves(delivery);
    blobStorageService.downloadBlob.resolves(Buffer.from(JSON.stringify({ foo: "blob" })));

    await runWebhookJob(
      { runId: "run-id", deliveryId: "delivery-id" },
      {
        loggerService,
        executionRunAppService,
        webhookDeliveryAppService,
        blobStorageService,
        webhookJobProcessor
      }
    );

    sinon.assert.calledWith(blobStorageService.downloadBlob, "blob-ref");
    sinon.assert.calledWith(webhookJobProcessor.process, "push", {
      provider: "github",
      event: "push",
      payload: { foo: "blob" }
    });
  });

  it("should fail if payload is missing runId or deliveryId", async () => {
    await expect(runWebhookJob({}, {
      loggerService,
      executionRunAppService,
      webhookDeliveryAppService,
      blobStorageService,
      webhookJobProcessor
    })).to.be.rejectedWith("Invalid job payload");
    sinon.assert.called(loggerService.error);
  });

  it("should fail if delivery not found", async () => {
    webhookDeliveryAppService.getById.resolves(undefined);
    await expect(runWebhookJob(
      { runId: "run-id", deliveryId: "delivery-id" },
      {
        loggerService,
        executionRunAppService,
        webhookDeliveryAppService,
        blobStorageService,
        webhookJobProcessor
      }
    )).to.be.rejectedWith("WebhookDeliveryNotFound");
    sinon.assert.called(loggerService.error);
    sinon.assert.calledWithMatch(webhookDeliveryAppService.completeProcessing, {
      runStatus: "failed",
      deliveryStatus: "failed",
      sanitizedError: "WebhookDeliveryNotFound",
    });
  });

  it("should fail if blob not found", async () => {
    const delivery: WebhookDelivery = {
      id: "delivery-id",
      provider: "github",
      externalId: "ext-1",
      event: "push",
      status: "received",
      receivedAt: new Date(),
      attempts: 0,
      payload: undefined,
      payloadRef: "blob-ref"
    };
    webhookDeliveryAppService.getById.resolves(delivery);
    blobStorageService.downloadBlob.resolves(undefined);

    await expect(runWebhookJob(
      { runId: "run-id", deliveryId: "delivery-id" },
      {
        loggerService,
        executionRunAppService,
        webhookDeliveryAppService,
        blobStorageService,
        webhookJobProcessor
      }
    )).to.be.rejectedWith("WebhookPayloadBlobNotFound");
    sinon.assert.called(loggerService.error);
    sinon.assert.calledWithMatch(webhookDeliveryAppService.completeProcessing, {
      runStatus: "failed",
      deliveryStatus: "failed",
      sanitizedError: "WebhookPayloadBlobNotFound",
    });
  });

  it("should fail if blob cannot be parsed", async () => {
    const delivery: WebhookDelivery = {
      id: "delivery-id",
      provider: "github",
      externalId: "ext-1",
      event: "push",
      status: "received",
      receivedAt: new Date(),
      attempts: 0,
      payload: undefined,
      payloadRef: "blob-ref"
    };
    webhookDeliveryAppService.getById.resolves(delivery);
    blobStorageService.downloadBlob.resolves(Buffer.from("not-json"));

    await expect(runWebhookJob(
      { runId: "run-id", deliveryId: "delivery-id" },
      {
        loggerService,
        executionRunAppService,
        webhookDeliveryAppService,
        blobStorageService,
        webhookJobProcessor
      }
    )).to.be.rejected;
    sinon.assert.called(loggerService.error);
    sinon.assert.calledWithMatch(webhookDeliveryAppService.completeProcessing, {
      runStatus: "failed",
      deliveryStatus: "failed",
      sanitizedError: "WebhookPayloadInvalid",
    });
  });

  it("should fail and update statuses if processor throws", async () => {
    const delivery: WebhookDelivery = {
      id: "delivery-id",
      provider: "github",
      externalId: "ext-1",
      event: "push",
      status: "received",
      receivedAt: new Date(),
      attempts: 0,
      payload: { foo: "bar" }
    };
    webhookDeliveryAppService.getById.resolves(delivery);
    webhookJobProcessor.process.rejects(new Error("fail!"));

    await expect(runWebhookJob(
      { runId: "run-id", deliveryId: "delivery-id" },
      {
        loggerService,
        executionRunAppService,
        webhookDeliveryAppService,
        blobStorageService,
        webhookJobProcessor
      }
    )).to.be.rejectedWith("fail!");
    sinon.assert.called(loggerService.error);
    sinon.assert.calledWithMatch(webhookDeliveryAppService.completeProcessing, {
      runStatus: "failed",
      deliveryStatus: "failed",
      sanitizedError: "Error",
    });
  });
});
