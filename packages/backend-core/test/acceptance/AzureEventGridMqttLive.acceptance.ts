import { randomUUID } from "node:crypto";
import type { TokenCredential } from "@azure/core-auth";
import { AzureCliCredential } from "@azure/identity";
import mqtt, { type IClientOptions, type MqttClient } from "mqtt";
import {
  createMqttCertificateIdentity,
  createMqttCertificateProof,
  type MqttCertificateIdentity,
} from "@gaia-framework/local-agent";
import { AzureEventGridMqttCredentialProvisioner } from "../../src/modules/devices/infrastructure/services/AzureEventGridMqttCredentialProvisioner.js";

const TOKEN_SCOPE = "https://eventgrid.azure.net/.default";
const TOPIC_ROOT = "gaia/v1";
const TIMEOUT_MS = 15_000;
const CLIENT_PROPAGATION_TIMEOUT_MS = 90_000;

interface ProvisionedClient {
  deviceId: string;
  identity: MqttCertificateIdentity;
  brokerCredentialId: string;
}

async function main(): Promise<void> {
  const namespaceResourceId = requiredEnvironment("EVENT_GRID_NAMESPACE_RESOURCE_ID");
  const endpoint = normalizeEndpoint(requiredEnvironment("EVENT_GRID_MQTT_ENDPOINT"));
  const credential = new AzureCliCredential();
  const provisioner = new AzureEventGridMqttCredentialProvisioner({
    namespaceResourceId,
    publicBrokerUrl: endpoint,
    topicRoot: TOPIC_ROOT,
    certificateValidityDays: 90,
    credential,
  });
  const clients: ProvisionedClient[] = [];
  const connections: MqttClient[] = [];

  try {
    const first = await provisionClient(provisioner, clients);
    const second = await provisionClient(provisioner, clients);
    process.stdout.write("Provisioned two temporary Event Grid clients.\n");
    const firstConnection = await connectDevice(endpoint, first);
    process.stdout.write("Connected the first X.509 device client.\n");
    const secondConnection = await connectDevice(endpoint, second);
    process.stdout.write("Connected the second X.509 device client.\n");
    connections.push(firstConnection, secondConnection);
    const gateway = await connectGateway(endpoint, credential);
    process.stdout.write("Connected the Entra-authenticated gateway client.\n");
    connections.push(gateway);

    await subscribe(gateway, `${TOPIC_ROOT}/devices/+/up/#`);
    await subscribe(firstConnection, `${TOPIC_ROOT}/devices/${first.deviceId}/down/#`);
    await publishAndObserve(
      firstConnection,
      gateway,
      `${TOPIC_ROOT}/devices/${first.deviceId}/up/events`,
      Buffer.from("event-grid-uplink", "utf8"),
    );
    await publishAndObserve(
      gateway,
      firstConnection,
      `${TOPIC_ROOT}/devices/${first.deviceId}/down/control`,
      Buffer.from("event-grid-downlink", "utf8"),
    );

    await assertCrossDevicePublishDenied(
      firstConnection,
      gateway,
      `${TOPIC_ROOT}/devices/${second.deviceId}/up/events`,
    );

    const replacement = await createMqttCertificateIdentity(90);
    const rotationProof = createMqttCertificateProof("rotation", first.deviceId, replacement);
    const rotated = await provisioner.provision({
      deviceId: first.deviceId,
      enrollmentId: `rotation-${randomUUID()}`,
      certificateProof: rotationProof,
      certificateProofPurpose: "rotation",
      certificateProofBinding: first.deviceId,
      previousBrokerCredentialIds: [first.brokerCredentialId],
    });
    if (rotated.provider !== "azure_event_grid") throw new Error("Expected Event Grid rotation credential");
    const replacementClient: ProvisionedClient = {
      deviceId: first.deviceId,
      identity: replacement,
      brokerCredentialId: rotated.brokerCredentialId,
    };
    clients.push(replacementClient);
    const replacementConnection = await connectDevice(endpoint, replacementClient);
    connections.push(replacementConnection);
    await provisioner.revoke(first.brokerCredentialId);
    clients.splice(clients.indexOf(first), 1);
    await close(firstConnection);
    await assertConnectionEventuallyRejected(endpoint, first);
    await publishAndObserve(
      replacementConnection,
      gateway,
      `${TOPIC_ROOT}/devices/${first.deviceId}/up/events`,
      Buffer.from("event-grid-rotated", "utf8"),
    );

    await provisioner.revoke(replacementClient.brokerCredentialId);
    clients.splice(clients.indexOf(replacementClient), 1);
    await close(replacementConnection);
    await assertConnectionEventuallyRejected(endpoint, replacementClient);

    process.stdout.write("Azure Event Grid MQTT live acceptance passed.\n");
  } finally {
    await Promise.allSettled(connections.map(close));
    await Promise.allSettled(clients.map(client => provisioner.revoke(client.brokerCredentialId)));
  }
}

async function provisionClient(
  provisioner: AzureEventGridMqttCredentialProvisioner,
  tracked: ProvisionedClient[],
): Promise<ProvisionedClient> {
  const deviceId = randomUUID();
  const identity = await createMqttCertificateIdentity(90);
  const proof = createMqttCertificateProof("enrollment", `acceptance-${deviceId}`, identity);
  const result = await provisioner.provision({
    deviceId,
    enrollmentId: `acceptance-${deviceId}`,
    certificateProof: proof,
    certificateProofPurpose: "enrollment",
    certificateProofBinding: `acceptance-${deviceId}`,
  });
  if (result.provider !== "azure_event_grid") throw new Error("Expected Event Grid credential");
  const client = { deviceId, identity, brokerCredentialId: result.brokerCredentialId };
  tracked.push(client);
  return client;
}

async function connectDevice(endpoint: string, client: ProvisionedClient): Promise<MqttClient> {
  const deadline = Date.now() + CLIENT_PROPAGATION_TIMEOUT_MS;
  do {
    try {
      return await connect(endpoint, {
        clientId: `gaia-device-${client.deviceId}`,
        username: client.deviceId,
        cert: client.identity.certificatePem,
        key: client.identity.privateKeyPem,
      });
    } catch (error) {
      if (Date.now() >= deadline || !isNotAuthorized(error)) throw error;
      await delay(2_000);
    }
  } while (Date.now() < deadline);
  throw new Error("Event Grid MQTT client propagation timed out");
}

async function connectGateway(endpoint: string, credential: TokenCredential): Promise<MqttClient> {
  const token = await credential.getToken(TOKEN_SCOPE);
  if (!token?.token) throw new Error("Event Grid data-plane token unavailable");
  return connect(endpoint, {
    clientId: `gaia-event-grid-acceptance-${randomUUID()}`,
    properties: {
      authenticationMethod: "OAUTH2-JWT",
      authenticationData: Buffer.from(token.token, "utf8"),
    },
  });
}

function connect(endpoint: string, options: Partial<IClientOptions>): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(endpoint, {
      protocolVersion: 5,
      clean: true,
      keepalive: 30,
      reconnectPeriod: 0,
      connectTimeout: TIMEOUT_MS,
      rejectUnauthorized: true,
      properties: { sessionExpiryInterval: 0, maximumPacketSize: 524_288, ...options.properties },
      ...options,
    });
    const timer = setTimeout(() => finish(new Error("MQTT connection timed out")), TIMEOUT_MS);
    const finish = (error?: Error): void => {
      clearTimeout(timer);
      client.removeListener("connect", onConnect);
      client.removeListener("error", onError);
      if (error) {
        client.end(true);
        reject(error);
      } else {
        resolve(client);
      }
    };
    const onConnect = (): void => finish();
    const onError = (error: Error): void => finish(error);
    client.once("connect", onConnect);
    client.once("error", onError);
  });
}

async function publishAndObserve(
  publisher: MqttClient,
  subscriber: MqttClient,
  topic: string,
  payload: Buffer,
): Promise<void> {
  const observed = onceMessage(subscriber, topic, payload);
  await publish(publisher, topic, payload);
  await observed;
}

async function assertCrossDevicePublishDenied(
  publisher: MqttClient,
  gateway: MqttClient,
  topic: string,
): Promise<void> {
  let observed = false;
  const listener = (receivedTopic: string): void => {
    if (receivedTopic === topic) observed = true;
  };
  gateway.on("message", listener);
  try {
    await publish(publisher, topic, Buffer.from("must-not-arrive", "utf8")).catch(() => undefined);
    await delay(1_500);
    if (observed) throw new Error("Cross-device MQTT publish was not denied");
  } finally {
    gateway.off("message", listener);
  }
}

async function assertConnectionEventuallyRejected(endpoint: string, client: ProvisionedClient): Promise<void> {
  const deadline = Date.now() + CLIENT_PROPAGATION_TIMEOUT_MS;
  do {
    try {
      const connection = await connect(endpoint, {
        clientId: `gaia-revocation-probe-${randomUUID()}`,
        username: client.deviceId,
        cert: client.identity.certificatePem,
        key: client.identity.privateKeyPem,
      });
      await close(connection);
    } catch (error) {
      if (isNotAuthorized(error)) return;
      throw error;
    }
    await delay(2_000);
  } while (Date.now() < deadline);
  throw new Error("Revoked Event Grid certificate remained accepted after the propagation window");
}

function onceMessage(client: MqttClient, topic: string, payload: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`MQTT message was not observed on ${topic}`)), TIMEOUT_MS);
    const listener = (receivedTopic: string, receivedPayload: Buffer): void => {
      if (receivedTopic !== topic || !receivedPayload.equals(payload)) return;
      finish();
    };
    const finish = (error?: Error): void => {
      clearTimeout(timer);
      client.off("message", listener);
      if (error) reject(error);
      else resolve();
    };
    client.on("message", listener);
  });
}

function subscribe(client: MqttClient, topic: string): Promise<void> {
  return new Promise((resolve, reject) => {
    client.subscribe(topic, { qos: 1 }, error => error ? reject(error) : resolve());
  });
}

function publish(client: MqttClient, topic: string, payload: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    client.publish(topic, payload, { qos: 1, retain: false }, error => error ? reject(error) : resolve());
  });
}

function close(client: MqttClient): Promise<void> {
  return new Promise((resolve, reject) => {
    if (client.disconnected) {
      resolve();
      return;
    }
    client.end(false, {}, error => error ? reject(error) : resolve());
  });
}

function normalizeEndpoint(value: string): string {
  const endpoint = value.trim();
  return endpoint.includes("://") ? endpoint : `mqtts://${endpoint}:8883`;
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isNotAuthorized(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.message === "Connection refused: Not authorized"
    || ("reasonCode" in error && error.reasonCode === 0x87);
}

main().catch(error => {
  process.stderr.write(`Azure Event Grid MQTT live acceptance failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exitCode = 1;
});
