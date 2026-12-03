import { randomUUID } from "node:crypto";
import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { up as createConnectedDevices } from "../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260526000100_create_connected_devices_tables.js";
import { up as repairConnectedDevices } from "../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260903000100_repair_consolidated_connected_device_schema.js";
import { KnexConnectedDeviceArtifactRepository } from "../../../src/modules/devices/infrastructure/persistence/repositories/KnexConnectedDeviceArtifactRepository.js";

const describePostgres = process.env.GAIA_RUN_POSTGRES_MQTT_TESTS === "true"
  ? describe
  : describe.skip;

describePostgres("MQTT connected-device PostgreSQL schema", function () {
  this.timeout(30_000);
  let admin: Knex;
  let database: Knex;
  let secondDatabase: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `mqtt_device_test_${randomUUID().replaceAll("-", "")}`;
    admin = createPostgresClient();
    await admin.raw("CREATE SCHEMA ??", [schemaName]);
    database = createPostgresClient(schemaName);
    secondDatabase = createPostgresClient(schemaName);
    await createConnectedDevices(database);
  });

  afterEach(async () => {
    await Promise.allSettled([database?.destroy(), secondDatabase?.destroy()]);
    if (admin && schemaName) await admin.raw("DROP SCHEMA IF EXISTS ?? CASCADE", [schemaName]);
    await admin?.destroy();
  });

  it("enforces MQTT credential, event, command, and artifact identities", async () => {
    const deviceId = randomUUID();
    const now = new Date();
    await database("connected_devices").insert({
      id: deviceId,
      userId: "mqtt-user",
      runtimeKind: "pi",
      transport: "mqtt",
      identityMode: "standalone",
      status: "online",
      firstSeenAt: now,
    });

    await database("connected_device_credentials").insert({
      id: randomUUID(),
      userId: "mqtt-user",
      deviceId,
      method: "device_key",
      transport: "mqtt",
      brokerCredentialId: "broker-client-1",
      brokerProvider: "azure_event_grid",
      brokerAuthenticationMethod: "x509_thumbprint",
      brokerCertificateThumbprint: "a".repeat(64),
      brokerCertificateExpiresAt: new Date(now.getTime() + 86_400_000),
      brokerResourceId: "/subscriptions/test/resourceGroups/test/providers/Microsoft.EventGrid/namespaces/test/clients/device",
      activationStatus: "active",
      keyHash: "hash-1",
      keyPrefix: "mqtt-prefix-1",
    });
    await expectRejected(database("connected_device_credentials").insert({
      id: randomUUID(),
      userId: "mqtt-user",
      deviceId,
      method: "device_key",
      transport: "mqtt",
      brokerCredentialId: "broker-client-1",
      activationStatus: "active",
      keyHash: "hash-2",
      keyPrefix: "mqtt-prefix-2",
    }), "connected_device_credentials_brokercredentialid_unique");
    const storedCredential = await database("connected_device_credentials")
      .where({ brokerCredentialId: "broker-client-1" })
      .first();
    expect(storedCredential).to.include({
      brokerProvider: "azure_event_grid",
      brokerAuthenticationMethod: "x509_thumbprint",
      brokerCertificateThumbprint: "a".repeat(64),
    });

    const sourceEventId = "event-1";
    const event = {
      userId: "mqtt-user",
      deviceId,
      sessionId: randomUUID(),
      eventType: "motion_detected",
      sourceEventId,
      sourceEventHash: "a".repeat(64),
      deliveryMode: "durable_event",
      ingressTransport: "mqtt",
      severity: "info",
      occurredAt: now,
      receivedAt: now,
    };
    await database("connected_device_events").insert({ id: randomUUID(), ...event });
    await expectRejected(database("connected_device_events").insert({ id: randomUUID(), ...event }), "connected_device_events_source_event_unique");

    const commandId = randomUUID();
    const command = {
      id: commandId,
      userId: "mqtt-user",
      deviceId,
      action: "lights_turn_on",
      requiredPermission: "write",
      transport: "mqtt",
      commandHash: "b".repeat(64),
      status: "pending",
      outcomeCertainty: "known",
      expiresAt: new Date(now.getTime() + 60_000),
    };
    const competingClaims = await Promise.allSettled([
      database("connected_device_commands").insert(command),
      secondDatabase("connected_device_commands").insert(command),
    ]);
    expect(competingClaims.filter(result => result.status === "fulfilled")).to.have.length(1);
    expect(competingClaims.filter(result => result.status === "rejected")).to.have.length(1);

    const transferId = "transfer-1";
    await database("connected_device_artifact_transfers").insert({
      id: transferId,
      userId: "mqtt-user",
      deviceId,
      transport: "mqtt",
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: 4,
      sha256: "c".repeat(64),
      status: "receiving",
      parentType: "command",
      parentId: commandId,
      stagingPrefix: `devices/${deviceId}/artifacts/${transferId}`,
      expiresAt: new Date(now.getTime() + 60_000),
    });
    const chunk = {
      transferId,
      sequence: 0,
      offset: 0,
      byteCount: 4,
      sha256: "d".repeat(64),
      storageBucket: "private",
      storageKey: `staging/${transferId}/0`,
    };
    await database("connected_device_artifact_chunks").insert(chunk);
    await expectRejected(database("connected_device_artifact_chunks").insert(chunk), "connected_device_artifact_chunks_pkey");
  });

  it("repairs an existing schema repeatedly inside one migration transaction", async () => {
    await database.transaction(async transaction => {
      await repairConnectedDevices(transaction);
      await repairConnectedDevices(transaction);
      expect(await transaction.schema.hasTable("connected_device_artifact_transfers")).to.equal(true);
      expect(await transaction.schema.hasTable("connected_device_artifact_chunks")).to.equal(true);
    });
  });

  it("fences artifact commit against cancellation and records one cancellation acknowledgment", async () => {
    const deviceId = randomUUID();
    const commandId = randomUUID();
    const transferId = "transfer-1";
    const now = new Date("2026-08-27T12:00:00.000Z");
    await database("connected_devices").insert({
      id: deviceId,
      userId: "mqtt-user",
      runtimeKind: "pi",
      transport: "mqtt",
      identityMode: "standalone",
      status: "online",
      firstSeenAt: now,
    });
    await database("connected_device_commands").insert({
      id: commandId,
      userId: "mqtt-user",
      deviceId,
      action: "camera_capture",
      requiredPermission: "write",
      transport: "mqtt",
      commandHash: "e".repeat(64),
      status: "received",
      outcomeCertainty: "known",
      expiresAt: new Date(now.getTime() + 60_000),
    });
    await database("connected_device_artifact_transfers").insert({
      id: transferId,
      userId: "mqtt-user",
      deviceId,
      transport: "mqtt",
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: 4,
      sha256: "f".repeat(64),
      status: "committing",
      parentType: "command",
      parentId: commandId,
      stagingPrefix: `devices/${deviceId}/artifacts/${transferId}`,
      stagedMediaId: "media-staged",
      expiresAt: new Date(now.getTime() + 60_000),
    });

    const cancellationHasLock = deferred<void>();
    const releaseCancellation = deferred<void>();
    const cancellation = secondDatabase.transaction(async trx => {
      await trx("connected_device_commands").where({ id: commandId }).forUpdate().first();
      await trx("connected_device_commands").where({ id: commandId }).update({
        status: "canceled",
        cancellationRequestedAt: new Date(now.getTime() + 1_000),
        completedAt: new Date(now.getTime() + 1_000),
      });
      cancellationHasLock.resolve();
      await releaseCancellation.promise;
    });
    await cancellationHasLock.promise;

    const repository = new KnexConnectedDeviceArtifactRepository(database);
    const commit = repository.markCommitted(transferId, "media-staged", new Date(now.getTime() + 2_000));
    releaseCancellation.resolve();
    await cancellation;
    expect(await commit).to.be.null;

    const acknowledgedAt = new Date(now.getTime() + 3_000);
    const firstAcknowledgment = await database("connected_device_commands")
      .where({ id: commandId, commandHash: "e".repeat(64), status: "canceled" })
      .whereNull("cancellationAcknowledgedAt")
      .update({ cancellationAcknowledgedAt: acknowledgedAt, cancellationAcknowledgmentStatus: "applied" });
    const duplicateAcknowledgment = await secondDatabase("connected_device_commands")
      .where({ id: commandId, commandHash: "e".repeat(64), status: "canceled" })
      .whereNull("cancellationAcknowledgedAt")
      .update({ cancellationAcknowledgedAt: new Date(now.getTime() + 4_000), cancellationAcknowledgmentStatus: "applied" });
    expect(firstAcknowledgment).to.equal(1);
    expect(duplicateAcknowledgment).to.equal(0);

    const persistedCommand = await database("connected_device_commands").where({ id: commandId }).first();
    expect(new Date(persistedCommand.cancellationAcknowledgedAt).toISOString()).to.equal(acknowledgedAt.toISOString());
    const persistedTransfer = await database("connected_device_artifact_transfers").where({ id: transferId }).first();
    expect(persistedTransfer.status).to.equal("committing");
    expect(persistedTransfer.mediaId).to.be.null;
  });
});

async function expectRejected(query: PromiseLike<unknown>, expectedConstraint: string): Promise<void> {
  let failure: unknown;
  try {
    await query;
  } catch (error) {
    failure = error;
  }
  expect(failure).to.be.instanceOf(Error);
  expect((failure as Error).message).to.include(expectedConstraint);
}

function createPostgresClient(searchPath?: string): Knex {
  const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
  if (!connectionString) throw new Error("POSTGRES_INTEGRATION_DATABASE_URL is required.");
  const ssl = process.env.POSTGRES_DATABASE_SSL_ENABLED === "true"
    ? { rejectUnauthorized: process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" }
    : false;
  return createKnex({
    client: "pg",
    connection: { connectionString, ssl },
    ...(searchPath ? { searchPath: [searchPath] } : {}),
    pool: { min: 0, max: 2 },
  });
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}
