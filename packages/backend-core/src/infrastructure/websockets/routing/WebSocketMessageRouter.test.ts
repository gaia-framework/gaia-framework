import { expect } from "chai";
import sinon from "sinon";
import { WebSocketMessageRouter } from "./WebSocketMessageRouter.js";
import { WebSocketHandlerContext } from "../base/contexts/WebsocketHandlerContext.js";
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import { EmitterMessageHandler } from "../base/handlers/EmitterMessageHandler.js";
import { SocketWrapper } from "../../../shared/types/SocketWrapper.js";
import { IncomingSocketMessage } from "../types/types.js";
import { WinstonLoggerService } from "../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { WebSocketRealtimeHandler } from "../handlers/api/WebSocketRealtimeHandler.js";
import { WebSocketLocalAgentHandler } from "../handlers/api/WebSocketLocalAgentHandler.js";
import EventEmitter from "events";

describe("WebSocketMessageRouter", () => {
  let realtimeHandler: sinon.SinonStubbedInstance<EmitterMessageHandler<WebSocketHandlerContext>>;
  let localAgentHandler: sinon.SinonStubbedInstance<EmitterMessageHandler<WebSocketHandlerContext>>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let runnerAgentResponseHandler: EmitterMessageHandler<WebSocketHandlerContext>;
  let botDeliveryResponseHandler: EmitterMessageHandler<WebSocketHandlerContext>;
  let router: WebSocketMessageRouter;

  const socket: SocketWrapper = {
    connectionId: "conn-1",
    route: "test",
    userId: "user-1",
    send: sinon.stub(),
    on: sinon.stub(),
    close: sinon.stub()
  };

  const context: WebSocketHandlerContext = {
    message: { data: "hello" } as IncomingSocketMessage,
    socket,
    messageType: "text",
    connectionId: "conn-1"
  };

  beforeEach(() => {
    realtimeHandler = sinon.createStubInstance(WebSocketRealtimeHandler);
    localAgentHandler = sinon.createStubInstance(WebSocketLocalAgentHandler);
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    runnerAgentResponseHandler = {
      emitter: new EventEmitter(),
      canHandle: sinon.stub(),
      handle: sinon.stub()
    };
    botDeliveryResponseHandler = {
      emitter: new EventEmitter(),
      canHandle: sinon.stub(),
      handle: sinon.stub(),
    };

    router = new WebSocketMessageRouter(
      realtimeHandler,
      localAgentHandler,
      runnerAgentResponseHandler,
      botDeliveryResponseHandler as any,
      loggerService
    );
  });

  it("should call the first handler that can handle the context", async () => {
    realtimeHandler.canHandle.returns(false);
    localAgentHandler.canHandle.returns(true);
    localAgentHandler.handle.resolves("handled by localAgent");

    const result = await router.routeMessage(context);
    expect(localAgentHandler.handle.calledOnceWith(context)).to.equal(true);
    expect(result).to.equal("handled by localAgent");
  });
});
