import { expect } from "chai";
import {
  MqttCredentialProvisionerRegistry,
  type MqttCredentialProvisioner,
  type MqttCredentialProvisionerFactory,
} from "./MqttCredentialProvisioner.js";

function createProvisioner(): MqttCredentialProvisioner {
  return {
    prepareGateway: async () => undefined,
    provision: async () => ({
      brokerCredentialId: "broker-credential",
      brokerUrl: "mqtt://127.0.0.1:1883",
      clientId: "device-client",
      username: "device-user",
      password: "device-password",
      topicRoot: "gaia/v1",
      protocolVersion: 5,
    }),
    revoke: async () => undefined,
  };
}

describe("MqttCredentialProvisionerRegistry", () => {
  it("allows repeated initialization of the same built-in registration", () => {
    const registry = new MqttCredentialProvisionerRegistry();
    registry.register(createProvisioner(), "configuration-a", "mosquitto_dynamic_security");

    expect(registry.isRegistered("configuration-a", "mosquitto_dynamic_security")).to.equal(true);
  });

  it("rejects a changed configuration for an initialized registry", () => {
    const registry = new MqttCredentialProvisionerRegistry();
    registry.register(createProvisioner(), "configuration-a", "mosquitto_dynamic_security");

    expect(() => registry.isRegistered("configuration-b", "mosquitto_dynamic_security"))
      .to.throw("already registered");
  });

  it("rejects a different external factory", () => {
    const registry = new MqttCredentialProvisionerRegistry();
    const firstFactory: MqttCredentialProvisionerFactory = async () => createProvisioner();
    const secondFactory: MqttCredentialProvisionerFactory = async () => createProvisioner();
    registry.register(createProvisioner(), "configuration-a", firstFactory);

    expect(() => registry.isRegistered("configuration-a", secondFactory))
      .to.throw("already registered");
  });
});
