import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  canonicalizeRealtimeMediaStart,
  type RealtimeMediaLeaseControlMessage,
  type RealtimeMediaStartControlMessage,
  type RealtimeMediaStopControlMessage,
} from "@gaia-framework/connected-device-protocol";
import { RealtimeMediaPublisherError } from "./types.js";
import type { DeviceRealtimeMediaChannel } from "../transport/ConnectedDeviceRuntimeTransport.js";
import { DeviceRealtimeMediaManager } from "./DeviceRealtimeMediaManager.js";
import type { RealtimeMediaPublisherCloseResult, RealtimeMediaRuntimeSource } from "./types.js";

function createHarness(options: {
  rejectStopAcknowledgment?: boolean;
  journalStorageDirectory?: string;
  fixedExpiresAt?: string;
  startFailure?: Error;
} = {}) {
  let startHandler: (message: RealtimeMediaStartControlMessage) => void | Promise<void> = () => {};
  let leaseHandler: (message: RealtimeMediaLeaseControlMessage) => void | Promise<void> = () => {};
  let stopHandler: (message: RealtimeMediaStopControlMessage) => void | Promise<void> = () => {};
  const acknowledgments: string[] = [];
  const states: string[] = [];
  const stateReasons: Array<string | undefined> = [];
  let starts = 0;
  let stops = 0;
  let restarts = 0;
  const publisherLeaseExpiries: string[] = [];
  let publisherStateHandler: ((state: "live" | "reconnecting", reason?: string) => void) | undefined;
  let resolveClosed!: (result: RealtimeMediaPublisherCloseResult) => void;
  const closed = new Promise<RealtimeMediaPublisherCloseResult>(resolve => { resolveClosed = resolve; });
  const channel: DeviceRealtimeMediaChannel = {
    onStart: handler => { startHandler = handler; },
    onLease: handler => { leaseHandler = handler; },
    onStop: handler => { stopHandler = handler; },
    sendStartAcknowledgment: async (_sessionId, _revision, _hash, status) => { acknowledgments.push(`start:${status}`); },
    sendState: async (_sessionId, _revision, state, reason) => {
      states.push(state);
      stateReasons.push(reason);
    },
    sendStopAcknowledgment: async (_sessionId, _revision, status) => {
      if (options.rejectStopAcknowledgment) throw new Error("control channel unavailable");
      acknowledgments.push(`stop:${status}`);
    },
  };
  const source: RealtimeMediaRuntimeSource = {
    descriptor: {
      sourceId: "camera-main",
      kinds: ["video"],
      publisherModes: ["whip"],
      profiles: [{ id: "video-720p15", kind: "video", codec: "h264", width: 1280, height: 720, framesPerSecond: 15 }],
    },
    start: async () => {
      starts += 1;
      if (options.startFailure) throw options.startFailure;
      return {
        closed,
        onState: handler => {
          publisherStateHandler = handler;
          return () => { publisherStateHandler = undefined; };
        },
        renewLease: leaseExpiresAt => { publisherLeaseExpiries.push(leaseExpiresAt); },
        restart: async () => { restarts += 1; },
        stop: async () => { stops += 1; resolveClosed({ state: "stopped" }); },
      };
    },
  };
  const manager = new DeviceRealtimeMediaManager(channel, [source], undefined, 10_000, options.journalStorageDirectory);
  const defaultExpiresAt = options.fixedExpiresAt ?? new Date(Date.now() + 5_000).toISOString();
  const start = (overrides: Partial<RealtimeMediaStartControlMessage["payload"]> = {}): Promise<void> => {
    const payload = {
      sessionId: "media-session-1",
      revision: 1,
      sourceId: "camera-main",
      profileId: "video-720p15",
      leaseExpiresAt: defaultExpiresAt,
      grant: {
        mode: "whip" as const,
        endpoint: "https://media.example.test/whip",
        bearerToken: "secret",
        expiresAt: defaultExpiresAt,
      },
      ...overrides,
    } satisfies Omit<RealtimeMediaStartControlMessage["payload"], "controlHash"> & Partial<Pick<RealtimeMediaStartControlMessage["payload"], "controlHash">>;
    const message: RealtimeMediaStartControlMessage = {
      type: "realtime_media_start",
      messageId: "start-1",
      sentAt: new Date().toISOString(),
      expiresAt: defaultExpiresAt,
      payload: {
        ...payload,
        controlHash: overrides.controlHash ?? createHash("sha256").update(canonicalizeRealtimeMediaStart(payload)).digest("hex"),
      },
    };
    return Promise.resolve(startHandler(message));
  };
  return {
    manager,
    start,
    lease: (message: RealtimeMediaLeaseControlMessage) => Promise.resolve(leaseHandler(message)),
    stop: (message: RealtimeMediaStopControlMessage) => Promise.resolve(stopHandler(message)),
    acknowledgments,
    states,
    stateReasons,
    get starts() { return starts; },
    get stops() { return stops; },
    get restarts() { return restarts; },
    publisherLeaseExpiries,
    publisherState: (state: "live" | "reconnecting", reason?: string) => publisherStateHandler?.(state, reason),
  };
}

test("reports a bounded publisher failure code without exposing arbitrary errors", async () => {
  const classified = createHarness({
    startFailure: new RealtimeMediaPublisherError("realtime_media_dependency_missing"),
  });
  await classified.start();
  assert.equal(classified.states.at(-1), "failed");
  assert.equal(classified.stateReasons.at(-1), "realtime_media_dependency_missing");

  const unclassified = createHarness({ startFailure: new Error("private provider detail") });
  await unclassified.start();
  assert.equal(unclassified.states.at(-1), "failed");
  assert.equal(unclassified.stateReasons.at(-1), "publisher_start_failed");
});

test("starts one publisher and deduplicates an identical start", async () => {
  const harness = createHarness();
  await harness.start();
  await harness.start();
  assert.equal(harness.starts, 1);
  assert.deepEqual(harness.acknowledgments, ["start:accepted", "start:duplicate"]);
  assert.deepEqual(harness.states.slice(0, 2), ["starting", "live"]);
  await harness.manager.stop();
});

test("rejects a conflicting active session without exposing its grant", async () => {
  const harness = createHarness();
  await harness.start();
  await harness.start({ sessionId: "media-session-2" });
  assert.equal(harness.starts, 1);
  assert.equal(harness.acknowledgments.at(-1), "start:conflict");
  await harness.manager.stop();
});

test("rejects a start whose canonical control hash does not match", async () => {
  const harness = createHarness();
  await harness.start({ controlHash: "a".repeat(64) });
  assert.equal(harness.starts, 0);
  assert.deepEqual(harness.acknowledgments, ["start:rejected"]);
});

test("keeps a stop tombstone so a delayed start cannot reopen the publisher", async () => {
  const harness = createHarness();
  await harness.stop({
    type: "realtime_media_stop",
    messageId: "stop-1",
    sentAt: new Date().toISOString(),
    payload: { sessionId: "media-session-1", revision: 2, reason: "user" },
  });
  await harness.start({ revision: 1 });
  assert.equal(harness.starts, 0);
  assert.deepEqual(harness.acknowledgments, ["stop:duplicate", "start:rejected"]);
});

test("rejects an old session after process restart without persisting its publisher grant", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "gaia-realtime-media-journal-"));
  try {
    const fixedExpiresAt = new Date(Date.now() + 5_000).toISOString();
    const first = createHarness({ journalStorageDirectory: directory, fixedExpiresAt });
    await first.start();
    await first.manager.stop();

    const restarted = createHarness({ journalStorageDirectory: directory, fixedExpiresAt });
    await restarted.start();
    assert.equal(restarted.starts, 0);
    assert.deepEqual(restarted.acknowledgments, ["start:rejected"]);

    await restarted.start({ sessionId: "media-session-2" });
    assert.equal(restarted.starts, 1);
    const entries = await readdir(directory);
    const contents = await Promise.all(entries.map(async entry => await readFile(path.join(directory, entry), "utf8")));
    assert.equal(contents.some(value => value.includes("secret") || value.includes("media.example.test")), false);
    if (process.platform !== "win32") {
      assert.equal((await stat(directory)).mode & 0o777, 0o700);
      assert.equal((await stat(path.join(directory, entries[0]!))).mode & 0o777, 0o600);
    }
    await restarted.manager.stop();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("stops a publisher when its authority lease expires", async () => {
  const harness = createHarness();
  await harness.start({ leaseExpiresAt: new Date(Date.now() + 40).toISOString() });
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(harness.stops, 1);
  assert.equal(harness.states.at(-1), "expired");
});

test("forwards bounded publisher reconnect state without opening another session", async () => {
  const harness = createHarness();
  await harness.start();
  harness.publisherState("reconnecting", "publisher_interrupted");
  harness.publisherState("live");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(harness.starts, 1);
  assert.deepEqual(harness.states.slice(-2), ["reconnecting", "live"]);
  await harness.manager.stop();
});

test("forces one bounded publisher restart when provider reconciliation reports it absent", async () => {
  const harness = createHarness();
  await harness.start();
  const lease: RealtimeMediaLeaseControlMessage = {
    type: "realtime_media_lease",
    messageId: "lease-restart",
    sentAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 5_000).toISOString(),
    payload: {
      sessionId: "media-session-1",
      revision: 1,
      leaseExpiresAt: new Date(Date.now() + 5_000).toISOString(),
      restartPublisher: true,
    },
  };
  await harness.lease(lease);
  await harness.lease({ ...lease, messageId: "lease-restart-duplicate" });
  assert.equal(harness.restarts, 1);
  assert.deepEqual(harness.publisherLeaseExpiries, [lease.payload.leaseExpiresAt, lease.payload.leaseExpiresAt]);
  assert.equal(harness.states.at(-1), "reconnecting");
  await harness.manager.stop();
});

test("ignores an expired lease control without extending publisher authority", async () => {
  const harness = createHarness();
  await harness.start({ leaseExpiresAt: new Date(Date.now() + 80).toISOString() });
  await harness.lease({
    type: "realtime_media_lease",
    messageId: "expired-lease",
    sentAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() - 1_000).toISOString(),
    payload: {
      sessionId: "media-session-1",
      revision: 2,
      leaseExpiresAt: new Date(Date.now() + 5_000).toISOString(),
    },
  });
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.deepEqual(harness.publisherLeaseExpiries, []);
  assert.equal(harness.stops, 1);
  assert.equal(harness.states.at(-1), "expired");
});

test("completes local stop cleanup when the control channel disconnects before acknowledgment", async () => {
  const harness = createHarness({ rejectStopAcknowledgment: true });
  await harness.start();
  await assert.doesNotReject(() => harness.stop({
    type: "realtime_media_stop",
    messageId: "stop-disconnected",
    sentAt: new Date().toISOString(),
    payload: { sessionId: "media-session-1", revision: 2, reason: "user" },
  }));
  assert.equal(harness.stops, 1);
});
