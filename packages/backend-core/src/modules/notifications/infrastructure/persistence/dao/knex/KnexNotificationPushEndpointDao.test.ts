import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { KnexNotificationPushEndpointDao } from "./KnexNotificationPushEndpointDao.js";

describe("KnexNotificationPushEndpointDao", () => {
  let knex: Knex;
  let dao: KnexNotificationPushEndpointDao;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await knex.schema.createTable("notification_push_endpoints", table => {
      table.string("id").primary();
      table.string("userId").notNullable();
      table.string("provider").notNullable();
      table.string("deviceType").notNullable();
      table.string("deviceId").notNullable();
      table.text("address").notNullable();
      table.text("subscription").notNullable();
      table.text("userAgent").nullable();
      table.text("metadata").nullable();
      table.string("status").notNullable();
      table.integer("failureCount").notNullable().defaultTo(0);
      table.timestamp("createdAt").notNullable();
      table.timestamp("updatedAt").notNullable();
      table.timestamp("lastSeenAt").notNullable();
      table.timestamp("lastDeliveredAt").nullable();
      table.timestamp("lastFailureAt").nullable();
      table.text("lastFailureReason").nullable();
      table.unique(["userId", "provider", "deviceId"]);
    });
    dao = new KnexNotificationPushEndpointDao(knex);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("upserts one endpoint under concurrent registration", async () => {
    const base = {
      userId: "user-1",
      provider: "web_push" as const,
      deviceType: "browser" as const,
      deviceId: "device-1",
      subscription: { keys: {} },
    };
    const results = await Promise.all([
      dao.upsert({ ...base, address: "https://push.example/one" }),
      dao.upsert({ ...base, address: "https://push.example/two" }),
    ]);

    expect(results[0].id).to.equal(results[1].id);
    expect(await knex("notification_push_endpoints")).to.have.length(1);
  });

  it("increments failures atomically and ignores an older success", async () => {
    const endpoint = await dao.upsert({
      userId: "user-1",
      provider: "web_push",
      deviceType: "browser",
      deviceId: "device-1",
      address: "https://push.example/one",
      subscription: { keys: {} },
    });
    const failedAt = new Date("2026-08-01T12:01:00.000Z");
    await Promise.all([
      dao.markDeliveryFailure(endpoint.id, failedAt, "temporary", 3),
      dao.markDeliveryFailure(endpoint.id, failedAt, "temporary", 3),
    ]);
    await dao.markSuccessfulDelivery(endpoint.id, new Date("2026-08-01T12:00:00.000Z"));

    const persisted = (await dao.listForUser("user-1"))[0];
    expect(persisted.failureCount).to.equal(2);
    expect(persisted.status).to.equal("active");
    expect(persisted.lastFailureAt?.getTime()).to.equal(failedAt.getTime());
  });
});
