import { expect } from "chai";
import sinon from "sinon";
import { UserConversationEventPublisherImpl } from "./UserConversationEventPublisherImpl.js";
import { ConversationRepositoryImpl } from "../../../infrastructure/persistence/repositories/conversations/ConversationRepositoryImpl.js";
import { ConversationParticipantStateRepositoryImpl } from "../../../infrastructure/persistence/repositories/conversations/ConversationParticipantStateRepositoryImpl.js";
import { MessageRepositoryImpl } from "../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { UserConversationMetadataUpdatedPayload } from "../../models/events/UserEvent.js";
import { UserEventDispatcher } from "../user-events/UserEventDispatcher.js";

describe("UserConversationEventPublisherImpl", () => {
  let conversationRepository: sinon.SinonStubbedInstance<ConversationRepositoryImpl>;
  let conversationParticipantStateRepository: sinon.SinonStubbedInstance<ConversationParticipantStateRepositoryImpl>;
  let messageRepository: sinon.SinonStubbedInstance<MessageRepositoryImpl>;
  let userEventDispatcher: sinon.SinonStubbedInstance<UserEventDispatcher>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let service: UserConversationEventPublisherImpl;

  beforeEach(() => {
    conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl);
    conversationParticipantStateRepository = sinon.createStubInstance(ConversationParticipantStateRepositoryImpl);
    messageRepository = sinon.createStubInstance(MessageRepositoryImpl);
    userEventDispatcher = {
      getDispatchMode: sinon.stub().returns("durable"),
      dispatch: sinon.stub().resolves({ sequence: 101 }),
    } as unknown as sinon.SinonStubbedInstance<UserEventDispatcher>;
    loggerService = sinon.createStubInstance(WinstonLoggerService);

    service = new UserConversationEventPublisherImpl(
      conversationRepository,
      conversationParticipantStateRepository,
      messageRepository,
      userEventDispatcher,
      loggerService,
    );
  });

  describe("publishConversationUpdated", () => {
    it('suppresses child Conversation metadata and read-state events before allocating user event state', async () => {
      conversationRepository.getConversationById.resolves({ id: 'child', userId: 'owner', title: 'Child', model: 'model', purpose: 'subagent' });
      await service.publishConversationUpdated('child', 'read_state', 'owner');
      sinon.assert.notCalled(conversationParticipantStateRepository.bumpSummaryVersion);
      sinon.assert.notCalled(userEventDispatcher.dispatch);
    });
    it("builds and dispatches an authoritative summary projection when one is not provided", async () => {
      conversationRepository.getConversationById
        .onFirstCall().resolves({
          id: "conversation-1",
          title: "Conversation",
          userId: "user-1",
          model: "gpt-5.4",
          createdAt: new Date("2026-04-17T03:00:00.000Z"),
          lastActivityAt: new Date("2026-04-17T03:01:00.000Z"),
          lastActivityType: "assistant_message",
        } as any)
        .onSecondCall().resolves({
          id: "conversation-1",
          title: "Conversation",
          userId: "user-1",
          model: "gpt-5.4",
          createdAt: new Date("2026-04-17T03:00:00.000Z"),
          lastActivityAt: new Date("2026-04-17T03:01:00.000Z"),
          lastActivityType: "assistant_message",
        } as any);
      conversationParticipantStateRepository.bumpSummaryVersion.resolves(9);
      messageRepository.getLatestSequence.resolves(5);
      conversationParticipantStateRepository.getState.resolves({
        conversationId: "conversation-1",
        userId: "user-1",
        summaryVersion: 9,
        lastReadMessageSequence: 8,
      } as any);

      await service.publishConversationUpdated("conversation-1", "activity");

      sinon.assert.calledOnce(conversationRepository.getConversationById);
      sinon.assert.calledOnceWithExactly(conversationParticipantStateRepository.bumpSummaryVersion, "conversation-1", "user-1");
      sinon.assert.calledOnceWithExactly(messageRepository.getLatestSequence, "conversation-1");
      sinon.assert.calledOnceWithExactly(conversationParticipantStateRepository.getState, "conversation-1", "user-1");
      sinon.assert.calledOnce(userEventDispatcher.dispatch as sinon.SinonStub);

      const publishedEvent = (userEventDispatcher.dispatch as sinon.SinonStub).firstCall.args[0];
      const dispatchOptions = (userEventDispatcher.dispatch as sinon.SinonStub).firstCall.args[1];
      expect(publishedEvent).to.include({
        userId: "user-1",
        family: "conversation",
        type: "conversation.metadata.updated",
        aggregateType: "conversation",
        aggregateId: "conversation-1",
      });
      const payload = publishedEvent.payload as UserConversationMetadataUpdatedPayload;
      expect(payload.conversationId).to.equal("conversation-1");
      expect(payload.reason).to.equal("activity");
      expect(payload.origin).to.deep.equal({
        originatorUserId: "user-1",
        clientMutationId: null,
      });
      expect(payload.summary).to.deep.include({
        id: "conversation-1",
        userId: "user-1",
        model: "gpt-5.4",
        summaryVersion: 9,
        latestMessageSequence: 5,
        lastReadMessageSequence: 5,
        hasUnread: false,
        lastActivityType: "assistant_message",
      });
      expect(publishedEvent.createdAt).to.be.instanceOf(Date);
      expect(dispatchOptions).to.deep.equal({ awaitDelivery: true });
    });

    it("dispatches a provided summary projection without rebuilding it", async () => {
      const origin = {
        originatorUserId: "user-1",
        clientMutationId: "mutation-1",
      };
      const summary = {
        id: "conversation-1",
        title: "Conversation",
        userId: "user-1",
        model: "gpt-5.4",
        summaryVersion: 12,
        latestMessageSequence: 7,
        lastReadMessageSequence: 4,
        hasUnread: true,
      };

      await service.publishConversationUpdated("conversation-1", "read_state", "user-1", origin, summary as any);

      sinon.assert.calledOnceWithExactly(conversationRepository.getConversationById, 'conversation-1');
      sinon.assert.notCalled(conversationParticipantStateRepository.bumpSummaryVersion);
      sinon.assert.notCalled(messageRepository.getLatestSequence);
      sinon.assert.notCalled(conversationParticipantStateRepository.getState);
      sinon.assert.calledOnce(userEventDispatcher.dispatch as sinon.SinonStub);

      const publishedEvent = (userEventDispatcher.dispatch as sinon.SinonStub).firstCall.args[0];
      const dispatchOptions = (userEventDispatcher.dispatch as sinon.SinonStub).firstCall.args[1];
      const payload = publishedEvent.payload as UserConversationMetadataUpdatedPayload;
      expect(payload.summary).to.equal(summary);
      expect(payload.origin).to.equal(origin);
      expect(dispatchOptions).to.deep.equal({ awaitDelivery: true });
    });

    it("can enqueue activity projection delivery without awaiting the live publish", async () => {
      conversationRepository.getConversationById.resolves({
        id: "conversation-1",
        title: "Conversation",
        userId: "user-1",
        model: "gpt-5.4",
      } as any);
      conversationParticipantStateRepository.bumpSummaryVersion.resolves(4);
      messageRepository.getLatestSequence.resolves(3);
      conversationParticipantStateRepository.getState.resolves({
        conversationId: "conversation-1",
        userId: "user-1",
        summaryVersion: 4,
        lastReadMessageSequence: 2,
      } as any);

      await service.publishConversationUpdated("conversation-1", "activity", undefined, undefined, undefined, {
        awaitDelivery: false,
      });

      sinon.assert.calledOnce(userEventDispatcher.dispatch as sinon.SinonStub);
      expect((userEventDispatcher.dispatch as sinon.SinonStub).firstCall.args[1]).to.deep.equal({
        awaitDelivery: false,
      });
    });

    it("logs effective direct dispatch semantics separately from the requested await flag", async () => {
      (userEventDispatcher.getDispatchMode as sinon.SinonStub).returns("direct");
      conversationRepository.getConversationById.resolves({
        id: "conversation-1",
        title: "Conversation",
        userId: "user-1",
        model: "gpt-5.4",
      } as any);
      conversationParticipantStateRepository.bumpSummaryVersion.resolves(4);
      messageRepository.getLatestSequence.resolves(3);
      conversationParticipantStateRepository.getState.resolves({
        conversationId: "conversation-1",
        userId: "user-1",
        summaryVersion: 4,
        lastReadMessageSequence: 2,
      } as any);

      await service.publishConversationUpdated("conversation-1", "activity", undefined, undefined, undefined, {
        awaitDelivery: false,
      });

      const timingLog = loggerService.info.getCalls().find((call) => call.args[0] === "[UserConversationEventPublisherTiming] publishConversationUpdated");
      expect(timingLog).to.not.be.undefined;
      expect(timingLog?.args[1]).to.deep.include({
        requestedAwaitDelivery: false,
        effectiveAwaitDelivery: true,
        dispatcherMode: "direct",
        effectiveOutcome: "published",
      });
    });

    it("reuses provided summary context instead of reloading projection inputs", async () => {
      conversationParticipantStateRepository.bumpSummaryState.resolves({
        conversationId: 'conversation-1', userId: 'user-1', summaryVersion: 10, pinRevision: 2, pinnedAt: null,
      });

      await service.publishConversationUpdated("conversation-1", "activity", "user-1", undefined, undefined, {
        awaitDelivery: false,
        summaryContext: {
          userId: "user-1",
          latestMessageSequence: 7,
          lastReadMessageSequence: 7,
          conversation: {
            id: "conversation-1",
            title: "Conversation",
            userId: "user-1",
            model: "gpt-5.4",
            createdAt: new Date("2026-04-17T03:00:00.000Z"),
            lastActivityAt: new Date("2026-04-17T03:01:00.000Z"),
            lastActivityType: "user_message",
          } as any,
        },
      });

      sinon.assert.notCalled(conversationRepository.getConversationById);
      sinon.assert.calledOnceWithExactly(conversationParticipantStateRepository.bumpSummaryState, "conversation-1", "user-1");
      sinon.assert.notCalled(messageRepository.getLatestSequence);
      sinon.assert.notCalled(conversationParticipantStateRepository.getState);
      expect((userEventDispatcher.dispatch as sinon.SinonStub).firstCall.args[1]).to.deep.equal({
        awaitDelivery: false,
      });

      const payload = (userEventDispatcher.dispatch as sinon.SinonStub).firstCall.args[0].payload as UserConversationMetadataUpdatedPayload;
      expect(payload.summary).to.deep.include({
        id: "conversation-1",
        summaryVersion: 10,
        pinRevision: 2,
        latestMessageSequence: 7,
        lastReadMessageSequence: 7,
        hasUnread: false,
        lastActivityType: "user_message",
      });
    });

    it("logs a warning and does not throw if dispatching an update fails", async () => {
      conversationRepository.getConversationById
        .onFirstCall().resolves({
          id: "conversation-1",
          title: "Conversation",
          userId: "user-1",
          model: "gpt-5.4",
        } as any)
        .onSecondCall().resolves({
          id: "conversation-1",
          title: "Conversation",
          userId: "user-1",
          model: "gpt-5.4",
        } as any);
      conversationParticipantStateRepository.bumpSummaryVersion.resolves(3);
      messageRepository.getLatestSequence.resolves(2);
      conversationParticipantStateRepository.getState.resolves({
        conversationId: "conversation-1",
        userId: "user-1",
        summaryVersion: 3,
        lastReadMessageSequence: 1,
      } as any);
      (userEventDispatcher.dispatch as sinon.SinonStub).rejects(new Error("publish failed"));

      await service.publishConversationUpdated("conversation-1", "activity");

      sinon.assert.calledOnce(conversationRepository.getConversationById);
      sinon.assert.calledOnce(loggerService.warn);
      const [message, details] = loggerService.warn.firstCall.args;
      expect(message).to.equal("[UserConversationEventPublisher] Failed to publish conversation update event");
      expect(details).to.deep.include({
        conversationId: "conversation-1",
        reason: "activity",
        userId: null,
        error: "publish failed",
      });
    });
  });

  describe("publishConversationDeleted", () => {
    it("dispatches deleted events without building a conversation summary", async () => {
      await service.publishConversationDeleted("conversation-1", "user-1");

      sinon.assert.notCalled(conversationRepository.getConversationById);
      sinon.assert.notCalled(conversationParticipantStateRepository.bumpSummaryVersion);
      sinon.assert.notCalled(messageRepository.getLatestSequence);
      sinon.assert.calledOnce(userEventDispatcher.dispatch as sinon.SinonStub);

      const publishedEvent = (userEventDispatcher.dispatch as sinon.SinonStub).firstCall.args[0];
      expect(publishedEvent).to.include({
        userId: "user-1",
        family: "conversation",
        type: "conversation.deleted",
        aggregateType: "conversation",
        aggregateId: "conversation-1",
      });
      expect(publishedEvent.payload).to.deep.equal({
        conversationId: "conversation-1",
        reason: "deleted",
      });
    });
  });
});
