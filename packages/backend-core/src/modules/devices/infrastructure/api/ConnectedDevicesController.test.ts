import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { LocalAgentToolService } from "../../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js";
import { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import { ConnectedDevicesController } from "./ConnectedDevicesController.js";
import { ConnectedDeviceRuntimeCatalogService } from "../../../../shared/application/services/devices/ConnectedDeviceRuntimeCatalogService.js";
import { ConfigService } from "@gaia-framework/config";

describe("ConnectedDevicesController", () => {
  let sandbox: sinon.SinonSandbox;
  let appService: sinon.SinonStubbedInstance<ConnectedDeviceAppService>;
  let localAgentToolService: sinon.SinonStubbedInstance<LocalAgentToolService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let deviceRuntimeCatalogService: sinon.SinonStubbedInstance<ConnectedDeviceRuntimeCatalogService>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let controller: ConnectedDevicesController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    appService = {
      createEnrollment: sandbox.stub(),
      listEnrollments: sandbox.stub(),
      revokeEnrollment: sandbox.stub(),
      redeemEnrollment: sandbox.stub(),
      authenticateDeviceKey: sandbox.stub(),
      activateMqttCredential: sandbox.stub(),
      rotateDeviceCredential: sandbox.stub(),
      rotateDeviceCredentialWithDeviceKey: sandbox.stub(),
      listDevices: sandbox.stub(),
      getDevice: sandbox.stub(),
      updateDevice: sandbox.stub(),
      deleteDevice: sandbox.stub(),
      disconnectDevice: sandbox.stub(),
      revokeDevice: sandbox.stub(),
      listConnections: sandbox.stub(),
      registerLocalAgentConnection: sandbox.stub(),
      markLocalAgentHeartbeat: sandbox.stub(),
      markStaleConnectionsOffline: sandbox.stub(),
      markConnectionDisconnected: sandbox.stub(),
      startActionAudit: sandbox.stub(),
      completeActionAudit: sandbox.stub(),
      listAudit: sandbox.stub(),
      listCommandHistory: sandbox.stub(),
      recordDeviceEvent: sandbox.stub(),
      listEvents: sandbox.stub(),
      listUserEvents: sandbox.stub(),
      listEventRules: sandbox.stub(),
      pruneEvents: sandbox.stub(),
    } as sinon.SinonStubbedInstance<ConnectedDeviceAppService>;
    localAgentToolService = sandbox.createStubInstance(LocalAgentToolService);
    loggerService = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    deviceRuntimeCatalogService = {
      listRuntimes: sandbox.stub(),
      setRuntimes: sandbox.stub(),
    } as sinon.SinonStubbedInstance<ConnectedDeviceRuntimeCatalogService>;
    configService = sandbox.createStubInstance(ConfigService);
    configService.getString.withArgs("connectedDevices.mqtt.provider").returns("mosquitto");
    controller = new ConnectedDevicesController(appService, localAgentToolService, loggerService, deviceRuntimeCatalogService, configService);
    req = nodeMocksHttp.createRequest({ userId: "user-1", params: { deviceId: "device-1" } });
    res = nodeMocksHttp.createResponse();
    sinon.stub(res, "status").callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, "json").callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("maps revoked device errors to 409 without message substring matching", async () => {
    appService.updateDevice.rejects(new AppError(409, "Device cannot be updated", { code: "connected_device_revoked" }));

    await controller.updateDevice(req, res);

    expect(res.statusCode).to.equal(409);
    expect(res._getJSON.code).to.equal("connected_device_revoked");
  });

  it("maps missing device errors to 404", async () => {
    appService.updateDevice.rejects(new AppError(404, "Missing", { code: "connected_device_not_found" }));

    await controller.updateDevice(req, res);

    expect(res.statusCode).to.equal(404);
    expect(res._getJSON.code).to.equal("connected_device_not_found");
  });

  it("forgets a revoked device with no response body", async () => {
    appService.deleteDevice.resolves();

    await controller.deleteDevice(req, res);

    expect(appService.deleteDevice.calledWith("user-1", "device-1")).to.equal(true);
    expect(res.statusCode).to.equal(204);
  });

  it("rejects invalid audit pagination", async () => {
    req = nodeMocksHttp.createRequest({ userId: "user-1", params: { deviceId: "device-1" }, query: { limit: "nope" } });

    await controller.listAudit(req, res);

    expect(res.statusCode).to.equal(400);
    expect(appService.listAudit.called).to.equal(false);
  });

  it("uses default audit pagination values", async () => {
    appService.listAudit.resolves([]);

    await controller.listAudit(req, res);

    expect(res.statusCode).to.equal(200);
    expect(appService.listAudit.calledWith("user-1", "device-1", { limit: 50, offset: 0 })).to.equal(true);
  });

  it("rejects invalid event pagination", async () => {
    req = nodeMocksHttp.createRequest({ userId: "user-1", params: { deviceId: "device-1" }, query: { offset: "-1" } });

    await controller.listEvents(req, res);

    expect(res.statusCode).to.equal(400);
    expect(appService.listEvents.called).to.equal(false);
  });

  it("lists events with optional event type filter", async () => {
    appService.listEvents.resolves([{
      id: "event-1",
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      eventType: "sensor.temperature.reading",
      sourceEventId: "10000000-0000-4000-8000-000000000001",
      sourceEventHash: "a".repeat(64),
      deliveryMode: "latest_state",
      ingressTransport: "embedded_http",
      payload: { celsius: 22.4 },
      severity: "info",
      occurredAt: new Date("2026-06-08T12:00:00.000Z"),
      receivedAt: new Date("2026-06-08T12:00:01.000Z"),
    }]);
    req = nodeMocksHttp.createRequest({
      userId: "user-1",
      params: { deviceId: "device-1" },
      query: { limit: "10", eventType: "sensor.temperature.reading" },
    });

    await controller.listEvents(req, res);

    expect(res.statusCode).to.equal(200);
    expect(appService.listEvents.calledWith("user-1", "device-1", {
      limit: 10,
      offset: 0,
      eventType: "sensor.temperature.reading",
    })).to.equal(true);
    expect(res._getJSON.events[0]).to.not.have.property("userId");
    expect(res._getJSON.events[0]).to.not.have.property("sourceEventHash");
    expect(res._getJSON.events[0]).to.include({
      sourceEventId: "10000000-0000-4000-8000-000000000001",
      deliveryMode: "latest_state",
    });
  });

  for (const [input, expected] of [["false", false], ["true", true], ["", false], ["1", true], [undefined, undefined]] as const) {
    it(`passes enabled=${input} to the event rule filter without confusing false and omission`, async () => {
      appService.listEventRules.resolves([]);
      req = nodeMocksHttp.createRequest({ userId: "user-1", query: input === undefined ? {} : { enabled: input } });

      await controller.listEventRules(req, res);

      expect(res.statusCode).to.equal(200);
      expect(appService.listEventRules.firstCall.args[1]?.enabled).to.equal(expected);
    });
  }

  it("lists fleet events with device and media filters", async () => {
    appService.listEvents.resolves([]);
    req = nodeMocksHttp.createRequest({
      userId: "user-1",
      query: { deviceId: "device-1", eventType: "sensor.camera.snapshot", hasMedia: "true" },
    });

    await controller.listFleetEvents(req, res);

    expect(res.statusCode).to.equal(200);
    expect(appService.listEvents.calledWith("user-1", "device-1", {
      limit: 50,
      offset: 0,
      eventType: "sensor.camera.snapshot",
      hasMedia: true,
    })).to.equal(true);
  });

  it("lists fleet command history", async () => {
    appService.listCommandHistory.resolves([{
      id: "audit:audit-1",
      kind: "action_audit",
      deviceId: "device-1",
      deviceLabel: "Workbench Pi",
      action: "lights_turn_on",
      status: "success",
      runtimeKind: "local_agent",
      createdAt: new Date("2026-06-08T12:00:00.000Z"),
      attemptCount: 1,
      actionAuditId: "audit-1",
    }]);
    req = nodeMocksHttp.createRequest({
      userId: "user-1",
      query: { status: "success", action: "lights_turn_on" },
    });

    await controller.listCommands(req, res);

    expect(res.statusCode).to.equal(200);
    expect(appService.listCommandHistory.calledWith("user-1", {
      limit: 50,
      offset: 0,
      status: "success",
      action: "lights_turn_on",
    })).to.equal(true);
    expect(res._getJSON.commands[0].action).to.equal("lights_turn_on");
  });

  it("lists device command history with path scoped device", async () => {
    appService.listCommandHistory.resolves([]);
    req = nodeMocksHttp.createRequest({
      userId: "user-1",
      params: { deviceId: "device-1" },
      query: { status: "failed" },
    });

    await controller.listDeviceCommands(req, res);

    expect(res.statusCode).to.equal(200);
    expect(appService.listCommandHistory.calledWith("user-1", {
      limit: 50,
      offset: 0,
      status: "failed",
      deviceId: "device-1",
    })).to.equal(true);
  });

  it("rejects command history offsets above the bounded window", async () => {
    req = nodeMocksHttp.createRequest({
      userId: "user-1",
      query: { offset: "10001" },
    });

    await controller.listCommands(req, res);

    expect(res.statusCode).to.equal(400);
    sinon.assert.notCalled(appService.listCommandHistory);
  });

  it("validates and forwards history time bounds and attention grouping", async () => {
    const from = "2026-10-16T10:00:00.000Z";
    const to = "2026-10-16T11:00:00.000Z";
    appService.listCommandHistory.resolves([]);
    req = nodeMocksHttp.createRequest({ userId: "user-1", query: { from, to, statusGroup: "attention" } });

    await controller.listCommands(req, res);

    expect(res.statusCode).to.equal(200);
    sinon.assert.calledWith(appService.listCommandHistory, "user-1", {
      from: new Date(from), to: new Date(to), statusGroup: "attention", limit: 50, offset: 0,
    });
  });

  it("rejects invalid or reversed history bounds before querying", async () => {
    for (const query of [
      { from: "not-a-date" },
      { from: "2026-10-16T11:00:00Z", to: "2026-10-16T10:00:00Z" },
      { from: "2026-10-16T10:00:00Z", to: "2026-10-16T10:00:00Z" },
    ]) {
      req = nodeMocksHttp.createRequest({ userId: "user-1", query });
      res = nodeMocksHttp.createResponse();
      await controller.listFleetEvents(req, res);
      expect(res.statusCode).to.equal(400);
      res = nodeMocksHttp.createResponse();
      await controller.listCommands(req, res);
      expect(res.statusCode).to.equal(400);
    }

    sinon.assert.notCalled(appService.listUserEvents);
    sinon.assert.notCalled(appService.listCommandHistory);
  });

  it("lists device runtimes for authenticated users", async () => {
    deviceRuntimeCatalogService.listRuntimes.returns([
      { name: "pi", displayName: "Raspberry Pi / virtual Pi" },
    ]);

    await controller.listDeviceRuntimes(req, res);

    expect(res.statusCode).to.equal(200);
    expect(res._getJSON.runtimes).to.deep.equal([
      { name: "pi", displayName: "Raspberry Pi / virtual Pi" },
    ]);
  });

  it("exposes only the safe Event Grid provider label for MQTT-capable runtimes", async () => {
    configService.getString.withArgs("connectedDevices.mqtt.provider").returns("azure_event_grid");
    deviceRuntimeCatalogService.listRuntimes.returns([{
      name: "pi",
      displayName: "Raspberry Pi hardware",
      supportedTransports: ["local_agent_websocket", "mqtt"],
    }]);

    await controller.listDeviceRuntimes(req, res);

    expect(res.statusCode).to.equal(200);
    expect(res._getJSON.runtimes[0]).to.include({ mqttProvider: "azure_event_grid" });
    expect(JSON.stringify(res._getJSON)).not.to.include("eventgrid.azure.net");
    expect(JSON.stringify(res._getJSON)).not.to.include("subscriptions/");
  });

  it("creates an enrollment and omits the stored userCodeHash", async () => {
    const enrollment = {
      id: "enrollment-1",
      userId: "user-1",
      status: "pending",
      runtimeKind: "local_agent",
      userCodeHash: "hash",
      userCodeLookupHash: "lookup-hash",
      redeemAttemptCount: 1,
      lastRedeemAttemptAt: new Date(),
      lockedAt: new Date(),
      expiresAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    req.body = { label: "Workbench Pi" };
    appService.createEnrollment.resolves({ enrollment, userCode: "ABCD-2345" } as any);

    await controller.createEnrollment(req, res);

    expect(res.statusCode).to.equal(201);
    expect(res._getJSON.userCode).to.equal("ABCD-2345");
    expect(res._getJSON.enrollment).to.not.have.property("userCodeHash");
    expect(res._getJSON.enrollment).to.not.have.property("userCodeLookupHash");
    expect(res._getJSON.enrollment).to.not.have.property("redeemAttemptCount");
    expect(res._getJSON.enrollment).to.not.have.property("lastRedeemAttemptAt");
    expect(res._getJSON.enrollment).to.not.have.property("lockedAt");
    expect(res._getJSON.enrollment).to.not.have.property("userId");
  });

  it("lists enrollments without returning stored hashes or attempt counters", async () => {
    const enrollment = {
      id: "enrollment-1",
      userId: "user-1",
      status: "pending",
      runtimeKind: "local_agent",
      requestedLabel: "Workbench Pi",
      userCodeHash: "hash",
      userCodeLookupHash: "lookup-hash",
      redeemAttemptCount: 2,
      lastRedeemAttemptAt: new Date(),
      expiresAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    req = nodeMocksHttp.createRequest({ userId: "user-1", query: { limit: "10" } });
    appService.listEnrollments.resolves([enrollment] as any);

    await controller.listEnrollments(req, res);

    expect(res.statusCode).to.equal(200);
    expect(appService.listEnrollments.calledWith("user-1", { limit: 10, offset: 0 })).to.equal(true);
    expect(res._getJSON.enrollments[0].requestedLabel).to.equal("Workbench Pi");
    expect(res._getJSON.enrollments[0]).to.not.have.property("userCodeHash");
    expect(res._getJSON.enrollments[0]).to.not.have.property("userCodeLookupHash");
    expect(res._getJSON.enrollments[0]).to.not.have.property("redeemAttemptCount");
    expect(res._getJSON.enrollments[0]).to.not.have.property("userId");
  });

  it("revokes pending enrollments", async () => {
    appService.revokeEnrollment.resolves({
      id: "enrollment-1",
      userId: "user-1",
      status: "revoked",
      runtimeKind: "local_agent",
      userCodeHash: "hash",
      userCodeLookupHash: "lookup-hash",
      redeemAttemptCount: 0,
      expiresAt: new Date(),
      revokedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    req = nodeMocksHttp.createRequest({ userId: "user-1", params: { enrollmentId: "enrollment-1" } });

    await controller.revokeEnrollment(req, res);

    expect(res.statusCode).to.equal(200);
    expect(appService.revokeEnrollment.calledWith("user-1", "enrollment-1")).to.equal(true);
    expect(res._getJSON.enrollment.status).to.equal("revoked");
    expect(res._getJSON.enrollment).to.not.have.property("userCodeHash");
  });

  it("redeems an enrollment and returns the raw device key once", async () => {
    appService.redeemEnrollment.resolves({
      device: {
        id: "device-1",
        userId: "user-1",
        runtimeKind: "local_agent",
        status: "offline",
        trusted: true,
        defaultPermissions: { read: true, write: true, shell: true, gui: true },
        firstSeenAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      credential: {
        id: "credential-1",
        userId: "user-1",
        deviceId: "device-1",
        method: "device_key",
        keyHash: "hash",
        keyPrefix: "gdk_abc12345",
        scopes: ["local_agent.session:create"],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      deviceKey: "gdk_abc12345_secret",
    } as any);
    req.body = { code: "ABCD-2345", deviceName: "pi-01" };

    await controller.redeemEnrollment(req, res);

    expect(res.statusCode).to.equal(201);
    expect(res._getJSON.deviceKey).to.equal("gdk_abc12345_secret");
    expect(res._getJSON.credential).to.not.have.property("keyHash");
    expect(res._getJSON.device).to.not.have.property("userId");
  });

  it("rotates a credential from an authenticated device route", async () => {
    appService.rotateDeviceCredential.resolves({
      credential: {
        id: "credential-2",
        userId: "user-1",
        deviceId: "device-1",
        method: "device_key",
        keyHash: "hash",
        keyPrefix: "gdk_new12345",
        scopes: ["local_agent.session:create"],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      deviceKey: "gdk_new12345_secret",
    } as any);

    await controller.rotateDeviceCredential(req, res);

    expect(res.statusCode).to.equal(201);
    expect(appService.rotateDeviceCredential.calledWith("user-1", "device-1")).to.equal(true);
    expect(res._getJSON.deviceKey).to.equal("gdk_new12345_secret");
    expect(res._getJSON.credential.keyPrefix).to.equal("gdk_new12345");
    expect(res._getJSON.credential).to.not.have.property("keyHash");
  });

  it("rotates a credential from the device-key route", async () => {
    appService.rotateDeviceCredentialWithDeviceKey.resolves({
      credential: {
        id: "credential-2",
        userId: "user-1",
        deviceId: "device-1",
        method: "device_key",
        keyHash: "hash",
        keyPrefix: "gdk_new12345",
        scopes: ["local_agent.session:create"],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      deviceKey: "gdk_new12345_secret",
    } as any);
    req = nodeMocksHttp.createRequest({
      headers: { authorization: "Bearer gdk_old12345_secret" },
    });

    await controller.rotateDeviceCredentialWithDeviceKey(req, res);

    expect(res.statusCode).to.equal(201);
    expect(appService.rotateDeviceCredentialWithDeviceKey.calledWith("gdk_old12345_secret")).to.equal(true);
    expect(res._getJSON.deviceId).to.equal("device-1");
    expect(res._getJSON.keyPrefix).to.equal("gdk_new12345");
    expect(res._getJSON.deviceKey).to.equal("gdk_new12345_secret");
    expect(res._getJSON.credential).to.not.have.property("keyHash");
  });

  it("activates an MQTT credential only for the registered session", async () => {
    req = nodeMocksHttp.createRequest({
      headers: { authorization: "Bearer gdk_pending_secret" },
      body: { sessionId: "10000000-0000-4000-8000-000000000001" },
    });

    await controller.activateMqttCredential(req, res);

    expect(res.statusCode).to.equal(204);
    expect(appService.activateMqttCredential.calledWith(
      "gdk_pending_secret",
      "10000000-0000-4000-8000-000000000001",
    )).to.equal(true);
  });
});
