import { expect } from "chai";
import sinon from "sinon";
import { decodeControlMessage } from "@gaia-framework/connected-device-protocol";
import { ConnectedDeviceRealtimeMediaControl } from "./ConnectedDeviceRealtimeMediaControl.js";

describe("ConnectedDeviceRealtimeMediaControl", () => {
  it("dispatches a protocol-valid lease with matching envelope and payload expiry", async () => {
    const leaseExpiresAt = new Date(Date.now() + 60_000);
    const sendMessageToWebSocket = sinon.stub();
    const control = new ConnectedDeviceRealtimeMediaControl(
      {
        getDevice: sinon.stub().resolves({
          transport: "local_agent_websocket",
          latestConnection: { sessionId: "device-session-1", status: "connected" },
        }),
      } as never,
      { sendMessageToWebSocket } as never,
      { sendMqtt: sinon.stub() } as never,
    );

    await control.renewLease({
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "media-session-1",
      revision: 2,
      leaseExpiresAt,
      restartPublisher: true,
    });

    sinon.assert.calledOnceWithExactly(sendMessageToWebSocket, "device-session-1", sinon.match.object);
    const serialized = JSON.stringify(sendMessageToWebSocket.firstCall.args[1]);
    const decoded = decodeControlMessage(serialized);
    expect(decoded.type).to.equal("realtime_media_lease");
    if (decoded.type !== "realtime_media_lease") throw new Error("Unexpected control type");
    expect(decoded.expiresAt).to.equal(leaseExpiresAt.toISOString());
    expect(decoded.payload.leaseExpiresAt).to.equal(leaseExpiresAt.toISOString());
    expect(decoded.payload.restartPublisher).to.equal(true);
  });
});
