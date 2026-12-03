import { expect } from "chai";
import sinon from "sinon";
import { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import { CompositeConnectedDeviceActionsService } from "./CompositeConnectedDeviceActionsService.js";
import { ConnectedDeviceTransportRegistry } from "../../application/ports/services/ConnectedDeviceCommandTransport.js";
import { PersistedConnectedDeviceCommandTransport } from "./PersistedConnectedDeviceCommandTransport.js";
import { WebSocketConnectedDeviceTransport } from "./WebSocketConnectedDeviceTransport.js";

describe("CompositeConnectedDeviceActionsService", () => {
  function createEmbeddedService() {
    const appService = {
      getDevice: sinon.stub().resolves({
        id: "device-1",
        userId: "user-1",
        runtimeKind: "embedded_http",
        transport: "embedded_http",
      }),
      assertDeviceActionAvailable: sinon.stub().resolves(),
      startActionAudit: sinon.stub().resolves({ id: "audit-1" }),
      enqueueCommand: sinon.stub().resolves({ id: "command-1" }),
      waitForCommandResult: sinon.stub().resolves({
        id: "command-1",
        status: "succeeded",
        resultPayload: { ok: true },
      }),
      completeActionAudit: sinon.stub().resolves(),
    } as unknown as ConnectedDeviceAppService;
    const localAgentToolService = { invoke: sinon.stub() };
    const registry = new ConnectedDeviceTransportRegistry();
    registry.registerCommandTransport(new WebSocketConnectedDeviceTransport(() => localAgentToolService as any));
    registry.registerCommandTransport(new PersistedConnectedDeviceCommandTransport("embedded_http", () => appService));
    const service = new CompositeConnectedDeviceActionsService(
      () => appService,
      registry,
    );
    return { appService: appService as any, localAgentToolService, service };
  }

  it("rejects shell and gui permissions for embedded HTTP devices before queueing commands", async () => {
    const appService = {
      getDevice: sinon.stub().resolves({
        id: "device-1",
        userId: "user-1",
        runtimeKind: "embedded_http",
        transport: "embedded_http",
      }),
      assertDeviceActionAvailable: sinon.stub().resolves(),
      startActionAudit: sinon.stub(),
      enqueueCommand: sinon.stub(),
    } as unknown as ConnectedDeviceAppService;
    const localAgentToolService = { invoke: sinon.stub() };
    const registry = new ConnectedDeviceTransportRegistry();
    registry.registerCommandTransport(new WebSocketConnectedDeviceTransport(() => localAgentToolService as any));
    registry.registerCommandTransport(new PersistedConnectedDeviceCommandTransport("embedded_http", () => appService));
    const service = new CompositeConnectedDeviceActionsService(
      () => appService,
      registry,
    );

    for (const requiredPermission of ["shell", "gui"] as const) {
      await expect(service.invoke("user-1", {
        deviceId: "device-1",
        action: "led_set_state",
        requiredPermission,
      })).to.be.rejectedWith("Embedded connected-device actions only support read/write permissions");
    }

    sinon.assert.notCalled((appService as any).startActionAudit);
    sinon.assert.notCalled((appService as any).enqueueCommand);
    sinon.assert.notCalled(localAgentToolService.invoke);
  });

  it("defaults embedded HTTP actions to write permission", async () => {
    const { appService, service } = createEmbeddedService();

    await service.invoke("user-1", {
      deviceId: "device-1",
      action: "led_set_state",
      payload: { on: true },
    });

    sinon.assert.calledWithMatch(appService.startActionAudit, {
      permissionCategory: "write",
    });
    sinon.assert.calledWithMatch(appService.enqueueCommand, "user-1", {
      requiredPermission: "write",
    });
  });

  it("preserves explicit read permission for embedded HTTP actions", async () => {
    const { appService, service } = createEmbeddedService();

    await service.invoke("user-1", {
      deviceId: "device-1",
      action: "sensor_read_temperature",
      requiredPermission: "read",
    });

    sinon.assert.calledWithMatch(appService.startActionAudit, {
      permissionCategory: "read",
    });
    sinon.assert.calledWithMatch(appService.enqueueCommand, "user-1", {
      requiredPermission: "read",
    });
  });

  it("does not persist embedded action payloads in audit target summaries", async () => {
    const { appService, service } = createEmbeddedService();
    const payload: Record<string, unknown> = { enabled: true };
    payload.self = payload;

    await service.invoke("user-1", {
      deviceId: "device-1",
      action: "led_set_state",
      payload,
    });

    sinon.assert.calledWithMatch(appService.startActionAudit, {
      targetSummary: "led_set_state",
    });
    sinon.assert.calledOnce(appService.enqueueCommand);
  });

  it("routes an implicit single MQTT target through its bound transport", async () => {
    const appService = {
      resolveInvocationSession: sinon.stub().resolves({ deviceId: "mqtt-device" }),
      getDevice: sinon.stub().resolves({
        id: "mqtt-device",
        userId: "user-1",
        runtimeKind: "local_agent",
        transport: "mqtt",
      }),
      assertDeviceActionAvailable: sinon.stub().resolves(),
    } as unknown as ConnectedDeviceAppService;
    const websocketTransport = { transport: "local_agent_websocket" as const, invoke: sinon.stub() };
    const mqttTransport = {
      transport: "mqtt" as const,
      invoke: sinon.stub().resolves({ state: "off" }),
    };
    const registry = new ConnectedDeviceTransportRegistry();
    registry.registerCommandTransport(websocketTransport);
    registry.registerCommandTransport(mqttTransport);
    const service = new CompositeConnectedDeviceActionsService(() => appService, registry);

    const result = await service.invoke("user-1", {
      action: "lights_turn_off",
      payload: { zone: "default" },
      requiredPermission: "write",
    });

    expect(result).to.deep.equal({ state: "off" });
    sinon.assert.calledWithExactly((appService as any).resolveInvocationSession, {
      userId: "user-1",
      action: "lights_turn_off",
    });
    sinon.assert.calledWithMatch(mqttTransport.invoke, "user-1", {
      deviceId: "mqtt-device",
      action: "lights_turn_off",
    });
    sinon.assert.notCalled(websocketTransport.invoke);
  });

  it("preserves implicit legacy WebSocket routing when no bound device is resolved", async () => {
    const appService = {
      resolveInvocationSession: sinon.stub().resolves({ sessionId: "legacy-session" }),
    } as unknown as ConnectedDeviceAppService;
    const websocketTransport = {
      transport: "local_agent_websocket" as const,
      invoke: sinon.stub().resolves({ ok: true }),
    };
    const registry = new ConnectedDeviceTransportRegistry();
    registry.registerCommandTransport(websocketTransport);
    const service = new CompositeConnectedDeviceActionsService(() => appService, registry);

    await service.invoke("user-1", { action: "lights_turn_off" });

    sinon.assert.calledWithExactly(websocketTransport.invoke, "user-1", {
      action: "lights_turn_off",
    });
  });

  it("propagates ambiguous implicit-target failures without invoking a transport", async () => {
    const targetRequired = new Error("Multiple connected devices support this action; specify deviceId");
    const appService = {
      resolveInvocationSession: sinon.stub().rejects(targetRequired),
    } as unknown as ConnectedDeviceAppService;
    const websocketTransport = { transport: "local_agent_websocket" as const, invoke: sinon.stub() };
    const mqttTransport = { transport: "mqtt" as const, invoke: sinon.stub() };
    const registry = new ConnectedDeviceTransportRegistry();
    registry.registerCommandTransport(websocketTransport);
    registry.registerCommandTransport(mqttTransport);
    const service = new CompositeConnectedDeviceActionsService(() => appService, registry);

    await expect(service.invoke("user-1", { action: "lights_turn_off" }))
      .to.be.rejectedWith("Multiple connected devices support this action");

    sinon.assert.notCalled(websocketTransport.invoke);
    sinon.assert.notCalled(mqttTransport.invoke);
  });
});
