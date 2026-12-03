import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { IClientOptions, MqttClient } from "mqtt";
import {
  buildConnectedDeviceMqttTopics,
  decodeControlMessage,
  encodeControlMessage,
} from "@gaia-framework/connected-device-protocol";
import { createMqttDeviceTransport } from "./MqttDeviceTransport.js";
import { resolveAuthorizationGraceDeadline } from "./mqttAuthorizationGrace.js";
import { createMqttCertificateIdentity } from "./mqttCertificateIdentity.js";
import type { RuntimeDeviceCommand } from "./ConnectedDeviceRuntimeTransport.js";

interface PublishedMessage {
  topic: string;
  payload: Buffer;
  options: { qos?: number; retain?: boolean; properties?: { messageExpiryInterval?: number } };
}

class FakeMqttClient extends EventEmitter {
  connected = false;
  options = { reconnectPeriod: 1_000 };
  endCount = 0;
  readonly subscriptions: string[][] = [];
  readonly published: PublishedMessage[] = [];
  readonly removedOutgoingMessageIds: number[] = [];
  deferPublishes = false;
  subscribeHook?: (topics: string[]) => void;
  private nextMessageId = 1;

  subscribe(topics: Record<string, unknown>, callback: (error?: Error) => void): this {
    this.subscriptions.push(Object.keys(topics));
    this.subscribeHook?.(Object.keys(topics));
    callback();
    return this;
  }

  publish(
    topic: string,
    payload: Buffer,
    options: PublishedMessage["options"],
    callback: (error?: Error) => void,
  ): this {
    this.published.push({ topic, payload: Buffer.from(payload), options });
    if (this.deferPublishes) {
      this.emit("packetsend", { cmd: "publish", topic, payload: Buffer.from(payload), messageId: this.nextMessageId++ });
    } else {
      callback();
    }
    return this;
  }

  removeOutgoingMessage(messageId: number): this {
    this.removedOutgoingMessageIds.push(messageId);
    return this;
  }

  end(_force?: boolean, _options?: object, callback?: () => void): this {
    this.endCount += 1;
    this.connected = false;
    callback?.();
    return this;
  }

  connect(): void {
    this.connected = true;
    this.emit("connect", {});
  }
}

test("uses MQTT 5, exact device topics, and replays hello after reconnect", async () => {
  const client = new FakeMqttClient();
  let capturedOptions: IClientOptions | undefined;
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "11111111-1111-4111-8111-111111111111",
    sessionId: "session-1",
    clientId: "device-client",
    username: "device-user",
    password: "device-password",
    helloRetryMs: 50,
    clientFactory: (_url, options) => {
      capturedOptions = options;
      setImmediate(() => client.connect());
      return client as unknown as MqttClient;
    },
  });

  const session = await transport.connect();
  const connectivityChanges: boolean[] = [];
  session.lifecycle.onConnectivityChanged(connected => connectivityChanges.push(connected));
  assert.equal(capturedOptions?.protocolVersion, 5);
  assert.equal(capturedOptions?.clean, false);
  assert.equal(capturedOptions?.will?.retain, false);
  const will = decodeControlMessage(Buffer.from(capturedOptions!.will!.payload));
  assert.deepEqual(will.payload, { state: "offline", sessionId: "session-1" });
  assert.equal(capturedOptions?.properties?.sessionExpiryInterval, 3_600);
  assert.equal(capturedOptions?.properties?.receiveMaximum, 20);
  assert.equal(capturedOptions?.properties?.maximumPacketSize, 262_144);

  const topics = buildConnectedDeviceMqttTopics("gaia/v1", "11111111-1111-4111-8111-111111111111");
  assert.deepEqual(client.subscriptions[0]?.sort(), [
    topics.downControl,
    topics.downEventAcknowledgments,
    topics.downCommands,
    topics.downArtifactsControl,
    topics.downRealtimeMedia,
  ].sort());

  await session.lifecycle.sendHello({
    sessionId: "session-1",
    deviceId: "11111111-1111-4111-8111-111111111111",
    deviceName: "Pi",
    deviceKind: "raspberry_pi",
    identityMode: "standalone",
    transport: "mqtt",
    platform: "linux",
    allowedRoots: ["/tmp"],
    workingDirectory: "/tmp",
    permissions: { read: true, write: false, shell: false, gui: false },
    client: { kind: "local-agent", version: "1.0.0" },
    protocol: { version: 1, features: ["device_event_ack", "command_deduplication", "artifact_transfer_v1", "realtime_media_v1"] },
  });
  const initialHello = client.published.at(-1);
  assert.equal(initialHello?.topic, topics.upLifecycle);
  assert.equal(initialHello?.options.qos, 1);
  assert.equal(initialHello?.options.retain, false);
  assert.equal(decodeControlMessage(initialHello!.payload).type, "hello");

  client.connected = false;
  client.emit("close");
  client.emit("close");
  client.connect();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(connectivityChanges, [false, true]);
  assert.equal(decodeControlMessage(client.published.at(-1)!.payload).type, "hello");
  assert.equal(client.subscriptions.length, 2);

  const helloCountBeforeRetry = client.published.filter(message => decodeControlMessage(message.payload).type === "hello").length;
  await new Promise(resolve => setTimeout(resolve, 75));
  const helloCountAfterRetry = client.published.filter(message => decodeControlMessage(message.payload).type === "hello").length;
  assert.ok(helloCountAfterRetry > helloCountBeforeRetry, "Hello must retry until registration is acknowledged.");

  client.emit("message", topics.downControl, Buffer.from(encodeControlMessage({
    type: "capability_acceptance",
    messageId: randomControlId(),
    sentAt: new Date().toISOString(),
    payload: { kind: "registered", deviceId: "11111111-1111-4111-8111-111111111111" },
  })));
  const acknowledgedHelloCount = client.published.filter(message => decodeControlMessage(message.payload).type === "hello").length;
  await new Promise(resolve => setTimeout(resolve, 75));
  assert.equal(
    client.published.filter(message => decodeControlMessage(message.payload).type === "hello").length,
    acknowledgedHelloCount,
    "Registration acknowledgment must stop hello retries.",
  );
  await session.close();
  const gracefulPresence = decodeControlMessage(client.published.at(-1)!.payload);
  assert.equal(gracefulPresence.type, "presence");
  assert.deepEqual(gracefulPresence.payload, { state: "offline", sessionId: "session-1" });
});

test("decodes commands and rejects authoritative sends while disconnected", async () => {
  const client = new FakeMqttClient();
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "22222222-2222-4222-8222-222222222222",
    sessionId: "session-2",
    clientId: "device-client",
    username: "device-user",
    password: "device-password",
    clientFactory: () => {
      setImmediate(() => client.connect());
      return client as unknown as MqttClient;
    },
  });
  const session = await transport.connect();
  const topics = buildConnectedDeviceMqttTopics("gaia/v1", "22222222-2222-4222-8222-222222222222");
  const received = new Promise<RuntimeDeviceCommand>(resolve => {
    session.commands.onCommand(command => resolve(command));
  });
  session.lifecycle.onRegistered(() => {});
  client.emit("message", topics.downControl, Buffer.from(encodeControlMessage({
    type: "capability_acceptance",
    messageId: "registered-command-delivery",
    sentAt: new Date().toISOString(),
    payload: { kind: "registered", deviceId: "22222222-2222-4222-8222-222222222222" },
  })));
  client.emit("message", topics.downCommands, Buffer.from(encodeControlMessage({
    type: "command",
    messageId: "33333333-3333-4333-8333-333333333333",
    sentAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    payload: {
      commandId: "44444444-4444-4444-8444-444444444444",
      commandHash: "a".repeat(64),
      action: "lights_turn_on",
      arguments: { channel: 1 },
    },
  })));
  const command = await received;
  assert.equal(command.id, "44444444-4444-4444-8444-444444444444");
  assert.equal(command.action, "lights_turn_on");
  assert.deepEqual(command.payload, { channel: 1 });
  assert.equal(command.commandHash, "a".repeat(64));
  assert.equal(typeof command.expiresAt, "string");

  client.connected = false;
  await assert.rejects(
    session.commands.sendReceipt("44444444-4444-4444-8444-444444444444"),
    /disconnected/,
  );
  await session.close();
});

test("buffers subscribed downlinks until handlers are registered", async () => {
  const client = new FakeMqttClient();
  const topics = buildConnectedDeviceMqttTopics("gaia/v1", "77777777-7777-4777-8777-777777777777");
  client.subscribeHook = subscribedTopics => {
    if (!subscribedTopics.includes(topics.downCommands)) return;
    client.emit("message", topics.downCommands, Buffer.from(encodeControlMessage({
      type: "command",
      messageId: "88888888-8888-4888-8888-888888888888",
      sentAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      payload: {
        commandId: "99999999-9999-4999-8999-999999999999",
        commandHash: "b".repeat(64),
        action: "lights_turn_on",
        arguments: { channel: 7 },
      },
    })));
  };
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "77777777-7777-4777-8777-777777777777",
    sessionId: "session-7",
    clientId: "device-client",
    username: "device-user",
    password: "device-password",
    clientFactory: () => {
      setImmediate(() => client.connect());
      return client as unknown as MqttClient;
    },
  });

  const session = await transport.connect();
  const received = new Promise<RuntimeDeviceCommand>(resolve => {
    session.commands.onCommand(command => resolve(command));
  });
  session.lifecycle.onRegistered(() => {});
  client.emit("message", topics.downControl, Buffer.from(encodeControlMessage({
    type: "capability_acceptance",
    messageId: "registered-buffered-command",
    sentAt: new Date().toISOString(),
    payload: { kind: "registered", deviceId: "77777777-7777-4777-8777-777777777777" },
  })));

  const command = await received;
  assert.equal(command.id, "99999999-9999-4999-8999-999999999999");
  assert.equal(command.commandHash, "b".repeat(64));
  assert.deepEqual(command.payload, { channel: 7 });
  await session.close();
});

test("bounds the subscribed downlink backlog before handlers are registered", async () => {
  const client = new FakeMqttClient();
  const warnings: string[] = [];
  const topics = buildConnectedDeviceMqttTopics("gaia/v1", "77777777-7777-4777-8777-777777777778");
  client.subscribeHook = subscribedTopics => {
    if (!subscribedTopics.includes(topics.downCommands)) return;
    for (let index = 0; index <= 256; index += 1) {
      client.emit("message", topics.downCommands, Buffer.from(encodeControlMessage({
        type: "command",
        messageId: `message-${index}`,
        sentAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        payload: {
          commandId: `command-${index}`,
          commandHash: "c".repeat(64),
          action: "lights_turn_on",
          arguments: { channel: 7 },
        },
      })));
    }
  };
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "77777777-7777-4777-8777-777777777778",
    sessionId: "session-8",
    clientId: "device-client",
    username: "device-user",
    password: "device-password",
    logger: { info() {}, warn(message) { warnings.push(message); }, error() {} },
    clientFactory: () => {
      setImmediate(() => client.connect());
      return client as unknown as MqttClient;
    },
  });

  const session = await transport.connect();
  const received: string[] = [];
  session.commands.onCommand(command => { received.push(command.id); });
  session.lifecycle.onRegistered(() => {});
  client.emit("message", topics.downControl, Buffer.from(encodeControlMessage({
    type: "capability_acceptance",
    messageId: "registered-bounded-backlog",
    sentAt: new Date().toISOString(),
    payload: { kind: "registered", deviceId: "77777777-7777-4777-8777-777777777778" },
  })));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(received.length, 256);
  assert.equal(warnings.includes("MQTT startup downlink backlog exceeded; persisted delivery will retry"), true);
  await session.close();
});

test("replays buffered commands only after registration finishes", async () => {
  const client = new FakeMqttClient();
  const topics = buildConnectedDeviceMqttTopics("gaia/v1", "77777777-7777-4777-8777-777777777779");
  client.subscribeHook = subscribedTopics => {
    if (!subscribedTopics.includes(topics.downCommands)) return;
    client.emit("message", topics.downCommands, Buffer.from(encodeControlMessage({
      type: "command",
      messageId: "message-registered-gate",
      sentAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      payload: {
        commandId: "command-registered-gate",
        commandHash: "d".repeat(64),
        action: "lights_turn_on",
        arguments: { channel: 8 },
      },
    })));
  };
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "77777777-7777-4777-8777-777777777779",
    sessionId: "session-9",
    clientId: "device-client",
    username: "device-user",
    password: "device-password",
    clientFactory: () => {
      setImmediate(() => client.connect());
      return client as unknown as MqttClient;
    },
  });

  const session = await transport.connect();
  let releaseRegistration!: () => void;
  const received: string[] = [];
  const registrationHandled = new Promise<void>(resolve => { releaseRegistration = resolve; });
  session.lifecycle.onRegistered(async () => {
    await registrationHandled;
  });
  session.commands.onCommand(command => { received.push(command.id); });

  assert.deepEqual(received, []);
  client.emit("message", topics.downControl, Buffer.from(encodeControlMessage({
    type: "capability_acceptance",
    messageId: "registered-message",
    sentAt: new Date().toISOString(),
    payload: { kind: "registered", deviceId: "77777777-7777-4777-8777-777777777779" },
  })));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received, []);

  releaseRegistration();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received, ["command-registered-gate"]);
  await session.close();
});

test("drops buffered commands when registration closes the transport", async () => {
  const client = new FakeMqttClient();
  const topics = buildConnectedDeviceMqttTopics("gaia/v1", "77777777-7777-4777-8777-777777777780");
  client.subscribeHook = subscribedTopics => {
    if (!subscribedTopics.includes(topics.downCommands)) return;
    client.emit("message", topics.downCommands, Buffer.from(encodeControlMessage({
      type: "command",
      messageId: "message-registration-close",
      sentAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      payload: {
        commandId: "command-registration-close",
        commandHash: "e".repeat(64),
        action: "lights_turn_on",
        arguments: { channel: 9 },
      },
    })));
  };
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "77777777-7777-4777-8777-777777777780",
    sessionId: "session-10",
    clientId: "device-client",
    username: "device-user",
    password: "device-password",
    clientFactory: () => {
      setImmediate(() => client.connect());
      return client as unknown as MqttClient;
    },
  });

  const session = await transport.connect();
  const received: string[] = [];
  session.lifecycle.onRegistered(async () => {
    await session.close();
  });
  session.commands.onCommand(command => { received.push(command.id); });

  client.emit("message", topics.downControl, Buffer.from(encodeControlMessage({
    type: "capability_acceptance",
    messageId: "registered-close-message",
    sentAt: new Date().toISOString(),
    payload: { kind: "registered", deviceId: "77777777-7777-4777-8777-777777777780" },
  })));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(received, []);
});

test("rejects insecure certificate bypass and incomplete credentials", () => {
  assert.throws(() => createMqttDeviceTransport({
    brokerUrl: "mqtts://broker.example.com",
    deviceId: "device",
    sessionId: "session-1",
    clientId: "client",
    username: "user",
    password: "password",
    rejectUnauthorized: false,
  }), /certificate verification/);
  assert.throws(() => createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "device",
    sessionId: "session-1",
    clientId: "",
    username: "",
    password: "",
  }), /required/);
  assert.throws(() => createMqttDeviceTransport({
    brokerUrl: "mqtts://device:secret@broker.example.com",
    deviceId: "device",
    sessionId: "session-1",
    clientId: "client",
    username: "user",
    password: "password",
  }), /must not contain credentials/);
  assert.throws(() => createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "device",
    sessionId: "session-1",
    clientId: "client",
    username: "user",
    password: "password",
    helloRetryMs: 1,
  }), /hello retry interval/);
});

test("does not expose malformed control payloads or MQTT provider text", async () => {
  const client = new FakeMqttClient();
  const warnings: string[] = [];
  const protocolErrors: string[] = [];
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "66666666-6666-4666-8666-666666666666",
    sessionId: "session-6",
    clientId: "device-client",
    username: "device-user",
    password: "device-password",
    logger: { info() {}, warn(message) { warnings.push(message); }, error() {} },
    clientFactory: () => {
      setImmediate(() => client.connect());
      return client as unknown as MqttClient;
    },
  });
  const session = await transport.connect();
  session.lifecycle.onProtocolError(message => protocolErrors.push(message));
  const topics = buildConnectedDeviceMqttTopics("gaia/v1", "66666666-6666-4666-8666-666666666666");

  client.emit("message", topics.downCommands, Buffer.from('{"password":"must-not-be-logged"}'));
  client.emit("error", Object.assign(new Error("broker user must-not-be-logged"), { code: "ECONNRESET" }));

  assert.equal(JSON.stringify({ warnings, protocolErrors }).includes("must-not-be-logged"), false);
  assert.equal(protocolErrors.includes("MQTT transport unavailable: connection_reset"), true);
  await session.close();
});

test("bounds repeated reconnect failures and reports one sanitized recovery summary", async () => {
  const client = new FakeMqttClient();
  const warnings: string[] = [];
  const information: string[] = [];
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "88888888-8888-4888-8888-888888888888",
    sessionId: "session-8",
    clientId: "device-client",
    username: "device-user",
    password: "device-password",
    logger: { info(message) { information.push(message); }, warn(message) { warnings.push(message); }, error() {} },
    clientFactory: () => {
      setImmediate(() => client.connect());
      return client as unknown as MqttClient;
    },
  });
  const session = await transport.connect();
  const failures: string[] = [];
  session.lifecycle.onProtocolError(message => failures.push(message));

  client.emit("error", Object.assign(new Error("secret provider text"), { code: "ENETUNREACH" }));
  client.emit("error", Object.assign(new Error("different secret text"), { code: "ENETUNREACH" }));
  client.emit("error", Object.assign(new Error("more secret text"), { code: "ENETUNREACH" }));
  assert.deepEqual(failures, ["MQTT transport unavailable: network_unreachable"]);

  client.emit("connect", {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(information.some(message => message.includes("2 repeated failures suppressed")), true);
  assert.equal(JSON.stringify({ failures, information, warnings }).includes("secret"), false);
  await session.close();
});

test("stops reconnecting after a terminal MQTT credential rejection", async () => {
  const client = new FakeMqttClient();
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "99999999-9999-4999-8999-999999999999",
    sessionId: "session-9",
    clientId: "device-client",
    username: "device-user",
    password: "device-password",
    clientFactory: () => {
      setImmediate(() => client.connect());
      return client as unknown as MqttClient;
    },
  });
  const session = await transport.connect();
  const failures: string[] = [];
  let closedReason: string | undefined;
  session.lifecycle.onProtocolError(message => failures.push(message));
  session.onClose((_code, reason) => { closedReason = reason; });

  client.emit("error", Object.assign(new Error("provider credential details"), { reasonCode: 0x87 }));
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(failures, [
    "MQTT transport stopped: not_authorized; rotate or reenroll the device credential",
  ]);
  assert.equal(client.options.reconnectPeriod, 0);
  assert.equal(client.endCount, 1);
  assert.equal(closedReason, "MQTT transport stopped: not_authorized; rotate or reenroll the device credential");
  assert.equal(JSON.stringify(failures).includes("provider credential details"), false);
  await session.close();
});

test("allows a newly provisioned Event Grid certificate to connect after transient authorization propagation", async () => {
  const client = new FakeMqttClient();
  const identity = await createMqttCertificateIdentity();
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtts://example.eastus2-1.ts.eventgrid.azure.net:8883",
    deviceId: "99999999-9999-4999-8999-999999999998",
    sessionId: "session-event-grid-new",
    clientId: "gaia-device-99999999-9999-4999-8999-999999999998",
    authentication: {
      type: "x509_thumbprint",
      authenticationName: "99999999-9999-4999-8999-999999999998",
      certificatePem: identity.certificatePem,
      privateKeyPem: identity.privateKeyPem,
      provisionedAt: new Date().toISOString(),
    },
    connectTimeoutMs: 25,
    clientFactory: () => {
      setImmediate(() => {
        client.emit("error", Object.assign(new Error("event grid propagation"), { reasonCode: 0x87 }));
        setImmediate(() => client.connect());
      });
      return client as unknown as MqttClient;
    },
  });

  const session = await transport.connect();
  assert.equal(client.connected, true);
  await session.close();
});

test("rejects Event Grid authorization failures outside the provisioning grace window", async () => {
  const client = new FakeMqttClient();
  const identity = await createMqttCertificateIdentity();
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtts://example.eastus2-1.ts.eventgrid.azure.net:8883",
    deviceId: "99999999-9999-4999-8999-999999999997",
    sessionId: "session-event-grid-old",
    clientId: "gaia-device-99999999-9999-4999-8999-999999999997",
    authentication: {
      type: "x509_thumbprint",
      authenticationName: "99999999-9999-4999-8999-999999999997",
      certificatePem: identity.certificatePem,
      privateKeyPem: identity.privateKeyPem,
      provisionedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    },
    clientFactory: () => {
      setImmediate(() => client.emit("error", Object.assign(new Error("not authorized"), { reasonCode: 0x87 })));
      return client as unknown as MqttClient;
    },
  });

  await assert.rejects(transport.connect(), /not authorized/);
  assert.equal(client.endCount, 1);
});

test("does not extend Event Grid authorization grace for a future provisioning timestamp", async () => {
  const now = Date.parse("2026-08-29T12:00:00.000Z");
  const futureProvisionedAt = new Date(now + 60 * 60_000).toISOString();

  assert.equal(
    resolveAuthorizationGraceDeadline(futureProvisionedAt, now),
    now + 90_000,
  );
});

test("removes an unsettled QoS publication when latest state supersedes it", async () => {
  const client = new FakeMqttClient();
  const transport = createMqttDeviceTransport({
    brokerUrl: "mqtt://127.0.0.1:1883",
    deviceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    sessionId: "session-a",
    clientId: "device-client",
    username: "device-user",
    password: "device-password",
    clientFactory: () => {
      setImmediate(() => client.connect());
      return client as unknown as MqttClient;
    },
  });
  const session = await transport.connect();
  client.deferPublishes = true;
  const abort = new AbortController();
  const publication = session.events.send({
    event: "sensor.temperature",
    sourceEventId: "event-a",
    streamKey: "ambient",
    deliveryMode: "latest_state",
    severity: "info",
    occurredAt: new Date().toISOString(),
    payload: { value: 21 },
  }, abort.signal);
  abort.abort(new Error("superseded"));

  await assert.rejects(publication, /superseded/);
  assert.deepEqual(client.removedOutgoingMessageIds, [1]);
  client.deferPublishes = false;
  await session.close();
});

function randomControlId(): string {
  return "77777777-7777-4777-8777-777777777777";
}
