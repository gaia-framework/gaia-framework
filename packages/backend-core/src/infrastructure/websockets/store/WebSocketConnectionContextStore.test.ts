import { expect } from "chai";
import { WebSocketConnectionContextStore } from "./WebSocketConnectionContextStore.js";
import { WebSocketConnectionContext } from "../base/contexts/WebSocketConnectionContext.js";
import { SocketWrapper } from "../../../shared/types/SocketWrapper.js";

function createContext(overrides: Partial<SocketWrapper> = {}): WebSocketConnectionContext {
  return {
    socket: {
      connectionId: overrides.connectionId ?? "defaultId",
      conversationId: overrides.conversationId,
      platform: overrides.platform,
      userId: overrides.userId,
      sessionId: overrides.sessionId,
      route: overrides.route ?? "/",
      send: overrides.send ?? (() => {}),
      on: overrides.on ?? (() => {}),
      close: overrides.close ?? (() => {}),
      ...overrides,
    } as SocketWrapper,
  };
}

describe("WebSocketConnectionContextStore", () => {
  let store: WebSocketConnectionContextStore;

  beforeEach(() => {
    store = new WebSocketConnectionContextStore();
  });

  describe("set", () => {
    it("should store a context for a connectionId", () => {
      const context = createContext({ connectionId: "abc123" });
      store.set("abc123", context);
      expect(store.get("abc123")).to.equal(context);
    });
  });

  describe("get", () => {
    it("should return the context for a given connectionId", () => {
      const context = createContext({ connectionId: "xyz789" });
      store.set("xyz789", context);
      expect(store.get("xyz789")).to.equal(context);
    });

    it("should return undefined for unknown connectionId", () => {
      expect(store.get("does-not-exist")).to.be.undefined;
    });
  });

  describe("remove", () => {
    it("should remove the context for a connectionId", () => {
      const context = createContext({ connectionId: "removeMe" });
      store.set("removeMe", context);
      store.remove("removeMe");
      expect(store.get("removeMe")).to.be.undefined;
    });
  });

  describe("values", () => {
    it("should return all stored contexts", () => {
      const contextA = createContext({ connectionId: "A" });
      const contextB = createContext({ connectionId: "B" });
      store.set("A", contextA);
      store.set("B", contextB);
      const values = Array.from(store.values());
      expect(values).to.have.members([contextA, contextB]);
      expect(values).to.have.length(2);
    });
  });
});