import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { BlobStorageService } from "../../../../core/domain/ports/services/storage/BlobStorageService.js";
import { ExecutionRunAppService } from "../../../executions/application/services/ExecutionRunAppService.js";
import { WebhookJobQueue } from "../../infrastructure/jobs/queue/WebhookJobQueue.js";
import { WebhookAppService } from "./WebhookAppService.js";
import { WebhookDeliveryAppService } from "./WebhookDeliveryAppService.js";
import { BullMQWebhookJobQueue } from "../../infrastructure/jobs/queue/BullMQWebhookJobQueue.js";
import { WebhookDeliveryAppServiceImpl } from "./WebhookDeliveryAppServiceImpl.js";
import { ExecutionRunAppServiceImpl } from "../../../executions/application/services/ExecutionRunAppServiceImpl.js";
import { AzureBlobStorageService } from "../../../../core/infrastructure/services/storage/azure/AzureBlobStorageService.js";
import { WebhookDelivery } from "../../domain/models/WebhookDelivery.js";
import { ExecutionRun } from "../../../executions/domain/models/ExecutionRun.js";
import { expect } from "chai";

describe("WebhookAppService", () => {
  let service: WebhookAppService;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let webhookJobQueue: sinon.SinonStubbedInstance<WebhookJobQueue>;
  let webhookDeliveryAppService: sinon.SinonStubbedInstance<WebhookDeliveryAppService>;
  let executionRunAppService: sinon.SinonStubbedInstance<ExecutionRunAppService>;
  let blobStorageService: sinon.SinonStubbedInstance<BlobStorageService>;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    webhookJobQueue = sinon.createStubInstance(BullMQWebhookJobQueue);
    webhookDeliveryAppService = sinon.createStubInstance(WebhookDeliveryAppServiceImpl);
    executionRunAppService = sinon.createStubInstance(ExecutionRunAppServiceImpl);
    blobStorageService = sinon.createStubInstance(AzureBlobStorageService);

    webhookJobQueue.provider = "queueProvider";
    webhookJobQueue.name = "queueName";

    service = new WebhookAppService(
      configService,
      webhookJobQueue,
      webhookDeliveryAppService,
      executionRunAppService,
      blobStorageService
    );
  });

  describe("processGithubWebhook", () => {
    it("notifies the installed repository once without forwarding the delivery or disrupting the queue", async () => {
      const changed = sinon.stub().rejects(new Error("Listener unavailable"));
      service = new WebhookAppService(
        configService, webhookJobQueue, webhookDeliveryAppService, executionRunAppService,
        blobStorageService, undefined, { changed },
      );
      let accepted: WebhookDelivery | undefined;
      webhookDeliveryAppService.upsertDelivery.callsFake(async (delivery) => {
        accepted ??= delivery;
        return accepted;
      });
      executionRunAppService.createOrGetRun.resolves({
        run: { id: "run", type: "webhook.process", status: "queued", attempts: 0, createdAt: new Date(), updatedAt: new Date() },
        created: true,
      });
      webhookJobQueue.addJob.resolves("queued");
      const request = {
        event: "pull_request_review",
        externalId: "one",
        payload: {
          installation: { id: 42 }, repository: { id: 9, full_name: "org/repo" },
          pull_request: { number: 8, head: { sha: "c".repeat(40) }, base: { repo: { id: 9 } } },
          review: { body: "Private comment" }, sender: { id: 123 },
        },
      };
      await service.processGithubWebhook(request);
      await service.processGithubWebhook(request);
      sinon.assert.calledOnceWithExactly(changed, { installationId: "42", repositoryId: "9", repository: "org/repo" });
      sinon.assert.calledTwice(webhookJobQueue.addJob);
    });

    it("should store payload in blob storage if enabled and queue the job", async () => {
      configService.getBoolean.withArgs("objectStorage.enabled").returns(true);
      blobStorageService.uploadWebhookPayload.resolves("payload-ref");

      // Provide all required fields for WebhookDelivery
      const delivery: WebhookDelivery = {
        id: "delivery-id",
        provider: "github",
        externalId: "ext-123",
        event: "push",
        status: "received",
        receivedAt: new Date(),
        attempts: 0,
        payload: undefined,
        payloadRef: "payload-ref"
      };
      webhookDeliveryAppService.upsertDelivery.resolves(delivery);

      const run: ExecutionRun = {
        id: "run-id",
        type: "webhook.process",
        status: "queued",
        triggerKind: "webhook_delivery",
        triggerId: "delivery-id",
        queueProvider: "queueProvider",
        queueName: "queueName",
        idempotencyKey: "webhook-delivery:delivery-id",
        attempts: 0,
        createdAt: new Date(),
        updatedAt: new Date()
      };
      executionRunAppService.createOrGetRun.resolves({ run, created: true });

      webhookJobQueue.addJob.resolves("job-id");
      webhookDeliveryAppService.markQueued.resolves(true);

      const payload = { foo: "bar" };
      const event = "push";
      const externalId = "ext-123";

      await service.processGithubWebhook({ payload, event, externalId });

      sinon.assert.calledWith(blobStorageService.uploadWebhookPayload, "github", externalId, payload);
      sinon.assert.calledWith(webhookDeliveryAppService.upsertDelivery, sinon.match({
        provider: "github",
        externalId,
        event,
        payload: undefined,
        payloadRef: "payload-ref",
        status: "received",
        receivedAt: sinon.match.date,
        attempts: 0
      }));
      sinon.assert.calledWith(executionRunAppService.createOrGetRun, sinon.match({
        idempotencyKey: "webhook-delivery:delivery-id",
        type: "webhook.process",
        status: "queued",
        triggerKind: "webhook_delivery",
        triggerId: "delivery-id",
        queueProvider: "queueProvider",
        queueName: "queueName",
        attempts: 0,
        createdAt: sinon.match.date,
        updatedAt: sinon.match.date
      }));
      sinon.assert.calledWith(
        webhookJobQueue.addJob,
        sinon.match({
          provider: "github",
          event,
          payload: sinon.match.has("runId")
        }),
        { jobId: "run-id" },
      );
      sinon.assert.calledWith(webhookDeliveryAppService.markQueued, sinon.match({
        runId: "run-id",
        deliveryId: "delivery-id",
        jobId: "job-id",
        now: sinon.match.date,
      }));
    });

    it("should store payload inline if blob storage is disabled", async () => {
      configService.getBoolean.withArgs("objectStorage.enabled").returns(false);

      const delivery: WebhookDelivery = {
        id: "delivery-id",
        provider: "github",
        externalId: "ext-123",
        event: "push",
        status: "received",
        receivedAt: new Date(),
        attempts: 0,
        payload: { foo: "bar" }
      };
      webhookDeliveryAppService.upsertDelivery.resolves(delivery);

      const run: ExecutionRun = {
        id: "run-id",
        type: "webhook.process",
        status: "queued",
        triggerKind: "webhook_delivery",
        triggerId: "delivery-id",
        queueProvider: "queueProvider",
        queueName: "queueName",
        idempotencyKey: "webhook-delivery:delivery-id",
        attempts: 0,
        createdAt: new Date(),
        updatedAt: new Date()
      };
      executionRunAppService.createOrGetRun.resolves({ run, created: true });

      webhookJobQueue.addJob.resolves("job-id");
      webhookDeliveryAppService.markQueued.resolves(true);

      const payload = { foo: "bar" };
      const event = "push";
      const externalId = "ext-123";

      await service.processGithubWebhook({ payload, event, externalId });

      sinon.assert.notCalled(blobStorageService.uploadWebhookPayload);
      sinon.assert.calledWith(webhookDeliveryAppService.upsertDelivery, sinon.match({
        provider: "github",
        externalId,
        event,
        payload,
        payloadRef: undefined,
        status: "received",
        receivedAt: sinon.match.date,
        attempts: 0
      }));
    });

    it("should pass correct payload to job queue", async () => {
      configService.getBoolean.returns(false);

      const delivery: WebhookDelivery = {
        id: "delivery-id",
        provider: "github",
        externalId: "ext-123",
        event: "push",
        status: "received",
        receivedAt: new Date(),
        attempts: 0,
        payload: { foo: "bar" }
      };
      webhookDeliveryAppService.upsertDelivery.resolves(delivery);

      const run: ExecutionRun = {
        id: "run-id",
        type: "webhook.process",
        status: "queued",
        triggerKind: "webhook_delivery",
        triggerId: "delivery-id",
        queueProvider: "queueProvider",
        queueName: "queueName",
        idempotencyKey: "webhook-delivery:delivery-id",
        attempts: 0,
        createdAt: new Date(),
        updatedAt: new Date()
      };
      executionRunAppService.createOrGetRun.resolves({ run, created: true });

      webhookJobQueue.addJob.resolves("job-id");
      webhookDeliveryAppService.markQueued.resolves(true);

      const payload = { foo: "bar" };
      const event = "push";
      const externalId = "ext-123";

      await service.processGithubWebhook({ payload, event, externalId });

      sinon.assert.calledWith(
        webhookJobQueue.addJob,
        sinon.match({
          provider: "github",
          event,
          payload: sinon.match((p: any) =>
            typeof p.runId === "string" && typeof p.deliveryId === "string"
          )
        }),
        { jobId: "run-id" },
      );
    });

    it("recovers the existing execution for a duplicate delivery", async () => {
      configService.getBoolean.returns(false);
      const delivery = {
        id: "delivery-id",
        provider: "github",
        externalId: "ext-123",
        event: "push",
        status: "queued",
        receivedAt: new Date(),
        attempts: 0,
        payload: { foo: "bar" },
      } satisfies WebhookDelivery;
      const run = {
        id: "run-id",
        idempotencyKey: "webhook-delivery:delivery-id",
        type: "webhook.process",
        status: "queued",
        triggerKind: "webhook_delivery",
        triggerId: delivery.id,
        queueProvider: "queueProvider",
        queueName: "queueName",
        attempts: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      } satisfies ExecutionRun;
      webhookDeliveryAppService.upsertDelivery.resolves(delivery);
      executionRunAppService.createOrGetRun.resolves({ run, created: false });
      webhookJobQueue.addJob.resolves("run-id");

      await service.processGithubWebhook({
        payload: { foo: "bar" },
        event: "push",
        externalId: "ext-123",
      });

      sinon.assert.calledOnce(executionRunAppService.createOrGetRun);
      sinon.assert.calledOnceWithExactly(
        webhookJobQueue.addJob,
        {
          provider: "github",
          event: "push",
          payload: { runId: "run-id", deliveryId: "delivery-id" },
        },
        { jobId: "run-id" },
      );
    });

    it("should propagate errors from dependencies", async () => {
      configService.getBoolean.returns(false);

      // Simulate upsertDelivery throwing an error
      webhookDeliveryAppService.upsertDelivery.rejects(new Error("upsert failed"));

      const payload = { foo: "bar" };
      const event = "push";
      const externalId = "ext-123";

      const failure = await service.processGithubWebhook({ payload, event, externalId })
        .catch(error => error as Error);
      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.equal("upsert failed");
    });
  });
});
