import { expect } from "chai";
import knex, { type Knex } from "knex";
import { KnexWebhookDeliveryDao } from "./KnexWebhookDeliveryDao.js";

describe("KnexWebhookDeliveryDao processing authority", () => {
  let database: Knex;
  let dao: KnexWebhookDeliveryDao;

  beforeEach(async () => {
    database = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await database.schema.createTable("execution_runs", table => {
      table.string("id").primary();
      table.string("triggerKind");
      table.string("triggerId");
      table.string("status");
      table.integer("attempts");
      table.string("queueJobId");
      table.timestamp("startedAt");
      table.timestamp("finishedAt");
      table.timestamp("updatedAt");
      table.string("lastError");
      table.string("processingToken");
      table.string("processingOwnerId");
      table.timestamp("processingLeaseExpiresAt");
    });
    await database.schema.createTable("webhook_deliveries", table => {
      table.string("id").primary();
      table.string("provider");
      table.string("externalId");
      table.string("event");
      table.string("status");
      table.timestamp("receivedAt");
      table.timestamp("processedAt");
      table.integer("attempts");
      table.string("lastError");
      table.string("processingToken");
      table.string("processingOwnerId");
      table.timestamp("processingLeaseExpiresAt");
    });
    const now = new Date("2026-08-02T12:00:00.000Z");
    await database("execution_runs").insert({
      id: "run-1", triggerKind: "webhook_delivery", triggerId: "delivery-1", status: "queued", attempts: 0, updatedAt: now,
    });
    await database("webhook_deliveries").insert({
      id: "delivery-1", provider: "github", externalId: "external-1", event: "push", status: "queued", receivedAt: now, attempts: 0,
    });
    dao = new KnexWebhookDeliveryDao(database);
  });

  afterEach(async () => database.destroy());

  it("rejects terminal writes from a reclaimed stale attempt", async () => {
    const firstNow = new Date("2026-08-02T12:00:00.000Z");
    expect(await dao.claimProcessing({
      runId: "run-1", deliveryId: "delivery-1", attempts: 1, token: "token-1", ownerId: "worker-1",
      now: firstNow, leaseExpiresAt: new Date(firstNow.getTime() + 1_000),
    })).to.equal(true);
    const secondNow = new Date(firstNow.getTime() + 2_000);
    expect(await dao.claimProcessing({
      runId: "run-1", deliveryId: "delivery-1", attempts: 2, token: "token-2", ownerId: "worker-2",
      now: secondNow, leaseExpiresAt: new Date(secondNow.getTime() + 60_000),
    })).to.equal(true);

    expect(await dao.completeProcessing({
      runId: "run-1", deliveryId: "delivery-1", token: "token-1", now: new Date(secondNow.getTime() + 1),
      runStatus: "failed", deliveryStatus: "failed", sanitizedError: "stale", attempts: 1,
    })).to.equal(false);
    expect(await dao.completeProcessing({
      runId: "run-1", deliveryId: "delivery-1", token: "token-2", now: new Date(secondNow.getTime() + 2),
      runStatus: "succeeded", deliveryStatus: "processed", attempts: 2,
    })).to.equal(true);

    expect((await database("execution_runs").where({ id: "run-1" }).first()).status).to.equal("succeeded");
    expect((await database("webhook_deliveries").where({ id: "delivery-1" }).first()).status).to.equal("processed");
  });

  it("does not let duplicate intake overwrite an active processing claim", async () => {
    const now = new Date("2026-08-02T12:00:00.000Z");
    expect(await dao.claimProcessing({
      runId: "run-1",
      deliveryId: "delivery-1",
      attempts: 1,
      token: "token-1",
      ownerId: "worker-1",
      now,
      leaseExpiresAt: new Date(now.getTime() + 60_000),
    })).to.equal(true);

    expect(await dao.markQueued({
      runId: "run-1",
      deliveryId: "delivery-1",
      jobId: "run-1",
      now: new Date(now.getTime() + 1),
    })).to.equal(false);

    expect(await database("execution_runs").where({ id: "run-1" }).first())
      .to.deep.include({ status: "running", processingToken: "token-1" });
    expect(await database("webhook_deliveries").where({ id: "delivery-1" }).first())
      .to.deep.include({ status: "processing", processingToken: "token-1" });
  });
});
