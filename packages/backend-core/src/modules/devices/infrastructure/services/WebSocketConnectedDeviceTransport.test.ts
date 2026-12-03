import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import type { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import type { ConnectedDeviceCommand } from "../../domain/entities/ConnectedDevice.js";
import { WebSocketConnectedDeviceTransport } from "./WebSocketConnectedDeviceTransport.js";

chai.use(chaiAsPromised);
const { expect } = chai;

describe("WebSocketConnectedDeviceTransport", () => {
  const commandId = "11111111-1111-5111-8111-111111111111";

  function command(overrides: Partial<ConnectedDeviceCommand> = {}): ConnectedDeviceCommand {
    const now = new Date("2026-08-26T12:00:00.000Z");
    return {
      id: commandId,
      userId: "user-1",
      deviceId: "device-1",
      action: "camera_capture_image",
      payload: { width: 640 },
      requiredPermission: "read",
      transport: "local_agent_websocket",
      commandHash: "hash",
      status: "pending",
      outcomeCertainty: "known",
      expiresAt: new Date(now.getTime() + 30_000),
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    };
  }

  function createHarness(enqueued = command()) {
    const invokeWebSocket = sinon.stub().resolves({ mediaId: "media-1" });
    const enqueueCommand = sinon.stub().resolves(enqueued);
    const completeDirectCommand = sinon.stub().callsFake(async (_userId, input) => command({
      status: input.status,
      resultPayload: input.resultPayload,
      lastError: input.lastError,
    }));
    const appService = { enqueueCommand, completeDirectCommand } as unknown as ConnectedDeviceAppService;
    const transport = new WebSocketConnectedDeviceTransport(
      () => ({ invokeWebSocket } as any),
      () => appService,
    );
    return { appService, completeDirectCommand, enqueueCommand, invokeWebSocket, transport };
  }

  it("persists a targeted command before invoking and uses its ID as the artifact parent", async () => {
    const { completeDirectCommand, enqueueCommand, invokeWebSocket, transport } = createHarness();

    const result = await transport.invoke("user-1", {
      deviceId: "device-1",
      action: "camera_capture_image",
      payload: { width: 640 },
      requiredPermission: "read",
      idempotencyKey: commandId,
    });

    expect(result).to.deep.equal({ mediaId: "media-1" });
    sinon.assert.calledWithMatch(enqueueCommand, "user-1", {
      commandId,
      deviceId: "device-1",
      action: "camera_capture_image",
    });
    sinon.assert.calledWithMatch(invokeWebSocket, "user-1", { idempotencyKey: commandId });
    sinon.assert.calledWithMatch(completeDirectCommand, "user-1", {
      commandId,
      status: "succeeded",
      resultPayload: { mediaId: "media-1" },
    });
  });

  it("returns a stored successful result without rerunning the device action", async () => {
    const { invokeWebSocket, transport } = createHarness(command({
      status: "succeeded",
      completedAt: new Date(),
      resultPayload: { mediaId: "stored-media" },
    }));

    const result = await transport.invoke("user-1", {
      deviceId: "device-1",
      action: "camera_capture_image",
      idempotencyKey: commandId,
    });

    expect(result).to.deep.equal({ mediaId: "stored-media" });
    sinon.assert.notCalled(invokeWebSocket);
  });

  it("never reruns a command whose outcome is already unknown", async () => {
    const { invokeWebSocket, transport } = createHarness(command({
      status: "outcome_unknown",
      outcomeCertainty: "outcome_unknown",
      lastError: "Connection closed before the result was acknowledged",
    }));

    await expect(transport.invoke("user-1", {
      deviceId: "device-1",
      action: "camera_capture_image",
      idempotencyKey: commandId,
    })).to.be.rejectedWith("Connection closed before the result was acknowledged");
    sinon.assert.notCalled(invokeWebSocket);
  });

  it("records disconnects as outcome unknown and preserves the original failure", async () => {
    const { completeDirectCommand, invokeWebSocket, transport } = createHarness();
    invokeWebSocket.rejects(new Error("Local agent connection closed"));

    await expect(transport.invoke("user-1", {
      deviceId: "device-1",
      action: "camera_capture_image",
      idempotencyKey: commandId,
    })).to.be.rejectedWith("Local agent connection closed");
    sinon.assert.calledWithMatch(completeDirectCommand, "user-1", {
      commandId,
      status: "outcome_unknown",
    });
  });

  it("preserves the legacy untargeted WebSocket invocation path", async () => {
    const invokeWebSocket = sinon.stub().resolves({ ok: true });
    const transport = new WebSocketConnectedDeviceTransport(() => ({ invokeWebSocket } as any));

    expect(await transport.invoke("user-1", { action: "legacy_action" })).to.deep.equal({ ok: true });
    sinon.assert.calledOnce(invokeWebSocket);
  });

  it("derives the same UUID command ID from a non-UUID idempotency key", async () => {
    const first = createHarness();
    const second = createHarness();
    const request = {
      deviceId: "device-1",
      action: "camera_capture_image",
      idempotencyKey: "run-1:tool-call-1",
    };

    await first.transport.invoke("user-1", request);
    await second.transport.invoke("user-1", request);

    const firstId = first.enqueueCommand.firstCall.args[1].commandId;
    const secondId = second.enqueueCommand.firstCall.args[1].commandId;
    expect(firstId).to.equal(secondId).and.match(/^[0-9a-f-]{36}$/);
  });
});
