import { expect } from "chai";
import sinon from "sinon";
import { WebSocketLocalAgentHandler } from "./WebSocketLocalAgentHandler.js";
import { RealtimeMediaControlBridge } from "../../../../shared/application/services/media/RealtimeMediaControlBridge.js";
import type { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";

describe("Local agent realtime media rejection", () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function setup(enabled = true) {
    const bridge = sandbox.createStubInstance(RealtimeMediaControlBridge);
    bridge.accept.resolves();
    const logger = { info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub(), debug: sandbox.stub() };
    type Dependencies = ConstructorParameters<typeof WebSocketLocalAgentHandler>;
    const handler = new WebSocketLocalAgentHandler(
      { canHandle: () => false, handle: async () => undefined },
      logger,
      {} as Dependencies[2],
      {} as Dependencies[3],
      {} as Dependencies[4],
      enabled ? bridge : undefined,
    );
    const socket = {
      userId: "user-1", sessionId: "agent-session-1", deviceId: "device-1",
      route: "local-agent", send: sandbox.stub(), close: sandbox.stub(),
    };
    const valid = {
      type: "realtime_media_state", messageId: "state-1", sentAt: new Date().toISOString(),
      payload: { sessionId: "media-session-1", revision: 1, state: "live", observedAt: new Date().toISOString() },
    };
    const handle = (data: unknown) => handler.handle({ socket, message: { data } } as unknown as WebSocketHandlerContext);
    return { bridge, logger, socket, valid, handle };
  }

  it("rejects malformed uplinks without forwarding or closing, then accepts a valid message", async () => {
    const fixture = setup();
    await fixture.handle({ type: "realtime_media_state", payload: { sessionId: "secret-invalid-payload" } });
    expect(fixture.bridge.accept.called).to.equal(false);
    expect(fixture.socket.close.called).to.equal(false);
    expect(fixture.socket.send.calledOnce).to.equal(true);
    expect(JSON.parse(fixture.socket.send.firstCall.args[0])).to.deep.equal({
      type: "error", data: "Local agent realtime media message rejected.",
    });
    expect(JSON.stringify(fixture.logger.warn.args)).not.to.include("secret-invalid-payload");
    await fixture.handle(fixture.valid);
    expect(fixture.bridge.accept.calledOnce).to.equal(true);
    expect(fixture.bridge.accept.firstCall.args[0]).to.include({
      userId: "user-1", deviceId: "device-1", sessionId: "media-session-1", transport: "local_agent_websocket",
    });
  });

  it("contains ingress failures without exposing their details", async () => {
    const fixture = setup();
    fixture.bridge.accept.rejects(new Error("private-provider-detail"));
    await fixture.handle(fixture.valid);
    expect(fixture.bridge.accept.calledOnce).to.equal(true);
    expect(fixture.socket.close.called).to.equal(false);
    expect(fixture.socket.send.calledOnce).to.equal(true);
    expect(JSON.stringify([fixture.socket.send.args, fixture.logger.warn.args])).not.to.include("private-provider-detail");
  });

  it("rejects uplinks when realtime media is disabled without closing the control connection", async () => {
    const fixture = setup(false);
    await fixture.handle(fixture.valid);
    expect(fixture.socket.send.calledOnce).to.equal(true);
    expect(fixture.socket.close.called).to.equal(false);
  });
});
