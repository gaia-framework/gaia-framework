import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { DeviceEventDeliveryManager, validateDeviceEventDescriptors } from "./DeviceEventDeliveryManager.js";
import type { DeviceEventDescriptor, DeviceEventEnvelope } from "./types.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("DeviceEventDeliveryManager", () => {
  it("requires a bounded maximum age for reliable descriptors", () => {
    assert.throws(() => validateDeviceEventDescriptors([
      descriptor("sensor.temperature", "latest_state"),
    ]), /requires maximumAgeMs/);
    assert.throws(() => validateDeviceEventDescriptors([
      descriptor("sensor.motion", "durable_event", 24 * 60 * 60 * 1_000 + 1),
    ]), /requires maximumAgeMs/);
    assert.deepEqual(validateDeviceEventDescriptors([
      descriptor("sensor.motion", "durable_event", 120_000),
    ])[0]?.delivery, { mode: "durable_event", maximumAgeMs: 120_000 });
  });

  it("coalesces latest state and sends only the newest value after reconnect", () => {
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.temperature", "latest_state", 120_000)],
    });
    assert.equal(manager.emit({ event: "sensor.temperature", streamKey: "ambient", payload: { value: 21 } }), true);
    assert.equal(manager.emit({ event: "sensor.temperature", streamKey: "ambient", payload: { value: 22 } }), true);

    const sent: DeviceEventEnvelope[] = [];
    manager.connect(event => { sent.push(event); return true; });

    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]?.payload, { value: 22 });
    manager.acknowledge({ sourceEventId: sent[0]!.sourceEventId, status: "accepted" });
    assert.equal(manager.getHealth().pendingCount, 0);
    manager.stop();
  });

  it("resends an unacknowledged durable event with the same source ID", async () => {
    const metrics: string[] = [];
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.motion", "durable_event", 120_000)],
      storageDirectory: temporaryDirectory(),
      acknowledgmentTimeoutMs: 100,
      maximumRetryDelayMs: 1_000,
      onMetric: metric => metrics.push(metric),
    });
    const sent: DeviceEventEnvelope[] = [];
    manager.connect(event => { sent.push(event); return true; });

    assert.equal(manager.emit({ event: "sensor.motion", payload: { active: true } }), true);
    await waitUntil(() => sent.length >= 2, 750);

    assert.equal(sent[0]?.sourceEventId, sent[1]?.sourceEventId);
    manager.acknowledge({ sourceEventId: sent[0]!.sourceEventId, status: "accepted" });
    assert.equal(manager.getHealth().pendingCount, 0);
    assert.deepEqual(metrics, ["queued", "resent", "acknowledged"]);
    manager.stop();
  });

  it("resolves a tracked durable event only after the authoritative acknowledgment", async () => {
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.camera.snapshot", "durable_event", 600_000)],
      storageDirectory: temporaryDirectory(),
    });
    const sent: DeviceEventEnvelope[] = [];
    manager.connect(event => { sent.push(event); return true; });

    const receipt = manager.emitTracked({ event: "sensor.camera.snapshot", payload: { width: 1280 } });
    assert.equal(receipt.queued, true);
    assert.equal(sent[0]?.sourceEventId, receipt.sourceEventId);
    manager.acknowledge({ sourceEventId: receipt.sourceEventId, status: "accepted" });

    assert.equal(await receipt.acknowledgment, "accepted");
    assert.equal(manager.getHealth().pendingCount, 0);
    manager.stop();
  });

  it("keeps one latest-state value in flight and sends only the newest replacement after acknowledgment", async () => {
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.temperature", "latest_state", 120_000)],
      acknowledgmentTimeoutMs: 5_000,
    });
    const sent: DeviceEventEnvelope[] = [];
    manager.connect(event => { sent.push(event); return true; });

    const first = manager.emitTracked({ event: "sensor.temperature", streamKey: "ambient", payload: { value: 21 } });
    const replaced = manager.emitTracked({ event: "sensor.temperature", streamKey: "ambient", payload: { value: 22 } });
    const newest = manager.emitTracked({ event: "sensor.temperature", streamKey: "ambient", payload: { value: 23 } });

    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]?.payload, { value: 21 });
    assert.equal(await replaced.acknowledgment, "expired");

    manager.acknowledge({ sourceEventId: first.sourceEventId, status: "accepted" });
    assert.equal(await first.acknowledgment, "accepted");
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1]?.payload, { value: 23 });

    manager.acknowledge({ sourceEventId: newest.sourceEventId, status: "accepted" });
    assert.equal(await newest.acknowledgment, "accepted");
    assert.equal(manager.getHealth().pendingCount, 0);
    manager.stop();
  });

  it("supersedes unsettled latest-state publications and ignores their late acknowledgments", async () => {
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.temperature", "latest_state", 120_000)],
      acknowledgmentTimeoutMs: 5_000,
    });
    const started: DeviceEventEnvelope[] = [];
    const aborted: string[] = [];
    const settlements = new Map<string, () => void>();
    manager.connect((event, signal) => new Promise<boolean>((resolve, reject) => {
      started.push(event);
      settlements.set(event.sourceEventId, () => resolve(true));
      signal.addEventListener("abort", () => {
        aborted.push(event.sourceEventId);
        reject(signal.reason ?? new Error("superseded"));
      }, { once: true });
    }));

    const first = manager.emitTracked({ event: "sensor.temperature", streamKey: "ambient", payload: { value: 21 } });
    const second = manager.emitTracked({ event: "sensor.temperature", streamKey: "ambient", payload: { value: 22 } });
    const newest = manager.emitTracked({ event: "sensor.temperature", streamKey: "ambient", payload: { value: 23 } });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(started.map(event => event.payload), [{ value: 21 }, { value: 22 }, { value: 23 }]);
    assert.deepEqual(aborted, [first.sourceEventId, second.sourceEventId]);
    assert.equal(await first.acknowledgment, "expired");
    assert.equal(await second.acknowledgment, "expired");

    manager.acknowledge({ sourceEventId: first.sourceEventId, status: "accepted" });
    assert.equal(manager.getHealth().pendingCount, 1);

    settlements.get(newest.sourceEventId)?.();
    await new Promise(resolve => setImmediate(resolve));
    manager.acknowledge({ sourceEventId: newest.sourceEventId, status: "accepted" });
    assert.equal(await newest.acknowledgment, "accepted");
    assert.equal(manager.getHealth().pendingCount, 0);
    manager.stop();
  });

  it("settles tracked best-effort events from the publish attempt", async () => {
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.debug", "best_effort")],
    });
    manager.connect(() => true);

    const accepted = manager.emitTracked({ event: "sensor.debug", payload: { ready: true } });
    assert.equal(accepted.queued, true);
    assert.equal(await accepted.acknowledgment, "accepted");

    manager.disconnect();
    const rejected = manager.emitTracked({ event: "sensor.debug", payload: { ready: false } });
    assert.equal(rejected.queued, false);
    assert.equal(await rejected.acknowledgment, "rejected");
    manager.stop();
  });

  it("settles outstanding tracked acknowledgments when stopping", async () => {
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.temperature", "latest_state", 120_000)],
    });
    const receipt = manager.emitTracked({ event: "sensor.temperature", payload: { value: 22 } });

    manager.stop();

    assert.equal(await receipt.acknowledgment, "rejected");
  });

  it("persists a durable event before sending and recovers it after restart", () => {
    const storageDirectory = temporaryDirectory();
    const descriptors = [descriptor("sensor.motion", "durable_event", 120_000)];
    const first = new DeviceEventDeliveryManager({ descriptors, storageDirectory });
    assert.equal(first.emit({ event: "sensor.motion", payload: { active: true } }), true);
    const files = fs.readdirSync(storageDirectory);
    assert.equal(files.length, 1);
    if (process.platform !== "win32") {
      assert.equal(fileMode(path.join(storageDirectory, files[0]!)), 0o600);
    }
    first.stop();

    const recovered = new DeviceEventDeliveryManager({ descriptors, storageDirectory });
    const sent: DeviceEventEnvelope[] = [];
    recovered.connect(event => { sent.push(event); return true; });
    assert.equal(sent.length, 1);
    recovered.acknowledge({ sourceEventId: sent[0]!.sourceEventId, status: "duplicate" });
    assert.deepEqual(fs.readdirSync(storageDirectory), []);
    recovered.stop();
  });

  it("rejects a new durable event instead of evicting an unexpired occurrence", () => {
    const failures: string[] = [];
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("button.pressed", "durable_event", 300_000)],
      storageDirectory: temporaryDirectory(),
      maximumPendingEvents: 1,
      onFailure: reason => failures.push(reason),
    });
    assert.equal(manager.emit({ event: "button.pressed", payload: { button: 1 } }), true);
    assert.equal(manager.emit({ event: "button.pressed", payload: { button: 2 } }), false);
    assert.deepEqual(failures, ["overflow"]);
    assert.equal(manager.getHealth().pendingCount, 1);
    assert.equal(manager.getHealth().overflowed, true);
    manager.stop();
  });

  it("removes malformed records without exposing their content", () => {
    const storageDirectory = temporaryDirectory();
    fs.writeFileSync(path.join(storageDirectory, "bad.json"), "{not-json", { mode: 0o600 });
    const failures: string[] = [];
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.motion", "durable_event", 120_000)],
      storageDirectory,
      onFailure: reason => failures.push(reason),
    });
    assert.deepEqual(failures, ["corrupt_record"]);
    assert.deepEqual(fs.readdirSync(storageDirectory), []);
    manager.stop();
  });

  it("removes an abandoned atomic-write temporary record on startup", () => {
    const storageDirectory = temporaryDirectory();
    const temporaryName = "10000000-0000-4000-8000-000000000001.json.1234.abcdef123456.tmp";
    fs.writeFileSync(path.join(storageDirectory, temporaryName), "partial", { mode: 0o600 });

    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.motion", "durable_event", 120_000)],
      storageDirectory,
    });

    assert.deepEqual(fs.readdirSync(storageDirectory), []);
    manager.stop();
  });

  it("removes a recovered event that is no longer advertised as durable", () => {
    const storageDirectory = temporaryDirectory();
    const initial = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.motion", "durable_event", 120_000)],
      storageDirectory,
    });
    assert.equal(initial.emit({ event: "sensor.motion" }), true);
    initial.stop();

    const failures: string[] = [];
    const recovered = new DeviceEventDeliveryManager({
      descriptors: [],
      storageDirectory,
      onFailure: reason => failures.push(reason),
    });

    assert.deepEqual(failures, ["descriptor_removed"]);
    assert.deepEqual(fs.readdirSync(storageDirectory), []);
    recovered.stop();
  });

  it("reports descriptor removal when a pending event policy changes", () => {
    const storageDirectory = temporaryDirectory();
    const failures: string[] = [];
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.motion", "durable_event", 120_000)],
      storageDirectory,
      onFailure: reason => failures.push(reason),
    });
    assert.equal(manager.emit({ event: "sensor.motion" }), true);

    manager.updateDescriptors([
      descriptor("sensor.motion", "best_effort"),
    ]);

    assert.deepEqual(failures, ["descriptor_removed"]);
    assert.equal(manager.getHealth().pendingCount, 0);
    assert.deepEqual(fs.readdirSync(storageDirectory), []);
    manager.stop();
  });

  it("rejects non-JSON payloads before creating a durable outbox record", () => {
    const storageDirectory = temporaryDirectory();
    const manager = new DeviceEventDeliveryManager({
      descriptors: [descriptor("sensor.motion", "durable_event", 120_000)],
      storageDirectory,
    });
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    assert.throws(
      () => manager.emit({ event: "sensor.motion", payload: circular }),
      /JSON serializable/,
    );
    assert.deepEqual(fs.readdirSync(storageDirectory), []);
    manager.stop();
  });
});

function descriptor(
  event: string,
  mode: "best_effort" | "latest_state" | "durable_event",
  maximumAgeMs?: number,
): DeviceEventDescriptor {
  return {
    event,
    capability: "sensor",
    capabilityLabel: "Sensor",
    label: event,
    delivery: { mode, ...(maximumAgeMs === undefined ? {} : { maximumAgeMs }) },
  };
}

function temporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-device-events-"));
  fs.chmodSync(directory, 0o700);
  temporaryDirectories.push(directory);
  return directory;
}

function fileMode(filePath: string): number {
  return fs.statSync(filePath).mode & 0o777;
}

async function waitUntil(assertion: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!assertion()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for device event retry");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
