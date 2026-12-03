import { expect } from "chai";
import sinon from "sinon";
import {
  buildConnectedDeviceMqttGatewayClientId,
  createConnectedDeviceMqttGatewayHostStarter,
} from "./startConnectedDeviceMqttGatewayHost.js";

describe("startConnectedDeviceMqttGatewayHost", () => {
  function config(enabled: boolean) {
    const strings: Record<string, string> = {
      "connectedDevices.mqtt.gateway.clientId": "gaia-gateway",
      "connectedDevices.mqtt.gateway.subscriptionGroup": "gaia-gateway-tests",
      "connectedDevices.mqtt.gateway.username": "gateway-user",
      "connectedDevices.mqtt.gateway.password": "gateway-password",
      "connectedDevices.mqtt.internalBrokerUrl": "mqtt://127.0.0.1:1883",
      "connectedDevices.mqtt.topicRoot": "gaia/v1",
      "connectedDevices.mqtt.provider": "mosquitto",
    };
    const numbers: Record<string, number> = {
      "connectedDevices.mqtt.keepAliveSeconds": 30,
      "connectedDevices.mqtt.sessionExpirySeconds": 3_600,
      "connectedDevices.mqtt.maximumPacketBytes": 262_144,
    };
    return {
      getOptionalBoolean: (key: string) => key === "connectedDevices.mqtt.enabled" ? enabled : undefined,
      getString: (key: string) => strings[key] ?? "",
      getNumber: (key: string) => numbers[key] ?? 0,
      getOptionalString: () => undefined,
    };
  }

  it("does nothing when MQTT is disabled", async () => {
    const start = createConnectedDeviceMqttGatewayHostStarter({
      getConfigService: () => config(false) as never,
      getLoggerService: () => { throw new Error("unused"); },
      getGatewayService: () => { throw new Error("unused"); },
      getDeviceAppService: () => { throw new Error("unused"); },
      getFactoryRegistry: () => { throw new Error("unused"); },
      getCredentialProvisionerRegistry: () => { throw new Error("unused"); },
    });

    expect(await start()).to.be.null;
  });

  it("builds a replica-unique gateway client ID", () => {
    expect(buildConnectedDeviceMqttGatewayClientId("gaia-gateway", "replica-a", 1))
      .to.equal("gaia-gateway-replica-a-1");
    expect(buildConnectedDeviceMqttGatewayClientId("gaia-gateway", "replica-a", 1))
      .to.not.equal(buildConnectedDeviceMqttGatewayClientId("gaia-gateway", "replica-b", 1));
  });

  it("keeps backend startup healthy and retries an unavailable broker independently", async () => {
    const prepareGateway = sinon.stub();
    prepareGateway.onFirstCall().rejects(new Error("broker details must stay private"));
    prepareGateway.onSecondCall().resolves();
    const gateway = {
      start: sinon.stub().resolves(),
      stop: sinon.stub().resolves(),
      readiness: sinon.stub().returns({ ready: true }),
    };
    const factory = sinon.stub().resolves(gateway);
    const logger = { info: sinon.stub(), warn: sinon.stub() };
    const start = createConnectedDeviceMqttGatewayHostStarter({
      getConfigService: () => config(true) as never,
      getLoggerService: () => logger as never,
      getGatewayService: () => ({}) as never,
      getDeviceAppService: () => ({ reconcileMqttBrokerCredentials: sinon.stub().resolves(0) }) as never,
      getFactoryRegistry: () => ({ get: () => factory }) as never,
      getCredentialProvisionerRegistry: () => ({ getRequired: () => ({ prepareGateway }) }) as never,
    }, 1);

    const host = await start();
    expect(host).to.not.be.null;
    await waitUntil(() => gateway.start.calledOnce);

    expect(prepareGateway.callCount).to.equal(2);
    sinon.assert.calledOnce(logger.warn);
    expect(logger.warn.firstCall.args[1]).to.deep.equal({
      category: "mqtt_gateway_unavailable",
      reason: "Error",
    });
    expect(JSON.stringify(logger.warn.firstCall.args)).to.not.contain("broker details must stay private");

    await host?.stop();
    sinon.assert.calledOnce(gateway.stop);
  });
});

async function waitUntil(predicate: () => boolean): Promise<void> {
  const expiresAt = Date.now() + 1_000;
  while (!predicate()) {
    if (Date.now() >= expiresAt) throw new Error("Timed out waiting for MQTT gateway retry");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
