import { expect } from "chai";
import sinon from "sinon";
import { MessageDao } from "../../dao/MessageDao.js";
import { MessageRepositoryImpl } from "./MessageRepositoryImpl.js";
import { ContentItem, MessageRole } from "../../../../domain/models/messages/Message.js";
import { MessageRepository } from "../../../../domain/ports/repositories/index.js";
import { KnexMessageDao } from "../../dao/knex/KnexMessageDao.js";

describe('MessageRepositoryImpl', () => {
  let messageDaoMock: sinon.SinonStubbedInstance<MessageDao>;
  let messageRepository: MessageRepository;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    messageDaoMock = sandbox.createStubInstance(KnexMessageDao);
    messageRepository = new MessageRepositoryImpl(messageDaoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('save', () => {
    it('forwards durable execution authority without changing legacy save arguments', async () => {
      const message = { role: 'assistant' as const, content: [] };
      const authority = { runId: 'run', ownerId: 'worker' };
      messageDaoMock.save.resolves(message);

      await messageRepository.save(message, authority);

      sinon.assert.calledOnceWithExactly(messageDaoMock.save, message, authority);
    });

    it('should save a message entity and return it', async () => {
      const message = {
        id: '1',
        role: "user" as MessageRole,
        name: "John Doe",
        content: [{ type: 'text', text: 'Hello' }] as ContentItem[],
        timestamp: new Date(),
      }
      messageDaoMock.save.resolves(message);
      const result = await messageRepository.save(message);
      sinon.assert.calledOnceWithExactly(messageDaoMock.save, message);
      expect(result).to.equal(message);
    });
  });

  describe('deleteMessages', () => {
    it('should delete messages by conversationId', async () => {
      const conversationId = 'conv1';
      messageDaoMock.deleteMessages.resolves();
      await messageRepository.deleteMessages(conversationId);
      sinon.assert.calledOnceWithExactly(messageDaoMock.deleteMessages, conversationId);
    });
  });

  describe('getMessages', () => {
    it('should retrieve messages by conversationId', async () => {
      const conversationId = 'conv1';
      const messages = [
        {
          id: '1',
          role: "user" as MessageRole,
          name: "John Doe",
          content: [{ type: 'text', text: 'Hello' }] as ContentItem[],
          timestamp: new Date(),
        }
      ];
      messageDaoMock.getMessages.resolves(messages);
      const result = await messageRepository.getMessages(conversationId);
      sinon.assert.calledOnceWithExactly(messageDaoMock.getMessages, conversationId, undefined);
      expect(result).to.equal(messages);
    });

    it('should retrieve messages by conversationId with filters', async () => {
      const conversationId = 'conv1';
      const filters = { limit: 10 };
      const messages = [
        {
          id: '2',
          role: "assistant" as MessageRole,
          name: "AI",
          content: [{ type: 'text', text: 'Hi' }] as ContentItem[],
          timestamp: new Date(),
        }
      ]
      messageDaoMock.getMessages.resolves(messages);
      const result = await messageRepository.getMessages(conversationId, filters);
      sinon.assert.calledOnceWithExactly(messageDaoMock.getMessages, conversationId, filters);
      expect(result).to.equal(messages);
    });
  });
});
