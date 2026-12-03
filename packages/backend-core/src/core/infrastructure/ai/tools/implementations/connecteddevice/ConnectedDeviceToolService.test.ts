import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { ConnectedDevice } from "../../../../../../modules/devices/domain/entities/ConnectedDevice.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";
import { ConnectedDeviceTool } from "./ConnectedDeviceTool.js";
import { ConnectedDeviceToolService } from "./ConnectedDeviceToolService.js";
import { ConnectedDeviceAppService } from "../../../../../../modules/devices/application/services/ConnectedDeviceAppService.js";

use(chaiAsPromised);

describe("ConnectedDeviceToolService", () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("registers a generic connected-device invoke action tool", () => {
    const service = {} as ConnectedDeviceToolService;
    const tool = new ConnectedDeviceTool(service);

    expect(tool.getFunctions().map(fn => fn.schema.name)).to.include("connected_device_invoke_action");
  });

  it("limits the generic invoke tool schema to read and write permissions", () => {
    const service = {} as ConnectedDeviceToolService;
    const tool = new ConnectedDeviceTool(service);
    const invokeTool = tool.getFunctions().find(fn => fn.schema.name === "connected_device_invoke_action");
    const parameters = invokeTool?.schema.parameters as any;

    expect(parameters.properties.requiredPermission.enum).to.deep.equal(["read", "write"]);
  });

  it("registers the stable camera tools, read-only status tools, and approval policies", () => {
    const tool = new ConnectedDeviceTool({} as ConnectedDeviceToolService);
    const functions = new Map(tool.getFunctions().map(fn => [fn.schema.name, fn]));

    expect([...functions.keys()]).to.include.members([
      "connected_device_start_stream",
      "connected_device_stop_stream",
      "connected_device_start_recording",
      "connected_device_stop_recording",
      "connected_device_capture_stream_frame",
      "connected_device_analyze_stream",
      "connected_device_get_recording",
      "connected_device_get_analysis",
    ]);
    for (const name of [
      "connected_device_start_stream",
      "connected_device_start_recording",
      "connected_device_capture_stream_frame",
      "connected_device_analyze_stream",
    ]) {
      expect(functions.get(name)?.approval).to.deep.include({ mode: "always", approvalCategory: "connected_device_camera" });
    }
    expect(functions.get("connected_device_stop_stream")?.approval).to.deep.equal({ mode: "allow" });
    expect(functions.get("connected_device_stop_recording")?.approval).to.deep.equal({ mode: "allow" });
    expect(functions.get("connected_device_get_recording")?.approval).to.deep.equal({ mode: "allow" });
    expect(functions.get("connected_device_get_analysis")?.approval).to.deep.equal({ mode: "allow" });
    expect(functions.get("connected_device_create_event_rule")?.approval).to.deep.include({ mode: "always", approvalCategory: "connected_device_automation" });
    expect(functions.get("connected_device_update_event_rule")?.approval).to.deep.include({ mode: "always", approvalCategory: "connected_device_automation" });
  });

  it("uses the canonical realtime-media duration field in event-rule schemas", () => {
    const service = {} as ConnectedDeviceToolService;
    const tool = new ConnectedDeviceTool(service);
    const functions = tool.getFunctions();
    const createParameters = functions.find(fn => fn.schema.name === "connected_device_create_event_rule")?.schema.parameters as any;
    const updateParameters = functions.find(fn => fn.schema.name === "connected_device_update_event_rule")?.schema.parameters as any;
    const createRealtimeEffect = createParameters.properties.effects.items.oneOf.find(
      (effect: any) => effect.properties?.type?.enum?.includes("realtime_media"),
    );
    const effectSchemas = [createRealtimeEffect.properties, updateParameters.properties.effects.items.properties];

    for (const effectProperties of effectSchemas) {
      expect(effectProperties).to.have.property("maximumSeconds");
      expect(effectProperties).not.to.have.property("durationSeconds");
    }
  });

  it("exposes the exact device target under deviceId rather than the display label", async () => {
    const appService = {
      listDevices: sandbox.stub().resolves([makeDevice({
        id: "3f595a46-5341-47f8-bc0f-fb2449f23352",
        label: "test",
      })]),
    };
    const service = new ConnectedDeviceToolService(appService as any, {} as any, {} as any);

    const result = await service.listDevices("user-1");

    expect(result.devices[0]).to.include({
      deviceId: "3f595a46-5341-47f8-bc0f-fb2449f23352",
      label: "test",
    });
    expect(result.devices[0]).not.to.have.property("id");
  });

  it("invokes an advertised connected-device action with explicit device target", async () => {
    const appService = {
      getDevice: sandbox.stub().resolves(makeDevice({
        supportedActions: ["led_set_state"],
        actionDescriptors: [{
          action: "led_set_state",
          capability: "led",
          capabilityLabel: "LED",
          label: "Set built-in LED",
          kind: "actuator",
        }],
      })),
    };
    const actions = {
      invoke: sandbox.stub().resolves({ on: true, source: "builtin-led" }),
    };
    const service = new ConnectedDeviceToolService(appService as any, actions as any, {} as any);

    const result = await service.invokeAction("user-1", {
      deviceId: "device-1",
      action: "led_set_state",
      payload: { on: true },
      timeoutMs: 5000,
    });

    expect(actions.invoke.calledOnceWith("user-1", {
      deviceId: "device-1",
      action: "led_set_state",
      payload: { on: true },
      requiredPermission: "write",
      timeoutMs: 5000,
    })).to.equal(true);
    expect(result).to.deep.equal({
      deviceId: "device-1",
      deviceLabel: "Standalone Arduino",
      deviceName: "Arduino UNO R4 WiFi",
      action: "led_set_state",
      result: { on: true, source: "builtin-led" },
    });
  });

  it("includes safe action availability in device discovery without copying raw diagnostic fields", async () => {
    const listDevices = sandbox.stub().resolves([makeDevice({
      supportedActions: ["sensor_read_temperature", "lights_turn_on"],
      actionAvailability: [{
        action: "sensor_read_temperature",
        status: "unavailable",
        reason: "temperature_driver_unconfigured",
        componentId: "private-component",
        updatedAt: new Date().toISOString(),
      }, {
        action: "lights_turn_on",
        status: "degraded",
        reason: "private-token /private/path",
        updatedAt: new Date().toISOString(),
      }],
    })]);
    const appService: Pick<ConnectedDeviceAppService, "listDevices"> = { listDevices };
    const service = new ConnectedDeviceToolService(
      appService as ConnectedDeviceAppService,
      {} as never,
      {} as never,
    );

    const result = await service.listDevices("user-1");

    expect(result.devices[0].actionAvailability[0]).to.deep.equal({
      action: "sensor_read_temperature",
      status: "unavailable",
      message: "A real temperature sensor driver is not configured on this device. No temperature reading is available.",
    });
    expect(JSON.stringify(result)).not.to.contain("private");
  });

  it("passes read permission through when explicitly requested", async () => {
    const appService = {
      getDevice: sandbox.stub().resolves(makeDevice({ supportedActions: ["arduino_ping"] })),
    };
    const actions = {
      invoke: sandbox.stub().resolves({ ok: true }),
    };
    const service = new ConnectedDeviceToolService(appService as any, actions as any, {} as any);

    await service.invokeAction("user-1", {
      deviceId: "device-1",
      action: "arduino_ping",
      requiredPermission: "read",
    });

    expect(actions.invoke.firstCall.args[1]).to.deep.include({
      deviceId: "device-1",
      action: "arduino_ping",
      requiredPermission: "read",
    });
  });

  it("rejects missing device id", async () => {
    const service = new ConnectedDeviceToolService({} as any, { invoke: sandbox.stub() } as any, {} as any);

    await expect(service.invokeAction("user-1", { action: "led_set_state" })).to.be.rejectedWith(
      AppError,
      /device id is required/i,
    );
  });

  it("rejects shell and gui permissions for the generic chat tool", async () => {
    const service = new ConnectedDeviceToolService({} as any, { invoke: sandbox.stub() } as any, {} as any);

    await expect(service.invokeAction("user-1", {
      deviceId: "device-1",
      action: "led_set_state",
      requiredPermission: "shell",
    })).to.be.rejectedWith(AppError, /only supports read or write/i);
  });

  it("rejects revoked devices before dispatch", async () => {
    const appService = {
      getDevice: sandbox.stub().resolves(makeDevice({ status: "revoked" })),
    };
    const actions = {
      invoke: sandbox.stub(),
    };
    const service = new ConnectedDeviceToolService(appService as any, actions as any, {} as any);

    await expect(service.invokeAction("user-1", {
      deviceId: "device-1",
      action: "led_set_state",
    })).to.be.rejectedWith(AppError, /revoked/i);
    expect(actions.invoke.called).to.equal(false);
  });

  it("rejects unsupported actions when the device advertises actions", async () => {
    const appService = {
      getDevice: sandbox.stub().resolves(makeDevice({ supportedActions: ["led_set_state"] })),
    };
    const actions = {
      invoke: sandbox.stub(),
    };
    const service = new ConnectedDeviceToolService(appService as any, actions as any, {} as any);

    await expect(service.invokeAction("user-1", {
      deviceId: "device-1",
      action: "unknown_action",
    })).to.be.rejectedWith(AppError, /not advertised/i);
    expect(actions.invoke.called).to.equal(false);
  });

  it("rejects devices with no advertised action metadata", async () => {
    const appService = {
      getDevice: sandbox.stub().resolves(makeDevice({ supportedActions: undefined, actionDescriptors: undefined })),
    };
    const actions = {
      invoke: sandbox.stub(),
    };
    const service = new ConnectedDeviceToolService(appService as any, actions as any, {} as any);

    await expect(service.invokeAction("user-1", {
      deviceId: "device-1",
      action: "legacy_action",
    })).to.be.rejectedWith(AppError, /not advertised/i);

    expect(actions.invoke.called).to.equal(false);
  });

  it("rejects devices that explicitly advertise no actions", async () => {
    const appService = {
      getDevice: sandbox.stub().resolves(makeDevice({ supportedActions: [], actionDescriptors: [] })),
    };
    const actions = {
      invoke: sandbox.stub(),
    };
    const service = new ConnectedDeviceToolService(appService as any, actions as any, {} as any);

    await expect(service.invokeAction("user-1", {
      deviceId: "device-1",
      action: "legacy_action",
    })).to.be.rejectedWith(AppError, /not advertised/i);

    expect(actions.invoke.called).to.equal(false);
  });

  it("validates an advertised camera profile and returns a model-safe session envelope", async () => {
    const appService = {
      getDevice: sandbox.stub().resolves(makeDevice({
        id: "3f595a46-5341-47f8-bc0f-fb2449f23352",
        realtimeMediaSources: [{
          sourceId: "pi-camera",
          kinds: ["video"],
          publisherModes: ["whip"],
          profiles: [{ id: "720p15", kind: "video", codec: "h264", width: 1280, height: 720, framesPerSecond: 15 }],
        }],
      })),
    };
    const realtimeMedia = {
      createSession: sandbox.stub().callsFake(async (_userId: string, input: any) => ({
        id: "19ee4814-a55f-4ca5-af2e-ceb0ff181184",
        userId: "user-1",
        ...input,
        transport: "local_agent_websocket",
        state: "starting",
        revision: 2,
        controlRevision: 2,
        provider: "livekit",
        providerRoomId: "room-secret",
        providerIngressId: "ingress-secret",
        providerParticipantId: "participant-secret",
        leaseExpiresAt: new Date("2026-09-03T12:01:00.000Z"),
        maximumEndsAt: new Date("2026-09-03T12:10:00.000Z"),
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    };
    const service = new ConnectedDeviceToolService(appService as any, {} as any, realtimeMedia as any);
    const args = { deviceId: "3f595a46-5341-47f8-bc0f-fb2449f23352", sourceId: "pi-camera", profileId: "720p15" };
    const context = cameraContext("connected_device_start_stream");

    const first = await service.startRealtimeMedia("user-1", args, context);
    await service.startRealtimeMedia("user-1", args, context);

    expect(realtimeMedia.createSession.firstCall.args[1].idempotencyKey).to.equal(
      realtimeMedia.createSession.secondCall.args[1].idempotencyKey,
    );
    expect(first.session).to.include({
      sessionId: "19ee4814-a55f-4ca5-af2e-ceb0ff181184",
      deviceId: args.deviceId,
      sourceId: "pi-camera",
      profileId: "720p15",
      state: "starting",
    });
    expect(first.session).not.to.have.any.keys(
      "providerRoomId",
      "providerIngressId",
      "providerParticipantId",
      "idempotencyKey",
      "activeSourceKey",
    );
  });

  it("preserves application-layer advertised-profile rejection", async () => {
    const realtimeMedia = { createSession: sandbox.stub().rejects(new AppError(
      409,
      "Connected device does not advertise the requested realtime media source",
      { code: "realtime_media_source_unavailable" },
    )) };
    const service = new ConnectedDeviceToolService({} as any, {} as any, realtimeMedia as any);

    await expect(service.startRealtimeMedia("user-1", {
      deviceId: "3f595a46-5341-47f8-bc0f-fb2449f23352",
      sourceId: "pi-camera",
      profileId: "1080p30",
    }, cameraContext("connected_device_start_stream"))).to.be.rejectedWith(AppError, /does not advertise/i);
    sinon.assert.calledOnce(realtimeMedia.createSession);
  });

  it("defaults conversational recordings to 60 seconds and omits provider internals", async () => {
    const realtimeMedia = {
      startRecording: sandbox.stub().resolves({
        id: "32b1fc22-f4d5-4a18-b6ad-b5d6c29cbb41",
        userId: "user-1",
        sessionId: "19ee4814-a55f-4ca5-af2e-ceb0ff181184",
        state: "recording",
        revision: 2,
        providerEgressId: "egress-secret",
        stagingObjectKey: "staging-secret",
        providerCleanupPending: false,
        interrupted: false,
        expiresAt: new Date("2026-09-03T12:01:00.000Z"),
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
    const service = new ConnectedDeviceToolService({} as any, {} as any, realtimeMedia as any);

    const result = await service.startRealtimeMediaRecording("user-1", {
      sessionId: "19ee4814-a55f-4ca5-af2e-ceb0ff181184",
    }, cameraContext("connected_device_start_recording"));

    expect(realtimeMedia.startRecording.firstCall.args[2]).to.include({ durationSeconds: 60 });
    expect(result.recording).not.to.have.any.keys("providerEgressId", "stagingObjectKey", "idempotencyKey", "activeSessionKey");
  });

  it("returns durable analysis status without ephemeral media or internal keys", async () => {
    const realtimeMedia = { getAnalysis: sandbox.stub().resolves({
      id: "5258c99c-cd20-4dbd-8240-d04c0ca43fe4",
      userId: "user-1",
      sessionId: "19ee4814-a55f-4ca5-af2e-ceb0ff181184",
      state: "running",
      prompt: "Describe activity",
      frameCount: 3,
      retainEvidence: false,
      conversationId: "61493a4c-e849-4f75-b4f1-9e94451385c4",
      runId: "db07f7e5-7512-49b9-8af1-d16651d30ee8",
      ephemeralMediaIds: ["secret-media-id"],
      idempotencyKey: "secret-key",
      createdAt: new Date(),
      updatedAt: new Date(),
    }) };
    const service = new ConnectedDeviceToolService({} as any, {} as any, realtimeMedia as any);

    const result = await service.getRealtimeMediaAnalysis("user-1", {
      analysisId: "5258c99c-cd20-4dbd-8240-d04c0ca43fe4",
    });

    sinon.assert.calledOnceWithExactly(realtimeMedia.getAnalysis, "user-1", "5258c99c-cd20-4dbd-8240-d04c0ca43fe4");
    expect(result.analysis).to.include({ state: "running", conversationId: "61493a4c-e849-4f75-b4f1-9e94451385c4" });
    expect(result.analysis).not.to.have.any.keys("ephemeralMediaIds", "idempotencyKey", "prompt", "userId");
  });

  it("fails before camera side effects when provider call identity is unavailable", async () => {
    const realtimeMedia = { startRecording: sandbox.stub() };
    const service = new ConnectedDeviceToolService({} as any, {} as any, realtimeMedia as any);

    await expect(service.startRealtimeMediaRecording("user-1", {
      sessionId: "19ee4814-a55f-4ca5-af2e-ceb0ff181184",
    })).to.be.rejectedWith(AppError, /identity is unavailable/i);
    sinon.assert.notCalled(realtimeMedia.startRecording);
  });

  it("rejects malformed camera IDs and unknown arguments at the runtime boundary", async () => {
    const realtimeMedia = { stopSession: sandbox.stub() };
    const service = new ConnectedDeviceToolService({} as any, {} as any, realtimeMedia as any);

    const failure = await service.stopRealtimeMedia("user-1", {
      sessionId: "not-a-uuid",
      providerRoomId: "must-not-be-accepted",
    }).catch(error => error);

    expect(failure).to.be.instanceOf(AppError);
    expect(failure.code).to.equal("connected_device_camera_arguments_invalid");
    sinon.assert.notCalled(realtimeMedia.stopSession);
  });
});

function cameraContext(functionName: string) {
  return {
    userId: "user-1",
    runId: "run-1",
    invocation: { providerToolCallId: "provider-call-1", functionName },
    conversation: { id: "conversation-1" },
  };
}

function makeDevice(overrides: Partial<ConnectedDevice> = {}): ConnectedDevice {
  const now = new Date("2026-07-08T00:00:00.000Z");
  return {
    id: "device-1",
    userId: "user-1",
    label: "Standalone Arduino",
    deviceName: "Arduino UNO R4 WiFi",
    deviceKind: "arduino_uno_r4_wifi",
    platform: "arduino",
    runtimeKind: "embedded_http",
    status: "online",
    trusted: false,
    supportedActions: ["led_set_state"],
    actionDescriptors: [],
    supportedEvents: [],
    eventDescriptors: [],
    defaultAllowedRoots: [],
    defaultPermissions: {
      read: true,
      write: true,
      shell: false,
      gui: false,
    },
    firstSeenAt: now,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}
