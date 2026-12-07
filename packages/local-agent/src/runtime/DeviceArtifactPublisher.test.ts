import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  decodeArtifactChunkFrame,
  type DeviceArtifactCancelControlMessage,
  type DeviceArtifactCompleteControlMessage,
  type DeviceArtifactControlMessage,
  type DeviceArtifactStartControlMessage,
} from "@gaia-framework/connected-device-protocol";
import type { DeviceArtifactChannel } from "../transport/ConnectedDeviceRuntimeTransport.js";
import { DeviceArtifactPublisher } from "./DeviceArtifactPublisher.js";

test("resumes a transfer after lost chunk and completion acknowledgments", async () => {
  const handlers: Array<(message: DeviceArtifactControlMessage) => void> = [];
  const receivedSequences: number[] = [];
  let startCount = 0;
  let committedOffset = 0;
  let nextSequence = 0;
  let droppedChunkAcknowledgment = false;
  let droppedCompletionAcknowledgment = false;
  const respond = (transferId: string, status: DeviceArtifactControlMessage["payload"]["status"], extra: Record<string, unknown> = {}) => {
    queueMicrotask(() => handlers.forEach(handler => handler({
      type: "artifact_control",
      messageId: crypto.randomUUID(),
      sentAt: new Date().toISOString(),
      payload: { transferId, status, ...extra },
    })));
  };
  const channel: DeviceArtifactChannel = {
    onControl: handler => void handlers.push(handler),
    sendControl: async message => {
      const transferId = message.payload.transferId;
      if (message.type === "artifact_start") {
        startCount += 1;
        respond(transferId, startCount === 1 ? "accept" : "resume", { nextSequence, receivedBytes: committedOffset });
        return;
      }
      if (!droppedCompletionAcknowledgment) {
        droppedCompletionAcknowledgment = true;
        return;
      }
      respond(transferId, "committed", { mediaId: "media-1", contentType: "image/png", size: committedOffset });
    },
    sendChunk: async frame => {
      const decoded = decodeArtifactChunkFrame(frame);
      receivedSequences.push(decoded.sequence);
      if (decoded.sequence === 1 && !droppedChunkAcknowledgment) {
        droppedChunkAcknowledgment = true;
        committedOffset += decoded.bytes.length;
        nextSequence += 1;
        return;
      }
      committedOffset += decoded.bytes.length;
      nextSequence += 1;
      respond(decoded.transferId, "chunk_ack", { nextSequence, receivedBytes: committedOffset });
    },
  };
  const data = new TextEncoder().encode("abcdefgh");
  const publisher = new DeviceArtifactPublisher({
    channel,
    inlineThresholdBytes: 0,
    chunkBytes: 4,
    acknowledgmentTimeoutMs: 5,
    reconnectDelayMs: 1,
    maximumReconnectAttempts: 3,
  });

  const result = await publisher.publish({
    purpose: "camera_snapshot",
    contentType: "image/png",
    data,
    size: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
    parent: { type: "command", id: "10000000-0000-4000-8000-000000000001" },
  });

  assert.deepEqual(result, { mediaId: "media-1", contentType: "image/png", size: 8 });
  assert.deepEqual(receivedSequences, [0, 1]);
  assert.equal(startCount, 3);
});

test("rejects a stream whose declared size does not match", async () => {
  const channel: DeviceArtifactChannel = {
    onControl: () => undefined,
    sendControl: async () => undefined,
    sendChunk: async () => undefined,
  };
  const publisher = new DeviceArtifactPublisher({ channel });
  const data = new Uint8Array([1, 2]);
  await assert.rejects(() => publisher.publish({
    purpose: "camera_snapshot",
    contentType: "image/png",
    data,
    size: 3,
    sha256: createHash("sha256").update(data).digest("hex"),
    parent: { type: "command", id: "10000000-0000-4000-8000-000000000001" },
  }), /size does not match/i);
});

test("resumes a spooled event transfer after a process restart without recapturing bytes", async () => {
  await verifyArtifactRecovery({ type: "event", id: "10000000-0000-4000-8000-000000000001" });
});

test("resumes snapshot publication for the stable command ID assigned to a device rule", async () => {
  await verifyArtifactRecovery({ type: "command", id: "10000000-0000-5000-8000-000000000001" });
});

async function verifyArtifactRecovery(parent: { type: "command" | "event"; id: string }): Promise<void> {
  const storageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-artifact-outbox-"));
  const data = new TextEncoder().encode("restart-safe-camera-bytes");
  let originalTransferId: string | undefined;
  const firstChannel: DeviceArtifactChannel = {
    onControl: () => undefined,
    sendControl: async message => {
      originalTransferId = message.payload.transferId;
    },
    sendChunk: async () => undefined,
  };
  const first = new DeviceArtifactPublisher({
    channel: firstChannel,
    storageDirectory,
    acknowledgmentTimeoutMs: 5,
    maximumReconnectAttempts: 0,
  });

  await assert.rejects(() => first.publish({
    purpose: "camera_snapshot",
    contentType: "image/jpeg",
    data,
    size: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
    parent,
  }), /timed out/i);
  assert.equal(fs.readdirSync(storageDirectory).length, 2);

  const handlers: Array<(message: DeviceArtifactControlMessage) => void> = [];
  let received = 0;
  const respond = (transferId: string, status: DeviceArtifactControlMessage["payload"]["status"], extra: Record<string, unknown> = {}) => {
    queueMicrotask(() => handlers.forEach(handler => handler({
      type: "artifact_control",
      messageId: crypto.randomUUID(),
      sentAt: new Date().toISOString(),
      payload: { transferId, status, ...extra },
    })));
  };
  const second = new DeviceArtifactPublisher({
    storageDirectory,
    channel: {
      onControl: handler => void handlers.push(handler),
      sendControl: async message => {
        assert.equal(message.payload.transferId, originalTransferId);
        if (message.type === "artifact_start") {
          respond(message.payload.transferId, "resume", { nextSequence: 0, receivedBytes: 0 });
        } else {
          respond(message.payload.transferId, "committed", {
            mediaId: "media-restarted",
            contentType: "image/jpeg",
            size: received,
          });
        }
      },
      sendChunk: async frame => {
        const decoded = decodeArtifactChunkFrame(frame);
        assert.equal(decoded.transferId, originalTransferId);
        received += decoded.bytes.length;
        respond(decoded.transferId, "chunk_ack", {
          nextSequence: decoded.sequence + 1,
          receivedBytes: received,
        });
      },
    },
  });

  assert.equal(await second.resumePending(), 1);
  assert.equal(received, data.length);
  assert.deepEqual(fs.readdirSync(storageDirectory), []);
  fs.rmSync(storageDirectory, { recursive: true, force: true });
}

test("sends small artifacts in one binary frame and chunks artifacts above the inline threshold", async () => {
  async function publish(size: number): Promise<number[]> {
    const handlers: Array<(message: DeviceArtifactControlMessage) => void> = [];
    const chunkSizes: number[] = [];
    let receivedBytes = 0;
    const respond = (transferId: string, status: DeviceArtifactControlMessage["payload"]["status"], extra: Record<string, unknown> = {}) => {
      queueMicrotask(() => handlers.forEach(handler => handler({
        type: "artifact_control",
        messageId: crypto.randomUUID(),
        sentAt: new Date().toISOString(),
        payload: { transferId, status, ...extra },
      })));
    };
    const publisher = new DeviceArtifactPublisher({
      inlineThresholdBytes: 4,
      chunkBytes: 8,
      channel: {
        onControl: handler => void handlers.push(handler),
        sendControl: async message => {
          if (message.type === "artifact_start") {
            respond(message.payload.transferId, "accept", { nextSequence: 0, receivedBytes: 0 });
          } else {
            respond(message.payload.transferId, "committed", {
              mediaId: "media-threshold",
              contentType: "application/octet-stream",
              size,
            });
          }
        },
        sendChunk: async frame => {
          const decoded = decodeArtifactChunkFrame(frame);
          chunkSizes.push(decoded.bytes.length);
          receivedBytes += decoded.bytes.length;
          respond(decoded.transferId, "chunk_ack", {
            nextSequence: decoded.sequence + 1,
            receivedBytes,
          });
        },
      },
    });
    const data = new Uint8Array(size).fill(1);
    await publisher.publish({
      purpose: "camera_snapshot",
      contentType: "application/octet-stream",
      data,
      size,
      sha256: createHash("sha256").update(data).digest("hex"),
      parent: { type: "command", id: "10000000-0000-4000-8000-000000000001" },
    });
    return chunkSizes;
  }

  assert.deepEqual(await publish(4), [4]);
  assert.deepEqual(await publish(9), [4, 4, 1]);
});

test("honors a smaller backend-negotiated artifact chunk limit", async () => {
  const handlers: Array<(message: DeviceArtifactControlMessage) => void> = [];
  const chunkSizes: number[] = [];
  let receivedBytes = 0;
  const respond = (transferId: string, status: DeviceArtifactControlMessage["payload"]["status"], extra: Record<string, unknown> = {}) => {
    queueMicrotask(() => handlers.forEach(handler => handler({
      type: "artifact_control",
      messageId: crypto.randomUUID(),
      sentAt: new Date().toISOString(),
      payload: { transferId, status, ...extra },
    })));
  };
  const publisher = new DeviceArtifactPublisher({
    inlineThresholdBytes: 32_768,
    chunkBytes: 8_192,
    channel: {
      onControl: handler => void handlers.push(handler),
      sendControl: async message => {
        if (message.type === "artifact_start") {
          respond(message.payload.transferId, "accept", { nextSequence: 0, receivedBytes: 0 });
        } else {
          respond(message.payload.transferId, "committed", {
            mediaId: "media-negotiated",
            contentType: "application/octet-stream",
            size: receivedBytes,
          });
        }
      },
      sendChunk: async frame => {
        const decoded = decodeArtifactChunkFrame(frame);
        chunkSizes.push(decoded.bytes.length);
        receivedBytes += decoded.bytes.length;
        respond(decoded.transferId, "chunk_ack", {
          nextSequence: decoded.sequence + 1,
          receivedBytes,
        });
      },
    },
  });
  publisher.setMaximumChunkBytes(4_096);
  const data = new Uint8Array(10_000).fill(1);

  await publisher.publish({
    purpose: "camera_snapshot",
    contentType: "application/octet-stream",
    data,
    size: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
    parent: { type: "command", id: "10000000-0000-4000-8000-000000000001" },
  });

  assert.deepEqual(chunkSizes, [4_096, 4_096, 1_808]);
});

test("cancels an in-flight transfer and removes its persisted outbox", async () => {
  const storageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-artifact-cancel-"));
  const handlers: Array<(message: DeviceArtifactControlMessage) => void> = [];
  const sentControls: Array<
    DeviceArtifactStartControlMessage | DeviceArtifactCompleteControlMessage | DeviceArtifactCancelControlMessage
  > = [];
  const controller = new AbortController();
  const publisher = new DeviceArtifactPublisher({
    storageDirectory,
    inlineThresholdBytes: 0,
    chunkBytes: 4,
    acknowledgmentTimeoutMs: 1_000,
    maximumReconnectAttempts: 3,
    channel: {
      onControl: handler => void handlers.push(handler),
      sendControl: async message => {
        sentControls.push(message);
        if (message.type === "artifact_start") {
          queueMicrotask(() => handlers.forEach(handler => handler({
            type: "artifact_control",
            messageId: crypto.randomUUID(),
            sentAt: new Date().toISOString(),
            payload: {
              transferId: message.payload.transferId,
              status: "accept",
              nextSequence: 0,
              receivedBytes: 0,
            },
          })));
        }
      },
      sendChunk: async () => {
        controller.abort();
      },
    },
  });
  const data = new TextEncoder().encode("cancel-me");

  await assert.rejects(() => publisher.publish({
    purpose: "camera_snapshot",
    contentType: "image/jpeg",
    data,
    size: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
    parent: { type: "command", id: "10000000-0000-4000-8000-000000000001" },
    signal: controller.signal,
  }), /canceled/i);

  assert.equal(sentControls.filter(message => message.type === "artifact_start").length, 1);
  assert.equal(sentControls.filter(message => message.type === "artifact_cancel").length, 1);
  assert.deepEqual(fs.readdirSync(storageDirectory), []);
  fs.rmSync(storageDirectory, { recursive: true, force: true });
});
