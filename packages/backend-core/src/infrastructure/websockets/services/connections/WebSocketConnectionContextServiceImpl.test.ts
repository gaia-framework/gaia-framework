import { expect } from "chai";
import sinon from "sinon";
import { WebSocketConnectionContextServiceImpl } from "./WebSocketConnectionContextServiceImpl.js";
import { WebSocketConnectionContextStore } from "../../store/WebSocketConnectionContextStore.js";
import { WebSocketConnectionContext } from "../../base/contexts/WebSocketConnectionContext.js";

describe("WebSocketConnectionContextServiceImpl", () => {
  let store: sinon.SinonStubbedInstance<WebSocketConnectionContextStore>;
  let service: WebSocketConnectionContextServiceImpl;

  beforeEach(() => {
    store = sinon.createStubInstance(WebSocketConnectionContextStore);
    service = new WebSocketConnectionContextServiceImpl(store as any);
  });

  describe("getConversationId", () => {
    it("should return the conversationId from context", () => {
      const context = { socket: { conversationId: "conv123" } } as WebSocketConnectionContext;
      store.get.withArgs("conn1").returns(context);
      expect(service.getConversationId("conn1")).to.equal("conv123");
    });

    it("should return undefined if context is missing", () => {
      store.get.withArgs("conn2").returns(undefined);
      expect(service.getConversationId("conn2")).to.be.undefined;
    });
  });

  describe("getUserId", () => {
    it("should return userId from context", () => {
      const context = { socket: { userId: "userABC" } } as WebSocketConnectionContext;
      store.get.withArgs("conn3").returns(context);
      expect(service.getUserId("conn3")).to.equal("userABC");
    });

    it("should return userId from context.socket if not set on context", () => {
      const context = { socket: { userId: "userXYZ" } } as WebSocketConnectionContext;
      store.get.withArgs("conn4").returns(context);
      expect(service.getUserId("conn4")).to.equal("userXYZ");
    });

    it("should throw if context and socket.userId are missing", () => {
      store.get.withArgs("conn5").returns(undefined);
      expect(() => service.getUserId("conn5")).to.throw("No userId found for connectionId: conn5");
    });
  });
});