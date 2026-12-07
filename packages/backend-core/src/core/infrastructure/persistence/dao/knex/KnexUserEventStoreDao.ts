import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import type { UserEvent, UserEventFamily, UserEventPayload } from "../../../../domain/models/events/UserEvent.js";
import type { UserEventDispatchRequest } from "../../../../domain/services/user-events/UserEventDispatcher.js";
import type { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import type { UserEventStoreDao } from "../UserEventStoreDao.js";
import CoreTypes from "../../../di/types.js";
import { randomUUID } from "node:crypto";
import type { UserEventDeliveryClaim } from "../../../../domain/ports/repositories/users/UserEventStore.js";

@injectable()
export class KnexUserEventStoreDao implements UserEventStoreDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
  }

  async append(event: UserEventDispatchRequest): Promise<UserEvent> {
    const createdAt = event.createdAt ?? new Date();
    const occurredAt = event.occurredAt ?? createdAt;

    return this.knexClient.transaction(async (trx) => {
      // Allocate under the stream row's write lock; the event and sequence commit together.
      const [streamRow] = await trx("user_event_streams")
        .insert({
          userId: event.userId,
          lastSequence: 1,
          createdAt,
          updatedAt: createdAt,
        })
        .onConflict("userId")
        .merge({
          lastSequence: trx.raw('?? + 1', ['user_event_streams.lastSequence']),
          updatedAt: createdAt,
        })
        .returning('lastSequence');

      const sequence = Number(streamRow.lastSequence);

      await trx("user_events").insert({
        id: event.id,
        userId: event.userId,
        sequence,
        family: event.family,
        type: event.type,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        payloadVersion: event.payloadVersion,
        payload: JSON.stringify(this.serializePayload(event.payload)),
        occurredAt,
        createdAt,
        deliveredAt: null,
      });

      return {
        ...event,
        sequence,
        occurredAt,
        createdAt,
      };
    }).catch(async (error: unknown) => {
      // A replay may follow a successful append whose acknowledgement was lost.
      const code = (error as { code?: string } | null)?.code;
      if (event.type !== "notification.created" || event.id !== event.aggregateId
        || !["23505", "SQLITE_CONSTRAINT_PRIMARYKEY", "SQLITE_CONSTRAINT_UNIQUE"].includes(code ?? "")) throw error;
      const stored = await this.knexClient("user_events")
        .where({ id: event.id, userId: event.userId, type: event.type, aggregateType: event.aggregateType, aggregateId: event.aggregateId })
        .first();
      if (!stored) throw error;
      return this.mapRow(stored);
    });
  }

  async getLatestSequence(userId: string, family: UserEventFamily): Promise<number> {
    const row = await this.knexClient("user_events")
      .where({ userId, family })
      .max<{ latestSequence: number | string | null }>("sequence as latestSequence")
      .first();

    return Number(row?.latestSequence ?? 0);
  }

  async listAfter(userId: string, afterSequence: number, limit: number): Promise<UserEvent[]> {
    const rows = await this.knexClient("user_events")
      .where({ userId })
      .andWhere("sequence", ">", afterSequence)
      .orderBy("sequence", "asc")
      .limit(limit);

    return rows.map((row) => this.mapRow(row));
  }

  async listPending(limit: number): Promise<UserEvent[]> {
    const rows = await this.knexClient("user_events")
      .whereNull("deliveredAt")
      .orderBy("createdAt", "asc")
      .orderBy("sequence", "asc")
      .limit(limit);

    return rows.map((row) => this.mapRow(row));
  }

  async markDelivered(eventIds: string[]): Promise<void> {
    if (eventIds.length === 0) {
      return;
    }

    await this.knexClient("user_events")
      .whereIn("id", eventIds)
      .update({ deliveredAt: new Date() });
  }

  async claimPending(options: {
    ownerId: string;
    limit: number;
    now: Date;
    leaseDurationMs: number;
  }): Promise<UserEventDeliveryClaim> {
    return this.knexClient.transaction(async trx => {
      let query = trx("user_events")
        .select("id")
        .whereNull("deliveredAt")
        .whereNotExists(function excludeEventsBehindAnUndeliveredPredecessor() {
          this.select(1)
            .from("user_events as earlier")
            .whereRaw("?? = ??", ["earlier.userId", "user_events.userId"])
            .whereNull("earlier.deliveredAt")
            .whereRaw("?? < ??", ["earlier.sequence", "user_events.sequence"]);
        })
        .andWhere(builder => {
          builder
            .whereNull("nextDeliveryAttemptAt")
            .orWhere("nextDeliveryAttemptAt", "<=", options.now);
        })
        .andWhere(builder => {
          builder
            .whereNull("deliveryLeaseExpiresAt")
            .orWhere("deliveryLeaseExpiresAt", "<=", options.now);
        })
        .orderBy("createdAt", "asc")
        .orderBy("sequence", "asc")
        .limit(Math.max(1, Math.min(options.limit, 1000)));
      if (this.knexClient.client.config.client === "pg") {
        query = query.forUpdate().skipLocked();
      }
      const candidates = await query;
      return this.claimRows(
        trx,
        candidates.map(candidate => candidate.id),
        options,
      );
    });
  }

  async claimById(options: {
    eventId: string;
    ownerId: string;
    now: Date;
    leaseDurationMs: number;
  }): Promise<UserEventDeliveryClaim> {
    return this.knexClient.transaction(trx => this.claimRows(
      trx,
      [options.eventId],
      options,
    ));
  }

  async completeDelivery(
    eventIds: string[],
    leaseToken: string,
    deliveredAt: Date,
  ): Promise<number> {
    if (eventIds.length === 0) return 0;
    return this.knexClient("user_events")
      .whereIn("id", eventIds)
      .where({ deliveryLeaseToken: leaseToken })
      .update({
        deliveredAt,
        deliveryLeaseToken: null,
        deliveryLeaseExpiresAt: null,
        nextDeliveryAttemptAt: null,
        lastDeliveryError: null,
      });
  }

  async renewDeliveryLease(
    eventIds: string[],
    leaseToken: string,
    leaseExpiresAt: Date,
  ): Promise<number> {
    if (eventIds.length === 0) return 0;
    return this.knexClient("user_events")
      .whereIn("id", eventIds)
      .whereNull("deliveredAt")
      .where({ deliveryLeaseToken: leaseToken })
      .update({ deliveryLeaseExpiresAt: leaseExpiresAt });
  }

  async deferDelivery(options: {
    eventIds: string[];
    leaseToken: string;
    nextAttemptAt: Date;
    sanitizedError: string;
  }): Promise<number> {
    if (options.eventIds.length === 0) return 0;
    return this.knexClient("user_events")
      .whereIn("id", options.eventIds)
      .where({ deliveryLeaseToken: options.leaseToken })
      .update({
        deliveryLeaseToken: null,
        deliveryLeaseExpiresAt: null,
        nextDeliveryAttemptAt: options.nextAttemptAt,
        lastDeliveryError: options.sanitizedError.slice(0, 255),
      });
  }

  private async claimRows(
    trx: Knex.Transaction,
    eventIds: string[],
    options: {
      ownerId: string;
      now: Date;
      leaseDurationMs: number;
    },
  ): Promise<UserEventDeliveryClaim> {
    const leaseToken = `${options.ownerId}:${randomUUID()}`;
    if (eventIds.length === 0) {
      return { leaseToken, events: [] };
    }
    const leaseExpiresAt = new Date(
      options.now.getTime() + options.leaseDurationMs,
    );
    await trx("user_events")
      .whereIn("id", eventIds)
      .whereNull("deliveredAt")
      .whereNotExists(function excludeEventsBehindAnUndeliveredPredecessor() {
        this.select(1)
          .from("user_events as earlier")
          .whereRaw("?? = ??", ["earlier.userId", "user_events.userId"])
          .whereNull("earlier.deliveredAt")
          .whereRaw("?? < ??", ["earlier.sequence", "user_events.sequence"]);
      })
      .andWhere(builder => {
        builder
          .whereNull("nextDeliveryAttemptAt")
          .orWhere("nextDeliveryAttemptAt", "<=", options.now);
      })
      .andWhere(builder => {
        builder
          .whereNull("deliveryLeaseExpiresAt")
          .orWhere("deliveryLeaseExpiresAt", "<=", options.now);
      })
      .update({
        deliveryLeaseToken: leaseToken,
        deliveryLeaseExpiresAt: leaseExpiresAt,
        deliveryAttempts: trx.raw("?? + 1", ["deliveryAttempts"]),
      });
    const rows = await trx("user_events")
      .whereIn("id", eventIds)
      .where({ deliveryLeaseToken: leaseToken })
      .orderBy("createdAt", "asc")
      .orderBy("sequence", "asc");
    return { leaseToken, events: rows.map(row => this.mapRow(row)) };
  }

  private serializePayload(payload: UserEventPayload): Record<string, unknown> {
    return JSON.parse(JSON.stringify(payload));
  }

  private mapRow(row: any): UserEvent {
    let parsedPayload: UserEventPayload;

    try {
      const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
      parsedPayload = this.reviveDates(payload) as UserEventPayload;
    } catch (error) {
      this.loggerService.warn("[KnexUserEventStoreDao] Failed to parse user event payload", {
        eventId: row.id,
        reason: error instanceof Error ? error.name : "UnknownError",
      });
      parsedPayload = row.payload as UserEventPayload;
    }

    return {
      id: row.id,
      userId: row.userId,
      sequence: Number(row.sequence),
      family: row.family,
      type: row.type,
      aggregateType: row.aggregateType,
      aggregateId: row.aggregateId,
      payloadVersion: Number(row.payloadVersion),
      payload: parsedPayload,
      occurredAt: new Date(row.occurredAt),
      createdAt: new Date(row.createdAt),
    };
  }

  private reviveDates<T>(value: T): T {
    if (Array.isArray(value)) {
      return value.map((item) => this.reviveDates(item)) as T;
    }

    if (value && typeof value === "object") {
      const clone: Record<string, unknown> = {};
      for (const [key, nestedValue] of Object.entries(value as Record<string, unknown>)) {
        if (typeof nestedValue === "string" && /(At|Date)$/.test(key)) {
          const parsed = new Date(nestedValue);
          clone[key] = Number.isNaN(parsed.getTime()) ? nestedValue : parsed;
          continue;
        }

        clone[key] = this.reviveDates(nestedValue);
      }

      return clone as T;
    }

    return value;
  }
}
