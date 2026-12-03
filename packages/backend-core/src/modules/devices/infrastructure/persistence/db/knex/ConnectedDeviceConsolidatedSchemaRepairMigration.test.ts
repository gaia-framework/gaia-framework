import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { up as createConnectedDevices } from "./migrations/connected_devices/20260526000100_create_connected_devices_tables.js";
import {
  down as keepRepairedSchema,
  up as repairConnectedDevices,
} from "./migrations/connected_devices/20260903000100_repair_consolidated_connected_device_schema.js";

describe("connected-device consolidated schema repair migration", () => {
  let database: Knex;

  beforeEach(() => {
    database = createKnex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
  });

  afterEach(async () => {
    await database.destroy();
  });

  it("preserves legacy commands and restores the consolidated schema idempotently", async () => {
    await createLegacySchema(database);
    await seedLegacyRows(database);

    await repairConnectedDevices(database);
    await repairConnectedDevices(database);

    expect(await database.schema.hasTable("connected_device_embedded_commands")).to.equal(false);
    expect(await database.schema.hasTable("connected_device_commands")).to.equal(true);
    expect(await database.schema.hasTable("connected_device_artifact_transfers")).to.equal(true);
    expect(await database.schema.hasTable("connected_device_artifact_chunks")).to.equal(true);

    expect(await database("connected_device_connections").columnInfo()).to.include.keys("transport");
    expect(await database("connected_device_enrollments").columnInfo()).to.include.keys("requestedTransport");
    expect(await database("connected_device_credentials").columnInfo()).to.include.keys(
      "transport",
      "brokerCredentialId",
      "activationStatus",
      "activatedAt",
      "brokerRevokedAt",
      "brokerProvider",
      "brokerAuthenticationMethod",
      "brokerCertificateThumbprint",
      "brokerCertificateExpiresAt",
      "brokerResourceId",
    );
    expect(await database("connected_device_commands").columnInfo()).to.include.keys(
      "transport",
      "commandHash",
      "outcomeCertainty",
      "dispatchedAt",
      "receivedAt",
      "cancellationRequestedAt",
      "cancellationLeaseExpiresAt",
      "cancellationDispatchedAt",
      "cancellationAcknowledgedAt",
      "cancellationAcknowledgmentStatus",
      "cancellationAttemptCount",
    );

    const command = await database("connected_device_commands").where({ id: "command-1" }).first();
    expect(command).to.include({
      action: "lights_turn_on",
      transport: "embedded_http",
      commandHash: "0".repeat(64),
      outcomeCertainty: "known",
      cancellationAttemptCount: 0,
    });
  });

  it("does not disturb a fresh canonical schema and keeps the repair on rollback", async () => {
    await createConnectedDevices(database);
    await repairConnectedDevices(database);
    await keepRepairedSchema(database);

    expect(await database.schema.hasTable("connected_device_commands")).to.equal(true);
    expect(await database.schema.hasTable("connected_device_artifact_transfers")).to.equal(true);
    expect(await database.schema.hasTable("connected_device_artifact_chunks")).to.equal(true);
  });
});

async function createLegacySchema(database: Knex): Promise<void> {
  await database.schema.createTable("connected_devices", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable();
    table.string("runtimeKind").notNullable();
    table.string("transport").notNullable().defaultTo("local_agent_websocket");
    table.string("status").notNullable();
  });
  await database.schema.createTable("connected_device_connections", table => {
    table.uuid("id").primary();
    table.uuid("deviceId").references("id").inTable("connected_devices");
  });
  await database.schema.createTable("connected_device_credentials", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable();
    table.uuid("deviceId").notNullable().references("id").inTable("connected_devices");
    table.string("method").notNullable();
    table.text("keyHash").notNullable();
    table.string("keyPrefix").notNullable();
  });
  await database.schema.createTable("connected_device_enrollments", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable();
    table.string("runtimeKind").notNullable();
  });
  await database.schema.createTable("connected_device_action_audits", table => {
    table.uuid("id").primary();
  });
  await database.schema.createTable("connected_device_events", table => {
    table.uuid("id").primary();
    table.uuid("sourceEventId");
  });
  await database.schema.createTable("connected_device_embedded_commands", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable();
    table.uuid("deviceId").notNullable().references("id").inTable("connected_devices");
    table.uuid("actionAuditId").references("id").inTable("connected_device_action_audits");
    table.string("action").notNullable();
    table.json("payload");
    table.string("requiredPermission").notNullable();
    table.string("status").notNullable();
    table.string("idempotencyKey");
    table.timestamp("leaseExpiresAt");
    table.timestamp("expiresAt").notNullable();
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.timestamp("deliveredAt");
    table.timestamp("completedAt");
    table.json("resultPayload");
    table.text("lastError");
    table.timestamp("createdAt").notNullable().defaultTo(database.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(database.fn.now());
  });
}

async function seedLegacyRows(database: Knex): Promise<void> {
  await database("connected_devices").insert({
    id: "device-1",
    userId: "user-1",
    runtimeKind: "embedded_http",
    transport: "embedded_http",
    status: "offline",
  });
  await database("connected_device_embedded_commands").insert({
    id: "command-1",
    userId: "user-1",
    deviceId: "device-1",
    action: "lights_turn_on",
    requiredPermission: "write",
    status: "completed",
    expiresAt: new Date("2026-09-03T12:00:00.000Z"),
  });
}
