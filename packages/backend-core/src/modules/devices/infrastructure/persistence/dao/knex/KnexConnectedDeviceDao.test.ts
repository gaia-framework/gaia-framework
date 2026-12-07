import { expect } from "chai";
import knex, { Knex } from "knex";
import { KnexConnectedDeviceDao } from "./KnexConnectedDeviceDao.js";
import { down, up } from "../../db/knex/migrations/connected_devices/20260526000100_create_connected_devices_tables.js";
import {
  down as downLivenessLease,
  up as upLivenessLease,
} from "../../db/knex/migrations/connected_devices/20260726000100_add_connected_device_liveness_lease.js";
import {
  down as downEventEvaluations,
  up as upEventEvaluations,
} from "../../db/knex/migrations/connected_devices/20260728000300_add_device_event_evaluation_queue.js";
import {
  down as downConnectionAuthority,
  up as upConnectionAuthority,
} from "../../db/knex/migrations/connected_devices/20260802000100_add_connection_and_watcher_authority.js";
import { up as addManagementScope, down as removeManagementScope } from "../../db/knex/migrations/connected_devices/20261206000210_add_device_rule_management_scope.js";
import {
  up as addEventSequence,
  down as removeEventSequence,
} from "../../db/knex/migrations/connected_devices/20261206000600_order_admitted_device_events.js";
import type { MediaReferenceRecorder } from "../../../../../../core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js";

describe("KnexConnectedDeviceDao", () => {
  let knexClient: Knex;
  let dao: KnexConnectedDeviceDao;

  beforeEach(async () => {
    knexClient = knex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
    await up(knexClient);
    await upLivenessLease(knexClient);
    await upEventEvaluations(knexClient);
    await upConnectionAuthority(knexClient);
    await addEventSequence(knexClient);
    const mediaReferences: MediaReferenceRecorder = {
      addReferences: async () => undefined,
      replaceReferences: async () => undefined,
      deleteReferences: async () => undefined,
      deleteReferencesForOwners: async () => undefined,
    };
    dao = new KnexConnectedDeviceDao(knexClient, mediaReferences);
  });

  afterEach(async () => {
    await removeEventSequence(knexClient);
    await downConnectionAuthority(knexClient);
    await downEventEvaluations(knexClient);
    await downLivenessLease(knexClient);
    await down(knexClient);
    await knexClient.destroy();
  });

  it("persists native rule management scope independently of its optional delivery conversation", async () => {
    await addManagementScope(knexClient);
    const now = new Date();
    const managementScope = { version: 1, projectId: "project", mode: "project-only" } as const;
    const saved = await dao.createEventWatcher({
      id: "rule-scope", userId: "owner", name: "Sensor", enabled: true,
      rule: { deviceId: null, eventType: "motion", cooldownSeconds: 60, failureBackoffSeconds: 60, hourlyAttemptLimit: 12, effects: [] },
      managementScope, triggerCount: 0, attemptCount: 0, createdAt: now, updatedAt: now,
    });
    expect(saved.managementScope).to.deep.equal(managementScope);

    await dao.updateEventWatcher("owner", saved.id, { enabled: false });
    const reloaded = await dao.findEventWatcherById("owner", saved.id);
    expect(reloaded?.managementScope).to.deep.equal(managementScope);
    expect(reloaded?.rule.originConversationId).to.equal(null);
    await removeManagementScope(knexClient);
  });

  it("fetches only the latest event per requested device", async () => {
    const now = new Date("2026-07-02T12:00:00.000Z");
    await createDevice("device-1", "user-1", now);
    await createDevice("device-2", "user-1", now);
    await createDevice("device-3", "user-2", now);

    await createEvent("event-1", "user-1", "device-1", "info", "2026-07-02T12:01:00.000Z");
    await createEvent("event-2", "user-1", "device-1", "warn", "2026-07-02T12:02:00.000Z");
    await createEvent("event-3", "user-1", "device-2", "info", "2026-07-02T12:03:00.000Z");
    await createEvent("event-4", "user-2", "device-3", "error", "2026-07-02T12:04:00.000Z");

    const latest = await dao.listLatestEventsForDevices("user-1", ["device-1", "device-2", "device-3"]);

    expect([...latest.keys()].sort()).to.deep.equal(["device-1", "device-2"]);
    expect(latest.get("device-1")?.id).to.equal("event-2");
    expect(latest.get("device-2")?.id).to.equal("event-3");
  });

  it("fetches only the latest matching severity event per requested device", async () => {
    const now = new Date("2026-07-02T12:00:00.000Z");
    await createDevice("device-1", "user-1", now);
    await createDevice("device-2", "user-1", now);

    await createEvent("event-1", "user-1", "device-1", "warn", "2026-07-02T12:01:00.000Z");
    await createEvent("event-2", "user-1", "device-1", "info", "2026-07-02T12:02:00.000Z");
    await createEvent("event-3", "user-1", "device-2", "info", "2026-07-02T12:03:00.000Z");

    const latestIssues = await dao.listLatestEventsForDevices("user-1", ["device-1", "device-2"], {
      severities: ["warn", "error"],
    });

    expect([...latestIssues.keys()]).to.deep.equal(["device-1"]);
    expect(latestIssues.get("device-1")?.id).to.equal("event-1");
  });

  it("filters event lists to events with attached media", async () => {
    const now = new Date("2026-07-02T12:00:00.000Z");
    await createDevice("device-1", "user-1", now);

    await createEvent("event-1", "user-1", "device-1", "info", "2026-07-02T12:01:00.000Z", { motion: true });
    await createEvent("event-2", "user-1", "device-1", "info", "2026-07-02T12:02:00.000Z", { mediaId: "media-1" });
    await createEvent("event-3", "user-1", "device-1", "info", "2026-07-02T12:03:00.000Z", { mediaIds: ["media-2"] });

    const events = await dao.listEvents("user-1", "device-1", { hasMedia: true });

    expect(events.map(event => event.id)).to.deep.equal(["event-3", "event-2"]);
  });

  it("filters occurrence time before paginating and excludes other owners", async () => {
    const from = new Date("2026-07-02T12:01:00Z");
    const to = new Date("2026-07-02T12:03:00Z");
    await createDevice("device-1", "user-1", from);
    await createDevice("device-2", "user-2", from);
    await createEvent("old", "user-1", "device-1", "info", "2026-07-02T12:00:00Z");
    await createEvent("start", "user-1", "device-1", "info", "2026-07-02T12:01:00Z");
    await createEvent("middle", "user-1", "device-1", "info", "2026-07-02T12:02:00Z");
    await createEvent("end", "user-1", "device-1", "info", "2026-07-02T12:03:00Z");
    await createEvent("foreign", "user-2", "device-2", "info", "2026-07-02T12:02:30Z");

    const fleet = await dao.listUserEvents("user-1", { from, to, limit: 1, offset: 1 });
    const device = await dao.listEvents("user-1", "device-1", { from, to });

    expect(fleet.map(event => event.id)).to.deep.equal(["start"]);
    expect(device.map(event => event.id)).to.deep.equal(["middle", "start"]);
  });

  it("applies attention and time filters to both command sources before merging pages", async () => {
    const from = new Date("2026-07-02T12:01:00Z");
    const to = new Date("2026-07-02T12:03:00Z");
    await createDevice("device-1", "user-1", from);
    await createDevice("device-2", "user-2", from);
    for (const [id, userId, status, minute] of [
      ["old", "user-1", "error", "00"], ["start", "user-1", "blocked", "01"],
      ["ok", "user-1", "success", "02"], ["end", "user-1", "timeout", "03"],
      ["foreign", "user-2", "error", "02"],
    ]) {
      await knexClient("connected_device_action_audits").insert({
        id, userId, deviceId: userId === "user-1" ? "device-1" : "device-2", runtimeKind: "local_agent",
        action: "lights_turn_on", permissionCategory: "write", status,
        requestedAt: new Date(`2026-07-02T12:${minute}:00Z`),
      });
    }
    await knexClient("connected_device_commands").insert({
      id: "failed", userId: "user-1", deviceId: "device-1", action: "lights_turn_on",
      requiredPermission: "write", transport: "mqtt", commandHash: "0".repeat(64), status: "failed",
      expiresAt: to, attemptCount: 1, createdAt: new Date("2026-07-02T12:02:00Z"), updatedAt: from,
    });

    const page = await dao.listCommandHistory("user-1", { from, to, statusGroup: "attention", limit: 1, offset: 1 });
    const all = await dao.listCommandHistory("user-1", { from, to, statusGroup: "attention" });

    expect(page.map(item => item.id)).to.deep.equal(["audit:start"]);
    expect(all.map(item => item.id)).to.deep.equal(["embedded:failed", "audit:start"]);
  });

  it("orders event history by occurrence time after offline delivery", async () => {
    const now = new Date("2026-07-02T12:00:00.000Z");
    await createDevice("device-1", "user-1", now);

    await createEvent(
      "event-older",
      "user-1",
      "device-1",
      "info",
      "2026-07-02T12:05:00.000Z",
      undefined,
      "2026-07-02T12:01:00.000Z",
    );
    await createEvent(
      "event-newer",
      "user-1",
      "device-1",
      "info",
      "2026-07-02T12:05:00.000Z",
      undefined,
      "2026-07-02T12:04:00.000Z",
    );
    await createEvent(
      "event-newest",
      "user-1",
      "device-1",
      "info",
      "2026-07-02T12:04:30.000Z",
      undefined,
      "2026-07-02T12:04:30.000Z",
    );

    const deviceEvents = await dao.listEvents("user-1", "device-1");
    const fleetEvents = await dao.listUserEvents("user-1");

    expect(deviceEvents.map(event => event.id)).to.deep.equal([
      "event-newest",
      "event-newer",
      "event-older",
    ]);
    expect(fleetEvents.map(event => event.id)).to.deep.equal([
      "event-newest",
      "event-newer",
      "event-older",
    ]);
  });

  it("omits nullable command history metadata when the joined device row is missing", async () => {
    const now = new Date("2026-07-02T12:00:00.000Z");
    await dao.createDevice({
      id: "00000000-0000-4000-8000-000000000001",
      userId: "user-1",
      runtimeKind: "embedded_http",
      status: "online",
      trusted: true,
      defaultPermissions: { read: true, write: true, shell: false, gui: false },
      firstSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await knexClient("connected_device_action_audits").insert({
      id: "audit-1",
      userId: "user-1",
      deviceId: null,
      runtimeKind: "local_agent",
      action: "lights_turn_on",
      permissionCategory: "write",
      status: "error",
      requestedAt: now,
      error: "offline",
    });
    await knexClient("connected_device_commands").insert({
      id: "command-1",
      userId: "user-1",
      deviceId: "00000000-0000-4000-8000-000000000001",
      action: "led_set_state",
      requiredPermission: "write",
      transport: "embedded_http",
      commandHash: "0".repeat(64),
      status: "pending",
      expiresAt: now,
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
    });

    const history = await dao.listCommandHistory("user-1", { limit: 10 });

    expect(history).to.have.length(2);
    for (const item of history) {
      expect(Object.values(item).some(value => value === null)).to.equal(false);
    }
    expect(history.find(item => item.id === "audit:audit-1")).to.not.have.property("deviceId");
    expect(history.find(item => item.id === "embedded:command-1")).to.not.have.property("deviceLabel");
  });

  it("retries canceled MQTT commands until the device acknowledgment is recorded", async () => {
    const createdAt = new Date("2026-08-27T12:00:00.000Z");
    await createDevice("device-1", "user-1", createdAt);
    await knexClient("connected_device_commands").insert({
      id: "command-1",
      userId: "user-1",
      deviceId: "device-1",
      action: "camera_capture",
      requiredPermission: "write",
      transport: "mqtt",
      commandHash: "a".repeat(64),
      status: "dispatched",
      outcomeCertainty: "known",
      expiresAt: new Date("2026-08-27T12:10:00.000Z"),
      attemptCount: 1,
      createdAt,
      updatedAt: createdAt,
    });
    await knexClient("connected_device_artifact_transfers").insert({
      id: "10000000-0000-4000-8000-000000000001",
      userId: "user-1",
      deviceId: "device-1",
      transport: "mqtt",
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: 4,
      sha256: "b".repeat(64),
      status: "receiving",
      parentType: "command",
      parentId: "command-1",
      nextSequence: 0,
      receivedBytes: 0,
      stagingPrefix: "staging/command-1",
      expiresAt: new Date("2026-08-27T12:10:00.000Z"),
      createdAt,
      updatedAt: createdAt,
    });

    const canceledAt = new Date("2026-08-27T12:00:01.000Z");
    const canceled = await dao.cancelCommand({
      commandId: "command-1",
      userId: "user-1",
      deviceId: "device-1",
      canceledAt,
    });
    expect(canceled).to.deep.include({ status: "canceled", outcomeCertainty: "outcome_unknown" });
    expect(await knexClient("connected_device_artifact_transfers")
      .where({ parentId: "command-1" })
      .first()).to.deep.include({ status: "canceled", lastError: "artifact_parent_canceled" });

    const firstLease = await dao.leaseCommandCancellationsForTransport({
      transport: "mqtt",
      limit: 10,
      now: canceledAt,
      leaseExpiresAt: new Date("2026-08-27T12:00:31.000Z"),
    });
    expect(firstLease.map(command => command.id)).to.deep.equal(["command-1"]);
    expect(await dao.markCommandCancellationDispatched({
      commandId: "command-1",
      dispatchedAt: new Date("2026-08-27T12:00:02.000Z"),
    })).to.equal(true);

    expect(await dao.leaseCommandCancellationsForTransport({
      transport: "mqtt",
      limit: 10,
      now: new Date("2026-08-27T12:00:16.999Z"),
      leaseExpiresAt: new Date("2026-08-27T12:00:46.999Z"),
    })).to.deep.equal([]);
    expect((await dao.leaseCommandCancellationsForTransport({
      transport: "mqtt",
      limit: 10,
      now: new Date("2026-08-27T12:00:17.001Z"),
      leaseExpiresAt: new Date("2026-08-27T12:00:47.001Z"),
    })).map(command => command.id)).to.deep.equal(["command-1"]);

    const acknowledgedAt = new Date("2026-08-27T12:00:18.000Z");
    const acknowledged = await dao.acknowledgeCommandCancellation({
      commandId: "command-1",
      userId: "user-1",
      deviceId: "device-1",
      commandHash: "a".repeat(64),
      status: "applied",
      acknowledgedAt,
    });
    expect(acknowledged).to.deep.include({
      cancellationAcknowledgmentStatus: "applied",
      cancellationAttemptCount: 1,
    });
    expect(acknowledged?.cancellationAcknowledgedAt?.toISOString()).to.equal(acknowledgedAt.toISOString());

    const duplicate = await dao.acknowledgeCommandCancellation({
      commandId: "command-1",
      userId: "user-1",
      deviceId: "device-1",
      commandHash: "a".repeat(64),
      status: "applied",
      acknowledgedAt: new Date("2026-08-27T12:00:19.000Z"),
    });
    expect(duplicate?.cancellationAcknowledgedAt?.toISOString()).to.equal(acknowledgedAt.toISOString());
    expect(await dao.leaseCommandCancellationsForTransport({
      transport: "mqtt",
      limit: 10,
      now: new Date("2026-08-27T12:00:48.000Z"),
      leaseExpiresAt: new Date("2026-08-27T12:01:18.000Z"),
    })).to.deep.equal([]);
  });

  it("records a published cancellation when its acknowledgment wins the persistence race", async () => {
    const createdAt = new Date("2026-08-27T12:00:00.000Z");
    await createDevice("device-1", "user-1", createdAt);
    await knexClient("connected_device_commands").insert({
      id: "command-1",
      userId: "user-1",
      deviceId: "device-1",
      action: "camera_capture",
      requiredPermission: "write",
      transport: "mqtt",
      commandHash: "a".repeat(64),
      status: "dispatched",
      outcomeCertainty: "known",
      expiresAt: new Date("2026-08-27T12:10:00.000Z"),
      attemptCount: 1,
      createdAt,
      updatedAt: createdAt,
    });

    const canceledAt = new Date("2026-08-27T12:00:01.000Z");
    await dao.cancelCommand({
      commandId: "command-1",
      userId: "user-1",
      deviceId: "device-1",
      canceledAt,
    });
    await dao.leaseCommandCancellationsForTransport({
      transport: "mqtt",
      limit: 10,
      now: canceledAt,
      leaseExpiresAt: new Date("2026-08-27T12:00:31.000Z"),
    });

    const acknowledgedAt = new Date("2026-08-27T12:00:02.000Z");
    await dao.acknowledgeCommandCancellation({
      commandId: "command-1",
      userId: "user-1",
      deviceId: "device-1",
      commandHash: "a".repeat(64),
      status: "already_terminal",
      acknowledgedAt,
    });

    const dispatchedAt = new Date("2026-08-27T12:00:02.001Z");
    expect(await dao.markCommandCancellationDispatched({
      commandId: "command-1",
      dispatchedAt,
    })).to.equal(true);

    const command = await dao.findCommandById("command-1");
    expect(command).to.deep.include({
      cancellationAcknowledgmentStatus: "already_terminal",
      cancellationAttemptCount: 1,
    });
    expect(command?.cancellationAcknowledgedAt?.toISOString()).to.equal(acknowledgedAt.toISOString());
    expect(command?.cancellationDispatchedAt?.toISOString()).to.equal(dispatchedAt.toISOString());
    const row = await knexClient("connected_device_commands").where({ id: "command-1" }).first();
    expect(row.cancellationLeaseExpiresAt).to.be.null;
  });

  it("atomically disconnects only stale connected sessions", async () => {
    const now = new Date("2026-07-26T12:00:00.000Z");
    await knexClient("connected_device_connections").insert([
      {
        id: "00000000-0000-4000-8000-000000000011",
        userId: "user-1",
        sessionId: "stale-session",
        runtimeKind: "local_agent",
        status: "connected",
        lastHeartbeatAt: new Date("2026-07-26T11:00:00.000Z"),
        updatedAt: new Date("2026-07-26T11:00:00.000Z"),
      },
      {
        id: "00000000-0000-4000-8000-000000000012",
        userId: "user-1",
        sessionId: "fresh-session",
        runtimeKind: "local_agent",
        status: "connected",
        lastHeartbeatAt: new Date("2026-07-26T11:59:30.000Z"),
        updatedAt: new Date("2026-07-26T11:59:30.000Z"),
      },
    ]);

    const disconnected = await dao.markStaleConnectedConnectionsDisconnected(
      new Date("2026-07-26T11:58:00.000Z"),
      now,
    );

    expect(disconnected.map(connection => connection.sessionId)).to.deep.equal([
      "stale-session",
    ]);
    const fresh = await knexClient("connected_device_connections")
      .where({ sessionId: "fresh-session" })
      .first();
    expect(fresh.status).to.equal("connected");
  });

  it("preserves runtime capability health when the final connection disconnects", async () => {
    const connectedAt = new Date("2026-08-28T12:00:00.000Z");
    await createDevice("device-1", "user-1", connectedAt);
    await dao.updateDevice("device-1", "user-1", {
      supportedActions: ["lights_turn_off"],
      actionAvailability: [{
        action: "lights_turn_off",
        status: "degraded",
        reason: "relay warming up",
        updatedAt: connectedAt.toISOString(),
      }],
      components: [{
        id: "relay-1",
        type: "relay",
        status: "degraded",
        details: { reason: "relay warming up" },
      }],
    });
    await dao.createConnection({
      id: "00000000-0000-4000-8000-000000000031",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      ownerGeneration: 0,
      runtimeKind: "local_agent",
      transport: "mqtt",
      status: "connected",
      connectedAt,
      lastHeartbeatAt: connectedAt,
      allowedRoots: [],
      permissions: { read: true, write: true, shell: false, gui: false },
      supportedActions: ["lights_turn_off"],
      actionAvailability: [{
        action: "lights_turn_off",
        status: "degraded",
        reason: "relay warming up",
        updatedAt: connectedAt.toISOString(),
      }],
      createdAt: connectedAt,
      updatedAt: connectedAt,
    });

    await dao.disconnectLocalAgentConnection(
      "session-1",
      0,
      new Date("2026-08-28T12:01:00.000Z"),
    );

    const device = await dao.findDeviceById("user-1", "device-1");
    expect(device?.status).to.equal("offline");
    expect(device?.actionAvailability?.[0]).to.deep.include({
      action: "lights_turn_off",
      status: "degraded",
      reason: "relay warming up",
    });
    expect(device?.components?.[0]).to.deep.include({
      id: "relay-1",
      status: "degraded",
    });
  });

  it("ignores an expired pending reservation when the final live connection disconnects", async () => {
    const connectedAt = new Date("2026-09-02T12:00:00.000Z");
    const disconnectedAt = new Date("2026-09-02T12:05:00.000Z");
    await createDevice("device-1", "user-1", connectedAt);
    await dao.createConnection({
      id: "pending-session",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "pending-session",
      ownerGeneration: 0,
      runtimeKind: "local_agent",
      transport: "local_agent_websocket",
      status: "pending",
      expiresAt: new Date("2026-09-02T12:01:00.000Z"),
      allowedRoots: [],
      permissions: { read: true, write: true, shell: false, gui: false },
      createdAt: connectedAt,
      updatedAt: connectedAt,
    });
    await dao.createConnection({
      id: "live-session",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "live-session",
      ownerGeneration: 1,
      runtimeKind: "local_agent",
      transport: "local_agent_websocket",
      status: "connected",
      connectedAt,
      lastHeartbeatAt: connectedAt,
      allowedRoots: [],
      permissions: { read: true, write: true, shell: false, gui: false },
      createdAt: connectedAt,
      updatedAt: connectedAt,
    });

    await dao.disconnectLocalAgentConnection("live-session", 1, disconnectedAt);

    expect((await dao.findDeviceById("user-1", "device-1"))?.status).to.equal("offline");
    expect(await dao.listActiveConnectionsForDevice("user-1", "device-1")).to.be.empty;
    expect((await dao.countActiveConnectionsForDevices("user-1", ["device-1"])).get("device-1"))
      .to.be.undefined;
  });

  it("expires orphaned pending reservations and repairs stale online device status", async () => {
    const createdAt = new Date("2026-09-02T12:00:00.000Z");
    const sweptAt = new Date("2026-09-02T12:05:00.000Z");
    await createDevice("device-1", "user-1", createdAt);
    await dao.createConnection({
      id: "pending-session",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "pending-session",
      ownerGeneration: 0,
      runtimeKind: "local_agent",
      transport: "local_agent_websocket",
      status: "pending",
      expiresAt: new Date("2026-09-02T12:01:00.000Z"),
      allowedRoots: [],
      permissions: { read: true, write: true, shell: false, gui: false },
      createdAt,
      updatedAt: createdAt,
    });

    const disconnected = await dao.markStaleConnectedConnectionsDisconnected(
      new Date("2026-09-02T12:03:30.000Z"),
      sweptAt,
    );

    expect(disconnected).to.be.empty;
    expect((await dao.findConnectionBySessionId("pending-session"))?.status).to.equal("expired");
    expect((await dao.findDeviceById("user-1", "device-1"))?.status).to.equal("offline");
  });

  it("repairs a legacy offline action overlay on the next authoritative heartbeat", async () => {
    const connectedAt = new Date("2026-08-28T12:00:00.000Z");
    await createDevice("device-1", "user-1", connectedAt);
    await dao.updateDevice("device-1", "user-1", {
      status: "offline",
      supportedActions: ["lights_turn_off"],
      actionAvailability: [{
        action: "lights_turn_off",
        status: "unavailable",
        reason: "parent device offline",
        updatedAt: connectedAt.toISOString(),
      }],
    });
    await dao.createConnection({
      id: "00000000-0000-4000-8000-000000000032",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      ownerGeneration: 0,
      runtimeKind: "local_agent",
      transport: "mqtt",
      status: "connected",
      connectedAt,
      lastHeartbeatAt: connectedAt,
      allowedRoots: [],
      permissions: { read: true, write: true, shell: false, gui: false },
      supportedActions: ["lights_turn_off"],
      createdAt: connectedAt,
      updatedAt: connectedAt,
    });
    const heartbeatAt = new Date("2026-08-28T12:01:00.000Z");

    expect(await dao.touchLocalAgentConnection("session-1", 0, heartbeatAt)).to.equal(true);

    const device = await dao.findDeviceById("user-1", "device-1");
    expect(device?.status).to.equal("online");
    expect(device?.actionAvailability).to.deep.equal([{
      action: "lights_turn_off",
      status: "available",
      updatedAt: heartbeatAt.toISOString(),
    }]);
  });

  it("does not let a stale socket generation touch or disconnect its replacement", async () => {
    const connectedAt = new Date("2026-08-02T12:00:00.000Z");
    await createDevice("device-1", "user-1", connectedAt);
    const baseConnection = {
      id: "00000000-0000-4000-8000-000000000021",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      runtimeKind: "local_agent" as const,
      transport: "local_agent_websocket" as const,
      status: "connected" as const,
      connectedAt,
      lastHeartbeatAt: connectedAt,
      allowedRoots: [],
      permissions: { read: true, write: true, shell: false, gui: false },
      createdAt: connectedAt,
      updatedAt: connectedAt,
    };

    expect(await dao.activateLocalAgentConnection({
      ...baseConnection,
      ownerGeneration: 1,
    })).to.deep.include({ ownerGeneration: 1 });
    const replacementAt = new Date("2026-08-02T12:01:00.000Z");
    expect(await dao.activateLocalAgentConnection({
      ...baseConnection,
      ownerGeneration: 2,
      connectedAt: replacementAt,
      lastHeartbeatAt: replacementAt,
      updatedAt: replacementAt,
    })).to.deep.include({ ownerGeneration: 2 });

    expect(await dao.touchLocalAgentConnection(
      "session-1",
      1,
      new Date("2026-08-02T12:02:00.000Z"),
    )).to.equal(false);
    expect(await dao.disconnectLocalAgentConnection(
      "session-1",
      1,
      new Date("2026-08-02T12:03:00.000Z"),
    )).to.equal(false);

    expect(await dao.findConnectionBySessionId("session-1")).to.deep.include({
      ownerGeneration: 2,
      status: "connected",
    });
    expect(await dao.findDeviceById("user-1", "device-1")).to.deep.include({
      status: "online",
    });
  });

  it("enforces the Linux runtime binding while holding the device lock", async () => {
    const connectedAt = new Date("2026-08-23T12:00:00.000Z");
    await createDevice("device-1", "user-1", connectedAt);
    const runtime = {
      name: "linux" as const,
      instance: "kali-pi",
      executionIdentity: "desktop_user" as const,
      effectiveUserClass: "non_root" as const,
      displayBackend: "x11" as const,
    };
    const baseConnection = {
      userId: "user-1",
      deviceId: "device-1",
      runtimeKind: "local_agent" as const,
      transport: "local_agent_websocket" as const,
      status: "connected" as const,
      connectedAt,
      lastHeartbeatAt: connectedAt,
      allowedRoots: [],
      permissions: { read: true, write: true, shell: true, gui: true },
      createdAt: connectedAt,
      updatedAt: connectedAt,
    };

    expect(await dao.activateLocalAgentConnection({
      ...baseConnection,
      id: "00000000-0000-4000-8000-000000000031",
      sessionId: "session-linux-1",
      metadata: { runtime },
    })).to.not.be.null;
    await dao.createConnection({
      ...baseConnection,
      id: "00000000-0000-4000-8000-000000000032",
      sessionId: "session-linux-2",
      status: "pending",
      metadata: undefined,
      createdAt: new Date("2026-08-23T12:01:00.000Z"),
      updatedAt: new Date("2026-08-23T12:01:00.000Z"),
    });

    expect(await dao.activateLocalAgentConnection({
      ...baseConnection,
      id: "00000000-0000-4000-8000-000000000032",
      sessionId: "session-linux-2",
      connectedAt: new Date("2026-08-23T12:01:00.000Z"),
      lastHeartbeatAt: new Date("2026-08-23T12:01:00.000Z"),
      createdAt: new Date("2026-08-23T12:01:00.000Z"),
      updatedAt: new Date("2026-08-23T12:01:00.000Z"),
      metadata: {
        runtime: {
          ...runtime,
          executionIdentity: "privileged",
          effectiveUserClass: "root",
        },
      },
    })).to.be.null;
    expect((await dao.findConnectionBySessionId("session-linux-2"))?.status)
      .to.equal("pending");
  });

  it("leases the liveness sweep with compare-and-set ownership", async () => {
    const now = new Date("2026-07-26T12:00:00.000Z");
    const expiresAt = new Date("2026-07-26T12:02:00.000Z");

    expect(await dao.tryAcquireLivenessSweepLease({
      ownerId: "worker-a",
      now,
      expiresAt,
    })).to.equal(true);
    expect(await dao.tryAcquireLivenessSweepLease({
      ownerId: "worker-b",
      now: new Date("2026-07-26T12:01:00.000Z"),
      expiresAt: new Date("2026-07-26T12:03:00.000Z"),
    })).to.equal(false);
    expect(await dao.tryAcquireLivenessSweepLease({
      ownerId: "worker-b",
      now: expiresAt,
      expiresAt: new Date("2026-07-26T12:04:00.000Z"),
    })).to.equal(true);
  });

  it("stores an event and its evaluation atomically and leases it once", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await createDevice("device-1", "user-1", now);
    await dao.createEventWithEvaluation({
      id: "event-1",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      eventType: "device.motion",
      ingressTransport: "local_agent_websocket",
      severity: "info",
      occurredAt: now,
      receivedAt: now,
    });

    const [first, second] = await Promise.all([
      dao.claimEventEvaluations({
        ownerId: "worker-a",
        limit: 10,
        now,
        leaseDurationMs: 30_000,
      }),
      dao.claimEventEvaluations({
        ownerId: "worker-b",
        limit: 10,
        now,
        leaseDurationMs: 30_000,
      }),
    ]);

    expect(first.items.length + second.items.length).to.equal(1);
    const winner = first.items.length === 1 ? first : second;
    expect(winner.items[0]?.event.id).to.equal("event-1");
    expect(winner.items[0]?.attempts).to.equal(1);
    const renewedUntil = new Date(now.getTime() + 60_000);
    expect(await dao.renewEventEvaluationLease(
      ["event-1"],
      winner.leaseToken,
      renewedUntil,
    )).to.equal(1);
    const renewed = await knexClient("connected_device_event_evaluations")
      .where({ eventId: "event-1" })
      .first();
    expect(new Date(renewed.leaseExpiresAt).getTime()).to.equal(
      renewedUntil.getTime(),
    );
    await dao.completeEventEvaluations(
      ["event-1"],
      winner.leaseToken,
      new Date(now.getTime() + 1_000),
    );
    expect((await dao.claimEventEvaluations({
      ownerId: "worker-c",
      limit: 10,
      now: new Date(now.getTime() + 31_000),
      leaseDurationMs: 30_000,
    })).items).to.deep.equal([]);
  });

  it("deduplicates identical source events before creating another evaluation", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await createDevice("device-1", "user-1", now);
    const sourceEventId = "10000000-0000-4000-8000-000000000001";
    const baseEvent = {
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      eventType: "device.motion",
      sourceEventId,
      sourceEventHash: "a".repeat(64),
      deliveryMode: "durable_event" as const,
      ingressTransport: "local_agent_websocket" as const,
      severity: "info" as const,
      occurredAt: now,
      receivedAt: now,
    };

    expect(await dao.ingestEventWithEvaluation({ id: "event-1", ...baseEvent }))
      .to.deep.include({ status: "accepted" });
    expect(await dao.ingestEventWithEvaluation({ id: "event-2", ...baseEvent }))
      .to.deep.include({ status: "duplicate" });
    expect(await knexClient("connected_device_events").count({ count: "*" }).first())
      .to.deep.include({ count: 1 });
    expect(await knexClient("connected_device_event_evaluations").count({ count: "*" }).first())
      .to.deep.include({ count: 1 });
  });

  it("rejects conflicting content that reuses a source event ID", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await createDevice("device-1", "user-1", now);
    const baseEvent = {
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      eventType: "device.motion",
      sourceEventId: "10000000-0000-4000-8000-000000000002",
      deliveryMode: "durable_event" as const,
      ingressTransport: "local_agent_websocket" as const,
      severity: "info" as const,
      occurredAt: now,
      receivedAt: now,
    };

    expect(await dao.ingestEventWithEvaluation({ id: "event-1", sourceEventHash: "a".repeat(64), ...baseEvent }))
      .to.deep.include({ status: "accepted" });
    expect(await dao.ingestEventWithEvaluation({ id: "event-2", sourceEventHash: "b".repeat(64), ...baseEvent }))
      .to.deep.equal({ status: "conflict" });
    expect(await knexClient("connected_device_events").count({ count: "*" }).first())
      .to.deep.include({ count: 1 });
    expect(await knexClient("connected_device_event_evaluations").count({ count: "*" }).first())
      .to.deep.include({ count: 1 });
  });

  it("does not let a direct event claim bypass deferred retry time", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await createDevice("device-1", "user-1", now);
    await dao.createEventWithEvaluation({
      id: "event-1",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      eventType: "device.motion",
      ingressTransport: "local_agent_websocket",
      severity: "info",
      occurredAt: now,
      receivedAt: now,
    });
    const initialClaim = await dao.claimEventEvaluationById({
      eventId: "event-1",
      ownerId: "worker-a",
      now,
      leaseDurationMs: 30_000,
    });
    const retryAt = new Date(now.getTime() + 60_000);
    expect(await dao.deferEventEvaluation({
      eventId: "event-1",
      leaseToken: initialClaim.leaseToken,
      nextAttemptAt: retryAt,
      sanitizedError: "transient_failure",
    })).to.equal(1);

    expect((await dao.claimEventEvaluationById({
      eventId: "event-1",
      ownerId: "worker-b",
      now: new Date(now.getTime() + 30_000),
      leaseDurationMs: 30_000,
    })).items).to.deep.equal([]);

    expect((await dao.claimEventEvaluationById({
      eventId: "event-1",
      ownerId: "worker-b",
      now: retryAt,
      leaseDurationMs: 30_000,
    })).items).to.have.length(1);
  });

  it("claims each watcher effect once across duplicate evaluations", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await createDevice("device-1", "user-1", now);
    await createEvent(
      "event-1",
      "user-1",
      "device-1",
      "info",
      now.toISOString(),
    );
    await knexClient("connected_device_event_watchers").insert({
      id: "watcher-1",
      userId: "user-1",
      name: "Watcher",
      enabled: true,
      deviceId: "device-1",
      eventType: "device.info",
      cooldownSeconds: 300,
      failureBackoffSeconds: 60,
      hourlyAttemptLimit: 12,
      effects: JSON.stringify([]),
      attemptCount: 0,
      triggerCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    await knexClient("connected_device_event_watcher_executions").insert({
      id: "watcher-execution-1",
      userId: "user-1",
      watcherId: "watcher-1",
      eventId: "event-1",
      deviceId: "device-1",
      status: "pending",
      createdAt: now,
    });
    const execution = {
      id: "effect-execution-1",
      userId: "user-1",
      executionId: "watcher-execution-1",
      watcherId: "watcher-1",
      eventId: "event-1",
      deviceId: "device-1",
      effectId: "effect-1",
      effectType: "invoke_device_action" as const,
      status: "pending" as const,
      startedAt: now,
    };

    const [first, second] = await Promise.all([
      dao.claimEventWatcherEffectExecution(execution),
      dao.claimEventWatcherEffectExecution({
        ...execution,
        id: "effect-execution-2",
      }),
    ]);

    expect([first.claimed, second.claimed].sort()).to.deep.equal([
      false,
      true,
    ]);
    expect(first.execution.id).to.equal(second.execution.id);
  });

  it("admits only one different event inside a watcher cooldown window", async () => {
    const now = new Date("2026-08-02T12:00:00.000Z");
    await createDevice("device-1", "user-1", now);
    await createEvent("event-a", "user-1", "device-1", "info", now.toISOString());
    await createEvent("event-b", "user-1", "device-1", "info", now.toISOString());
    const watcher = await dao.createEventWatcher({
      id: "watcher-admission-1",
      userId: "user-1",
      name: "Admission watcher",
      enabled: true,
      rule: {
        deviceId: "device-1",
        eventType: "device.motion",
        cooldownSeconds: 300,
        failureBackoffSeconds: 60,
        hourlyAttemptLimit: 12,
        effects: [],
      },
      attemptCount: 0,
      triggerCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    const execution = (id: string, eventId: string) => ({
      id,
      userId: "user-1",
      watcherId: watcher.id,
      eventId,
      deviceId: "device-1",
      status: "pending" as const,
      createdAt: now,
    });

    const results = await Promise.all([
      dao.reserveEventWatcherExecution({
        watcher,
        execution: execution("watcher-execution-a", "event-a"),
        admittedAt: now,
      }),
      dao.reserveEventWatcherExecution({
        watcher,
        execution: execution("watcher-execution-b", "event-b"),
        admittedAt: now,
      }),
    ]);

    expect(results.filter(result => result.claimed)).to.have.length(1);
    expect(results.filter(result => !result.claimed).map(result => result.reason)).to.deep.equal(["cooldown"]);
    expect(await knexClient("connected_device_event_watcher_executions").count({ count: "id" }).first())
      .to.deep.include({ count: 1 });
  });

  it("returns an enrollment to only one concurrent redemption claimant", async () => {
    const now = new Date("2026-08-01T12:00:00.000Z");
    await dao.createEnrollment({
      id: "00000000-0000-4000-8000-000000000021",
      userId: "user-1",
      status: "pending",
      runtimeKind: "local_agent",
      requestedTransport: "local_agent_websocket",
      userCodeHash: "hash",
      userCodeLookupHash: "lookup",
      redeemAttemptCount: 0,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    });

    const [first, second] = await Promise.all([
      dao.claimPendingEnrollment("00000000-0000-4000-8000-000000000021", {
        status: "consumed",
        consumedAt: now,
        updatedAt: now,
      }),
      dao.claimPendingEnrollment("00000000-0000-4000-8000-000000000021", {
        status: "consumed",
        consumedAt: now,
        updatedAt: now,
      }),
    ]);

    expect([first, second].filter(Boolean)).to.have.length(1);
  });

  it("releases a received command under the same ID after its result lease expires", async () => {
    const now = new Date("2026-08-26T12:00:00.000Z");
    const firstLeaseExpiry = new Date(now.getTime() + 15_000);
    const secondLeaseExpiry = new Date(now.getTime() + 30_000);
    await createDevice("device-1", "user-1", now);
    await dao.createCommand({
      id: "command-result-recovery",
      userId: "user-1",
      deviceId: "device-1",
      action: "lights_turn_on",
      requiredPermission: "write",
      transport: "mqtt",
      commandHash: "a".repeat(64),
      status: "pending",
      outcomeCertainty: "known",
      expiresAt: new Date(now.getTime() + 60_000),
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
    });

    const first = await dao.leaseCommandsForTransport({
      transport: "mqtt",
      limit: 10,
      now,
      leaseExpiresAt: firstLeaseExpiry,
    });
    expect(first.map(command => command.id)).to.deep.equal(["command-result-recovery"]);
    await dao.markCommandReceived({
      commandId: "command-result-recovery",
      userId: "user-1",
      deviceId: "device-1",
      receivedAt: new Date(now.getTime() + 1_000),
    });

    expect(await dao.leaseCommandsForTransport({
      transport: "mqtt",
      limit: 10,
      now: new Date(firstLeaseExpiry.getTime() - 1),
      leaseExpiresAt: secondLeaseExpiry,
    })).to.deep.equal([]);
    const recovered = await dao.leaseCommandsForTransport({
      transport: "mqtt",
      limit: 10,
      now: firstLeaseExpiry,
      leaseExpiresAt: secondLeaseExpiry,
    });
    expect(recovered).to.have.length(1);
    expect(recovered[0]).to.deep.include({
      id: "command-result-recovery",
      status: "dispatched",
      attemptCount: 2,
    });
  });

  it("creates referenced device rows before consuming an enrollment", async () => {
    const now = new Date("2026-08-26T12:00:00.000Z");
    const enrollmentId = "00000000-0000-4000-8000-000000000023";
    const deviceId = "00000000-0000-4000-8000-000000000024";
    const credentialId = "00000000-0000-4000-8000-000000000025";
    await knexClient.raw("PRAGMA foreign_keys = ON");
    await dao.createEnrollment({
      id: enrollmentId,
      userId: "user-1",
      status: "pending",
      runtimeKind: "local_agent",
      requestedTransport: "mqtt",
      userCodeHash: "hash",
      userCodeLookupHash: "lookup-mqtt",
      redeemAttemptCount: 0,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    });

    const result = await dao.consumeEnrollmentAndCreateDevice({
      enrollmentId,
      consumedAt: now,
      device: {
        id: deviceId,
        userId: "user-1",
        runtimeKind: "local_agent",
        transport: "mqtt",
        status: "offline",
        trusted: true,
        defaultPermissions: { read: true, write: true, shell: false, gui: false },
        firstSeenAt: now,
        createdAt: now,
        updatedAt: now,
      },
      credential: {
        id: credentialId,
        userId: "user-1",
        deviceId,
        method: "device_key",
        transport: "mqtt",
        brokerCredentialId: "broker-credential-1",
        activationStatus: "pending",
        keyHash: "key-hash",
        keyPrefix: "prefix",
        scopes: ["local_agent.connect"],
        createdByEnrollmentId: enrollmentId,
        createdAt: now,
        updatedAt: now,
      },
    });

    expect(result?.enrollment.status).to.equal("consumed");
    expect(result?.enrollment.deviceId).to.equal(deviceId);
    expect(await knexClient("connected_devices").where({ id: deviceId }).first()).to.exist;
    expect(await knexClient("connected_device_credentials").where({ id: credentialId }).first()).to.exist;
  });

  it("attaches committed artifact media to the canonical source event", async () => {
    const now = new Date("2026-08-26T12:00:00.000Z");
    const sourceEventId = "62466ccd-f071-4dd9-b1e4-f8e28c52a9fb";
    await createDevice("device-1", "user-1", now);
    await dao.createEvent({
      id: "event-1",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      eventType: "sensor.camera.snapshot",
      sourceEventId,
      ingressTransport: "mqtt",
      severity: "info",
      payload: { width: 1280, uploaded: false },
      occurredAt: now,
      receivedAt: now,
    });

    const updated = await dao.attachMediaToEvent({
      deviceId: "device-1",
      sourceEventId,
      mediaId: "media-1",
      contentType: "image/jpeg",
      size: 42,
    });

    expect(updated?.payload).to.deep.equal({
      width: 1280,
      uploaded: true,
      mediaId: "media-1",
      mimeType: "image/jpeg",
      fileSize: 42,
    });
    expect((await dao.findEventBySourceId("device-1", sourceEventId))?.payload).to.deep.equal(updated?.payload);
  });

  it("atomically increments enrollment failures and locks at the threshold", async () => {
    const now = new Date("2026-08-01T12:00:00.000Z");
    await dao.createEnrollment({
      id: "00000000-0000-4000-8000-000000000022",
      userId: "user-1",
      status: "pending",
      runtimeKind: "local_agent",
      requestedTransport: "local_agent_websocket",
      userCodeHash: "hash",
      userCodeLookupHash: "lookup-2",
      redeemAttemptCount: 0,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    });

    const first = await dao.recordEnrollmentRedeemAttempt({
      enrollmentId: "00000000-0000-4000-8000-000000000022",
      attemptedAt: now,
      maximumAttempts: 2,
    });
    const second = await dao.recordEnrollmentRedeemAttempt({
      enrollmentId: "00000000-0000-4000-8000-000000000022",
      attemptedAt: new Date(now.getTime() + 1),
      maximumAttempts: 2,
    });

    expect(first?.redeemAttemptCount).to.equal(1);
    expect(second?.redeemAttemptCount).to.equal(2);
    expect(second?.lockedAt).to.be.instanceOf(Date);
    expect(await dao.recordEnrollmentRedeemAttempt({
      enrollmentId: "00000000-0000-4000-8000-000000000022",
      attemptedAt: new Date(now.getTime() + 2),
      maximumAttempts: 2,
    })).to.be.null;
  });

  async function createDevice(id: string, userId: string, now: Date): Promise<void> {
    await dao.createDevice({
      id,
      userId,
      label: id,
      runtimeKind: "local_agent",
      status: "online",
      trusted: true,
      defaultPermissions: { read: true, write: true, shell: true, gui: true },
      firstSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  async function createEvent(
    id: string,
    userId: string,
    deviceId: string,
    severity: "info" | "warn" | "error",
    receivedAt: string,
    payload?: Record<string, unknown>,
    occurredAt = receivedAt,
  ): Promise<void> {
    await dao.createEvent({
      id,
      userId,
      deviceId,
      sessionId: `session-${id}`,
      eventType: `device.${severity}`,
      ingressTransport: "local_agent_websocket",
      severity,
      payload,
      occurredAt: new Date(occurredAt),
      receivedAt: new Date(receivedAt),
    });
  }
});
