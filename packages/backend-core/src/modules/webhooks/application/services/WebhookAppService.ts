import { injectable, inject, optional } from "inversify";
import { githubObservation, githubRepositoryChange } from "../../domain/models/GitHubPullRequestObservation.js";
import { gitHubRepositoryChange, type GitHubRepositoryChangeListener } from "../../../../shared/integrations/github/GitHubRepositoryChange.js";
import { v4 as uuidv4 } from "uuid";
import { WebhookDeliveryAppService } from "./WebhookDeliveryAppService.js";
import { ConfigService } from "@gaia-framework/config";
import { BlobStorageService } from "../../../../core/domain/ports/services/storage/BlobStorageService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { ExecutionRunAppService } from "../../../executions/application/services/ExecutionRunAppService.js";
import { ExecutionRunTypes } from "../../../executions/infrastructure/di/types.js";
import { WebhookTypes } from "../../infrastructure/di/types.js";
import { WebhookJobQueue } from "../../infrastructure/jobs/queue/WebhookJobQueue.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";

@injectable()
export class WebhookAppService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(WebhookTypes.WebhookJobQueue) private readonly webhookJobQueue: WebhookJobQueue,
    @inject(WebhookTypes.WebhookDeliveryAppService) private readonly webhookDeliveryAppService: WebhookDeliveryAppService,
    @inject(ExecutionRunTypes.ExecutionRunAppService) private readonly executionRunAppService: ExecutionRunAppService,
    @inject(CoreTypes.BlobStorageService) private readonly blobStorageService: BlobStorageService,
    @inject(CoreTypes.MetricsService) @optional()
    private readonly metricsService?: MetricsService,
    @inject(gitHubRepositoryChange) @optional()
    private readonly repositoryChange?: GitHubRepositoryChangeListener,
  ) {}

  async processGithubWebhook({
    payload,
    event,
    externalId
  }: {
    payload: any,
    event: string,
    externalId: string
  }) {
    const provider = "github";

    let payloadRef: string | undefined = undefined;
    let payloadJson: any | undefined = undefined;
    if (this.configService.getBoolean("objectStorage.enabled")) {
      payloadRef = await this.blobStorageService.uploadWebhookPayload(provider, externalId, payload);
    } else {
      payloadJson = payload;
    }

    const intakeId = uuidv4();
    const delivery = await this.webhookDeliveryAppService.upsertDelivery({
      id: intakeId,
      provider,
      externalId,
      event,
      status: "received",
      payload: payloadJson,
      payloadRef,
      receivedAt: new Date(),
      attempts: 0,
    }, githubObservation(event, payload));

    if (this.repositoryChange && delivery.id === intakeId) {
      const hint = githubRepositoryChange(event, payload);
      if (hint) {
        try {
          await this.repositoryChange.changed(hint);
        } catch {
          // Periodic reads recover missed hints. Keep the durable delivery and its job independent.
        }
      }
    }

    const runId = uuidv4();
    const queueProvider = this.webhookJobQueue.provider;
    const queueName = this.webhookJobQueue.name;
    const { run, created } = await this.executionRunAppService.createOrGetRun({
      id: runId,
      idempotencyKey: `webhook-delivery:${delivery.id}`,
      type: "webhook.process",
      status: "queued",
      triggerKind: "webhook_delivery",
      triggerId: delivery.id,
      queueProvider: queueProvider,
      queueName: queueName,
      createdAt: new Date(),
      updatedAt: new Date(),
      attempts: 0,
    });
    this.metricsService?.incrementCounter(
      "webhook_delivery_intake_total",
      1,
      { outcome: created ? "created" : "deduplicated" },
    );

    if (run.status === "succeeded" || run.status === "running") {
      return;
    }

    const jobId = await this.webhookJobQueue.addJob({
      provider,
      event,
      payload: { runId: run.id, deliveryId: delivery.id }
    }, { jobId: run.id });

    await this.webhookDeliveryAppService.markQueued({
      runId: run.id,
      deliveryId: delivery.id,
      jobId,
      now: new Date(),
    });
  }

  async reconcileQueuedRuns(limit = 100): Promise<number> {
    const queuedRuns = await this.executionRunAppService.listQueuedRunsByType(
      "webhook.process",
      limit,
    );
    let reconciled = 0;
    for (const run of queuedRuns) {
      if (!run.triggerId) continue;
      const delivery = await this.webhookDeliveryAppService.getById(run.triggerId);
      if (!delivery) continue;
      const jobId = await this.webhookJobQueue.addJob({
        provider: delivery.provider,
        event: delivery.event,
        payload: { runId: run.id, deliveryId: delivery.id },
      }, { jobId: run.id });
      await this.webhookDeliveryAppService.markQueued({
        runId: run.id,
        deliveryId: delivery.id,
        jobId,
        now: new Date(),
      });
      reconciled += 1;
    }
    return reconciled;
  }
}
