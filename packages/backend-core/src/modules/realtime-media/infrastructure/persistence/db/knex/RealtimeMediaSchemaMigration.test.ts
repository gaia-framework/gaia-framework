import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { up as createConnectedDevices } from "../../../../../devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260526000100_create_connected_devices_tables.js";
import { down as downBase, up as upBase } from "./migrations/realtime_media/20260829000100_create_realtime_media_tables.js";
import { down as downCameraOperations, up as upCameraOperations } from "./migrations/realtime_media/20260903000200_add_conversational_camera_operations.js";
import { KnexRealtimeMediaRepository } from "../../repositories/KnexRealtimeMediaRepository.js";

describe("realtime media schema migration", () => {
  let database: Knex;

  beforeEach(async () => {
    database = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await database.schema.createTable("users", table => table.string("id").primary());
    await database.schema.createTable("media", table => table.uuid("id").primary());
    await database.schema.createTable("runs", table => table.uuid("id").primary());
    await database.schema.createTable("conversations", table => table.string("id").primary());
    await createConnectedDevices(database);
  });

  afterEach(async () => await database.destroy());

  it("creates the additive session, recording, analysis, event, and audit schema", async () => {
    await migrateUp(database);
    expect(await database.schema.hasTable("realtime_media_sessions")).to.equal(true);
    expect(await database.schema.hasTable("realtime_media_recordings")).to.equal(true);
    expect(await database.schema.hasTable("realtime_media_analyses")).to.equal(true);
    expect(await database.schema.hasTable("realtime_media_provider_events")).to.equal(true);
    expect(await database.schema.hasTable("realtime_media_access_audits")).to.equal(true);
    expect(await database.schema.hasTable("realtime_media_snapshot_receipts")).to.equal(true);
    expect(await database("realtime_media_sessions").columnInfo()).to.include.keys("revision", "controlRevision", "activeSourceKey", "leaseExpiresAt");
    expect(await database("realtime_media_recordings").columnInfo()).to.include.keys("providerEgressId", "providerCleanupPending", "stagingObjectKey", "mediaId", "activeSessionKey", "idempotencyKey", "requestedDurationSeconds");
    expect(await database("realtime_media_analyses").columnInfo()).to.include.keys("ephemeralMediaIds", "conversationId", "idempotencyKey");
    expect(await database("connected_devices").columnInfo()).to.include.keys("realtimeMediaSources");
    expect(await database("connected_device_connections").columnInfo()).to.include.keys("realtimeMediaSources");
    const userIdType = (await database("users").columnInfo()).id.type;
    for (const tableName of [
      "realtime_media_sessions",
      "realtime_media_recordings",
      "realtime_media_analyses",
      "realtime_media_access_audits",
      "realtime_media_snapshot_receipts",
    ]) {
      expect((await database(tableName).columnInfo()).userId.type).to.equal(userIdType);
    }
    expect((await database("realtime_media_analyses").columnInfo()).conversationId.type)
      .to.equal((await database("conversations").columnInfo()).id.type);
  });

  it("rolls back and reapplies without changing connected-device tables", async () => {
    await migrateUp(database);
    await migrateDown(database);
    expect(await database.schema.hasTable("realtime_media_sessions")).to.equal(false);
    expect(await database.schema.hasTable("connected_devices")).to.equal(true);
    expect(await database("connected_devices").columnInfo()).not.to.include.keys("realtimeMediaSources");
    await migrateUp(database);
    expect(await database.schema.hasTable("realtime_media_sessions")).to.equal(true);
  });

  it("round-trips SQLite integer timestamps as Date values before optimistic updates", async () => {
    await migrateUp(database);
    const userId = crypto.randomUUID();
    const deviceId = crypto.randomUUID();
    await database("users").insert({ id: userId });
    await database("connected_devices").insert({
      id: deviceId,
      userId,
      deviceName: "test-device",
      label: "Test device",
      deviceKind: "raspberry_pi",
      runtimeKind: "local_agent",
      transport: "local_agent_websocket",
      identityMode: "standalone",
      status: "online",
      firstSeenAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const repository = new KnexRealtimeMediaRepository(database);
    const now = new Date();
    const session = {
      id: crypto.randomUUID(), userId, deviceId, sourceId: "camera", profileId: "720p", transport: "local_agent_websocket" as const,
      state: "starting" as const, revision: 1, controlRevision: 1, provider: "livekit" as const,
      activeSourceKey: `${deviceId}:camera`, idempotencyKey: crypto.randomUUID(),
      leaseExpiresAt: new Date(now.getTime() + 60_000), maximumEndsAt: new Date(now.getTime() + 180_000), createdAt: now, updatedAt: now,
    };
    await repository.createSession(session);
    const loaded = await repository.findSessionForUser(session.id, userId);
    expect(loaded?.leaseExpiresAt).to.be.instanceOf(Date);
    expect(loaded?.maximumEndsAt).to.be.instanceOf(Date);
    expect(Number.isFinite(loaded?.createdAt.getTime())).to.equal(true);
    expect(await repository.updateSession({ ...loaded!, state: "live", revision: 2, updatedAt: new Date() }, 1)).to.equal(true);

    const analysis = {
      id: crypto.randomUUID(), userId, sessionId: session.id, state: "running" as const,
      prompt: "Describe", frameCount: 1, retainEvidence: false, ephemeralMediaIds: [crypto.randomUUID()],
      runId: null, activeSessionKey: session.id, createdAt: now, updatedAt: now,
    };
    await repository.createAnalysis(analysis);
    const loadedAnalysis = await repository.findAnalysisById(analysis.id);
    expect(loadedAnalysis?.ephemeralMediaIds).to.deep.equal(analysis.ephemeralMediaIds);
    expect(await repository.updateAnalysis({ ...loadedAnalysis!, state: "completed", ephemeralMediaIds: [], activeSessionKey: null }, "running")).to.equal(true);
  });
});

async function migrateUp(database: Knex): Promise<void> {
  await upBase(database);
  await upCameraOperations(database);
}

async function migrateDown(database: Knex): Promise<void> {
  await downCameraOperations(database);
  await downBase(database);
}
