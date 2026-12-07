import { expect } from "chai";
import knex, { type Knex } from "knex";
import type { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import {
  down as downUserEvents,
  up as upUserEvents,
} from "../../db/knex/migrations/user_events/20260417000100_create_user_events_tables.js";
import {
  down as downDeliveryLeases,
  up as upDeliveryLeases,
} from "../../db/knex/migrations/user_events/20260728000200_add_user_event_delivery_leases.js";
import { KnexUserEventStoreDao } from "./KnexUserEventStoreDao.js";

describe("KnexUserEventStoreDao", () => {
  let knexClient: Knex;
  let dao: KnexUserEventStoreDao;
  const logger: LoggerService = {
    debug() {},
    error() {},
    info() {},
    warn() {},
  };

  beforeEach(async () => {
    knexClient = knex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
    await knexClient.schema.createTable("users", table => {
      table.string("id").primary();
    });
    await upUserEvents(knexClient);
    await upDeliveryLeases(knexClient);
    await knexClient("users").insert({ id: "user-1" });
    dao = new KnexUserEventStoreDao(logger, knexClient);
  });

  afterEach(async () => {
    await downDeliveryLeases(knexClient);
    await downUserEvents(knexClient);
    await knexClient.schema.dropTableIfExists("users");
    await knexClient.destroy();
  });

  it("recovers the original sequence on replay of a watcher notification", async () => {
    const event = {
      id: "receipt-1", userId: "user-1", type: "notification.created" as const, family: "notification" as const,
      aggregateType: "notification" as const, aggregateId: "receipt-1", payloadVersion: 1,
      payload: { notification: {
        id: "receipt-1", userId: "user-1", type: "watcher.match", title: "Weather", preview: "49°F",
        read: false, archived: false, priority: "normal" as const, createdAt: new Date(), updatedAt: new Date(),
      } },
      occurredAt: new Date(), createdAt: new Date(),
    };
    const first = await dao.append(event);
    const replay = await dao.append(event);
    expect(replay.sequence).to.equal(first.sequence);
    expect(await dao.listAfter("user-1", 0, 10)).to.have.length(1);
  });

  it("leases one pending event to only one concurrent claimant", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await dao.append({
      id: "event-1",
      userId: "user-1",
      family: "conversation",
      type: "conversation.deleted",
      aggregateType: "conversation",
      aggregateId: "conversation-1",
      payloadVersion: 1,
      payload: {
        conversationId: "conversation-1",
        reason: "deleted",
      },
      occurredAt: now,
      createdAt: now,
    });

    const [first, second] = await Promise.all([
      dao.claimPending({
        ownerId: "worker-a",
        limit: 10,
        now,
        leaseDurationMs: 30_000,
      }),
      dao.claimPending({
        ownerId: "worker-b",
        limit: 10,
        now,
        leaseDurationMs: 30_000,
      }),
    ]);

    expect(first.events.length + second.events.length).to.equal(1);
    const winner = first.events.length === 1 ? first : second;
    await dao.completeDelivery(["event-1"], winner.leaseToken, now);
    expect((await dao.claimPending({
      ownerId: "worker-c",
      limit: 10,
      now: new Date(now.getTime() + 31_000),
      leaseDurationMs: 30_000,
    })).events).to.deep.equal([]);
  });

  it("reclaims an expired lease and increments the durable attempt count", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await knexClient("user_events").insert({
      id: "event-1",
      userId: "user-1",
      sequence: 1,
      family: "conversation",
      type: "conversation.deleted",
      aggregateType: "conversation",
      aggregateId: "conversation-1",
      payloadVersion: 1,
      payload: JSON.stringify({
        conversationId: "conversation-1",
        reason: "deleted",
      }),
      occurredAt: now,
      createdAt: now,
      deliveredAt: null,
      deliveryLeaseToken: "worker-old:lease",
      deliveryLeaseExpiresAt: new Date(now.getTime() - 1),
      deliveryAttempts: 1,
    });

    const claim = await dao.claimPending({
      ownerId: "worker-new",
      limit: 10,
      now,
      leaseDurationMs: 30_000,
    });
    const row = await knexClient("user_events").where({ id: "event-1" }).first();

    expect(claim.events.map(event => event.id)).to.deep.equal(["event-1"]);
    expect(row.deliveryAttempts).to.equal(2);
  });

  it("renews only rows still owned by the delivery lease", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await knexClient("user_events").insert([
      {
        id: "event-1",
        userId: "user-1",
        sequence: 1,
        family: "conversation",
        type: "conversation.deleted",
        aggregateType: "conversation",
        aggregateId: "conversation-1",
        payloadVersion: 1,
        payload: JSON.stringify({
          conversationId: "conversation-1",
          reason: "deleted",
        }),
        occurredAt: now,
        createdAt: now,
        deliveredAt: null,
        deliveryLeaseToken: "worker-a:lease",
        deliveryLeaseExpiresAt: new Date(now.getTime() + 1_000),
        deliveryAttempts: 1,
      },
      {
        id: "event-2",
        userId: "user-1",
        sequence: 2,
        family: "conversation",
        type: "conversation.deleted",
        aggregateType: "conversation",
        aggregateId: "conversation-2",
        payloadVersion: 1,
        payload: JSON.stringify({
          conversationId: "conversation-2",
          reason: "deleted",
        }),
        occurredAt: now,
        createdAt: now,
        deliveredAt: null,
        deliveryLeaseToken: "worker-b:lease",
        deliveryLeaseExpiresAt: new Date(now.getTime() + 1_000),
        deliveryAttempts: 1,
      },
    ]);
    const renewedUntil = new Date(now.getTime() + 30_000);

    expect(await dao.renewDeliveryLease(
      ["event-1", "event-2"],
      "worker-a:lease",
      renewedUntil,
    )).to.equal(1);
    const rows = await knexClient("user_events").orderBy("id");
    expect(new Date(rows[0].deliveryLeaseExpiresAt).getTime()).to.equal(
      renewedUntil.getTime(),
    );
    expect(new Date(rows[1].deliveryLeaseExpiresAt).getTime()).to.equal(
      now.getTime() + 1_000,
    );
  });

  it("does not let a direct claim bypass a deferred retry time", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await knexClient("user_events").insert({
      id: "event-1",
      userId: "user-1",
      sequence: 1,
      family: "conversation",
      type: "conversation.deleted",
      aggregateType: "conversation",
      aggregateId: "conversation-1",
      payloadVersion: 1,
      payload: JSON.stringify({
        conversationId: "conversation-1",
        reason: "deleted",
      }),
      occurredAt: now,
      createdAt: now,
      deliveredAt: null,
      deliveryAttempts: 1,
      nextDeliveryAttemptAt: new Date(now.getTime() + 10_000),
    });

    expect((await dao.claimById({
      eventId: "event-1",
      ownerId: "dispatcher",
      now,
      leaseDurationMs: 30_000,
    })).events).to.deep.equal([]);

    expect((await dao.claimById({
      eventId: "event-1",
      ownerId: "dispatcher",
      now: new Date(now.getTime() + 10_000),
      leaseDurationMs: 30_000,
    })).events.map(event => event.id)).to.deep.equal(["event-1"]);
  });

  it("preserves per-user order while claiming different users in parallel", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await knexClient("users").insert({ id: "user-2" });
    await appendConversationEvent("event-1", "user-1", "conversation-1", now);
    await appendConversationEvent("event-2", "user-1", "conversation-2", now);
    await appendConversationEvent("event-3", "user-2", "conversation-3", now);

    const claim = await dao.claimPending({
      ownerId: "worker-a",
      limit: 10,
      now,
      leaseDurationMs: 30_000,
    });

    expect(claim.events.map(event => event.id)).to.deep.equal([
      "event-1",
      "event-3",
    ]);
  });

  it("does not let direct dispatch overtake an older undelivered event", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await appendConversationEvent("event-1", "user-1", "conversation-1", now);
    await appendConversationEvent("event-2", "user-1", "conversation-2", now);

    expect((await dao.claimById({
      eventId: "event-2",
      ownerId: "dispatcher",
      now,
      leaseDurationMs: 30_000,
    })).events).to.deep.equal([]);

    const first = await dao.claimById({
      eventId: "event-1",
      ownerId: "dispatcher",
      now,
      leaseDurationMs: 30_000,
    });
    await dao.completeDelivery(["event-1"], first.leaseToken, now);

    expect((await dao.claimById({
      eventId: "event-2",
      ownerId: "dispatcher",
      now,
      leaseDurationMs: 30_000,
    })).events.map(event => event.id)).to.deep.equal(["event-2"]);
  });

  it("allocates unique consecutive sequences for concurrent appends", async () => {
    const now = new Date();
    await Promise.all(Array.from({ length: 12 }, (_, index) =>
      appendConversationEvent('concurrent-' + index, 'user-1', 'conversation-1', now)));

    const events = await dao.listAfter('user-1', 0, 20);
    expect(events.map(event => event.sequence)).to.deep.equal(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
    expect(new Set(events.map(event => event.id)).size).to.equal(12);
  });

  it("rolls back sequence allocation when event insertion fails", async () => {
    const now = new Date();
    await appendConversationEvent('event-1', 'user-1', 'conversation-1', now);
    let failure: unknown;
    try {
      await appendConversationEvent('event-1', 'user-1', 'conversation-1', now);
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    await appendConversationEvent('event-2', 'user-1', 'conversation-1', now);
    expect((await dao.listAfter('user-1', 0, 10)).map(event => event.sequence)).to.deep.equal([1, 2]);
  });

  async function appendConversationEvent(
    id: string,
    userId: string,
    conversationId: string,
    createdAt: Date,
  ): Promise<void> {
    await dao.append({
      id,
      userId,
      family: "conversation",
      type: "conversation.deleted",
      aggregateType: "conversation",
      aggregateId: conversationId,
      payloadVersion: 1,
      payload: {
        conversationId,
        reason: "deleted",
      },
      occurredAt: createdAt,
      createdAt,
    });
  }
});
