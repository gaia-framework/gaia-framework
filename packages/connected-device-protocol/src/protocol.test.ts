import assert from "node:assert/strict";
import test from "node:test";
import {
  buildConnectedDeviceMqttTopics,
  buildGatewaySubscription,
  buildRealtimeMediaLeaseControlMessage,
  decodeArtifactChunkFrame,
  decodeControlMessage,
  encodeArtifactChunkFrame,
  encodeControlMessage,
  normalizeMqttTopicRoot,
} from "./index.js";

const deviceId = "11111111-1111-4111-8111-111111111111";

test("builds normalized per-device MQTT topics", () => {
  const topics = buildConnectedDeviceMqttTopics("/GAIA/V1/", deviceId);
  assert.equal(topics.upEvents, `gaia/v1/devices/${deviceId}/up/events`);
  assert.equal(topics.downCommands, `gaia/v1/devices/${deviceId}/down/commands`);
  assert.equal(topics.upRealtimeMedia, `gaia/v1/devices/${deviceId}/up/realtime-media`);
  assert.equal(topics.downRealtimeMedia, `gaia/v1/devices/${deviceId}/down/realtime-media`);
  assert.throws(() => normalizeMqttTopicRoot("gaia/+/v1"));
});

test("round trips strict realtime-media control messages", () => {
  const start = {
    type: "realtime_media_start" as const,
    messageId: "media-start-1",
    sentAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 30_000).toISOString(),
    payload: {
      sessionId: "media-session-1",
      revision: 1,
      sourceId: "camera-main",
      profileId: "video-720p15",
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      controlHash: "a".repeat(64),
      grant: {
        mode: "whip" as const,
        endpoint: "https://media.example.test/whip/session",
        bearerToken: "opaque-publisher-grant",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    },
  };
  const state = {
    type: "realtime_media_state" as const,
    messageId: "media-state-1",
    sentAt: new Date().toISOString(),
    payload: {
      sessionId: "media-session-1",
      revision: 1,
      state: "live" as const,
      observedAt: new Date().toISOString(),
    },
  };
  const lease = {
    type: "realtime_media_lease" as const,
    messageId: "media-lease-1",
    sentAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 30_000).toISOString(),
    payload: {
      sessionId: "media-session-1",
      revision: 2,
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      restartPublisher: true,
    },
  };
  assert.deepEqual(decodeControlMessage(encodeControlMessage(start)), start);
  assert.deepEqual(decodeControlMessage(encodeControlMessage(state)), state);
  assert.deepEqual(decodeControlMessage(encodeControlMessage(lease)), lease);
  assert.throws(() => encodeControlMessage({ ...start, payload: { ...start.payload, revision: 0 } }));
  assert.throws(() => decodeControlMessage(JSON.stringify({
    ...lease,
    payload: { ...lease.payload, restartPublisher: "yes" },
  })));
  assert.throws(() => decodeControlMessage(JSON.stringify({ ...state, payload: { ...state.payload, token: "leak" } })));
  assert.throws(() => encodeControlMessage({
    ...start,
    payload: { ...start.payload, grant: { ...start.payload.grant, bearerToken: "x".repeat(16_385) } },
  }));
});

test("builds a lease with matching envelope and publisher authority expiries", () => {
  const leaseExpiresAt = new Date(Date.now() + 60_000).toISOString();
  const lease = buildRealtimeMediaLeaseControlMessage({
    messageId: "media-lease-built-1",
    sentAt: new Date().toISOString(),
    sessionId: "media-session-built-1",
    revision: 3,
    leaseExpiresAt,
    restartPublisher: true,
  });

  assert.equal(lease.expiresAt, leaseExpiresAt);
  assert.equal(lease.payload.leaseExpiresAt, leaseExpiresAt);
  assert.deepEqual(decodeControlMessage(encodeControlMessage(lease)), lease);
});

test("builds deployment-scoped gateway subscriptions", () => {
  assert.equal(
    buildGatewaySubscription("gaia/v1", "gaia-event-grid-development"),
    "$share/gaia-event-grid-development/gaia/v1/devices/+/up/#",
  );
  assert.throws(() => buildGatewaySubscription("gaia/v1", "other/deployment"));
  assert.throws(() => buildGatewaySubscription("gaia/v1", "deployment+"));
});

test("round trips strict control messages", () => {
  const message = {
    type: "device_event_ack" as const,
    messageId: "message-1",
    sentAt: new Date().toISOString(),
    payload: {
      sourceEventId: "event-1",
      status: "accepted" as const,
    },
  };
  assert.deepEqual(decodeControlMessage(encodeControlMessage(message)), message);
  assert.throws(() => decodeControlMessage(JSON.stringify({ ...message, surprise: true })));
});

test("round trips hash-bound command cancellation and acknowledgment", () => {
  const cancellation = {
    type: "command_cancellation" as const,
    messageId: "cancel-1",
    sentAt: new Date().toISOString(),
    payload: { commandId: "command-1", commandHash: "a".repeat(64) },
  };
  const acknowledgment = {
    type: "command_cancellation_ack" as const,
    messageId: "cancel-ack-1",
    sentAt: new Date().toISOString(),
    payload: { commandId: "command-1", commandHash: "a".repeat(64), status: "applied" as const },
  };
  assert.deepEqual(decodeControlMessage(encodeControlMessage(cancellation)), cancellation);
  assert.deepEqual(decodeControlMessage(encodeControlMessage(acknowledgment)), acknowledgment);
  assert.throws(() => decodeControlMessage(JSON.stringify({ ...cancellation, payload: { commandId: "command-1" } })));
  assert.throws(() => decodeControlMessage(JSON.stringify({ ...acknowledgment, payload: { ...acknowledgment.payload, status: "unknown" } })));
});

test("binds offline presence to the exact runtime session", () => {
  const message = {
    type: "presence" as const,
    messageId: "presence-1",
    sentAt: new Date().toISOString(),
    payload: { state: "offline" as const, sessionId: "session-1" },
  };
  assert.deepEqual(decodeControlMessage(encodeControlMessage(message)), message);
  assert.throws(() => decodeControlMessage(JSON.stringify({
    ...message,
    payload: { state: "offline" },
  })));
  const historicalLastWill = {
    ...message,
    sentAt: new Date(Date.now() - (7 * 24 * 60 * 60 * 1_000)).toISOString(),
  };
  assert.deepEqual(decodeControlMessage(JSON.stringify(historicalLastWill)), historicalLastWill);
});

test("round trips artifact acceptance with a bounded transfer expiry", () => {
  const message = {
    type: "artifact_control" as const,
    messageId: "artifact-acceptance-1",
    sentAt: new Date().toISOString(),
    payload: {
      transferId: "transfer-1",
      status: "accept" as const,
      nextSequence: 0,
      receivedBytes: 0,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  };
  assert.deepEqual(decodeControlMessage(encodeControlMessage(message)), message);
});

test("round trips strict artifact cancellation", () => {
  const message = {
    type: "artifact_cancel" as const,
    messageId: "artifact-cancel-1",
    sentAt: new Date().toISOString(),
    payload: { transferId: "transfer-1" },
  };
  assert.deepEqual(decodeControlMessage(encodeControlMessage(message)), message);
  assert.throws(() => decodeControlMessage(JSON.stringify({
    ...message,
    payload: { ...message.payload, reason: "raw-provider-error" },
  })));
});

test("round trips a negotiated artifact chunk limit", () => {
  const message = {
    type: "capability_acceptance" as const,
    messageId: "capability-acceptance-1",
    sentAt: new Date().toISOString(),
    payload: {
      kind: "registered" as const,
      deviceId,
      features: ["artifact_transfer_v1" as const],
      artifactChunkBytes: 4_096,
    },
  };
  assert.deepEqual(decodeControlMessage(encodeControlMessage(message)), message);
  assert.throws(() => encodeControlMessage({
    ...message,
    payload: { ...message.payload, artifactChunkBytes: 1_024 },
  }));
});

test("round trips artifact chunk frames", () => {
  const frame = {
    transferId: "transfer-1",
    sequence: 3,
    offset: 1024,
    sha256: "a".repeat(64),
    bytes: new Uint8Array([1, 2, 3, 4]),
  };
  const decoded = decodeArtifactChunkFrame(encodeArtifactChunkFrame(frame));
  assert.deepEqual(decoded, frame);
});
