import { KnexProjectRepository } from '../../../infrastructure/persistence/repositories/projects/KnexProjectRepository.js';
import { expect } from "chai";
import sinon from "sinon";
import { ConversationAppServiceImpl } from "./ConversationAppServiceImpl.js";
import { Assistant } from "../../../domain/models/assistants/Assistant.js";
import { CreateConversationDto } from "../../dtos/conversations/requests/CreateConversationDto.js";
import { AssistantService } from "../../../domain/services/assistants/AssistantService.js";
import { ConversationService } from "../../../domain/services/conversations/ConversationService.js";
import { ConversationReadStateService } from "../../../domain/services/conversations/ConversationReadStateService.js";
import { ConversationContextService } from "../../../domain/services/chat/ConversationContextService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { AssistantServiceImpl } from "../../../domain/services/assistants/AssistantServiceImpl.js";
import { ConversationServiceImpl } from "../../../domain/services/conversations/ConversationServiceImpl.js";
import { ConversationContextServiceImpl } from "../../../domain/services/chat/ConversationContextServiceImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import type { InstructionResolver } from '../instructions/InstructionResolver.js';
import { MessageRepository } from "../../../domain/ports/repositories/conversations/MessageRepository.js";
import { MessageRepositoryImpl } from "../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js";
import { UserConversationEventPublisher } from "../../../domain/services/conversations/UserConversationEventPublisher.js";
import { SubagentAppService } from '../subagents/SubagentAppService.js';

describe("ConversationAppServiceImpl", () => {
  let assistantServiceStub: sinon.SinonStubbedInstance<AssistantService>;
  let conversationServiceStub: sinon.SinonStubbedInstance<ConversationService>;
  let conversationReadStateServiceStub: sinon.SinonStubbedInstance<ConversationReadStateService>;
  let messageRepositoryStub: sinon.SinonStubbedInstance<MessageRepository>;
  let userConversationServiceStub: sinon.SinonStubbedInstance<ConversationContextService>;
  let instructionResolverStub: sinon.SinonStubbedInstance<InstructionResolver>;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let userConversationEventPublisherStub: sinon.SinonStubbedInstance<UserConversationEventPublisher>;
  let service: ConversationAppServiceImpl;
  let subagents: sinon.SinonStubbedInstance<SubagentAppService>;

  let projects: sinon.SinonStubbedInstance<KnexProjectRepository>;

  beforeEach(() => {
    projects = sinon.createStubInstance(KnexProjectRepository);
    assistantServiceStub = sinon.createStubInstance(AssistantServiceImpl);
    conversationServiceStub = sinon.createStubInstance(ConversationServiceImpl);
    conversationServiceStub.getConversationById.resolves({ id: 'c1', userId: 'u1', title: 'Chat', model: 'model' });
    subagents = sinon.createStubInstance(SubagentAppService);
    subagents.closeForConversation.resolves([]);
    conversationReadStateServiceStub = {
      markConversationRead: sinon.stub(),
      recordImplicitReadForConversationOwner: sinon.stub(),
      getConversationReadState: sinon.stub(),
      getConversationReadStates: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<ConversationReadStateService>;
    messageRepositoryStub = sinon.createStubInstance(MessageRepositoryImpl);
    userConversationServiceStub = sinon.createStubInstance(ConversationContextServiceImpl);
    instructionResolverStub = {
      resolveConversationPersonalizationSnapshot: sinon.stub()
        .callsFake(async (_userId, instructions) => instructions?.trim() || null),
      resolve: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<InstructionResolver>;
    loggerServiceStub = sinon.createStubInstance(WinstonLoggerService);
    userConversationEventPublisherStub = {
      publishConversationUpdated: sinon.stub().resolves(),
      publishConversationDeleted: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserConversationEventPublisher>;

    service = new ConversationAppServiceImpl(
      assistantServiceStub,
      conversationServiceStub,
      conversationReadStateServiceStub,
      messageRepositoryStub,
      userConversationServiceStub,
      instructionResolverStub,
      loggerServiceStub,
      userConversationEventPublisherStub,
      subagents,
      projects,
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  describe("createConversation", () => {
    it("inherits the project Assistant for omitted and empty selections and accepts null to opt out", async () => {
      const chat = { projectId: 'p', userId: 'u1', title: 'Research', model: 'ordinary' };
      projects.get.resolves({
        id: 'p', userId: 'u1', name: 'Research', instructions: '', pinned: false,
        defaultAssistantId: 'a1', revision: 1, createdAt: new Date(), updatedAt: new Date(),
      });
      assistantServiceStub.getAssistantForUser.resolves({
        id: 'a1', name: 'Reviewer', description: '', model: 'review-model',
        instructions: 'Review.', createdBy: 'u1', createdAt: new Date().toISOString(),
      });
      conversationServiceStub.saveConversation.resolves({ ...chat, id: 'c1' });

      await service.createConversation(chat);
      expect(conversationServiceStub.saveConversation.firstCall.args[0]).to.include({ assistantId: 'a1', model: 'review-model' });
      await service.createConversation({ ...chat, assistantId: '' });
      expect(conversationServiceStub.saveConversation.secondCall.args[0]).to.include({ assistantId: 'a1', model: 'review-model' });

      await service.createConversation({ ...chat, assistantId: null });
      expect(conversationServiceStub.saveConversation.thirdCall.args[0]).to.include({ assistantId: undefined, model: 'ordinary' });
      sinon.assert.calledTwice(projects.get);
      sinon.assert.calledTwice(assistantServiceStub.getAssistantForUser);
    });

    it("should create conversation with assistant and instructions", async () => {
      const dto: CreateConversationDto = {
        assistantId: "a1",
        userId: "u1",
        model: "gpt-4",
        title: "Test Conversation",
        instructions: "Be helpful",
        settings: { temp: 0.7 },
        source: "web",
        sourceConversationId: "src1"
      };

      const assistant: Assistant = {
        id: "a1",
        name: "Test Assistant",
        description: "desc",
        model: "gpt-4",
        instructions: "Assistant instructions",
        createdBy: dto.userId,
        createdAt: new Date().toISOString(),
        tools: [{ name: "tool1" }]
      };

      assistantServiceStub.getAssistantForUser.resolves(assistant);

      const savedConversation = {
        id: "c1",
        title: dto.title,
        userId: dto.userId,
        model: dto.model,
        assistantId: dto.assistantId,
        settings: dto.settings,
        source: dto.source,
        sourceConversationId: dto.sourceConversationId,
        tools: assistant.tools,
        createdAt: new Date(),
        lastActivityAt: new Date(),
      };

      conversationServiceStub.saveConversation.resolves(savedConversation);

      const result = await service.createConversation(dto);

      expect(assistantServiceStub.getAssistantForUser.calledOnceWith("a1", dto.userId)).to.equal(true);
      expect(conversationServiceStub.saveConversation.calledOnce).to.equal(true);
      sinon.assert.calledOnceWithMatch(
        conversationServiceStub.saveConversation,
        sinon.match({
          assistantId: 'a1',
          instructions: 'Be helpful',
        }),
      );
      sinon.assert.calledOnceWithExactly(
        userConversationEventPublisherStub.publishConversationUpdated,
        'c1',
        'created',
        'u1',
        {
          originatorUserId: 'u1',
          clientMutationId: null,
        },
      );
      expect(result).to.deep.include({
        id: 'c1',
        summaryVersion: 0,
        latestMessageSequence: null,
        lastReadMessageSequence: null,
        hasUnread: false,
        instructions: 'Be helpful',
      });
      sinon.assert.notCalled(conversationServiceStub.getConversationById);
      sinon.assert.notCalled(conversationReadStateServiceStub.getConversationReadState as sinon.SinonStub);
      sinon.assert.notCalled(messageRepositoryStub.getLatestSequence);
    });

    it("should throw error if assistant not found", async () => {
      const dto: CreateConversationDto = {
        assistantId: "a2",
        userId: "u2",
        model: "gpt-4",
        title: "Test Conversation"
      };
      assistantServiceStub.getAssistantForUser.resolves(null);

      let failure: unknown;
      try {
        await service.createConversation(dto);
      } catch (error) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.equal("Assistant not found");
    });

    it("rejects binding another user's private Assistant", async () => {
      const dto: CreateConversationDto = {
        assistantId: "private-assistant",
        userId: "requesting-user",
        model: "gpt-4",
        title: "Unauthorized Assistant Conversation",
      };
      assistantServiceStub.getAssistantForUser.resolves(null);

      let failure: unknown;
      try {
        await service.createConversation(dto);
      } catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.equal("Assistant not found");
      sinon.assert.notCalled(conversationServiceStub.saveConversation);
    });

    it("should create conversation without assistant", async () => {
      const dto: CreateConversationDto = {
        userId: "u3",
        model: "gpt-3",
        title: "No Assistant"
      };
      const savedConversation = {
        id: "c2",
        title: dto.title,
        userId: dto.userId,
        model: dto.model,
        createdAt: new Date(),
        lastActivityAt: new Date(),
      };
      conversationServiceStub.saveConversation.resolves(savedConversation);

      const result = await service.createConversation(dto);
      expect(conversationServiceStub.saveConversation.calledOnce).to.equal(true);
      sinon.assert.calledOnceWithExactly(
        userConversationEventPublisherStub.publishConversationUpdated,
        'c2',
        'created',
        'u3',
        {
          originatorUserId: 'u3',
          clientMutationId: null,
        },
      );
      expect(result).to.deep.include({
        id: 'c2',
        summaryVersion: 0,
        latestMessageSequence: null,
        lastReadMessageSequence: null,
        hasUnread: false,
      });
    });

    it("binds a bot-origin Conversation to its delegated service authority", async () => {
      conversationServiceStub.saveConversation.resolves({
        id: "bot-conversation",
        title: "Discord",
        userId: "user-1",
        model: "test/model",
        source: "discord",
        sourceConversationId: "channel-1",
        sourceServiceUserId: "bot-service-1",
      });

      await service.createConversation({
        userId: "user-1",
        model: "test/model",
        title: "Discord",
        source: "discord",
        sourceConversationId: "channel-1",
      }, undefined, {
        sourceServiceUserId: "bot-service-1",
        sourceExternalProvider: "discord",
      });

      sinon.assert.calledOnceWithMatch(conversationServiceStub.saveConversation, {
        source: "discord",
        sourceConversationId: "channel-1",
        sourceServiceUserId: "bot-service-1",
      });
    });

    it("rejects browser attempts to spoof bot routing fields", async () => {
      const failure = await captureFailure(service.createConversation({
        userId: "user-1",
        model: "test/model",
        title: "Spoofed",
        source: "discord",
        sourceConversationId: "channel-1",
      }));
      expect(failure.message).to.contain("An authorized bot service session is required");

      sinon.assert.notCalled(conversationServiceStub.saveConversation);
    });

    it("rejects a delegated provider that does not match the Conversation source", async () => {
      const failure = await captureFailure(service.createConversation({
        userId: "user-1",
        model: "test/model",
        title: "Mismatched",
        source: "telegram",
        sourceConversationId: "1234",
      }, undefined, {
        sourceServiceUserId: "bot-service-1",
        sourceExternalProvider: "discord",
      }));
      expect(failure.message).to.contain("An authorized bot service session is required");

      sinon.assert.notCalled(conversationServiceStub.saveConversation);
    });

    it('does not block conversation creation on created-event publishing', async () => {
      const dto: CreateConversationDto = {
        userId: 'u4',
        model: 'gpt-5.4',
        title: 'Async publish',
      };
      const savedConversation = {
        id: 'c4',
        title: dto.title,
        userId: dto.userId,
        model: dto.model,
        createdAt: new Date(),
        lastActivityAt: new Date(),
      };
      const publishPromise = new Promise<void>(() => {});

      conversationServiceStub.saveConversation.resolves(savedConversation);
      userConversationEventPublisherStub.publishConversationUpdated.returns(publishPromise as any);

      const outcome = await Promise.race([
        service.createConversation(dto).then(() => 'resolved'),
        new Promise<'timed-out'>((resolve) => setTimeout(() => resolve('timed-out'), 25)),
      ]);

      expect(outcome).to.equal('resolved');
      sinon.assert.calledOnce(userConversationEventPublisherStub.publishConversationUpdated);
    });

    it('logs and still returns the conversation when created-event publishing fails', async () => {
      const dto: CreateConversationDto = {
        userId: 'u5',
        model: 'gpt-5.4',
        title: 'Publish failure',
      };
      const savedConversation = {
        id: 'c5',
        title: dto.title,
        userId: dto.userId,
        model: dto.model,
        createdAt: new Date(),
        lastActivityAt: new Date(),
      };

      conversationServiceStub.saveConversation.resolves(savedConversation);
      userConversationEventPublisherStub.publishConversationUpdated.rejects(new Error('publish failed'));

      const result = await service.createConversation(dto, '7e502323-9c2e-48d8-bd7a-bde77ce67127');
      await Promise.resolve();

      expect(result).to.deep.include({
        id: 'c5',
        summaryVersion: 0,
        hasUnread: false,
      });
      sinon.assert.calledOnce(loggerServiceStub.warn);
    });
  });

  describe("deleteConversation", () => {
    it("should delete conversation", async () => {
      conversationServiceStub.getConversation.resolves({
        id: 'c3',
        userId: 'u3',
        title: 'Conversation',
        model: 'gpt-4',
      } as any);
      conversationServiceStub.deleteConversation.resolves();
      await service.deleteConversation('c3', 'u3');
      sinon.assert.calledOnceWithExactly(conversationServiceStub.getConversation, {
        id: 'c3',
        userId: 'u3',
      });
      expect(conversationServiceStub.deleteConversation.calledOnceWith("c3")).to.equal(true);
      sinon.assert.calledOnceWithExactly(
        userConversationEventPublisherStub.publishConversationDeleted,
        'c3',
        'u3',
      );
    });
  });

  describe("getConversationsByUserId", () => {
    it("should get conversations by user id", async () => {
      const conversations = [{ id: "c4", title: "Convo", userId: "u4", model: "gpt-3" }];
      conversationServiceStub.getConversationsByUser.resolves(conversations);
      conversationReadStateServiceStub.getConversationReadStates.resolves(new Map());
      messageRepositoryStub.getLatestSequences.resolves(new Map([["c4", 1]]));

      const result = await service.getConversationsByUserId("u4");
      expect(conversationServiceStub.getConversationsByUser.calledOnceWith("u4")).to.equal(true);
      expect(result).to.have.length(1);
      expect(result[0]).to.include({
        id: "c4",
        title: "Convo",
        userId: "u4",
        model: "gpt-3",
        summaryVersion: 0,
        lastReadMessageSequence: null,
        latestMessageSequence: 1,
        hasUnread: true,
      });
    });

    it("normalizes impossible read cursors when enriching conversations", async () => {
      const conversations = [{ id: "c4", title: "Convo", userId: "u4", model: "gpt-3" }];
      conversationServiceStub.getConversationsByUser.resolves(conversations);
      conversationReadStateServiceStub.getConversationReadStates.resolves(new Map([[
        "c4",
        {
          conversationId: "c4",
          userId: "u4",
          summaryVersion: 9,
          lastReadMessageSequence: 8,
        },
      ]]));
      messageRepositoryStub.getLatestSequences.resolves(new Map([["c4", 3]]));

      const result = await service.getConversationsByUserId("u4");

      expect(result[0]).to.include({
        summaryVersion: 9,
        lastReadMessageSequence: 3,
        latestMessageSequence: 3,
        hasUnread: false,
      });
    });
  });

  describe("getConversationById", () => {
    it("should get conversation by id and attach instructions", async () => {
      const conversation = {
        id: "c5",
        title: "Convo",
        userId: "u5",
        model: "gpt-3",
        instructionsId: 'personalization-id',
        instructions: 'Do this',
      };
      conversationServiceStub.getConversationById.resolves(conversation);

      conversationReadStateServiceStub.getConversationReadState.resolves({
        conversationId: 'c5',
        userId: 'u5',
        summaryVersion: 4,
        lastReadMessageSequence: 1,
      });
      messageRepositoryStub.getLatestSequence.resolves(1);

      const result = await service.getConversationById("c5", "u5");
      expect(conversationServiceStub.getConversationById.calledOnceWith("c5")).to.equal(true);
      expect(result.instructions).to.equal("Do this");
      expect(result).not.to.have.property('instructionsId');
      expect(result.summaryVersion).to.equal(4);
    });

    it("normalizes impossible read cursors on single conversation fetch", async () => {
      const conversation = { id: "c5", title: "Convo", userId: "u5", model: "gpt-3" };
      conversationServiceStub.getConversationById.resolves(conversation);
      conversationReadStateServiceStub.getConversationReadState.resolves({
        conversationId: 'c5',
        userId: 'u5',
        summaryVersion: 12,
        lastReadMessageSequence: 12,
      });
      messageRepositoryStub.getLatestSequence.resolves(5);

      const result = await service.getConversationById("c5", "u5");

      expect(result.lastReadMessageSequence).to.equal(5);
      expect(result.latestMessageSequence).to.equal(5);
      expect(result.hasUnread).to.equal(false);
      expect(result.summaryVersion).to.equal(12);
    });
  });

  describe("markConversationRead", () => {
    it("returns null when the conversation is not accessible to the user", async () => {
      conversationServiceStub.getConversation.resolves(null);

      const result = await service.markConversationRead('c-read', 'u-read', 9);

      expect(result).to.be.null;
      sinon.assert.calledOnceWithExactly(conversationServiceStub.getConversation, {
        id: 'c-read',
        userId: 'u-read',
      });
      sinon.assert.notCalled(conversationReadStateServiceStub.markConversationRead);
    });

    it("returns the advanced read cursor for the conversation participant", async () => {
      const conversation = {
        id: 'c-read',
        userId: 'u-read',
        title: 'Conversation',
        model: 'gpt-5.4',
      };
      conversationServiceStub.getConversation.resolves(conversation as any);
      conversationReadStateServiceStub.markConversationRead.resolves({
        conversationId: 'c-read',
        userId: 'u-read',
        lastReadMessageSequence: 9,
      });

      const result = await service.markConversationRead('c-read', 'u-read', 9);

      sinon.assert.calledOnceWithExactly(
        conversationServiceStub.getConversation,
        {
          id: 'c-read',
          userId: 'u-read',
        },
      );
      sinon.assert.calledOnceWithExactly(
        conversationReadStateServiceStub.markConversationRead,
        'c-read',
        'u-read',
        9,
        undefined,
        conversation,
      );
      expect(result).to.deep.equal({
        conversationId: 'c-read',
        lastReadMessageSequence: 9,
      });
    });
  });

  describe("updateConversation", () => {
    it("should update conversation and instructions", async () => {
      conversationServiceStub.updateConversation.resolves({
        id: 'c6',
        userId: 'u6',
        title: 'New Title',
        model: 'gpt-4',
      } as any);
      await service.updateConversation("c6", "New Title", "New Instructions", "gpt-4");
      expect(conversationServiceStub.updateConversation.calledOnceWith("c6", "New Title", "gpt-4", "New Instructions", undefined)).to.equal(true);
      sinon.assert.calledOnceWithExactly(
        userConversationEventPublisherStub.publishConversationUpdated,
        'c6',
        'updated',
        'u6',
      );
    });
  });

  describe("updateConversationModel", () => {
    it("should update conversation model only", async () => {
      conversationServiceStub.updateConversation.resolves({
        id: 'c7',
        userId: 'u7',
        title: 'Conversation',
        model: 'gpt-4',
      } as any);

      await service.updateConversationModel("c7", "gpt-4");
      expect(conversationServiceStub.updateConversation.calledOnceWith("c7", undefined, "gpt-4")).to.equal(true);
      sinon.assert.calledOnceWithExactly(
        userConversationEventPublisherStub.publishConversationUpdated,
        'c7',
        'updated',
        'u7',
      );
    });
  });

  describe("getConversation", () => {
    it("should get conversation with filters", async () => {
      const filters = { userId: "u8", id: "c8", source: "web", sourceConversationId: "src8" };
      const conversation = { id: "c8", title: "Filtered", userId: "u8", model: "gpt-3" };
      conversationServiceStub.getConversation.resolves(conversation);

      const result = await service.getConversation(filters);
      expect(conversationServiceStub.getConversation.calledOnceWith(filters)).to.equal(true);
      expect(result).to.deep.equal(conversation);
    });
  });

  describe("clearConversationContext", () => {
    it("should clear conversation context", async () => {
      conversationServiceStub.getConversationById.resolves({ id: 'c9', userId: 'u9', title: 'Chat', model: 'model' });
      userConversationServiceStub.invalidate.resolves();
      await service.clearConversationContext("u9", "c9");
      expect(userConversationServiceStub.invalidate.calledOnceWith("u9", "c9")).to.equal(true);
    });
  });

  it('inherits Assistant delegation and preserves an explicit disabled Conversation override', async () => {
    assistantServiceStub.getAssistantForUser.resolves({ id: 'assistant', name: 'Helper', description: '', model: 'model',
      instructions: 'Help.', createdBy: 'u1', createdAt: '2026-10-20', delegation: { enabled: true } });
    conversationServiceStub.saveConversation.callsFake(async params => ({ id: 'created', ...params }));
    const inherited = await service.createConversation({ userId: 'u1', title: 'Inherited', model: 'model', assistantId: 'assistant' });
    expect(inherited.delegation).to.deep.equal({ enabled: true });
    const disabled = await service.createConversation({ userId: 'u1', title: 'Disabled', model: 'model', assistantId: 'assistant', delegation: { enabled: false } });
    expect(disabled.delegation).to.deep.equal({ enabled: false });
  });

  it('carries a delegation-only update to the owner-scoped domain service', async () => {
    conversationServiceStub.updateConversation.resolves({ id: 'c1', userId: 'u1', title: 'Chat', model: 'model', delegation: { enabled: false } });
    await service.updateConversation('c1', undefined, undefined, undefined, 'u1', { enabled: false });
    sinon.assert.calledOnceWithExactly(conversationServiceStub.updateConversation, 'c1', undefined, undefined, undefined, 'u1', { enabled: false });
  });

  it('rejects direct child Conversation updates, model changes, context clearing and deletion before effects', async () => {
    const child = { id: 'child', userId: 'u1', title: 'Child', model: 'model', purpose: 'subagent' as const };
    conversationServiceStub.getConversationById.resolves(child);
    conversationServiceStub.getConversation.resolves(child);
    const actions = [
      () => service.updateConversation('child', 'Changed', undefined, undefined, 'u1'),
      () => service.updateConversationModel('child', 'other-model', 'u1'),
      () => service.clearConversationContext('u1', 'child'),
      () => service.deleteConversation('child', 'u1'),
    ];
    for (const action of actions) expect(await captureFailure(action())).to.have.property('statusCode', 409);
    sinon.assert.notCalled(conversationServiceStub.updateConversation);
    sinon.assert.notCalled(conversationServiceStub.deleteConversation);
    sinon.assert.notCalled(userConversationServiceStub.invalidate);
    sinon.assert.notCalled(subagents.closeForConversation);
    expect((await service.getConversationById('child')).id).to.equal('child');
  });

  it('closes descendants before parent deletion and retains the parent while cancellation is pending', async () => {
    conversationServiceStub.getConversation.resolves({ id: 'c1', userId: 'u1', title: 'Chat', model: 'model' });
    const pending = new Error('Children still closing');
    subagents.closeForConversation.rejects(pending);
    await captureFailure(service.deleteConversation('c1', 'u1'));
    sinon.assert.notCalled(conversationServiceStub.deleteConversation);
    subagents.closeForConversation.resolves(['child-conversation']);
    await service.deleteConversation('c1', 'u1');
    sinon.assert.callOrder(subagents.closeForConversation, conversationServiceStub.deleteConversation);
    expect(conversationServiceStub.deleteConversation.getCalls().map(call => call.args[0])).to.deep.equal(['child-conversation', 'c1']);
  });
});

async function captureFailure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
    throw new Error('Expected operation to fail');
  } catch (error) {
    return error as Error;
  }
}
