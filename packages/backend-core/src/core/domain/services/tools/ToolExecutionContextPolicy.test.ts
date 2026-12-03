import { expect } from "chai";
import type { Message } from "../../models/messages/Message.js";
import {
  createToolExecutionContext,
  resolveToolWorkingContext,
} from "./ToolExecutionContextPolicy.js";

describe("ToolExecutionContextPolicy", () => {
  const message = (overrides: Partial<Message>): Message => ({
    id: "message-1",
    conversationId: "conversation-1",
    role: "user",
    content: [{ type: "text", text: "hello" }],
    ...overrides,
  });

  it("returns unknown coverage without an active conversation", () => {
    expect(resolveToolWorkingContext([message({})], undefined)).to.be.undefined;
  });

  it("returns a frozen known-empty context when no provider-visible conversation messages exist", () => {
    const result = resolveToolWorkingContext([
      message({ role: "system" }),
      message({ role: "assistant", content: [{ type: "reasoning_text", text: "hidden" }] }),
      message({ role: "assistant", content: [{ type: "intermediate_text", text: "display only" }] }),
    ], "conversation-1");

    expect(result).to.deep.equal({ messageIds: [] });
    expect(Object.isFrozen(result)).to.equal(true);
    expect(Object.isFrozen(result!.messageIds)).to.equal(true);
  });

  it("preserves canonical order, removes duplicates, and freezes populated coverage", () => {
    const result = resolveToolWorkingContext([
      message({ id: "message-2" }),
      message({ id: "message-1", role: "assistant" }),
      message({ id: "message-2" }),
    ], "conversation-1");

    expect(result).to.deep.equal({ messageIds: ["message-2", "message-1"] });
    expect(Object.isFrozen(result!.messageIds)).to.equal(true);
  });

  it("fails coverage closed when an eligible message lacks canonical identity", () => {
    expect(resolveToolWorkingContext([
      message({ id: undefined }),
    ], "conversation-1")).to.be.undefined;
    expect(resolveToolWorkingContext([
      message({ conversationId: "conversation-2" }),
    ], "conversation-1")).to.be.undefined;
  });

  it("creates immutable context and rejects working coverage without a conversation", () => {
    const abortController = new AbortController();
    const context = createToolExecutionContext({
      userId: " user-1 ",
      leaseOwnerId: ' execution-one ',
      conversationId: " conversation-1 ",
      abortSignal: abortController.signal,
      workingContext: { messageIds: ["message-1", "message-1", " message-2 "] },
    });

    expect(context).to.deep.equal({
      userId: "user-1",
      leaseOwnerId: 'execution-one',
      abortSignal: abortController.signal,
      conversation: {
        id: "conversation-1",
        workingContext: { messageIds: ["message-1", "message-2"] },
      },
    });
    expect(Object.isFrozen(context)).to.equal(true);
    expect(Object.isFrozen(context.conversation)).to.equal(true);
    expect(Object.isFrozen(context.conversation!.workingContext!.messageIds)).to.equal(true);
    expect(() => createToolExecutionContext({
      userId: "user-1",
      workingContext: { messageIds: [] },
    })).to.throw("Tool working context requires an active conversation");
    expect(() => createToolExecutionContext({
      userId: "user-1",
      conversationId: "conversation-1",
      workingContext: { messageIds: [" "] },
    })).to.throw("Tool working context requires nonblank message IDs");
  });


});
