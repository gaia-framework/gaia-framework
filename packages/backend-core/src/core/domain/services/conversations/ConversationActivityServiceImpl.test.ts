import { expect } from "chai";
import sinon from "sinon";
import { ConversationRepository } from "../../ports/repositories/conversations/ConversationRepository.js";
import { ConversationRepositoryImpl } from "../../../infrastructure/persistence/repositories/conversations/ConversationRepositoryImpl.js";
import { ConversationActivityServiceImpl } from "./ConversationActivityServiceImpl.js";
import { UserConversationEventPublisher } from "./UserConversationEventPublisher.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";

describe("ConversationActivityServiceImpl", () => {
  it('keeps child message activity out of the main Conversation timeline and user events', async () => {
    const conversations = sinon.createStubInstance(ConversationRepositoryImpl);
    conversations.getConversationById.resolves({ id: 'child', userId: 'owner', title: 'Child', model: 'model', purpose: 'subagent' });
    const publisher = { publishConversationUpdated: sinon.stub().resolves(), publishConversationDeleted: sinon.stub().resolves() };
    const service = new ConversationActivityServiceImpl(sinon.createStubInstance(WinstonLoggerService), conversations, publisher);
    await service.recordMessageActivity({ conversationId: 'child', role: 'assistant', content: [] });
    sinon.assert.notCalled(conversations.updateConversationActivity);
    sinon.assert.notCalled(publisher.publishConversationUpdated);
  });
  it("records assistant activity using the message timestamp", async () => {
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    conversationRepository.updateConversationActivity.resolves();
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;

    const service = new ConversationActivityServiceImpl(loggerService, conversationRepository, userConversationEventPublisher);
    const timestamp = new Date("2026-04-13T10:00:00.000Z");

    await service.recordMessageActivity({
      role: 'assistant',
      content: [{ type: 'text', text: 'Hello' }],
      conversationId: 'conversation-1',
      timestamp,
    });

    sinon.assert.calledOnceWithExactly(
      conversationRepository.updateConversationActivity,
      'conversation-1',
      timestamp,
      'assistant_message',
    );
    sinon.assert.calledOnceWithExactly(
      userConversationEventPublisher.publishConversationUpdated,
      'conversation-1',
      'activity',
      undefined,
      undefined,
      undefined,
      { awaitDelivery: false, summaryContext: undefined },
    );
  });

  it("allows callers to override the inferred activity type", async () => {
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    conversationRepository.updateConversationActivity.resolves();
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;

    const service = new ConversationActivityServiceImpl(loggerService, conversationRepository, userConversationEventPublisher);

    await service.recordMessageActivity({
      role: 'assistant',
      content: [{ type: 'text', text: 'Scheduled update' }],
      conversationId: 'conversation-2',
      timestamp: new Date("2026-04-13T11:00:00.000Z"),
    }, 'scheduled_task_message');

    expect(conversationRepository.updateConversationActivity.firstCall.args[2]).to.equal('scheduled_task_message');
    sinon.assert.calledOnceWithExactly(
      userConversationEventPublisher.publishConversationUpdated,
      'conversation-2',
      'activity',
      undefined,
      undefined,
      undefined,
      { awaitDelivery: false, summaryContext: undefined },
    );
  });

  it("reuses provided activity context when available", async () => {
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    conversationRepository.updateConversationActivity.resolves();
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;

    const service = new ConversationActivityServiceImpl(loggerService, conversationRepository, userConversationEventPublisher);
    const timestamp = new Date("2026-04-13T12:00:00.000Z");

    await service.recordMessageActivity({
      role: 'user',
      content: [{ type: 'text', text: 'Hello' }],
      conversationId: 'conversation-3',
      sequence: 7,
      timestamp,
    }, undefined, {
      userId: 'user-1',
      conversation: {
        id: 'conversation-3',
        title: 'Conversation',
        userId: 'user-1',
        model: 'gpt-5.4',
        createdAt: new Date('2026-04-13T11:00:00.000Z'),
      },
      lastReadMessageSequence: 7,
    });

    sinon.assert.calledOnce(userConversationEventPublisher.publishConversationUpdated);
    const publishArgs = (userConversationEventPublisher.publishConversationUpdated as sinon.SinonStub).firstCall.args;
    expect(publishArgs[0]).to.equal('conversation-3');
    expect(publishArgs[1]).to.equal('activity');
    expect(publishArgs[2]).to.equal('user-1');
    expect(publishArgs[5].awaitDelivery).to.equal(false);
    expect(publishArgs[5].summaryContext).to.deep.include({
      userId: 'user-1',
      latestMessageSequence: 7,
      lastReadMessageSequence: 7,
    });
    expect(publishArgs[5].summaryContext.conversation).to.deep.include({
      id: 'conversation-3',
      title: 'Conversation',
      userId: 'user-1',
      model: 'gpt-5.4',
      lastActivityAt: timestamp,
      lastActivityType: 'user_message',
    });
  });

  it("uses one generated activity timestamp for persistence and summary context when message timestamp is missing", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-04-13T13:00:00.000Z"));
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    conversationRepository.updateConversationActivity.resolves();
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;

    try {
      const service = new ConversationActivityServiceImpl(loggerService, conversationRepository, userConversationEventPublisher);

      await service.recordMessageActivity({
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello without timestamp' }],
        conversationId: 'conversation-4',
        sequence: 8,
      }, undefined, {
        userId: 'user-1',
        conversation: {
          id: 'conversation-4',
          title: 'Conversation',
          userId: 'user-1',
          model: 'gpt-5.4',
          createdAt: new Date('2026-04-13T11:00:00.000Z'),
        },
        lastReadMessageSequence: 7,
      });

      const persistedActivityAt = conversationRepository.updateConversationActivity.firstCall.args[1];
      const publishArgs = (userConversationEventPublisher.publishConversationUpdated as sinon.SinonStub).firstCall.args;
      const projectedActivityAt = publishArgs[5].summaryContext.conversation.lastActivityAt;

      expect(persistedActivityAt).to.equal(projectedActivityAt);
      expect(persistedActivityAt.toISOString()).to.equal("2026-04-13T13:00:00.000Z");
    } finally {
      clock.restore();
    }
  });
});
