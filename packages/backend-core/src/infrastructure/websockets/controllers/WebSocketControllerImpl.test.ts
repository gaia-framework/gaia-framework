import { expect } from "chai";
import sinon from "sinon";
import type { SocketWrapper } from "../../../shared/types/SocketWrapper.js";
import { WebSocketControllerImpl } from "./WebSocketControllerImpl.js";

describe("WebSocketControllerImpl", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("does not disconnect durable state when a stale local-agent socket closes", async () => {
    const localAgentToolService = {
      removeWebSocketConnection: sinon.stub().resolves(false),
    };
    const connectedDeviceAppService = {
      markConnectionDisconnected: sinon.stub().resolves(),
    };
    const webSocketMediator = {
      closeConnection: sinon.stub().resolves(),
    };
    const socket = createSocket();
    const controller = new WebSocketControllerImpl(
      {} as any,
      {} as any,
      webSocketMediator as any,
      { info: sinon.stub() } as any,
      localAgentToolService as any,
      {} as any,
      {} as any,
      {} as any,
      connectedDeviceAppService as any,
    );

    await controller.handleClose(socket);

    sinon.assert.calledOnceWithExactly(
      localAgentToolService.removeWebSocketConnection,
      "session-1",
      socket,
    );
    sinon.assert.notCalled(
      connectedDeviceAppService.markConnectionDisconnected,
    );
    expect(socket.close.calledOnce).to.equal(true);
  });
});

function createSocket(): SocketWrapper & { close: sinon.SinonStub } {
  return {
    connectionId: "connection-old",
    route: "local-agent",
    userId: "user-1",
    sessionId: "session-1",
    send: sinon.stub(),
    on: sinon.stub() as any,
    close: sinon.stub(),
  };
}
