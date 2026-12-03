import { expect } from "chai";
import { InMemoryConversationContextCache } from "./InMemoryConversationContextCache.js";
import { Message } from "../../domain/models/messages/Message.js";

describe("InMemoryConversationContextCache", () => {
  let cache: InMemoryConversationContextCache;
  const userId = "user1";
  const conversationId = "conv1";
  const conversationId2 = "conv2";
  const messages: Message[] = [
    {
      id: "m1",
      role: "user",
      content: [{ type: "text", text: "Hello!" }],
      timestamp: new Date(),
      conversationId
    },
    {
      id: "m2",
      role: "assistant",
      content: [{ type: "text", text: "Hi there!" }],
      timestamp: new Date(),
      conversationId
    }
  ];

  beforeEach(() => {
    cache = new InMemoryConversationContextCache();
  });

  it("should set and get messages for a user and conversation", async () => {
    await cache.set(userId, conversationId, messages);
    const result = await cache.get(userId, conversationId);
    expect(result).to.deep.equal(messages);
  });

  it("should return undefined if no messages are set", async () => {
    const result = await cache.get(userId, conversationId);
    expect(result).to.be.undefined;
  });

  it("should clear messages for a user and conversation", async () => {
    await cache.set(userId, conversationId, messages);
    await cache.clear(userId, conversationId);
    const result = await cache.get(userId, conversationId);
    expect(result).to.be.undefined;
  });

  it("should only clear the specified conversation", async () => {
    await cache.set(userId, conversationId, messages);
    await cache.set(userId, conversationId2, [messages[0]]);
    await cache.clear(userId, conversationId);
    const remaining = await cache.get(userId, conversationId2);
    expect(remaining).to.deep.equal([messages[0]]);
  });

  it("should get all conversations for a user", async () => {
    await cache.set(userId, conversationId, messages);
    await cache.set(userId, conversationId2, [messages[0]]);
    const all = await cache.getAll(userId);
    expect(all.size).to.equal(2);
    expect(all.get(conversationId)).to.deep.equal(messages);
    expect(all.get(conversationId2)).to.deep.equal([messages[0]]);
  });

  it("should return empty map if user has no conversations", async () => {
    const all = await cache.getAll("unknownUser");
    expect(all.size).to.equal(0);
  });
});