import { expect } from "chai";
import knex, { type Knex } from "knex";
import {
  down as downConnectedDevices,
  up as upConnectedDevices,
} from "./migrations/connected_devices/20260526000100_create_connected_devices_tables.js";
import {
  down as downEventEvaluationQueue,
  up as upEventEvaluationQueue,
} from "./migrations/connected_devices/20260728000300_add_device_event_evaluation_queue.js";

describe("add device event evaluation queue migration", () => {
  let knexClient: Knex;
  let migrationApplied: boolean;

  beforeEach(async () => {
    migrationApplied = false;
    knexClient = knex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
    await upConnectedDevices(knexClient);
  });

  afterEach(async () => {
    if (migrationApplied) {
      await downEventEvaluationQueue(knexClient);
    }
    await downConnectedDevices(knexClient);
    await knexClient.destroy();
  });

  it("reconciles existing duplicate watcher and effect attempts before adding uniqueness", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    await seedWatcherEvent(now);
    await knexClient("connected_device_event_watcher_executions").insert([
      watcherExecution("execution-pending", "pending", now),
      watcherExecution(
        "execution-success",
        "success",
        new Date(now.getTime() + 1_000),
      ),
    ]);
    await knexClient(
      "connected_device_event_watcher_effect_executions",
    ).insert([
      effectExecution(
        "effect-pending",
        "execution-pending",
        "pending",
        now,
      ),
      effectExecution(
        "effect-success",
        "execution-success",
        "success",
        new Date(now.getTime() + 1_000),
      ),
    ]);

    await upEventEvaluationQueue(knexClient);
    migrationApplied = true;

    const executions = await knexClient(
      "connected_device_event_watcher_executions",
    );
    const effects = await knexClient(
      "connected_device_event_watcher_effect_executions",
    );
    expect(executions).to.have.length(1);
    expect(executions[0]).to.include({
      id: "execution-success",
      status: "success",
    });
    expect(effects).to.have.length(1);
    expect(effects[0]).to.include({
      id: "effect-success",
      executionId: "execution-success",
      status: "success",
    });

    let duplicateError: unknown;
    try {
      await knexClient(
        "connected_device_event_watcher_executions",
      ).insert(watcherExecution("execution-duplicate", "pending", now));
    } catch (error) {
      duplicateError = error;
    }
    expect(duplicateError).to.be.instanceOf(Error);
  });

  async function seedWatcherEvent(now: Date): Promise<void> {
    await knexClient("connected_devices").insert({
      id: "device-1",
      userId: "user-1",
      runtimeKind: "local_agent",
      status: "online",
      trusted: true,
      defaultPermissions: JSON.stringify({
        read: true,
        write: true,
        shell: false,
        gui: false,
      }),
      firstSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await knexClient("connected_device_events").insert({
      id: "event-1",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      eventType: "device.motion",
      severity: "info",
      ingressTransport: "local_agent_websocket",
      occurredAt: now,
      receivedAt: now,
    });
    await knexClient("connected_device_event_watchers").insert({
      id: "watcher-1",
      userId: "user-1",
      name: "Watcher",
      enabled: true,
      deviceId: "device-1",
      eventType: "device.motion",
      cooldownSeconds: 300,
      failureBackoffSeconds: 60,
      hourlyAttemptLimit: 12,
      effects: JSON.stringify([]),
      attemptCount: 0,
      triggerCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  }

  function watcherExecution(id: string, status: string, createdAt: Date) {
    return {
      id,
      userId: "user-1",
      watcherId: "watcher-1",
      eventId: "event-1",
      deviceId: "device-1",
      status,
      createdAt,
    };
  }

  function effectExecution(
    id: string,
    executionId: string,
    status: string,
    startedAt: Date,
  ) {
    return {
      id,
      userId: "user-1",
      executionId,
      watcherId: "watcher-1",
      eventId: "event-1",
      deviceId: "device-1",
      effectId: "effect-1",
      effectType: "invoke_device_action",
      status,
      startedAt,
      completedAt: status === "success" ? startedAt : null,
    };
  }
});
