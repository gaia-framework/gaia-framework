import { expect } from "chai";
import { RealtimeWorkingContextRegistry } from "./RealtimeWorkingContextRegistry.js";

describe("RealtimeWorkingContextRegistry", () => {
  it("moves from unknown to known-empty and tracks canonical messages", () => {
    const registry = new RealtimeWorkingContextRegistry();
    registry.start("connection-1", "conversation-1");
    expect(registry.snapshot("connection-1")).to.deep.equal({
      conversationId: "conversation-1",
      state: "unknown",
    });

    registry.setKnownMessages("connection-1", []);
    expect(registry.snapshot("connection-1")).to.deep.equal({
      conversationId: "conversation-1",
      state: "known",
      messageIds: [],
    });

    registry.addMessage("connection-1", "message-1");
    registry.addMessage("connection-1", "message-1");
    registry.addMessage("connection-1", "message-2");
    expect(registry.snapshot("connection-1")).to.deep.equal({
      conversationId: "conversation-1",
      state: "known",
      messageIds: ["message-1", "message-2"],
    });

    registry.removeMessage("connection-1", "message-1");
    expect(registry.snapshot("connection-1")).to.deep.equal({
      conversationId: "conversation-1",
      state: "known",
      messageIds: ["message-2"],
    });
  });

  it("never turns partial state into known coverage and clears connection state", () => {
    const registry = new RealtimeWorkingContextRegistry();
    registry.start("connection-1", "conversation-1");
    registry.addMessage("connection-1", "message-1");
    expect(registry.snapshot("connection-1").state).to.equal("unknown");

    registry.setKnownMessages("connection-1", ["message-1"]);
    registry.markUnknown("connection-1");
    registry.addMessage("connection-1", "message-2");
    expect(registry.snapshot("connection-1")).to.deep.equal({
      conversationId: "conversation-1",
      state: "unknown",
    });

    registry.clear("connection-1");
    expect(registry.snapshot("connection-1")).to.deep.equal({ state: "unknown" });
  });

  it("returns immutable snapshots", () => {
    const registry = new RealtimeWorkingContextRegistry();
    registry.start("connection-1", "conversation-1");
    registry.setKnownMessages("connection-1", ["message-1"]);
    const snapshot = registry.snapshot("connection-1");

    expect(Object.isFrozen(snapshot)).to.equal(true);
    expect(snapshot.state === "known" && Object.isFrozen(snapshot.messageIds)).to.equal(true);
  });

  it("reports unknown coverage while canonical message persistence is in flight", () => {
    const registry = new RealtimeWorkingContextRegistry();
    registry.start("connection-1", "conversation-1");
    registry.setKnownMessages("connection-1", ["message-1"]);

    registry.beginMessagePersistence("connection-1");
    expect(registry.snapshot("connection-1")).to.deep.equal({
      conversationId: "conversation-1",
      state: "unknown",
    });
    registry.completeMessagePersistence("connection-1", "message-2");
    expect(registry.snapshot("connection-1")).to.deep.equal({
      conversationId: "conversation-1",
      state: "known",
      messageIds: ["message-1", "message-2"],
    });
  });

  it("normalizes connection IDs consistently for removal, snapshots, and cleanup", () => {
    const registry = new RealtimeWorkingContextRegistry();
    registry.start(" connection-1 ", "conversation-1");
    registry.setKnownMessages("connection-1", ["message-1", "message-2"]);

    registry.removeMessage(" connection-1 ", "message-1");
    expect(registry.snapshot(" connection-1 ")).to.deep.equal({
      conversationId: "conversation-1",
      state: "known",
      messageIds: ["message-2"],
    });

    registry.clear(" connection-1 ");
    expect(registry.snapshot("connection-1")).to.deep.equal({ state: "unknown" });
  });
});
