import { EventEmitter } from "node:events";
import { expect } from "chai";
import type { IClientOptions, MqttClient } from "mqtt";
import { MosquittoDynamicSecurityProvisioner } from "./MosquittoDynamicSecurityProvisioner.js";

interface PublishedControl {
  commands: Array<Record<string, unknown>>;
}

class FakeMqttClient extends EventEmitter {
  connected = false;
  readonly controls: PublishedControl[] = [];

  subscribe(_topic: string, _options: unknown, callback: (error?: Error) => void): this {
    callback();
    return this;
  }

  publish(_topic: string, payload: string, _options: unknown, callback: (error?: Error) => void): this {
    const control = JSON.parse(payload) as PublishedControl;
    this.controls.push(control);
    callback();
    queueMicrotask(() => {
      this.emit("message", "$CONTROL/dynamic-security/v1/response", Buffer.from(JSON.stringify({
        responses: control.commands.map(command => ({
          command: command.command,
          correlationData: command.correlationData,
        })),
      })));
    });
    return this;
  }

  end(_force: boolean, _options?: unknown, callback?: (error?: Error) => void): this {
    this.connected = false;
    callback?.();
    return this;
  }
}

describe("MosquittoDynamicSecurityProvisioner", () => {
  it("denies every default ACL category before installing the gateway role", async () => {
    const clients: FakeMqttClient[] = [];
    const provisioner = new MosquittoDynamicSecurityProvisioner({
      internalBrokerUrl: "mqtts://broker.example.test:8883",
      publicBrokerUrl: "mqtts://broker.example.test:8883",
      topicRoot: "gaia/v1",
      adminUsername: "admin",
      adminPassword: "secret",
      clientFactory: (_url: string, _options: IClientOptions) => {
        const client = new FakeMqttClient();
        clients.push(client);
        queueMicrotask(() => {
          client.connected = true;
          client.emit("connect");
        });
        return client as unknown as MqttClient;
      },
    });

    await provisioner.prepareGateway({
      clientIdPrefix: "gaia-gateway",
      subscriptionGroup: "gaia-gateway-tests",
      username: "gateway",
      password: "password",
    });

    const firstCommand = clients[0]?.controls[0]?.commands[0];
    expect(firstCommand?.command).to.equal("setDefaultACLAccess");
    expect(firstCommand?.acls).to.deep.equal([
      { acltype: "publishClientSend", allow: false },
      { acltype: "publishClientReceive", allow: false },
      { acltype: "subscribe", allow: false },
      { acltype: "unsubscribe", allow: false },
    ]);
    expect(firstCommand?.correlationData).to.be.a("string").and.not.empty;
    const roleCommand = clients[1]?.controls[0]?.commands[0];
    expect(JSON.stringify(roleCommand)).to.contain(
      "$share/gaia-gateway-tests/gaia/v1/devices/+/up/#",
    );
  });

  it("ignores unrelated shared response traffic", async () => {
    let client: FakeMqttClient | undefined;
    const provisioner = new MosquittoDynamicSecurityProvisioner({
      internalBrokerUrl: "mqtts://broker.example.test:8883",
      publicBrokerUrl: "mqtts://broker.example.test:8883",
      topicRoot: "gaia/v1",
      adminUsername: "admin",
      adminPassword: "secret",
      clientFactory: () => {
        client = new FakeMqttClient();
        const publish = client.publish.bind(client);
        client.publish = (topic, payload, options, callback) => {
          const control = JSON.parse(payload) as PublishedControl;
          client!.controls.push(control);
          callback();
          queueMicrotask(() => {
            client!.emit("message", "$CONTROL/dynamic-security/v1/response", Buffer.from(JSON.stringify({
              responses: [{ command: "createClient", correlationData: "another-operation" }],
            })));
            const correlationData = control.commands[0]?.correlationData;
            client!.emit("message", "$CONTROL/dynamic-security/v1/response", Buffer.from(JSON.stringify({
              responses: control.commands.map(command => ({ command: command.command, correlationData })),
            })));
          });
          return client!;
        };
        queueMicrotask(() => {
          client!.connected = true;
          client!.emit("connect");
        });
        void publish;
        return client as unknown as MqttClient;
      },
    });

    await expect(provisioner.provision({ deviceId: "13a3dd0d-9915-4aad-9b93-ed61d96c3a18", enrollmentId: "enrollment-1" }))
      .to.eventually.include({ protocolVersion: 5 });
  });
});
