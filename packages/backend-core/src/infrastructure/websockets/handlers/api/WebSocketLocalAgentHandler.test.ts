import { expect } from "chai";
import sinon from "sinon";
import { encodeArtifactChunkFrame } from "@gaia-framework/connected-device-protocol";
import { FolderRegistry } from "../../../code/workspace/FolderRegistry.js";
import type { LocalAgentToolService } from "../../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js";
import { WebSocketLocalAgentHandler } from "./WebSocketLocalAgentHandler.js";

describe("WebSocketLocalAgentHandler", () => {
  it("keeps ordinary agents online when Code is unavailable", async () => {
    const policy = sinon.stub().throws(new Error("offline"));
    const service = {
      getSessionById: () => ({ deviceId: "desktop" }), updateSessionHello: sinon.stub(),
      isCurrentCodeSocket: sinon.stub().onFirstCall().returns(false).onSecondCall().returns(true),
    } as unknown as LocalAgentToolService;
    new FolderRegistry(policy).attach(service, new AbortController().signal);
    const send = sinon.stub();
    const close = sinon.stub();
    const handler = new WebSocketLocalAgentHandler(
      {} as any, { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() } as any, service,
      { registerLocalAgentConnection: async () => ({ device: { id: "desktop" }, connection: { id: "one" } }) } as any,
      { capabilities: () => ({ maximumChunkBytes: 4096 }) } as any,
    );
    for (const calls of [0, 1]) {
      await handler.handle({
        message: { data: { type: "local_agent_hello", payload: {} } },
        socket: { userId: "alice", sessionId: "current", route: "local-agent", send, close },
      } as any);
      expect(policy.callCount).to.equal(calls);
      expect(close.called).to.equal(false);
      const result = JSON.parse(send.lastCall.args[0]);
      expect(result.type).to.equal("local_agent_device_registered");
      expect(result.payload.protocol.features).not.to.include("code_folder_registration_v1");
    }
  });

  it("accepts a device-bound hello when the payload omits device id", async () => {
    const responseHandler = {
      canHandle: sinon.stub().returns(true),
      handle: sinon.stub().resolves(),
    };
    const logger = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    };
    const localAgentToolService = {
      getSessionById: sinon.stub().returns({
        deviceId: "device-1",
        label: "Workbench Pi",
      }),
      updateSessionHello: sinon.stub(),
    };
    const connectedDeviceAppService = {
      registerLocalAgentConnection: sinon.stub().resolves({
        device: { id: "device-1" },
        connection: { id: "connection-1" },
      }),
      markLocalAgentHeartbeat: sinon.stub().resolves(),
    };
    const send = sinon.stub();
    const close = sinon.stub();
    const handler = new WebSocketLocalAgentHandler(
      responseHandler as any,
      logger as any,
      localAgentToolService as any,
      connectedDeviceAppService as any,
      { capabilities: () => ({ maximumChunkBytes: 4_096 }) } as any,
    );

    await handler.handle({
      message: {
        data: {
          type: "local_agent_hello",
          payload: {
            deviceName: "Workbench Pi",
          },
        },
      },
      socket: {
        userId: "user-1",
        sessionId: "session-1",
        connectionId: "connection-1",
        route: "local-agent",
        send,
        close,
      },
    } as any);

    expect(connectedDeviceAppService.registerLocalAgentConnection.calledOnce).to.equal(true);
    expect(connectedDeviceAppService.registerLocalAgentConnection.firstCall.args[0]).to.deep.include({
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      deviceId: "device-1",
      label: "Workbench Pi",
    });
    expect(localAgentToolService.updateSessionHello.calledOnceWith(
      "session-1",
      { deviceName: "Workbench Pi" },
      "device-1",
    )).to.equal(true);
    expect(connectedDeviceAppService.registerLocalAgentConnection.firstCall.args[0].connectionId).to.equal("connection-1");
    expect(send.calledOnce).to.equal(true);
    expect(JSON.parse(send.firstCall.args[0])).to.deep.equal({
      type: "local_agent_device_registered",
      payload: {
        deviceId: "device-1",
        protocol: {
          version: 1,
          eventAcknowledgments: true,
          features: ["device_event_ack", "command_deduplication", "artifact_transfer_v1", "realtime_media_v1"],
          artifactChunkBytes: 4_096,
        },
      },
    });
    expect(close.called).to.equal(false);
  });

  it("uses the persisted connected-device connection for artifact ingress", async () => {
    const artifactIngress = {
      capabilities: sinon.stub().returns({ maximumChunkBytes: 4_096 }),
      start: sinon.stub().resolves({ status: "accept", nextSequence: 0 }),
    };
    const handler = new WebSocketLocalAgentHandler(
      { canHandle: sinon.stub().returns(false), handle: sinon.stub() } as any,
      { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() } as any,
      {
        getSessionById: sinon.stub().returns({ deviceId: "device-1" }),
        updateSessionHello: sinon.stub(),
      } as any,
      {
        registerLocalAgentConnection: sinon.stub().resolves({
          device: { id: "device-1" },
          connection: { id: "persisted-connection-1" },
        }),
      } as any,
      artifactIngress as any,
    );
    const socket = {
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "socket-connection-1",
      route: "local-agent",
      send: sinon.stub(),
      close: sinon.stub(),
    };

    await handler.handle({
      message: { data: { type: "local_agent_hello", payload: {} } },
      socket,
    } as any);
    await handler.handle({
      message: {
        data: {
          type: "artifact_start",
          messageId: "5b6936e6-2e3c-48ba-bce3-e6321d8fa5ee",
          sentAt: new Date().toISOString(),
          payload: {
            transferId: "f525239b-94fc-4fc4-b809-3b9341d47ef8",
            purpose: "camera_snapshot",
            contentType: "image/jpeg",
            size: 4,
            sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            parent: { type: "command", id: "87f52fa9-e4c9-47cf-b5cc-3799fa47199d" },
          },
        },
      },
      socket,
    } as any);

    expect(artifactIngress.start.calledOnce).to.equal(true);
    expect(artifactIngress.start.firstCall.args[0]).to.include({
      connectionId: "persisted-connection-1",
      deviceId: "device-1",
      sessionId: "session-1",
      transport: "local_agent_websocket",
    });
  });

  it("settles an action response before persisting its liveness touch", async () => {
    let releaseHeartbeat!: () => void;
    const heartbeat = new Promise<void>(resolve => {
      releaseHeartbeat = resolve;
    });
    const responseHandler = {
      canHandle: sinon.stub().returns(true),
      handle: sinon.stub().resolves(),
    };
    const connectedDeviceAppService = {
      markLocalAgentHeartbeat: sinon.stub().returns(heartbeat),
    };
    const handler = new WebSocketLocalAgentHandler(
      responseHandler as any,
      { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() } as any,
      {} as any,
      connectedDeviceAppService as any,
      {} as any,
    );
    const context = {
      message: { data: { id: "command-1", success: true, payload: { ok: true } } },
      socket: {
        userId: "user-1",
        sessionId: "session-1",
        ownerGeneration: 3,
        route: "local-agent",
      },
    };

    await handler.handle(context as any);

    expect(responseHandler.handle.calledOnce).to.equal(true);
    expect(connectedDeviceAppService.markLocalAgentHeartbeat.calledOnce).to.equal(true);
    releaseHeartbeat();
  });

  it("handles local-agent heartbeats without dispatching action responses", async () => {
    const responseHandler = {
      canHandle: sinon.stub().returns(true),
      handle: sinon.stub().resolves(),
    };
    const logger = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    };
    const localAgentToolService = {
      getSessionById: sinon.stub(),
      updateSessionHello: sinon.stub(),
    };
    const connectedDeviceAppService = {
      markLocalAgentHeartbeat: sinon.stub().resolves(),
    };
    const handler = new WebSocketLocalAgentHandler(
      responseHandler as any,
      logger as any,
      localAgentToolService as any,
      connectedDeviceAppService as any,
      {} as any,
    );

    await handler.handle({
      message: {
        data: {
          type: "local_agent_heartbeat",
          payload: {
            sessionId: "spoofed-session",
            deviceId: "spoofed-device",
          },
        },
      },
      socket: {
        sessionId: "session-1",
        route: "local-agent",
      },
    } as any);

    expect(connectedDeviceAppService.markLocalAgentHeartbeat.calledOnceWith("session-1")).to.equal(true);
    expect(responseHandler.handle.called).to.equal(false);
  });

  it("drops malformed device events before app-service validation", async () => {
    const responseHandler = {
      canHandle: sinon.stub().returns(true),
      handle: sinon.stub().resolves(),
    };
    const logger = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    };
    const localAgentToolService = {
      getSessionById: sinon.stub(),
      updateSessionHello: sinon.stub(),
    };
    const connectedDeviceAppService = {
      markLocalAgentHeartbeat: sinon.stub().resolves(),
      recordDeviceEvent: sinon.stub().resolves(),
    };
    const handler = new WebSocketLocalAgentHandler(
      responseHandler as any,
      logger as any,
      localAgentToolService as any,
      connectedDeviceAppService as any,
      {} as any,
    );

    await handler.handle({
      message: {
        data: {
          type: "device_event",
          payload: { celsius: 22.5 },
        },
      },
      socket: {
        userId: "user-1",
        sessionId: "session-1",
        route: "local-agent",
      },
    } as any);

    expect(connectedDeviceAppService.recordDeviceEvent.called).to.equal(false);
    expect(logger.warn.calledOnceWith("Device event received without a valid event type")).to.equal(true);
  });

  it("acknowledges an accepted reliable event using its runtime source id", async () => {
    const responseHandler = {
      canHandle: sinon.stub().returns(false),
      handle: sinon.stub().resolves(),
    };
    const logger = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    };
    const localAgentToolService = {
      getSessionById: sinon.stub(),
      updateSessionHello: sinon.stub(),
    };
    const connectedDeviceAppService = {
      ingestDeviceEvent: sinon.stub().resolves({ status: "accepted" }),
    };
    const send = sinon.stub();
    const handler = new WebSocketLocalAgentHandler(
      responseHandler as any,
      logger as any,
      localAgentToolService as any,
      connectedDeviceAppService as any,
      {} as any,
    );
    const sourceEventId = "10000000-0000-4000-8000-000000000001";

    await handler.handle({
      message: {
        data: {
          type: "device_event",
          event: "sensor.motion.detected",
          sourceEventId,
          payload: { active: true },
          severity: "info",
          occurredAt: "2026-08-24T12:00:00.000Z",
          streamKey: "pir-1",
          deliveryMode: "durable_event",
        },
      },
      socket: {
        userId: "user-1",
        sessionId: "session-1",
        ownerGeneration: 7,
        route: "local-agent",
        send,
      },
    } as any);

    expect(connectedDeviceAppService.ingestDeviceEvent.calledOnceWith({
      userId: "user-1",
      sessionId: "session-1",
      ownerGeneration: 7,
      eventType: "sensor.motion.detected",
      payload: { active: true },
      severity: "info",
      occurredAt: "2026-08-24T12:00:00.000Z",
      sourceEventId,
      streamKey: "pir-1",
      deliveryMode: "durable_event",
      ingressTransport: "local_agent_websocket",
    })).to.equal(true);
    expect(JSON.parse(send.firstCall.args[0])).to.deep.equal({
      type: "device_event_ack",
      payload: { sourceEventId, status: "accepted" },
    });
  });

  it("rejects an event envelope with unknown fields without ingesting it", async () => {
    const responseHandler = { canHandle: sinon.stub().returns(false), handle: sinon.stub().resolves() };
    const logger = { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() };
    const localAgentToolService = { getSessionById: sinon.stub(), updateSessionHello: sinon.stub() };
    const connectedDeviceAppService = { ingestDeviceEvent: sinon.stub().resolves({ status: "accepted" }) };
    const send = sinon.stub();
    const handler = new WebSocketLocalAgentHandler(
      responseHandler as any,
      logger as any,
      localAgentToolService as any,
      connectedDeviceAppService as any,
      {} as any,
    );
    const sourceEventId = "10000000-0000-4000-8000-000000000002";

    await handler.handle({
      message: { data: { type: "device_event", event: "sensor.motion.detected", sourceEventId, deviceId: "spoofed" } },
      socket: { userId: "user-1", sessionId: "session-1", route: "local-agent", send },
    } as any);

    expect(connectedDeviceAppService.ingestDeviceEvent.called).to.equal(false);
    expect(JSON.parse(send.firstCall.args[0])).to.deep.equal({
      type: "device_event_ack",
      payload: { sourceEventId, status: "rejected" },
    });
  });

  it("routes local-agent binary artifact frames to artifact ingress", async () => {
    const responseHandler = { canHandle: sinon.stub().returns(false), handle: sinon.stub().resolves() };
    const logger = { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() };
    const artifactIngress = {
      acceptChunk: sinon.stub().resolves({
        status: "chunk_ack",
        nextSequence: 1,
        receivedBytes: 3,
        transferId: "20000000-0000-4000-8000-000000000003",
      }),
    };
    const send = sinon.stub();
    const handler = new WebSocketLocalAgentHandler(
      responseHandler as any,
      logger as any,
      {} as any,
      {} as any,
      artifactIngress as any,
    );
    const transferId = "10000000-0000-4000-8000-000000000003";
    const frame = encodeArtifactChunkFrame({
      transferId,
      sequence: 0,
      offset: 0,
      sha256: "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
      bytes: Buffer.from([1, 2, 3]),
    });

    await handler.handle({
      message: { data: Buffer.from(frame) },
      messageType: "audio",
      socket: {
        userId: "user-1",
        deviceId: "device-1",
        sessionId: "session-1",
        connectionId: "connection-1",
        connectedDeviceConnectionId: "persisted-connection-1",
        route: "local-agent",
        send,
      },
    } as any);

    expect(artifactIngress.acceptChunk.calledOnce).to.equal(true);
    expect(artifactIngress.acceptChunk.firstCall.args[0]).to.deep.include({
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      connectionId: "persisted-connection-1",
      transport: "local_agent_websocket",
      transferId,
      sequence: 0,
      offset: 0,
    });
    expect(Buffer.from(artifactIngress.acceptChunk.firstCall.args[0].bytes)).to.deep.equal(Buffer.from([1, 2, 3]));
    const acknowledgment = JSON.parse(String(send.firstCall.args[0]));
    expect(acknowledgment.type).to.equal("artifact_control");
    expect(acknowledgment.payload).to.deep.include({
      transferId,
      status: "chunk_ack",
      nextSequence: 1,
      receivedBytes: 3,
    });
  });

  it("routes local-agent artifact cancellation without sending a completion response", async () => {
    const responseHandler = { canHandle: sinon.stub().returns(false), handle: sinon.stub().resolves() };
    const logger = { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() };
    const artifactIngress = { cancel: sinon.stub().resolves() };
    const send = sinon.stub();
    const handler = new WebSocketLocalAgentHandler(
      responseHandler as any,
      logger as any,
      {} as any,
      {} as any,
      artifactIngress as any,
    );
    const transferId = "10000000-0000-4000-8000-000000000004";

    await handler.handle({
      message: {
        data: {
          type: "artifact_cancel",
          messageId: "artifact-cancel-1",
          sentAt: new Date().toISOString(),
          payload: { transferId },
        },
      },
      socket: {
        userId: "user-1",
        deviceId: "device-1",
        sessionId: "session-1",
        connectionId: "connection-1",
        connectedDeviceConnectionId: "persisted-connection-1",
        route: "local-agent",
        send,
      },
    } as any);

    sinon.assert.calledOnceWithExactly(artifactIngress.cancel, sinon.match({
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      connectionId: "persisted-connection-1",
      transport: "local_agent_websocket",
      transferId,
    }));
    sinon.assert.notCalled(send);
  });
});
