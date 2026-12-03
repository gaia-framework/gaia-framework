import { randomUUID } from "node:crypto";
import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { KnexRealtimeMediaRepository } from "../../../src/modules/realtime-media/infrastructure/persistence/repositories/KnexRealtimeMediaRepository.js";
import {
  down as dropConnectedDevices,
  up as createConnectedDevices,
} from "../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260526000100_create_connected_devices_tables.js";
import {
  down as dropRealtimeMedia,
  up as createRealtimeMedia,
} from "../../../src/modules/realtime-media/infrastructure/persistence/db/knex/migrations/realtime_media/20260829000100_create_realtime_media_tables.js";
import {
  down as dropConversationalCameraOperations,
  up as createConversationalCameraOperations,
} from "../../../src/modules/realtime-media/infrastructure/persistence/db/knex/migrations/realtime_media/20260903000200_add_conversational_camera_operations.js";

const describePostgres = process.env.GAIA_RUN_POSTGRES_REALTIME_MEDIA_TESTS === "true"
  ? describe
  : describe.skip;

describePostgres("realtime media PostgreSQL schema", () => {
  let database: Knex;

  beforeEach(async () => {
    const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
    if (!connectionString) throw new Error("POSTGRES_INTEGRATION_DATABASE_URL is required.");
    database = createKnex({ client: "pg", connection: connectionString });
    await dropSchema(database);
    await database.schema.createTable("users", table => table.string("id").primary());
    await database.schema.createTable("media", table => table.uuid("id").primary());
    await database.schema.createTable("runs", table => table.uuid("id").primary());
    await database.schema.createTable("conversations", table => table.string("id").primary());
    await createConnectedDevices(database);
    await migrateRealtimeMediaUp(database);
  });

  afterEach(async () => {
    if (!database) return;
    await migrateRealtimeMediaDown(database);
    await dropConnectedDeviceTables(database);
    await database.schema.dropTableIfExists("runs");
    await database.schema.dropTableIfExists("media");
    await database.schema.dropTableIfExists("conversations");
    await database.schema.dropTableIfExists("users");
    await database.destroy();
  });

  it("enforces session, recording, provider-event, and idempotency fences", async () => {
    const userId = "auth-provider-user-1";
    const deviceId = randomUUID();
    const now = new Date();
    await database("users").insert({ id: userId });
    await database("connected_devices").insert({
      id: deviceId,
      userId,
      deviceName: "postgres-camera",
      label: "PostgreSQL camera",
      deviceKind: "raspberry_pi",
      runtimeKind: "local_agent",
      transport: "mqtt",
      identityMode: "standalone",
      status: "online",
      firstSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const session = sessionRow(userId, deviceId, "source-a", "request-a");
    await database("realtime_media_sessions").insert(session);
    await expectRejected(database("realtime_media_sessions").insert({
      ...sessionRow(userId, deviceId, "source-a", "request-b"),
      activeSourceKey: session.activeSourceKey,
    }));
    await expectRejected(database("realtime_media_sessions").insert({
      ...sessionRow(userId, deviceId, "source-b", "request-a"),
      activeSourceKey: null,
    }));

    const recordingId = randomUUID();
    await database("realtime_media_recordings").insert({
      id: recordingId,
      userId,
      sessionId: session.id,
      state: "recording",
      revision: 1,
      providerEgressId: "egress-a",
      stagingObjectKey: "realtime/recordings/a.mp4",
      activeSessionKey: session.id,
      interrupted: false,
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: now,
      updatedAt: now,
    });
    await expectRejected(database("realtime_media_recordings").insert({
      id: randomUUID(),
      userId,
      sessionId: session.id,
      state: "recording",
      revision: 1,
      providerEgressId: "egress-b",
      stagingObjectKey: "realtime/recordings/b.mp4",
      activeSessionKey: session.id,
      interrupted: false,
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: now,
      updatedAt: now,
    }));

    const providerEvent = {
      id: randomUUID(),
      provider: "livekit",
      providerEventId: "event-a",
      eventType: "egress_ended",
      occurredAt: now,
      createdAt: now,
    };
    await database("realtime_media_provider_events").insert(providerEvent);
    await expectRejected(database("realtime_media_provider_events").insert({
      ...providerEvent,
      id: randomUUID(),
    }));

    const repository = new KnexRealtimeMediaRepository(database);
    const conversationId = randomUUID();
    await database("conversations").insert({ id: conversationId });
    const analysis = {
      id: randomUUID(), userId, sessionId: session.id, state: "running" as const,
      prompt: "Describe", frameCount: 1, retainEvidence: false, ephemeralMediaIds: [randomUUID()],
      conversationId, idempotencyKey: "analysis-request-a", runId: null,
      activeSessionKey: session.id, createdAt: now, updatedAt: now,
    };
    await repository.createAnalysis(analysis);
    expect((await repository.findAnalysisById(analysis.id))?.ephemeralMediaIds).to.deep.equal(analysis.ephemeralMediaIds);

    await expectRejected(repository.createAnalysis({
      ...analysis,
      id: randomUUID(),
      activeSessionKey: null,
    }));

    await repository.createSnapshotReceipt({
      id: randomUUID(), userId, sessionId: session.id, idempotencyKey: "snapshot-request-a",
      state: "capturing", createdAt: now, updatedAt: now,
    });
    await expectRejected(repository.createSnapshotReceipt({
      id: randomUUID(), userId, sessionId: session.id, idempotencyKey: "snapshot-request-a",
      state: "capturing", createdAt: now, updatedAt: now,
    }));

    const userIdColumn = await database("information_schema.columns")
      .select("data_type")
      .where({ table_name: "realtime_media_snapshot_receipts", column_name: "userId" })
      .first();
    expect(userIdColumn?.data_type).to.equal("character varying");
  });

  it("rolls back only realtime-media tables and connected-device source columns", async () => {
    await migrateRealtimeMediaDown(database);
    expect(await database.schema.hasTable("realtime_media_sessions")).to.equal(false);
    expect(await database.schema.hasTable("connected_devices")).to.equal(true);
    expect(await database("connected_devices").columnInfo()).not.to.include.keys("realtimeMediaSources");
    await migrateRealtimeMediaUp(database);
    expect(await database.schema.hasTable("realtime_media_sessions")).to.equal(true);
  });
});

function sessionRow(userId: string, deviceId: string, sourceId: string, idempotencyKey: string) {
  const now = new Date();
  return {
    id: randomUUID(),
    userId,
    deviceId,
    sourceId,
    profileId: "720p15",
    transport: "mqtt",
    state: "starting",
    revision: 1,
    controlRevision: 1,
    provider: "livekit",
    activeSourceKey: `${deviceId}:${sourceId}`,
    idempotencyKey,
    leaseExpiresAt: new Date(now.getTime() + 60_000),
    maximumEndsAt: new Date(now.getTime() + 300_000),
    createdAt: now,
    updatedAt: now,
  };
}

async function expectRejected(query: PromiseLike<unknown>): Promise<void> {
  let rejected = false;
  try {
    await query;
  } catch {
    rejected = true;
  }
  expect(rejected).to.equal(true);
}

async function dropSchema(database: Knex): Promise<void> {
  await migrateRealtimeMediaDown(database).catch(() => undefined);
  await dropConnectedDeviceTables(database);
  await database.schema.dropTableIfExists("runs");
  await database.schema.dropTableIfExists("media");
  await database.schema.dropTableIfExists("conversations");
  await database.schema.dropTableIfExists("users");
}

async function migrateRealtimeMediaUp(database: Knex): Promise<void> {
  await createRealtimeMedia(database);
  await createConversationalCameraOperations(database);
}

async function migrateRealtimeMediaDown(database: Knex): Promise<void> {
  await dropConversationalCameraOperations(database).catch(() => undefined);
  await dropRealtimeMedia(database);
}

async function dropConnectedDeviceTables(database: Knex): Promise<void> {
  await dropConnectedDevices(database);
}
