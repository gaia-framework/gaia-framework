import type { GitHubPullRequestObservation } from '../../../../domain/models/GitHubPullRequestObservation.js';
import { recordGitHubObservation } from "./GitHubObservationStore.js";
import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { WebhookDeliveryDao } from "../WebhookDeliveryDao.js";
import { WebhookDelivery } from "../../../../domain/models/WebhookDelivery.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";

class WebhookAuthorityConflict extends Error {}

@injectable()
export class KnexWebhookDeliveryDao implements WebhookDeliveryDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async upsertDelivery(delivery: Partial<WebhookDelivery>, observation?: GitHubPullRequestObservation): Promise<WebhookDelivery> {
    const inserted = await this.knexClient.transaction(async trx => {
      const [row] = await trx("webhook_deliveries")
        .insert(delivery)
        .onConflict(["provider", "externalId"])
        .ignore()
        .returning("*");
      if (row && observation && delivery.provider === "github") {
        await recordGitHubObservation(trx, observation, delivery.receivedAt ?? new Date());
      }
      return row;
    });
    if (inserted) {
      return this.toDomain(inserted);
    }

    const existing = await this.knexClient("webhook_deliveries")
      .where({
        provider: delivery.provider,
        externalId: delivery.externalId,
      })
      .first();
    if (!existing) {
      throw new Error("Webhook delivery conflict could not be recovered");
    }
    return this.toDomain(existing);
  }

  async getById(id: string): Promise<WebhookDelivery | undefined> {
    const row = await this.knexClient("webhook_deliveries")
      .where({ id })
      .first();
    return row ? this.toDomain(row) : undefined;
  }

  async getByProviderAndExternalId(provider: string, externalId: string): Promise<WebhookDelivery | undefined> {
    const row = await this.knexClient("webhook_deliveries")
      .where({ provider, externalId })
      .first();
    return row ? this.toDomain(row) : undefined;
  }

  async markQueued(input: {
    runId: string;
    deliveryId: string;
    jobId: string;
    now: Date;
  }): Promise<boolean> {
    try {
      return await this.knexClient.transaction(async trx => {
        const runUpdated = await trx("execution_runs")
          .where({
            id: input.runId,
            triggerKind: "webhook_delivery",
            triggerId: input.deliveryId,
          })
          .whereIn("status", ["queued", "failed"])
          .whereNull("processingToken")
          .update({
            status: "queued",
            queueJobId: input.jobId,
            updatedAt: input.now,
            finishedAt: null,
            lastError: null,
          });
        if (runUpdated !== 1) throw new WebhookAuthorityConflict();

        const deliveryUpdated = await trx("webhook_deliveries")
          .where({ id: input.deliveryId })
          .whereIn("status", ["received", "queued", "failed"])
          .whereNull("processingToken")
          .update({ status: "queued", processedAt: null, lastError: null });
        if (deliveryUpdated !== 1) throw new WebhookAuthorityConflict();
        return true;
      });
    } catch (error) {
      if (error instanceof WebhookAuthorityConflict) return false;
      throw error;
    }
  }

  async claimProcessing(input: {
    runId: string;
    deliveryId: string;
    attempts: number;
    token: string;
    ownerId: string;
    now: Date;
    leaseExpiresAt: Date;
  }): Promise<boolean> {
    try {
      return await this.knexClient.transaction(async trx => {
        const runUpdated = await trx("execution_runs")
          .where({ id: input.runId, triggerKind: "webhook_delivery", triggerId: input.deliveryId })
          .andWhere(builder => builder
            .whereIn("status", ["queued", "failed"])
            .orWhere(nested => nested.where({ status: "running" }).andWhere(reclaim => reclaim
              .where("attempts", "<", input.attempts)
              .orWhere("processingLeaseExpiresAt", "<=", input.now)
              .orWhereNull("processingLeaseExpiresAt"))))
          .update({
            status: "running",
            attempts: input.attempts,
            startedAt: input.now,
            updatedAt: input.now,
            finishedAt: null,
            lastError: null,
            processingToken: input.token,
            processingOwnerId: input.ownerId,
            processingLeaseExpiresAt: input.leaseExpiresAt,
          });
        if (runUpdated !== 1) throw new WebhookAuthorityConflict();

        const deliveryUpdated = await trx("webhook_deliveries")
          .where({ id: input.deliveryId })
          .andWhere(builder => builder
            .whereIn("status", ["received", "queued", "failed"])
            .orWhere(nested => nested.where({ status: "processing" }).andWhere(reclaim => reclaim
              .where("attempts", "<", input.attempts)
              .orWhere("processingLeaseExpiresAt", "<=", input.now)
              .orWhereNull("processingLeaseExpiresAt"))))
          .update({
            status: "processing",
            attempts: input.attempts,
            processedAt: null,
            lastError: null,
            processingToken: input.token,
            processingOwnerId: input.ownerId,
            processingLeaseExpiresAt: input.leaseExpiresAt,
          });
        if (deliveryUpdated !== 1) throw new WebhookAuthorityConflict();
        return true;
      });
    } catch (error) {
      if (error instanceof WebhookAuthorityConflict) return false;
      throw error;
    }
  }

  async renewProcessing(input: {
    runId: string;
    deliveryId: string;
    token: string;
    now: Date;
    leaseExpiresAt: Date;
  }): Promise<boolean> {
    try {
      return await this.knexClient.transaction(async trx => {
        const runUpdated = await trx("execution_runs")
          .where({ id: input.runId, triggerKind: "webhook_delivery", triggerId: input.deliveryId, status: "running", processingToken: input.token })
          .andWhere("processingLeaseExpiresAt", ">", input.now)
          .update({ processingLeaseExpiresAt: input.leaseExpiresAt, updatedAt: input.now });
        if (runUpdated !== 1) throw new WebhookAuthorityConflict();
        const deliveryUpdated = await trx("webhook_deliveries")
          .where({ id: input.deliveryId, status: "processing", processingToken: input.token })
          .andWhere("processingLeaseExpiresAt", ">", input.now)
          .update({ processingLeaseExpiresAt: input.leaseExpiresAt });
        if (deliveryUpdated !== 1) throw new WebhookAuthorityConflict();
        return true;
      });
    } catch (error) {
      if (error instanceof WebhookAuthorityConflict) return false;
      throw error;
    }
  }

  async completeProcessing(input: {
    runId: string;
    deliveryId: string;
    token: string;
    now: Date;
    runStatus: "succeeded" | "failed";
    deliveryStatus: "processed" | "failed";
    sanitizedError?: string;
    attempts: number;
  }): Promise<boolean> {
    try {
      return await this.knexClient.transaction(async trx => {
        const runUpdated = await trx("execution_runs")
          .where({ id: input.runId, triggerKind: "webhook_delivery", triggerId: input.deliveryId, status: "running", processingToken: input.token })
          .andWhere("processingLeaseExpiresAt", ">", input.now)
          .update({
            status: input.runStatus,
            attempts: input.attempts,
            lastError: input.sanitizedError ?? null,
            finishedAt: input.now,
            updatedAt: input.now,
            processingToken: null,
            processingOwnerId: null,
            processingLeaseExpiresAt: null,
          });
        if (runUpdated !== 1) throw new WebhookAuthorityConflict();
        const deliveryUpdated = await trx("webhook_deliveries")
          .where({ id: input.deliveryId, status: "processing", processingToken: input.token })
          .andWhere("processingLeaseExpiresAt", ">", input.now)
          .update({
            status: input.deliveryStatus,
            attempts: input.attempts,
            processedAt: input.deliveryStatus === "processed" ? input.now : null,
            lastError: input.sanitizedError ?? null,
            processingToken: null,
            processingOwnerId: null,
            processingLeaseExpiresAt: null,
          });
        if (deliveryUpdated !== 1) throw new WebhookAuthorityConflict();
        return true;
      });
    } catch (error) {
      if (error instanceof WebhookAuthorityConflict) return false;
      throw error;
    }
  }

  private readStoredJson(value: unknown): unknown {
    // PostgreSQL decodes JSONB in the driver. SQLite returns the stored JSON text.
    if (this.knexClient.client.config.client === "pg" || typeof value !== "string") return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }

  private toDomain(row: any): WebhookDelivery {
    return {
      id: row.id,
      provider: row.provider,
      externalId: row.externalId,
      event: row.event,
      status: row.status,
      receivedAt: row.receivedAt ? new Date(row.receivedAt) : new Date(), // fallback to now if missing
      processedAt: row.processedAt ? new Date(row.processedAt) : undefined,
      lastError: row.lastError,
      attempts: row.attempts,
      payload: this.readStoredJson(row.payload),
      payloadRef: row.payloadRef,
      metadata: this.readStoredJson(row.metadata),
      processingToken: row.processingToken ?? undefined,
      processingOwnerId: row.processingOwnerId ?? undefined,
      processingLeaseExpiresAt: row.processingLeaseExpiresAt ? new Date(row.processingLeaseExpiresAt) : undefined,
    };
  }
}
