import { expect } from "chai";
import sinon from "sinon";
import { ConversationParticipantStateRepository } from "../../ports/repositories/conversations/ConversationParticipantStateRepository.js";
import { ConversationRepository } from "../../ports/repositories/conversations/ConversationRepository.js";
import { ConversationParticipantStateRepositoryImpl } from "../../../infrastructure/persistence/repositories/conversations/ConversationParticipantStateRepositoryImpl.js";
import { ConversationRepositoryImpl } from "../../../infrastructure/persistence/repositories/conversations/ConversationRepositoryImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { ConversationReadStateServiceImpl } from "./ConversationReadStateServiceImpl.js";
import { UserConversationEventPublisher } from "./UserConversationEventPublisher.js";

const expectReadProjection = (summary: any, overrides: Record<string, unknown> = {}) => {
  expect(summary).to.deep.include({
    id: "conversation-1",
    userId: "user-1",
    model: "gpt-5.4",
    summaryVersion: 1,
    lastReadMessageSequence: 7,
    latestMessageSequence: 7,
    hasUnread: false,
    ...overrides,
  });
};

describe("ConversationReadStateServiceImpl", () => {
  it("marks a conversation read through the latest persisted message when no explicit sequence is provided", async () => {
    const stateRepository = sinon.createStubInstance(ConversationParticipantStateRepositoryImpl) as sinon.SinonStubbedInstance<ConversationParticipantStateRepository>;
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;
    const service = new ConversationReadStateServiceImpl(stateRepository, conversationRepository, userConversationEventPublisher, loggerService);

    stateRepository.markConversationRead.resolves({
      latestPersistedSequence: 7,
      didAdvance: true,
      state: {
        conversationId: "conversation-1",
        userId: "user-1",
        summaryVersion: 1,
        lastReadMessageSequence: 7,
      },
    });
    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      title: "Conversation",
      userId: "user-1",
      model: "gpt-5.4",
    } as any);

    const result = await service.markConversationRead("conversation-1", "user-1");

    expect(result?.lastReadMessageSequence).to.equal(7);
    sinon.assert.calledOnceWithExactly(
      stateRepository.markConversationRead,
      "conversation-1",
      "user-1",
      undefined,
      sinon.match.date,
    );
    sinon.assert.calledOnceWithExactly(conversationRepository.getConversationById, "conversation-1");
    sinon.assert.calledOnce(userConversationEventPublisher.publishConversationUpdated);
    const publishArgs = (userConversationEventPublisher.publishConversationUpdated as sinon.SinonStub).firstCall.args;
    expect(publishArgs[0]).to.equal("conversation-1");
    expect(publishArgs[1]).to.equal("read_state");
    expect(publishArgs[2]).to.equal("user-1");
    expect(publishArgs[3]).to.be.undefined;
    expectReadProjection(publishArgs[4]);
  });

  it("clamps explicit read-through values to the latest persisted message sequence", async () => {
    const stateRepository = sinon.createStubInstance(ConversationParticipantStateRepositoryImpl) as sinon.SinonStubbedInstance<ConversationParticipantStateRepository>;
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;
    const service = new ConversationReadStateServiceImpl(stateRepository, conversationRepository, userConversationEventPublisher, loggerService);

    stateRepository.markConversationRead.resolves({
      latestPersistedSequence: 7,
      didAdvance: true,
      state: {
        conversationId: "conversation-1",
        userId: "user-1",
        summaryVersion: 1,
        lastReadMessageSequence: 7,
      },
    });
    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      title: "Conversation",
      userId: "user-1",
      model: "gpt-5.4",
    } as any);

    const result = await service.markConversationRead("conversation-1", "user-1", 99);

    expect(result?.lastReadMessageSequence).to.equal(7);
    sinon.assert.calledOnceWithExactly(
      stateRepository.markConversationRead,
      "conversation-1",
      "user-1",
      99,
      sinon.match.date,
    );
    sinon.assert.calledOnce(userConversationEventPublisher.publishConversationUpdated);
    const publishArgs = (userConversationEventPublisher.publishConversationUpdated as sinon.SinonStub).firstCall.args;
    expectReadProjection(publishArgs[4]);
  });

  it("does not block markConversationRead on read_state event publication", async () => {
    const stateRepository = sinon.createStubInstance(ConversationParticipantStateRepositoryImpl) as sinon.SinonStubbedInstance<ConversationParticipantStateRepository>;
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().returns(new Promise(() => {})),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;
    const service = new ConversationReadStateServiceImpl(stateRepository, conversationRepository, userConversationEventPublisher, loggerService);

    stateRepository.markConversationRead.resolves({
      latestPersistedSequence: 7,
      didAdvance: true,
      state: {
        conversationId: "conversation-1",
        userId: "user-1",
        summaryVersion: 1,
        lastReadMessageSequence: 7,
      },
    });
    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      title: "Conversation",
      userId: "user-1",
      model: "gpt-5.4",
    } as any);

    const result = await service.markConversationRead("conversation-1", "user-1");

    expect(result?.lastReadMessageSequence).to.equal(7);
    sinon.assert.calledOnce(userConversationEventPublisher.publishConversationUpdated);
  });

  it("logs and continues when background read_state publication fails", async () => {
    const stateRepository = sinon.createStubInstance(ConversationParticipantStateRepositoryImpl) as sinon.SinonStubbedInstance<ConversationParticipantStateRepository>;
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().rejects(new Error("publish failed")),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;
    const service = new ConversationReadStateServiceImpl(stateRepository, conversationRepository, userConversationEventPublisher, loggerService);

    stateRepository.markConversationRead.resolves({
      latestPersistedSequence: 7,
      didAdvance: true,
      state: {
        conversationId: "conversation-1",
        userId: "user-1",
        summaryVersion: 1,
        lastReadMessageSequence: 7,
      },
    });
    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      title: "Conversation",
      userId: "user-1",
      model: "gpt-5.4",
    } as any);

    const result = await service.markConversationRead("conversation-1", "user-1");
    await Promise.resolve();

    expect(result?.lastReadMessageSequence).to.equal(7);
    sinon.assert.calledOnce(userConversationEventPublisher.publishConversationUpdated);
    sinon.assert.calledWithMatch(
      loggerService.warn,
      sinon.match("failed to publish read_state projection asynchronously"),
      sinon.match({
        conversationId: "conversation-1",
        userId: "user-1",
        error: "publish failed",
      }),
    );
  });

  it("does not publish read_state when the cursor is already at or beyond the requested sequence", async () => {
    const stateRepository = sinon.createStubInstance(ConversationParticipantStateRepositoryImpl) as sinon.SinonStubbedInstance<ConversationParticipantStateRepository>;
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;
    const service = new ConversationReadStateServiceImpl(stateRepository, conversationRepository, userConversationEventPublisher, loggerService);

    const existingState = {
      conversationId: "conversation-1",
      userId: "user-1",
      lastReadMessageSequence: 7,
    };

    stateRepository.markConversationRead.resolves({
      latestPersistedSequence: 7,
      didAdvance: false,
      state: existingState as any,
    });

    const result = await service.markConversationRead("conversation-1", "user-1", 7);

    expect(result).to.equal(existingState);
    sinon.assert.calledOnceWithExactly(
      stateRepository.markConversationRead,
      "conversation-1",
      "user-1",
      7,
      sinon.match.date,
    );
    sinon.assert.notCalled(userConversationEventPublisher.publishConversationUpdated);
  });

  it("does not advance an implicit read for non-user messages", async () => {
    const stateRepository = sinon.createStubInstance(ConversationParticipantStateRepositoryImpl) as sinon.SinonStubbedInstance<ConversationParticipantStateRepository>;
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;
    const service = new ConversationReadStateServiceImpl(stateRepository, conversationRepository, userConversationEventPublisher, loggerService);

    await service.recordImplicitReadForConversationOwner({
      role: "assistant",
      content: [{ type: "text", text: "Hello" }],
      conversationId: "conversation-1",
      sequence: 3,
    });

    sinon.assert.notCalled(conversationRepository.getConversationById);
    sinon.assert.notCalled(stateRepository.advanceReadCursor);
  });

  it("advances the owner read cursor for trusted inbound user messages", async () => {
    const stateRepository = sinon.createStubInstance(ConversationParticipantStateRepositoryImpl) as sinon.SinonStubbedInstance<ConversationParticipantStateRepository>;
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;
    const service = new ConversationReadStateServiceImpl(stateRepository, conversationRepository, userConversationEventPublisher, loggerService);
    const timestamp = new Date("2026-04-12T13:00:00.000Z");

    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      title: "Conversation",
      userId: "user-1",
      model: "gpt-5.4",
    } as any);
    stateRepository.getState.resolves(null);
    stateRepository.advanceReadCursor.resolves({
      conversationId: "conversation-1",
      userId: "user-1",
      lastReadMessageSequence: 4,
      lastReadAt: timestamp,
    });

    await service.recordImplicitReadForConversationOwner({
      role: "user",
      content: [{ type: "text", text: "Hi" }],
      conversationId: "conversation-1",
      sequence: 4,
      timestamp,
    }, {
      ownerUserId: "user-1",
    });

    sinon.assert.notCalled(conversationRepository.getConversationById);
    sinon.assert.calledOnceWithExactly(stateRepository.getState, "conversation-1", "user-1");
    sinon.assert.calledOnceWithExactly(
      stateRepository.advanceReadCursor,
      "conversation-1",
      "user-1",
      4,
      timestamp,
    );
    sinon.assert.calledOnceWithExactly(
      userConversationEventPublisher.publishConversationUpdated,
      "conversation-1",
      "read_state",
      "user-1",
    );
  });

  it("can advance the owner read cursor without publishing when the caller is coalescing the projection", async () => {
    const stateRepository = sinon.createStubInstance(ConversationParticipantStateRepositoryImpl) as sinon.SinonStubbedInstance<ConversationParticipantStateRepository>;
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;
    const service = new ConversationReadStateServiceImpl(stateRepository, conversationRepository, userConversationEventPublisher, loggerService);
    const timestamp = new Date("2026-04-12T13:00:00.000Z");

    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      title: "Conversation",
      userId: "user-1",
      model: "gpt-5.4",
    } as any);
    stateRepository.getState.resolves(null);
    stateRepository.advanceReadCursor.resolves({
      conversationId: "conversation-1",
      userId: "user-1",
      lastReadMessageSequence: 4,
      lastReadAt: timestamp,
    });

    await service.recordImplicitReadForConversationOwner({
      role: "user",
      content: [{ type: "text", text: "Hi" }],
      conversationId: "conversation-1",
      sequence: 4,
      timestamp,
    }, {
      publishEvent: false,
      ownerUserId: "user-1",
    });

    sinon.assert.notCalled(stateRepository.getState);
    sinon.assert.calledOnceWithExactly(stateRepository.advanceReadCursor, "conversation-1", "user-1", 4, timestamp);
    sinon.assert.notCalled(userConversationEventPublisher.publishConversationUpdated);
  });

  it("does not publish implicit read_state when the owner cursor already covers the inbound message", async () => {
    const stateRepository = sinon.createStubInstance(ConversationParticipantStateRepositoryImpl) as sinon.SinonStubbedInstance<ConversationParticipantStateRepository>;
    const conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl) as sinon.SinonStubbedInstance<ConversationRepository>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const userConversationEventPublisher = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;
    const service = new ConversationReadStateServiceImpl(stateRepository, conversationRepository, userConversationEventPublisher, loggerService);

    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      title: "Conversation",
      userId: "user-1",
      model: "gpt-5.4",
    } as any);
    stateRepository.getState.resolves({
      conversationId: "conversation-1",
      userId: "user-1",
      lastReadMessageSequence: 4,
    } as any);

    await service.recordImplicitReadForConversationOwner({
      role: "user",
      content: [{ type: "text", text: "Hi" }],
      conversationId: "conversation-1",
      sequence: 4,
      timestamp: new Date("2026-04-12T13:00:00.000Z"),
    }, {
      ownerUserId: "user-1",
    });

    sinon.assert.notCalled(conversationRepository.getConversationById);
    sinon.assert.calledOnceWithExactly(stateRepository.getState, "conversation-1", "user-1");
    sinon.assert.notCalled(stateRepository.advanceReadCursor);
    sinon.assert.notCalled(userConversationEventPublisher.publishConversationUpdated);
  });
});