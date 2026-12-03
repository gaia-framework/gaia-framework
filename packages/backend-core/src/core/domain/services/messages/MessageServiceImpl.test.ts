import { expect } from "chai";
import sinon from "sinon";
import { MessageServiceImpl } from "./MessageServiceImpl.js";
import { MessageRepository } from "../../ports/repositories/conversations/MessageRepository.js";
import { Message } from "../../models/messages/Message.js";
import { MessageFactory } from "../../factories/messages/MessageFactory.js";
import { MessageRepositoryImpl } from "../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js";
import { ConversationActivityService } from "../conversations/ConversationActivityService.js";
import { ConversationReadStateService } from "../conversations/ConversationReadStateService.js";

describe("MessageServiceImpl", () => {
  let messageRepositoryMock: sinon.SinonStubbedInstance<MessageRepository>;
  let conversationActivityServiceMock: sinon.SinonStubbedInstance<ConversationActivityService>;
  let conversationReadStateServiceMock: sinon.SinonStubbedInstance<ConversationReadStateService>;
  let messageService: MessageServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    messageRepositoryMock = sandbox.createStubInstance(MessageRepositoryImpl);
    conversationActivityServiceMock = {
      recordMessageActivity: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ConversationActivityService>;
    conversationReadStateServiceMock = {
      markConversationRead: sandbox.stub(),
      recordImplicitReadForConversationOwner: sandbox.stub().resolves(),
      getConversationReadState: sandbox.stub(),
      getConversationReadStates: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<ConversationReadStateService>;
    messageService = new MessageServiceImpl(
      messageRepositoryMock,
      conversationActivityServiceMock,
      conversationReadStateServiceMock,
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("saveMessage", () => {
    it("should save a message using MessageFactory", async () => {
      const inputMessage: Message = {
        id: "test-id",
        role: "user",
        content: [{ type: "text", text: "Hello!" }],
        conversationId: "conv-1"
      };
      const createdMessage = MessageFactory.create(inputMessage);
      sandbox.stub(MessageFactory, "create").returns(createdMessage);
      messageRepositoryMock.save.resolves(createdMessage);

      const result = await messageService.saveMessage(inputMessage);
      expect(result).to.deep.equal(createdMessage);
      sinon.assert.calledOnceWithExactly(messageRepositoryMock.save, createdMessage);
      sinon.assert.calledOnceWithExactly(
        conversationReadStateServiceMock.recordImplicitReadForConversationOwner,
        createdMessage,
        { publishEvent: false },
      );
      sinon.assert.calledOnceWithExactly(conversationActivityServiceMock.recordMessageActivity, createdMessage);
    });
  });

  describe("deleteMessagesByConversationId", () => {
    it("should delete messages by conversationId", async () => {
      const conversationId = "conv-2";
      messageRepositoryMock.deleteMessages.resolves();

      await messageService.deleteMessagesByConversationId(conversationId);
      sinon.assert.calledOnceWithExactly(messageRepositoryMock.deleteMessages, conversationId);
    });
  });

  describe("getMessages", () => {
    it("should get messages for a conversation", async () => {
      const conversationId = "conv-3";
      const filters = { role: "user" };
      const messages: Message[] = [
        {
          id: "msg1",
          role: "user",
          content: [{ type: "text", text: "Hi!" }],
          conversationId
        }
      ];
      messageRepositoryMock.getMessages.withArgs(conversationId, filters).resolves(messages);

      const result = await messageService.getMessages(conversationId, filters);
      expect(result).to.equal(messages);
      sinon.assert.calledOnceWithExactly(messageRepositoryMock.getMessages, conversationId, filters);
    });
  });
});