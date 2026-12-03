import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { up } from "./migrations/connected_devices/20260904000300_align_connected_device_event_delivery.js";

describe("connected-device event delivery compatibility migration", () => {
  let database: Knex;

  beforeEach(async () => {
    database = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await database.schema.createTable("connected_device_events", table => {
      table.uuid("id").primary();
      table.string("userId").notNullable();
      table.uuid("deviceId").notNullable();
      table.string("eventType").notNullable();
      table.timestamp("occurredAt").notNullable();
    });
    await database("connected_device_events").insert({
      id: "event-1",
      userId: "user-1",
      deviceId: "device-1",
      eventType: "sensor.motion.detected",
      occurredAt: new Date("2026-09-04T12:00:00.000Z"),
    });
  });

  afterEach(async () => database.destroy());

  it("restores reliable-delivery identity without discarding legacy events", async () => {
    await up(database);
    await up(database);

    expect(await database("connected_device_events").columnInfo()).to.include.keys(
      "sourceEventId",
      "sourceEventHash",
      "streamKey",
      "deliveryMode",
      "expiresAt",
      "ingressTransport",
    );
    expect(await database("connected_device_events").where({ id: "event-1" }).first()).to.include({
      ingressTransport: "local_agent_websocket",
      eventType: "sensor.motion.detected",
    });
  });
});
