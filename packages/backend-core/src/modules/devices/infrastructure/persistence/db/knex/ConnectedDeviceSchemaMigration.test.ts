import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import {
  down as dropConnectedDevices,
  up as createConnectedDevices,
} from "./migrations/connected_devices/20260526000100_create_connected_devices_tables.js";

describe("connected-device fresh schema migration", () => {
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

  it("creates the final transport, command, artifact, and broker identity schema", async () => {
    await createConnectedDevices(database);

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
    expect((await database("connected_device_events").columnInfo()).sourceEventId?.maxLength).to.equal("128");

    const indexNames = (await database.raw(
      "select name from sqlite_master where type = 'index' and tbl_name like 'connected_device_%'",
    ) as Array<{ name: string }>).map(row => row.name);
    expect(indexNames).to.include.members([
      "connected_device_events_source_event_unique",
      "connected_device_commands_dispatch_idx",
      "connected_device_commands_cancel_idx",
      "connected_device_artifact_transfers_active_idx",
    ]);
  });

  it("rolls back and reapplies the consolidated graph", async () => {
    await createConnectedDevices(database);
    await dropConnectedDevices(database);

    expect(await database.schema.hasTable("connected_devices")).to.equal(false);
    expect(await database.schema.hasTable("connected_device_commands")).to.equal(false);
    expect(await database.schema.hasTable("connected_device_artifact_transfers")).to.equal(false);

    await createConnectedDevices(database);
    expect(await database.schema.hasTable("connected_devices")).to.equal(true);
    expect(await database.schema.hasTable("connected_device_commands")).to.equal(true);
    expect(await database.schema.hasTable("connected_device_artifact_chunks")).to.equal(true);
  });
});
