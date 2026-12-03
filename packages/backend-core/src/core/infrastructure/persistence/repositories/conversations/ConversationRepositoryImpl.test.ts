import { expect } from "chai";
import sinon from "sinon";
import { ConversationRepositoryImpl } from "./ConversationRepositoryImpl.js";
import { ConversationDao } from "../../dao/ConversationDao.js";
import { Conversation } from "../../../../domain/models/conversation/Conversation.js";
import { ConversationFilterParams } from "../../../../domain/params/conversations/ConversationFilterParams.js";
import { KnexConversationDao } from "../../dao/knex/KnexConversationDao.js";

describe("ConversationRepositoryImpl", () => {
  let conversationDaoMock: sinon.SinonStubbedInstance<ConversationDao>;
  let repository: ConversationRepositoryImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    conversationDaoMock = sandbox.createStubInstance(KnexConversationDao);
    repository = new ConversationRepositoryImpl(conversationDaoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("saveConversation", () => {
    it("should save a conversation", async () => {
      const conversation: Conversation = {
        id: "c1",
        title: "Test Conversation",
        userId: "user1",
        model: "gpt-4"
      };
      conversationDaoMock.saveConversation.resolves(conversation);

      const result = await repository.saveConversation(conversation);
      expect(result).to.equal(conversation);
      sinon.assert.calledOnceWithExactly(
        conversationDaoMock.saveConversation,
        conversation,
        undefined,
      );
    });
  });

  describe("deleteConversation", () => {
    it("should delete a conversation", async () => {
      conversationDaoMock.deleteConversation.resolves();

      await repository.deleteConversation("c2");
      sinon.assert.calledOnceWithExactly(conversationDaoMock.deleteConversation, "c2");
    });
  });

  describe("getConversation", () => {
    it("should get a conversation by filters", async () => {
      const filters: ConversationFilterParams = { userId: "user1", id: "c3" };
      const conversation: Conversation = {
        id: "c3",
        title: "Filtered Conversation",
        userId: "user1",
        model: "gpt-4"
      };
      conversationDaoMock.getConversation.resolves(conversation);

      const result = await repository.getConversation(filters);
      expect(result).to.equal(conversation);
      sinon.assert.calledOnceWithExactly(conversationDaoMock.getConversation, filters);
    });
  });

  describe("getConversationById", () => {
    it("should get a conversation by id", async () => {
      const conversation: Conversation = {
        id: "c4",
        title: "By ID",
        userId: "user2",
        model: "gpt-4"
      };
      conversationDaoMock.getConversationById.resolves(conversation);

      const result = await repository.getConversationById("c4");
      expect(result).to.equal(conversation);
      sinon.assert.calledOnceWithExactly(conversationDaoMock.getConversationById, "c4");
    });
  });

  describe("getConversationsByUser", () => {
    it("should get conversations by user", async () => {
      const conversations: Conversation[] = [
        { id: "c5", title: "A", userId: "user3", model: "gpt-4" },
        { id: "c6", title: "B", userId: "user3", model: "gpt-4" }
      ];
      conversationDaoMock.getConversationsByUserId.resolves(conversations);

      const result = await repository.getConversationsByUser("user3");
      expect(result).to.equal(conversations);
      sinon.assert.calledOnceWithExactly(conversationDaoMock.getConversationsByUserId, "user3");
    });
  });

  describe("updateConversation", () => {
    it("should update a conversation", async () => {
      const updatedConversation: Conversation = {
        id: "c7",
        title: "Updated Title",
        userId: "user4",
        model: "gpt-4"
      };
      conversationDaoMock.updateConversation.resolves(updatedConversation);

      const result = await repository.updateConversation("c7", "Updated Title", "gpt-4");
      expect(result).to.equal(updatedConversation);
      sinon.assert.calledOnceWithExactly(
        conversationDaoMock.updateConversation,
        "c7",
        "Updated Title",
        "gpt-4",
        undefined,
        undefined,
        undefined,
      );
    });
  });
});
