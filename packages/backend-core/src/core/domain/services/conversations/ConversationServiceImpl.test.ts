import { expect } from "chai";
import sinon from "sinon";
import { ConversationServiceImpl } from "./ConversationServiceImpl.js";
import { ConversationRepository, MessageRepository } from "../../ports/repositories/index.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { Conversation } from "../../models/conversation/Conversation.js";
import { CreateConversationParams } from "../../params/conversations/CreateConversationParams.js";
import { ConversationFilterParams } from "../../params/conversations/ConversationFilterParams.js";
import { MessageRepositoryImpl } from "../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js";
import { ConversationRepositoryImpl } from "../../../infrastructure/persistence/repositories/conversations/ConversationRepositoryImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";

describe("ConversationServiceImpl", () => {
  let messageRepoMock: sinon.SinonStubbedInstance<MessageRepository>;
  let conversationRepoMock: sinon.SinonStubbedInstance<ConversationRepository>;
  let loggerMock: sinon.SinonStubbedInstance<LoggerService>;
  let service: ConversationServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    messageRepoMock = sandbox.createStubInstance(MessageRepositoryImpl);
    conversationRepoMock = sandbox.createStubInstance(ConversationRepositoryImpl);
    loggerMock = sandbox.createStubInstance(WinstonLoggerService);

    service = new ConversationServiceImpl(
      messageRepoMock,
      conversationRepoMock,
      loggerMock
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("saveConversation", () => {
    it("should save a conversation", async () => {
      const params: CreateConversationParams = {
        title: "Test",
        userId: "u1",
        model: "gpt-4",
        settings: { temperature: 0.7 }
      };
      const saved: Conversation = {
        id: "c1",
        title: "Test",
        userId: "u1",
        model: "gpt-4",
        settings: { temperature: 0.7 },
        createdAt: new Date(),
        lastActivityAt: new Date(),
      };
      conversationRepoMock.saveConversation.resolves(saved);

      const result = await service.saveConversation(params);
      expect(result.title).to.equal("Test");
      sinon.assert.calledOnceWithExactly(
        conversationRepoMock.saveConversation,
        sinon.match({
          title: 'Test',
          userId: 'u1',
          model: 'gpt-4',
        }),
        undefined,
      );
      sinon.assert.calledTwice(loggerMock.info);
      sinon.assert.calledWith(loggerMock.info.firstCall, 'Creating convo with settings: {"temperature":0.7}');
      sinon.assert.calledWith(loggerMock.info.secondCall, '[ConversationServiceImpl] saveConversation completed', sinon.match({
        conversationId: 'c1',
        userId: 'u1',
        assistantId: null,
      }));
    });
  });

  describe("deleteConversation", () => {
    it("should delete a conversation and related data", async () => {
      messageRepoMock.deleteMessages.resolves();
      conversationRepoMock.deleteConversation.resolves();

      await service.deleteConversation("c2");
      sinon.assert.calledOnce(messageRepoMock.deleteMessages);
      sinon.assert.calledOnce(conversationRepoMock.deleteConversation);
      sinon.assert.calledOnce(loggerMock.info);
    });

    it("should log and throw error if delete fails", async () => {
      messageRepoMock.deleteMessages.rejects(new Error("fail"));
      loggerMock.error.resolves();

      await expect(service.deleteConversation("c3")).to.be.rejectedWith("fail");
      sinon.assert.calledOnce(loggerMock.error);
    });
  });

  describe("getConversation", () => {
    it("should get a conversation by filters", async () => {
      const filters: ConversationFilterParams = { userId: "u2", id: "c4" };
      const convo: Conversation = {
        id: "c4",
        title: "Title",
        userId: "u2",
        model: "gpt-4",
        createdAt: new Date(),
        lastActivityAt: new Date(),
      };
      conversationRepoMock.getConversation.resolves(convo);

      const result = await service.getConversation(filters);
      expect(result).to.equal(convo);
      sinon.assert.calledOnce(conversationRepoMock.getConversation);
    });
  });

  describe("getConversationById", () => {
    it("should get a conversation by id", async () => {
      const convo: Conversation = {
        id: "c5",
        title: "Title",
        userId: "u3",
        model: "gpt-4",
        createdAt: new Date(),
        lastActivityAt: new Date(),
      };
      conversationRepoMock.getConversationById.resolves(convo);

      const result = await service.getConversationById("c5");
      expect(result).to.equal(convo);
      sinon.assert.calledOnce(conversationRepoMock.getConversationById);
    });
  });

  describe("getModelForConversation", () => {
    it("should get model for conversation", async () => {
      const convo: Conversation = {
        id: "c6",
        title: "Title",
        userId: "u4",
        model: "gpt-4",
        createdAt: new Date(),
        lastActivityAt: new Date(),
      };
      conversationRepoMock.getConversationById.resolves(convo);

      const result = await service.getModelForConversation("c6");
      expect(result).to.equal("gpt-4");
      sinon.assert.calledOnce(conversationRepoMock.getConversationById);
    });

    it("should throw error if getModelForConversation fails", async () => {
      conversationRepoMock.getConversationById.rejects(new Error("not found"));

      await expect(service.getModelForConversation("badid")).to.be.rejectedWith("Error getting model for conversation:");
    });
  });

  describe("getConversationsByUser", () => {
    it("should get conversations by user", async () => {
      const convos: Conversation[] = [
        { id: "c7", title: "A", userId: "u5", model: "gpt-4", createdAt: new Date(), lastActivityAt: new Date() }
      ];
      conversationRepoMock.getConversationsByUser.resolves(convos);

      const result = await service.getConversationsByUser("u5");
      expect(result).to.equal(convos);
      sinon.assert.calledOnce(conversationRepoMock.getConversationsByUser);
    });
  });

  describe("updateConversation", () => {
    it("should update a conversation", async () => {
      const updated: Conversation = {
        id: "c8",
        title: "Updated",
        userId: "u6",
        model: "gpt-4",
        createdAt: new Date(),
        lastActivityAt: new Date(),
      };
      conversationRepoMock.updateConversation.resolves(updated);

      const result = await service.updateConversation("c8", "Updated", "gpt-4");
      expect(result).to.equal(updated);
      sinon.assert.calledOnce(conversationRepoMock.updateConversation);
    });
  });
});
