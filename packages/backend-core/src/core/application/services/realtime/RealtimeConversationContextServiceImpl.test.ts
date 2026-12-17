import { ContextScopeResolverImpl } from '../projects/ContextScopeResolverImpl.js';
import { personalContextScopes } from '../projects/PersonalContextScopes.test.fixture.js';
import { expect } from "chai";
import sinon from "sinon";
import { RealtimeConversationContextServiceImpl } from "./RealtimeConversationContextServiceImpl.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { InstructionResolver } from '../instructions/InstructionResolver.js';
import { MessageContextService } from "../../../domain/services/chat/MessageContextService.js";
import { MessageService } from "../../../domain/services/messages/MessageService.js";
import { ModelService } from "../../../domain/services/models/ModelService.js";
import { Message } from "../../../domain/models/messages/Message.js";
import { MemoryContextAppService } from "../memory/MemoryContextAppService.js";

describe("RealtimeConversationContextServiceImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let instructionResolver: sinon.SinonStubbedInstance<InstructionResolver>;
  let memoryContextAppService: sinon.SinonStubbedInstance<MemoryContextAppService>;
  let messageService: sinon.SinonStubbedInstance<MessageService>;
  let messageContextService: sinon.SinonStubbedInstance<MessageContextService>;
  let modelService: sinon.SinonStubbedInstance<ModelService>;
  let service: RealtimeConversationContextServiceImpl;
  let scopes: sinon.SinonStubbedInstance<ContextScopeResolverImpl>;

  const conversationHistory: Message[] = [
    {
      id: "message-user-1",
      role: "user",
      realtime: {
        source: {
          sessionId: "rt-session-1",
          timelineItemId: "item-user-1",
          contentItemId: "content-user-1",
          turnId: "interaction-1",
        },
      },
      content: [{ type: "text", text: "hello" }],
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "hi" }],
    },
  ];

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerService = {
      info: sandbox.stub(),
      debug: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    instructionResolver = {
      resolve: sandbox.stub().callsFake(async ({ explicitInstructions, conversationId }) => (
        explicitInstructions ?? (conversationId ? 'conversation instructions' : undefined)
      )),
    } as unknown as sinon.SinonStubbedInstance<InstructionResolver>;
    memoryContextAppService = {
      composeInstructions: sandbox.stub().callsFake(async (_userId: string, instructions?: string | null) => `${instructions ?? ""}\n\nMemory: remembered fact`.trim()),
    } as unknown as sinon.SinonStubbedInstance<MemoryContextAppService>;
    messageService = {
      getMessages: sandbox.stub().resolves(conversationHistory),
    } as unknown as sinon.SinonStubbedInstance<MessageService>;
    messageContextService = {
      trimToContextLimit: sandbox.stub().resolves(conversationHistory),
    } as unknown as sinon.SinonStubbedInstance<MessageContextService>;
    modelService = {
      getDefaultModel: sandbox.stub().returns("default-model"),
    } as unknown as sinon.SinonStubbedInstance<ModelService>;

    scopes = sandbox.createStubInstance(ContextScopeResolverImpl);
    scopes.resolve.callsFake(personalContextScopes.resolve);
    service = new RealtimeConversationContextServiceImpl(loggerService,
      instructionResolver,
      memoryContextAppService,
      messageService,
      messageContextService,
      modelService,
      scopes
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('withdraws voice guidance and access when work updates change during a call', async () => {
    const scope = { version: 1, mode: 'default', projectId: null } as const;
    scopes.resolve.resolves({ ...scope, workUpdates: 'on_request' });
    const context = await service.prepareContext({ userId: 'user-1', conversationId: 'conversation-1' });
    expect(context.instructions).to.contain('Only discuss or look up outstanding work');
    expect(await context.checkMemory!()).to.equal(true);
    scopes.resolve.resolves(scope);
    expect(await context.checkMemory!()).to.equal(false);
  });

  it('uses the trusted project scope for realtime memory and fails closed before history on revoked access', async () => {
    const strict = { version: 1, projectId: 'project-a', mode: 'project-only' } as const;
    scopes.resolve.resolves(strict);
    const startedAt = Date.now();
    sandbox.stub(Date, 'now').returns(startedAt);
    await service.prepareContext({ userId: 'user-1', conversationId: 'conversation-1' });
    sinon.assert.calledOnceWithExactly(memoryContextAppService.composeInstructions, 'user-1', 'conversation instructions', strict,
      { includeLearned: true, conversationId: 'conversation-1', voiceStartedAt: startedAt });

    messageService.getMessages.resetHistory();
    memoryContextAppService.composeInstructions.resetHistory();
    scopes.resolve.rejects(new Error('Project no longer accessible'));
    let rejected = false;
    try { await service.prepareContext({ userId: 'user-1', conversationId: 'conversation-1' }); }
    catch { rejected = true; }
    expect(rejected).to.equal(true);
    sinon.assert.notCalled(messageService.getMessages);
    sinon.assert.notCalled(memoryContextAppService.composeInstructions);
  });

  it("uses explicit realtime instructions, appends memories, loads conversation messages, and trims history", async () => {
    const context = await service.prepareContext({
      userId: "user-1",
      conversationId: "conversation-1",
      instructions: "speak clearly",
      model: "realtime-model",
    });

    expect(context.instructions).to.equal("speak clearly\n\nMemory: remembered fact");
    expect(context.conversationHistory).to.equal(conversationHistory);
    expect(context.timelineReplay).to.deep.equal({
      items: [{
        messageId: "message-user-1",
        role: "user",
        contentItemIds: [],
        sessionId: "rt-session-1",
        entryId: undefined,
        timelineItemId: "item-user-1",
        contentItemId: "content-user-1",
        turnId: "interaction-1",
      }],
      latest: {
        messageId: "message-user-1",
        role: "user",
        contentItemIds: [],
        sessionId: "rt-session-1",
        entryId: undefined,
        timelineItemId: "item-user-1",
        contentItemId: "content-user-1",
        turnId: "interaction-1",
      },
    });
    sinon.assert.calledOnce(instructionResolver.resolve as sinon.SinonStub);
    sinon.assert.calledOnceWithExactly(messageService.getMessages as sinon.SinonStub, "conversation-1");
    sinon.assert.calledOnceWithExactly(
      messageContextService.trimToContextLimit as sinon.SinonStub,
      "user-1",
      conversationHistory,
      "speak clearly\n\nMemory: remembered fact",
      "realtime-model",
    );
  });

  it("uses conversation instructions when realtime instructions are omitted", async () => {
    const context = await service.prepareContext({
      userId: "user-1",
      conversationId: "conversation-1",
    });

    expect(context.instructions).to.equal("conversation instructions\n\nMemory: remembered fact");
    sinon.assert.calledWithMatch(instructionResolver.resolve as sinon.SinonStub, { conversationId: 'conversation-1' });
    sinon.assert.calledOnceWithExactly(
      messageContextService.trimToContextLimit as sinon.SinonStub,
      "user-1",
      conversationHistory,
      "conversation instructions\n\nMemory: remembered fact",
      "default-model",
    );
  });

  it("does not load history when there is no conversation id", async () => {
    const context = await service.prepareContext({
      userId: "user-1",
      instructions: "standalone",
    });

    const { checkMemory, ...rest } = context;
    expect(await checkMemory!()).to.equal(true);
    expect(rest).to.deep.equal({
      instructions: "standalone\n\nMemory: remembered fact",
      conversationHistory: [],
      timelineReplay: { items: [] },
    });
    sinon.assert.notCalled(messageService.getMessages as sinon.SinonStub);
    sinon.assert.notCalled(messageContextService.trimToContextLimit as sinon.SinonStub);
  });

  it("falls back to the default model when the realtime model is not known by the text context service", async () => {
    (messageContextService.trimToContextLimit as sinon.SinonStub)
      .onFirstCall().rejects(new Error("Model realtime-model not found"))
      .onSecondCall().resolves(conversationHistory);

    const context = await service.prepareContext({
      userId: "user-1",
      conversationId: "conversation-1",
      instructions: "speak clearly",
      model: "realtime-model",
    });

    expect(context.conversationHistory).to.equal(conversationHistory);
    sinon.assert.calledOnce(loggerService.warn as sinon.SinonStub);
    sinon.assert.calledWith(
      messageContextService.trimToContextLimit as sinon.SinonStub,
      "user-1",
      conversationHistory,
      "speak clearly\n\nMemory: remembered fact",
      "default-model",
    );
  });
});
