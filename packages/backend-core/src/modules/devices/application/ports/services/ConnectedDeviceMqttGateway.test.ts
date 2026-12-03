import { expect } from "chai";
import {
  ConnectedDeviceMqttGatewayFactoryRegistry,
  type ConnectedDeviceMqttGatewayFactory,
} from "./ConnectedDeviceMqttGateway.js";

const createFactory = (): ConnectedDeviceMqttGatewayFactory => async () => ({
  start: async () => undefined,
  stop: async () => undefined,
  readiness: () => ({ ready: true }),
});

describe("ConnectedDeviceMqttGatewayFactoryRegistry", () => {
  it("allows repeated registration of the same factory", () => {
    const registry = new ConnectedDeviceMqttGatewayFactoryRegistry();
    const factory = createFactory();

    registry.register(factory);
    expect(() => registry.register(factory)).not.to.throw();
  });

  it("rejects replacing an initialized factory", () => {
    const registry = new ConnectedDeviceMqttGatewayFactoryRegistry();
    registry.register(createFactory());

    expect(() => registry.register(createFactory())).to.throw("already registered");
  });
});
