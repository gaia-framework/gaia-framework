import { randomBytes, randomUUID } from "node:crypto";
import mqtt, { type IClientOptions, type MqttClient } from "mqtt";
import type {
  MqttCredentialProvisioner,
  ProvisionedMqttCredential,
} from "../../application/ports/services/MqttCredentialProvisioner.js";

const CONTROL_TOPIC = "$CONTROL/dynamic-security/v1";
const RESPONSE_TOPIC = "$CONTROL/dynamic-security/v1/response";
const CONTROL_TIMEOUT_MS = 10_000;

interface DynamicSecurityResponse {
  responses?: Array<{ command?: string; error?: string; correlationData?: string }>;
}

export interface MosquittoDynamicSecurityProvisionerOptions {
  internalBrokerUrl: string;
  publicBrokerUrl: string;
  topicRoot: string;
  adminUsername: string;
  adminPassword: string;
  ca?: string;
  clientFactory?: (url: string, options: IClientOptions) => MqttClient;
}

export class MosquittoDynamicSecurityProvisioner implements MqttCredentialProvisioner {
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(private readonly options: MosquittoDynamicSecurityProvisionerOptions) {}

  prepareGateway(input: { clientIdPrefix: string; subscriptionGroup: string; username: string; password: string }): Promise<void> {
    return this.serialize(async () => {
      const roleName = "gaia-connected-device-gateway";
      const uplink = `${this.options.topicRoot}/devices/+/up/#`;
      const sharedUplink = `$share/${input.subscriptionGroup}/${uplink}`;
      const downlink = `${this.options.topicRoot}/devices/+/down/#`;
      const acls = [
        { acltype: "subscribePattern", topic: sharedUplink, priority: 10, allow: true },
        { acltype: "publishClientReceive", topic: uplink, priority: 10, allow: true },
        { acltype: "unsubscribePattern", topic: sharedUplink, priority: 10, allow: true },
        { acltype: "publishClientSend", topic: downlink, priority: 10, allow: true },
      ];

      await this.execute([{
        command: "setDefaultACLAccess",
        acls: [
          { acltype: "publishClientSend", allow: false },
          { acltype: "publishClientReceive", allow: false },
          { acltype: "subscribe", allow: false },
          { acltype: "unsubscribe", allow: false },
        ],
      }]);
      await this.execute([
        {
          command: "createRole",
          rolename: roleName,
          textname: "GAIA connected-device gateway",
          acls,
        },
      ], true, /already exists/i);
      await this.execute([
        {
          command: "createClient",
          username: input.username,
          password: input.password,
          textname: "GAIA connected-device gateway",
          textdescription: `Gateway client prefix ${input.clientIdPrefix}`,
          roles: [{ rolename: roleName, priority: 10 }],
        },
      ], true, /already exists/i);
      await this.execute([
        {
          command: "modifyRole",
          rolename: roleName,
          textname: "GAIA connected-device gateway",
          acls,
        },
        {
          command: "modifyClient",
          username: input.username,
          clientid: "",
          password: input.password,
          disabled: false,
          textname: "GAIA connected-device gateway",
          textdescription: `Gateway client prefix ${input.clientIdPrefix}`,
          roles: [{ rolename: roleName, priority: 10 }],
        },
      ]);
    });
  }

  provision(input: { deviceId: string; enrollmentId: string }): Promise<ProvisionedMqttCredential> {
    return this.serialize(async () => {
      const suffix = randomUUID();
      const username = `gaia-device-${suffix}`;
      const clientId = `gaia-device-${input.deviceId}-${suffix.slice(0, 8)}`;
      const roleName = `gaia-device-role-${suffix}`;
      const password = randomBytes(32).toString("base64url");
      const deviceRoot = `${this.options.topicRoot}/devices/${input.deviceId}`;
      try {
        await this.execute([
          {
            command: "createRole",
            rolename: roleName,
            acls: [
              { acltype: "publishClientSend", topic: `${deviceRoot}/up/#`, priority: 10, allow: true },
              { acltype: "subscribePattern", topic: `${deviceRoot}/down/#`, priority: 10, allow: true },
              { acltype: "publishClientReceive", topic: `${deviceRoot}/down/#`, priority: 10, allow: true },
              { acltype: "unsubscribePattern", topic: `${deviceRoot}/down/#`, priority: 10, allow: true },
            ],
          },
          {
            command: "createClient",
            username,
            password,
            clientid: clientId,
            textname: `GAIA connected device ${input.deviceId}`,
            textdescription: `Enrollment ${input.enrollmentId}`,
            roles: [{ rolename: roleName, priority: 10 }],
          },
        ]);
      } catch (error) {
        await this.deleteCredential(username, roleName).catch(() => undefined);
        throw error;
      }

      return {
        brokerCredentialId: `${username}:${roleName}`,
        brokerUrl: this.options.publicBrokerUrl,
        clientId,
        provider: "mosquitto",
        username,
        password,
        authentication: { type: "username_password" },
        topicRoot: this.options.topicRoot,
        protocolVersion: 5,
        ...(this.options.ca ? { caCertificate: this.options.ca } : {}),
      };
    });
  }

  revoke(brokerCredentialId: string): Promise<void> {
    return this.serialize(async () => {
      const [username, roleName, extra] = brokerCredentialId.split(":");
      if (!username || !roleName || extra) throw new Error("Malformed broker credential identifier");
      await this.deleteCredential(username, roleName);
    });
  }

  private async deleteCredential(username: string, roleName: string): Promise<void> {
    await this.execute([
      { command: "deleteClient", username },
      { command: "deleteRole", rolename: roleName },
    ], true);
  }

  private async execute(
    commands: readonly Record<string, unknown>[],
    tolerateMissing = false,
    toleratedError?: RegExp,
  ): Promise<void> {
    const client = await this.connectAdmin();
    const correlationData = randomUUID();
    const correlatedCommands = commands.map(command => ({ ...command, correlationData }));
    try {
      await subscribe(client, RESPONSE_TOPIC);
      const responsePromise = waitForResponse(client, correlationData);
      await publish(client, CONTROL_TOPIC, JSON.stringify({ commands: correlatedCommands }));
      const response = await responsePromise;
      const failures = (response.responses ?? []).filter(item => item.error);
      const actionable = failures.filter(item => {
        if (tolerateMissing && /not found/i.test(item.error ?? "")) return false;
        if (toleratedError?.test(item.error ?? "")) return false;
        return true;
      });
      if (actionable.length > 0 || (response.responses?.length ?? 0) !== commands.length) {
        throw new Error("Mosquitto dynamic-security operation failed");
      }
    } finally {
      await close(client);
    }
  }

  private connectAdmin(): Promise<MqttClient> {
    const options: IClientOptions = {
      protocolVersion: 5,
      clean: true,
      clientId: `gaia-dynsec-${randomUUID()}`,
      username: this.options.adminUsername,
      password: this.options.adminPassword,
      reconnectPeriod: 0,
      connectTimeout: CONTROL_TIMEOUT_MS,
      ...(this.options.ca ? { ca: this.options.ca } : {}),
    };
    return new Promise((resolve, reject) => {
      const clientFactory = this.options.clientFactory ?? mqtt.connect.bind(mqtt);
      const client = clientFactory(this.options.internalBrokerUrl, options);
      const timeout = setTimeout(() => {
        client.end(true);
        reject(new Error("Mosquitto dynamic-security connection timed out"));
      }, CONTROL_TIMEOUT_MS);
      client.once("connect", () => {
        clearTimeout(timeout);
        resolve(client);
      });
      client.once("error", error => {
        clearTimeout(timeout);
        client.end(true);
        reject(new Error("Mosquitto dynamic-security connection failed", { cause: error }));
      });
    });
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operationQueue.then(operation, operation);
    this.operationQueue = next.then(() => undefined, () => undefined);
    return next;
  }
}

function subscribe(client: MqttClient, topic: string): Promise<void> {
  return new Promise((resolve, reject) => {
    client.subscribe(topic, { qos: 1 }, error => error ? reject(error) : resolve());
  });
}

function publish(client: MqttClient, topic: string, payload: string): Promise<void> {
  return new Promise((resolve, reject) => {
    client.publish(topic, payload, { qos: 1, retain: false }, error => error ? reject(error) : resolve());
  });
}

function waitForResponse(client: MqttClient, correlationData: string): Promise<DynamicSecurityResponse> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error, response?: DynamicSecurityResponse): void => {
      clearTimeout(timeout);
      client.off("message", onMessage);
      if (error) reject(error);
      else resolve(response!);
    };
    const onMessage = (_topic: string, payload: Buffer): void => {
      try {
        const response = JSON.parse(payload.toString("utf8")) as DynamicSecurityResponse;
        if (!Array.isArray(response.responses) || response.responses.length === 0) return;
        if (!response.responses.every(item => item.correlationData === correlationData)) return;
        finish(undefined, response);
      } catch {
        // The response topic is shared by all administrators. Ignore malformed
        // or unrelated traffic and fail closed on this operation's timeout.
      }
    };
    const timeout = setTimeout(
      () => finish(new Error("Mosquitto dynamic-security response timed out")),
      CONTROL_TIMEOUT_MS,
    );
    client.on("message", onMessage);
  });
}

function close(client: MqttClient): Promise<void> {
  return new Promise((resolve, reject) => {
    client.end(false, {}, error => error ? reject(error) : resolve());
  });
}
