import { expect } from "chai";
import { InMemoryConnectedDeviceRuntimeCatalogService } from "./ConnectedDeviceRuntimeCatalogService.js";

describe("InMemoryConnectedDeviceRuntimeCatalogService", () => {
  it("stores normalized device runtimes", () => {
    const service = new InMemoryConnectedDeviceRuntimeCatalogService();

    service.setRuntimes([
      {
        name: " pi ",
        displayName: " Raspberry Pi / virtual Pi ",
        description: " Virtual Pi device runtime ",
        defaultDeviceKind: " raspberry_pi ",
        defaultLabel: " Workbench Pi ",
        exampleDeviceName: " workbench-pi ",
      },
    ]);

    expect(service.listRuntimes()).to.deep.equal([
      {
        name: "pi",
        displayName: "Raspberry Pi / virtual Pi",
        description: "Virtual Pi device runtime",
        defaultDeviceKind: "raspberry_pi",
        defaultLabel: "Workbench Pi",
        exampleDeviceName: "workbench-pi",
        identityMode: "standalone",
        transport: "local_agent_websocket",
        supportedTransports: ["local_agent_websocket"],
        physicalLink: undefined,
        gatewayDeviceId: undefined,
        runtimeKind: "local_agent",
      },
    ]);
  });

  it("returns defensive copies of runtime metadata", () => {
    const service = new InMemoryConnectedDeviceRuntimeCatalogService();

    service.setRuntimes([{ name: "pi", displayName: "Raspberry Pi" }]);
    const listed = service.listRuntimes();
    listed[0].displayName = "Mutated";

    expect(service.listRuntimes()).to.deep.equal([
      {
        name: "pi",
        displayName: "Raspberry Pi",
        identityMode: "standalone",
        transport: "local_agent_websocket",
        supportedTransports: ["local_agent_websocket"],
        physicalLink: undefined,
        gatewayDeviceId: undefined,
        runtimeKind: "local_agent",
      },
    ]);
  });

  it("replaces the catalog when set again", () => {
    const service = new InMemoryConnectedDeviceRuntimeCatalogService();

    service.setRuntimes([{ name: "pi", displayName: "Raspberry Pi" }]);
    service.setRuntimes([{ name: "lights_bridge", displayName: "Lights bridge" }]);

    expect(service.listRuntimes()).to.deep.equal([
      {
        name: "lights_bridge",
        displayName: "Lights bridge",
        identityMode: "standalone",
        transport: "local_agent_websocket",
        supportedTransports: ["local_agent_websocket"],
        physicalLink: undefined,
        gatewayDeviceId: undefined,
        runtimeKind: "local_agent",
      },
    ]);
  });

  it("rejects duplicate runtime names", () => {
    const service = new InMemoryConnectedDeviceRuntimeCatalogService();

    expect(() => service.setRuntimes([
      { name: "pi", displayName: "Pi A" },
      { name: "pi", displayName: "Pi B" },
    ])).to.throw(/already registered/);
  });

  it("rejects invalid runtime names and missing display names", () => {
    const service = new InMemoryConnectedDeviceRuntimeCatalogService();

    expect(() => service.setRuntimes([
      { name: "raspberry pi", displayName: "Raspberry Pi" },
    ])).to.throw(/name must be 1-64 characters/);

    expect(() => service.setRuntimes([
      { name: "pi", displayName: " " },
    ])).to.throw(/must have a displayName/);

    expect(() => service.setRuntimes([
      { displayName: "Missing name" } as any,
    ])).to.throw(/name must be 1-64 characters/);
  });

  it("supports one runtime with WebSocket and MQTT transports", () => {
    const service = new InMemoryConnectedDeviceRuntimeCatalogService();
    service.setRuntimes([{
      name: "pi",
      displayName: "Raspberry Pi hardware",
      transport: "local_agent_websocket",
      supportedTransports: ["local_agent_websocket", "mqtt"],
    }]);
    expect(service.listRuntimes()[0]).to.include({ transport: "local_agent_websocket" });
    expect(service.listRuntimes()[0].supportedTransports).to.deep.equal(["local_agent_websocket", "mqtt"]);
  });

  it("rejects a default transport omitted from supported transports", () => {
    const service = new InMemoryConnectedDeviceRuntimeCatalogService();
    expect(() => service.setRuntimes([{
      name: "pi",
      displayName: "Raspberry Pi hardware",
      transport: "local_agent_websocket",
      supportedTransports: ["mqtt"],
    }])).to.throw(/must include its default transport/);
  });
});
