import { expect } from "chai";
import sinon from "sinon";
import { RedisConversationContextCache } from "./RedisConversationContextCache.js";
import { RedisClientManager } from "../../../shared/cache/redis/RedisClientManager.js";
import { Message } from "../../domain/models/messages/Message.js";
import { RedisClientManagerImpl } from "../../../infrastructure/cache/RedisClientManagerImpl.js";

const userId = "user1";
const conversationId = "conv1";
const messages: Message[] = [
  { id: "m1", role: "user", content: [{ type: "text", text: "Hi" }], timestamp: new Date(), conversationId }
];

describe("RedisConversationContextCache", () => {
  let cache: RedisConversationContextCache;
  let redisClientManager: sinon.SinonStubbedInstance<RedisClientManager>;
  let redisMock: any;

  beforeEach(() => {
    redisClientManager = sinon.createStubInstance(RedisClientManagerImpl);
    cache = new RedisConversationContextCache(redisClientManager);
    redisMock = {
      get: sinon.stub(),
      set: sinon.stub(),
      sAdd: sinon.stub(),
      expire: sinon.stub(),
      del: sinon.stub(),
      sRem: sinon.stub(),
      sCard: sinon.stub(),
      sMembers: sinon.stub()
    };
    redisClientManager.getClient.returns(redisMock);
  });

  afterEach(() => {
    sinon.restore();
  });

  describe("get", () => {
    it("should get messages from redis", async () => {
      const stringifiedMessages = messages.map(m => ({
        ...m,
        timestamp: m.timestamp ? m.timestamp.toISOString() : undefined
      }));
      redisMock.get.resolves(JSON.stringify(stringifiedMessages));
      const result = await cache.get(userId, conversationId);

      expect(result).to.deep.equal(stringifiedMessages);
      expect(redisMock.get.calledOnceWithExactly(`conversation:${userId}:${conversationId}`)).to.equal(true);
    });
  });

  describe("set", () => {
    it("should set messages in redis", async () => {
      redisMock.set.resolves("OK");
      redisMock.sAdd.resolves(1);
      redisMock.expire.resolves(true);

      await cache.set(userId, conversationId, messages);
      expect(redisMock.set.calledOnceWithExactly(
        `conversation:${userId}:${conversationId}`,
        JSON.stringify(messages),
        { EX: 3600 }
      )).to.equal(true);
      expect(redisMock.sAdd.calledOnceWithExactly(`conversation:${userId}:index`, conversationId)).to.equal(true);
      expect(redisMock.expire.calledOnceWithExactly(`conversation:${userId}:index`, 3600)).to.equal(true);
    });
  });

  describe("clear", () => {
    it("should clear messages from redis", async () => {
      redisMock.del.resolves(1);
      redisMock.sRem.resolves(1);
      redisMock.sCard.resolves(0);

      await cache.clear(userId, conversationId);

      expect(redisMock.del.calledWith(`conversation:${userId}:${conversationId}`)).to.equal(true);
      expect(redisMock.del.calledWith(`conversation:${userId}:index`)).to.equal(true);
      expect(redisMock.sRem.calledWith(`conversation:${userId}:index`, conversationId)).to.equal(true);
      expect(redisMock.sCard.calledWith(`conversation:${userId}:index`)).to.equal(true);
      expect(redisMock.del.callCount).to.equal(2);
    });

    it("should not delete index if conversations remain", async () => {
      redisMock.del.resolves(1);
      redisMock.sRem.resolves(1);
      redisMock.sCard.resolves(2);

      await cache.clear(userId, conversationId);

      expect(redisMock.del.calledWith(`conversation:${userId}:${conversationId}`)).to.equal(true);
      expect(redisMock.del.callCount).to.equal(1); // Only the conversation key should be deleted
      expect(redisMock.del.calledWith(`conversation:${userId}:index`)).to.equal(false);
      expect(redisMock.sRem.calledWith(`conversation:${userId}:index`, conversationId)).to.equal(true);
      expect(redisMock.sCard.calledWith(`conversation:${userId}:index`)).to.equal(true); // <-- FIXED LINE
    });
  });

  describe("getAll", () => {
    it("should get all conversations for a user", async () => {
      const stringifiedMessages = messages.map(m => ({
        ...m,
        timestamp: m.timestamp ? m.timestamp.toISOString() : undefined
      }));
      redisMock.sMembers.resolves([conversationId]);
      redisMock.get.resolves(JSON.stringify(stringifiedMessages));

      const result = await cache.getAll(userId);

      expect(result.get(conversationId)).to.deep.equal(stringifiedMessages);
      expect(redisMock.sMembers.calledOnceWithExactly(`conversation:${userId}:index`)).to.equal(true);
      expect(redisMock.get.calledOnceWithExactly(`conversation:${userId}:${conversationId}`)).to.equal(true);
    });
  });
});