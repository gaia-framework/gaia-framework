import { expect } from "chai";
import sinon from "sinon";
import { WebsocketCommandDispatcher } from "./WebsocketCommandDispatcher.js";
import { WebsocketCommand } from "../base/commands/WebsocketCommand.js";
import { WebsocketEmitterCommand } from "../base/commands/WebsocketEmitterCommand.js";
import { WebSocketHandlerContext } from "../base/contexts/WebsocketHandlerContext.js";
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import { WebsocketLocalAgentResponseCommand } from "../commands/localagent/WebsocketLocalAgentResponseCommand.js";
import { WebsocketRealtimeCommand } from "../commands/realtime/WebsocketRealtimeCommand.js";
import { WinstonLoggerService } from "../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { IncomingSocketMessage } from "../types/types.js";

function createContext(overrides: Partial<WebSocketHandlerContext> = {}): WebSocketHandlerContext {
  return {
    message: { data: "hello" } as IncomingSocketMessage,
    socket: {} as any,
    messageType: "text",
    connectionId: "conn1",
    ...overrides,
  };
}

describe("WebsocketCommandDispatcher", () => {
  let commandA: sinon.SinonStubbedInstance<WebsocketCommand>;
  let commandB: sinon.SinonStubbedInstance<WebsocketEmitterCommand>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let dispatcher: WebsocketCommandDispatcher;

  beforeEach(() => {
    commandA = sinon.createStubInstance(WebsocketLocalAgentResponseCommand);
    commandA.prefix = "cmdA";
    commandA.execute.resolves("resultA");

    commandB = sinon.createStubInstance(WebsocketRealtimeCommand);
    commandB.prefix = "cmdB";
    commandB.execute.resolves("resultB");

    loggerService = sinon.createStubInstance(WinstonLoggerService);

    dispatcher = new WebsocketCommandDispatcher(
      [commandA, commandB],
      loggerService
    );
  });

  describe("getCommand", () => {
    it("should return the correct command for a registered prefix", () => {
      expect(dispatcher.getCommand("cmdA")).to.equal(commandA);
      expect(dispatcher.getCommand("cmdB")).to.equal(commandB);
    });

    it("should return undefined for an unregistered prefix", () => {
      expect(dispatcher.getCommand("unknown")).to.be.undefined;
    });
  });

  describe("hasCommand", () => {
    it("should return true for a registered prefix", () => {
      expect(dispatcher.hasCommand("cmdA")).to.equal(true);
      expect(dispatcher.hasCommand("cmdB")).to.equal(true);
    });

    it("should return false for an unregistered prefix", () => {
      expect(dispatcher.hasCommand("notfound")).to.equal(false);
    });
  });

  describe("execute", () => {
    it("should call execute on the correct command and return its result", async () => {
      const context = createContext();
      const result = await dispatcher.execute("cmdA", context);
      expect(commandA.execute.calledOnceWith(context)).to.equal(true);
      expect(result).to.equal("resultA");
    });

    it("should return undefined and not call execute for unknown prefix", async () => {
      const context = createContext();
      const result = await dispatcher.execute("unknown", context);
      expect(result).to.be.undefined;
      expect(commandA.execute.called).to.equal(false);
      expect(commandB.execute.called).to.equal(false);
    });

    it("should pass callback to command execute", async () => {
      const context = createContext();
      const callback = sinon.stub();
      await dispatcher.execute("cmdB", context, callback);
      expect(commandB.execute.calledOnceWith(context, callback)).to.equal(true);
    });
  });
});