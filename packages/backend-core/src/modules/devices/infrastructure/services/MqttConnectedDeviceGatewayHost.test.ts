import { EventEmitter } from "node:events";
import { rejects } from "node:assert/strict";
import { expect } from "chai";
import sinon from "sinon";
import type { IClientOptions, MqttClient } from "mqtt";
import {
  buildConnectedDeviceMqttTopics,
  buildGatewaySubscription,
  decodeControlMessage,
  encodeControlMessage,
} from "@gaia-framework/connected-device-protocol";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { ConnectedDeviceCommand } from "../../domain/entities/ConnectedDevice.js";
import type { ConnectedDeviceMqttGatewayService } from "../../application/services/ConnectedDeviceMqttGatewayService.js";
import { MqttConnectedDeviceGatewayHost } from "./MqttConnectedDeviceGatewayHost.js";

const DEVICE_ID = "13a3dd0d-9915-4aad-9b93-ed61d96c3a18";
const TOPIC_ROOT = "gaia/v1";
const SUBSCRIPTION_GROUP = "gaia-gateway-tests";

class FakeMqttClient extends EventEmitter {
  connected = true;
  deferPublishCallbacks = false;
  subscribeError?: Error;
  readonly subscriptions: string[] = [];
  readonly publications: Array<{ topic: string; payload: Buffer; options: Record<string, unknown> }> = [];
  readonly publishCallbacks: Array<(error?: Error) => void> = [];

  subscribe(topic: string, _options: unknown, callback: (error?: Error) => void): this {
    this.subscriptions.push(topic);
    callback(this.subscribeError);
    return this;
  }

  publish(topic: string, payload: Buffer, options: Record<string, unknown>, callback: (error?: Error) => void): this {
    this.publications.push({ topic, payload, options });
    if (this.deferPublishCallbacks) this.publishCallbacks.push(callback);
    else callback();
    return this;
  }

  settlePublications(): void {
    for (const callback of this.publishCallbacks.splice(0)) callback();
  }

  end(_force: boolean, _options: unknown, callback: (error?: Error) => void): this {
    this.connected = false;
    callback();
    return this;
  }
}

describe("MqttConnectedDeviceGatewayHost", () => {
  let clock: sinon.SinonFakeTimers;
  let client: FakeMqttClient;
  let services: sinon.SinonStubbedInstance<ConnectedDeviceMqttGatewayService>;
  let logger: LoggerService;
  let host: MqttConnectedDeviceGatewayHost;
  let connectOptions: IClientOptions | undefined;

  beforeEach(() => {
    clock = sinon.useFakeTimers(new Date("2026-08-26T12:00:00.000Z"));
    client = new FakeMqttClient();
    services = {
      acceptHello: sinon.stub(),
      acceptHeartbeat: sinon.stub(),
      resolveActiveSession: sinon.stub(),
      acceptCapabilitySnapshot: sinon.stub(),
      acceptDisconnect: sinon.stub(),
      ingestEvent: sinon.stub(),
      leaseCommands: sinon.stub().resolves([]),
      leaseCommandCancellations: sinon.stub().resolves([]),
      markCommandCancellationDispatched: sinon.stub(),
      acceptCommandCancellationAcknowledgment: sinon.stub(),
      acceptCommandReceipt: sinon.stub(),
      acceptCommandResult: sinon.stub(),
      startArtifact: sinon.stub(),
      acceptArtifactChunk: sinon.stub(),
      completeArtifact: sinon.stub(),
      cancelArtifact: sinon.stub(),
      registerRealtimeMediaPublisher: sinon.stub().returns(() => undefined),
    } as unknown as sinon.SinonStubbedInstance<ConnectedDeviceMqttGatewayService>;
    logger = {
      debug: sinon.stub(),
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
    };
    host = new MqttConnectedDeviceGatewayHost({
      brokerUrl: "mqtts://broker.example.test:8883",
      topicRoot: TOPIC_ROOT,
      subscriptionGroup: SUBSCRIPTION_GROUP,
      clientId: "gaia-gateway-test",
      username: "gateway",
      password: "secret",
      keepAliveSeconds: 30,
      sessionExpirySeconds: 3_600,
      maximumPacketBytes: 262_144,
      artifactChunkBytes: 4_096,
      services,
      logger,
      clientFactory: (_url, options) => {
        connectOptions = options;
        return client as unknown as MqttClient;
      },
    });
  });

  afterEach(async () => {
    await host.stop();
    clock.restore();
    sinon.restore();
  });

  for (const seconds of [5, 180]) {
    it(`uses the media lease envelope's ${seconds}-second expiry for MQTT delivery`, async () => {
      await host.start();
      const publish = services.registerRealtimeMediaPublisher.firstCall.args[0];
      const expiresAt = new Date(Date.now() + seconds * 1_000).toISOString();
      await publish(DEVICE_ID, {
        type: "realtime_media_lease",
        messageId: "lease-1",
        sentAt: new Date().toISOString(),
        expiresAt,
        payload: { sessionId: "media-session-1", revision: 2, leaseExpiresAt: expiresAt },
      });
      expect(client.publications).to.have.length(1);
      expect(client.publications[0].options).to.deep.include({
        qos: 1, properties: { messageExpiryInterval: seconds },
      });
    });
  }

  it("retains bounded MQTT delivery for media stop messages without an expiry envelope", async () => {
    await host.start();
    const publish = services.registerRealtimeMediaPublisher.firstCall.args[0];
    await publish(DEVICE_ID, {
      type: "realtime_media_stop", messageId: "stop-1", sentAt: new Date().toISOString(),
      payload: { sessionId: "media-session-1", revision: 3 },
    });
    expect(client.publications[0].options).to.deep.include({
      qos: 1, properties: { messageExpiryInterval: 120 },
    });
  });

  it("connects with an ephemeral MQTT 5 session and restores its shared subscription", async () => {
    await host.start();

    expect(connectOptions?.protocolVersion).to.equal(5);
    expect(connectOptions?.clean).to.equal(true);
    expect(connectOptions?.rejectUnauthorized).to.equal(true);
    expect(connectOptions?.properties).to.deep.include({
      sessionExpiryInterval: 0,
      receiveMaximum: 100,
      maximumPacketSize: 262_144,
    });
    expect(client.subscriptions).to.deep.equal([buildGatewaySubscription(TOPIC_ROOT, SUBSCRIPTION_GROUP)]);
    expect(host.readiness()).to.deep.equal({ ready: true });

    client.connected = false;
    client.emit("close");
    expect(host.readiness()).to.deep.equal({ ready: false, reason: "broker_disconnected" });

    client.connected = true;
    client.emit("connect");
    await clock.tickAsync(0);
    expect(client.subscriptions).to.deep.equal([
      buildGatewaySubscription(TOPIC_ROOT, SUBSCRIPTION_GROUP),
      buildGatewaySubscription(TOPIC_ROOT, SUBSCRIPTION_GROUP),
    ]);
    expect(host.readiness()).to.deep.equal({ ready: true });
  });

  it("retains a provider session when clean start is explicitly disabled", async () => {
    host = new MqttConnectedDeviceGatewayHost({
      brokerUrl: "mqtts://broker.example.test:8883",
      topicRoot: TOPIC_ROOT,
      subscriptionGroup: SUBSCRIPTION_GROUP,
      clientId: "gaia-gateway-retained",
      username: "gateway",
      password: "secret",
      cleanStart: false,
      keepAliveSeconds: 30,
      sessionExpirySeconds: 3_600,
      maximumPacketBytes: 262_144,
      artifactChunkBytes: 4_096,
      services,
      logger,
      clientFactory: (_url, options) => {
        connectOptions = options;
        return client as unknown as MqttClient;
      },
    });

    await host.start();

    expect(connectOptions?.clean).to.equal(false);
    expect(connectOptions?.properties).to.deep.include({ sessionExpiryInterval: 3_600 });
  });

  it("closes the MQTT client when the initial shared subscription is rejected", async () => {
    client.subscribeError = new Error("subscription rejected");

    await rejects(host.start(), /subscription rejected/);

    expect(client.connected).to.equal(false);
    expect(host.readiness()).to.deep.equal({ ready: false, reason: "broker_start_failed" });
  });

  it("registers hello before accepting events and publishes GAIA acknowledgments", async () => {
    services.acceptHello.resolves({ sessionId: "session-1", deviceId: DEVICE_ID });
    services.resolveActiveSession.resolves("session-1");
    services.ingestEvent.resolves({ status: "duplicate" } as never);
    await host.start();
    const topics = buildConnectedDeviceMqttTopics(TOPIC_ROOT, DEVICE_ID);

    await (host as any).handleMessage(topics.upLifecycle, Buffer.from(encodeControlMessage({
      type: "hello",
      messageId: "hello-1",
      sentAt: new Date().toISOString(),
      protocol: { version: 1, features: ["device_event_ack", "command_deduplication"] },
      payload: { sessionId: "session-1" },
    })));
    const registration = client.publications
      .filter(item => item.topic === topics.downControl)
      .map(item => decodeControlMessage(item.payload))
      .at(-1);
    expect(registration?.type).to.equal("capability_acceptance");
    expect(registration?.payload).to.deep.include({ artifactChunkBytes: 4_096 });
    await (host as any).handleMessage(topics.upEvents, Buffer.from(encodeControlMessage({
      type: "device_event",
      messageId: "event-message-1",
      sentAt: new Date().toISOString(),
      payload: { sourceEventId: "event-1", event: "motion.detected" },
    })));

    sinon.assert.calledOnceWithExactly(services.ingestEvent, DEVICE_ID, "session-1", sinon.match({ sourceEventId: "event-1" }));
    const acknowledgment = client.publications
      .filter(item => item.topic === topics.downEventAcknowledgments)
      .map(item => decodeControlMessage(item.payload))
      .at(-1);
    expect(acknowledgment?.type).to.equal("device_event_ack");
    expect(acknowledgment?.payload).to.deep.include({ sourceEventId: "event-1", status: "duplicate" });
  });

  it("binds stale offline presence to its session and resolves current sessions from persistence", async () => {
    services.resolveActiveSession.resolves("session-current");
    services.ingestEvent.resolves({ status: "accepted" } as never);
    await host.start();
    const topics = buildConnectedDeviceMqttTopics(TOPIC_ROOT, DEVICE_ID);

    await (host as any).handleMessage(topics.upLifecycle, Buffer.from(encodeControlMessage({
      type: "presence",
      messageId: "presence-stale",
      sentAt: new Date().toISOString(),
      payload: { state: "offline", sessionId: "session-stale" },
    })));
    await (host as any).handleMessage(topics.upEvents, Buffer.from(encodeControlMessage({
      type: "device_event",
      messageId: "event-after-stale-presence",
      sentAt: new Date().toISOString(),
      payload: { sourceEventId: "event-current", event: "motion.detected" },
    })));

    sinon.assert.calledOnceWithExactly(services.acceptDisconnect, DEVICE_ID, "session-stale");
    sinon.assert.calledOnceWithExactly(services.resolveActiveSession, DEVICE_ID);
    sinon.assert.calledOnceWithExactly(
      services.ingestEvent,
      DEVICE_ID,
      "session-current",
      sinon.match({ sourceEventId: "event-current" }),
    );
  });

  it("recovers the active session from persistence after a gateway restart", async () => {
    services.resolveActiveSession.resolves("session-recovered");
    services.ingestEvent.resolves({ status: "accepted" } as never);
    await host.start();
    const topics = buildConnectedDeviceMqttTopics(TOPIC_ROOT, DEVICE_ID);

    await (host as any).handleMessage(topics.upEvents, Buffer.from(encodeControlMessage({
      type: "device_event",
      messageId: "event-message-recovered",
      sentAt: new Date().toISOString(),
      payload: { sourceEventId: "event-recovered", event: "motion.detected" },
    })));

    sinon.assert.calledOnceWithExactly(services.resolveActiveSession, DEVICE_ID);
    sinon.assert.calledOnceWithExactly(
      services.ingestEvent,
      DEVICE_ID,
      "session-recovered",
      sinon.match({ sourceEventId: "event-recovered" }),
    );
  });

  it("projects artifact acceptance onto the strict wire contract", async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    services.resolveActiveSession.resolves("session-recovered");
    services.startArtifact.resolves({
      status: "accept",
      nextSequence: 0,
      receivedBytes: 0,
      expiresAt,
      internalOnly: "must-not-reach-the-wire",
    } as never);
    await host.start();
    const topics = buildConnectedDeviceMqttTopics(TOPIC_ROOT, DEVICE_ID);

    await (host as any).handleMessage(topics.upArtifactsControl, Buffer.from(encodeControlMessage({
      type: "artifact_start",
      messageId: "artifact-start-1",
      sentAt: new Date().toISOString(),
      payload: {
        transferId: "artifact-transfer-1",
        purpose: "camera_snapshot",
        contentType: "image/jpeg",
        size: 100_000,
        sha256: "a".repeat(64),
        parent: { type: "event", id: "event-1" },
      },
    })));

    const acceptance = client.publications
      .filter(item => item.topic === topics.downArtifactsControl)
      .map(item => decodeControlMessage(item.payload))
      .at(-1);
    expect(acceptance?.type).to.equal("artifact_control");
    expect(acceptance?.payload).to.deep.equal({
      transferId: "artifact-transfer-1",
      status: "accept",
      nextSequence: 0,
      receivedBytes: 0,
      expiresAt,
    });
  });

  it("routes artifact cancellation through the authenticated MQTT session", async () => {
    services.resolveActiveSession.resolves("session-recovered");
    await host.start();
    const topics = buildConnectedDeviceMqttTopics(TOPIC_ROOT, DEVICE_ID);

    await (host as any).handleMessage(topics.upArtifactsControl, Buffer.from(encodeControlMessage({
      type: "artifact_cancel",
      messageId: "artifact-cancel-1",
      sentAt: new Date().toISOString(),
      payload: { transferId: "artifact-transfer-1" },
    })));

    sinon.assert.calledOnceWithExactly(
      services.cancelArtifact,
      DEVICE_ID,
      "session-recovered",
      "artifact-transfer-1",
    );
  });

  it("classifies rejected uplinks without logging provider messages or payloads", async () => {
    await host.start();
    const topics = buildConnectedDeviceMqttTopics(TOPIC_ROOT, DEVICE_ID);

    client.emit("message", topics.upLifecycle, Buffer.from('{"password":"must-not-be-logged"'));
    await clock.tickAsync(0);

    sinon.assert.calledOnce(logger.warn as sinon.SinonStub);
    const metadata = (logger.warn as sinon.SinonStub).firstCall.args[1] as Record<string, unknown>;
    expect(metadata).to.deep.include({
      category: "mqtt_uplink_rejected",
      channel: "lifecycle",
      messageType: "unknown",
      reason: "Error",
    });
    expect(JSON.stringify(metadata)).not.to.include("must-not-be-logged");
  });

  it("publishes cancellation and command leases without changing command IDs", async () => {
    const cancellation = command("cancel-command", "canceled");
    const pending = command("command-1", "pending");
    services.leaseCommandCancellations.resolves([cancellation]);
    services.leaseCommands.resolves([pending]);
    services.markCommandCancellationDispatched.resolves(true);
    await host.start();

    await clock.tickAsync(300);

    const messages = client.publications.map(item => decodeControlMessage(item.payload));
    const cancellationMessage = messages.find(message => message.type === "command_cancellation");
    const commandMessage = messages.find(message => message.type === "command");
    expect(cancellationMessage?.payload.commandId).to.equal("cancel-command");
    expect(cancellationMessage?.payload.commandHash).to.equal(cancellation.commandHash);
    expect(commandMessage?.payload.commandId).to.equal("command-1");
    expect(commandMessage?.payload.commandHash).to.equal(pending.commandHash);
    sinon.assert.calledOnceWithExactly(services.markCommandCancellationDispatched, "cancel-command");
    expect(client.publications.every(item => item.options.retain === false)).to.equal(true);
  });

  it("records a cancellation attempt before waiting for broker settlement", async () => {
    const cancellation = command("cancel-command", "canceled");
    services.leaseCommandCancellations.resolves([cancellation]);
    services.markCommandCancellationDispatched.resolves(true);
    client.deferPublishCallbacks = true;
    await host.start();

    await clock.tickAsync(300);

    sinon.assert.calledOnceWithExactly(services.markCommandCancellationDispatched, "cancel-command");
    expect(client.publishCallbacks).to.have.length(1);
    client.settlePublications();
    await clock.tickAsync(0);
  });

  it("routes a hash-bound device cancellation acknowledgment", async () => {
    await host.start();
    const topics = buildConnectedDeviceMqttTopics(TOPIC_ROOT, DEVICE_ID);
    client.emit("message", topics.upCommandResults, Buffer.from(encodeControlMessage({
      type: "command_cancellation_ack",
      messageId: "55555555-5555-4555-8555-555555555555",
      sentAt: new Date().toISOString(),
      payload: {
        commandId: "cancel-command",
        commandHash: "a".repeat(64),
        status: "applied",
      },
    })));
    await clock.tickAsync(1);

    sinon.assert.calledOnceWithExactly(services.acceptCommandCancellationAcknowledgment, DEVICE_ID, {
      commandId: "cancel-command",
      commandHash: "a".repeat(64),
      status: "applied",
    });
  });
});

function command(id: string, status: ConnectedDeviceCommand["status"]): ConnectedDeviceCommand {
  const now = new Date();
  return {
    id,
    userId: "user-1",
    deviceId: DEVICE_ID,
    action: "lights_turn_on",
    payload: { pin: 17 },
    requiredPermission: "write",
    transport: "mqtt",
    commandHash: "a".repeat(64),
    status,
    outcomeCertainty: "known",
    expiresAt: new Date(now.getTime() + 60_000),
    attemptCount: 1,
    createdAt: now,
    updatedAt: now,
  };
}
