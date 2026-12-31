import type { PendingRunApproval } from '../../../domain/models/runs/RunApproval.js';
import { ImageEditingError } from '../../../domain/models/images/ImageEditing.js';
import nodeMocksHttp from 'node-mocks-http';
import { RunsController } from '../../../infrastructure/api/v1/controllers/runs/RunsController.js';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import type { ContentItem, ToolInvocationContentItem } from '../../../domain/models/messages/Message.js';
import type { RunEvent } from '../../../domain/models/runs/RunEvent.js';
import type { RunRecoverySnapshot } from '../../../domain/models/runs/RunRecoverySnapshot.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../domain/models/projects/ContextScope.js';
import { personalContextScopes } from '../projects/PersonalContextScopes.test.fixture.js';
import { SubagentStateError } from '../../../domain/models/subagents/Subagent.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import { classifyStoredAIExecutionFailure } from "../../../domain/errors/AIExecutionFailure.js";
import sinon from "sinon";
import { ConfigService } from '@gaia-framework/config';
import type { LLMProviderRegistry } from '../../../domain/ports/ai/llm/LLMProviderRegistry.js';
import type { RunContinuationRepository } from '../../../domain/ports/repositories/runs/RunContinuationRepository.js';
import type { RunApprovalService } from '../../../domain/services/runs/RunApprovalService.js';
import { RunAppServiceImpl } from "./RunAppServiceImpl.js";
import type { ComputerAppService } from '../../../../shared/application/services/computers/ComputerAppService.js';
import type { Computer } from '../../../../shared/domain/models/workspaces/Computer.js';
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { RunEventRepository } from "../../../domain/ports/repositories/runs/RunEventRepository.js";
import { RunExecutionSnapshotRepository } from "../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js";
import { MessageRepository } from "../../../domain/ports/repositories/conversations/MessageRepository.js";
import { ConversationRepository } from "../../../domain/ports/repositories/conversations/ConversationRepository.js";
import { RunEngine } from "../../../domain/services/runs/RunEngine.js";
import { RunOrchestrator } from "../../../domain/services/runs/RunOrchestrator.js";
import { ModelService } from "../../../domain/services/models/ModelService.js";
import type { InstructionResolver } from '../instructions/InstructionResolver.js';
import { PromptsAppService } from "../prompts/PromptsAppService.js";
import { MessageContextService } from "../../../domain/services/chat/MessageContextService.js";
import { ConversationContextService } from "../../../domain/services/index.js";
import { RunEventBus } from "../../../domain/services/runs/RunEventBus.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { RunEventSequenceGenerator } from "../../../domain/services/runs/RunEventSequenceGenerator.js";
import { RunIntakePolicy } from "../../../domain/services/runs/RunIntakePolicy.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { AssistantService } from "../../../domain/services/assistants/AssistantService.js";
import { ConversationActivityService } from "../../../domain/services/conversations/ConversationActivityService.js";
import { ConversationReadStateService } from "../../../domain/services/conversations/ConversationReadStateService.js";
import { RunRecoverySnapshotService } from "../../../domain/services/runs/RunRecoverySnapshotService.js";
import { RunRecoveryProjectionService } from "../../../domain/services/runs/RunRecoveryProjectionService.js";
import { RunLiveEventBuffer } from "../../../domain/services/runs/RunLiveEventBuffer.js";
import { ToolApprovalNotificationService } from "../../../../shared/application/services/notifications/ToolApprovalNotificationService.js";
import { MemoryContextAppService } from "../memory/MemoryContextAppService.js";
import { voiceProposalHash } from '../../../domain/models/voice/VoiceFirstToolProposal.js';
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { ContentMediaService } from "../../../domain/ports/services/media/ContentMediaService.js";
import type { RunToolInvocationLifecycle } from '../../../domain/services/runs/RunToolInvocationLifecycle.js';
import type { RunProcessingLeaseService } from '../../../domain/services/runs/RunProcessingLeaseService.js';
import type { Message } from '../../../domain/models/messages/Message.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import { RunExecutionLeaseLostError } from '../../../domain/errors/RunExecutionLeaseLostError.js';
import type { SubagentDispatchLease } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';
import type { RunExecutionSnapshot } from '../../../domain/models/runs/RunExecutionSnapshot.js';
import type { ResolvedRunExecutionSettings } from '../../../domain/models/runs/RunExecutionSettings.js';
import type { LLMInfo } from '../../../domain/models/llms/LLMInfo.js';
import type { LLMProvider } from '../../../domain/ports/ai/llm/LLMProvider.js';
import type { RunApprovalRequest, RunApprovalVoiceChildAuthority } from '../../../domain/models/runs/RunApproval.js';

use(chaiAsPromised);

describe("RunAppServiceImpl", () => {
  let runRepository: sinon.SinonStubbedInstance<RunRepository>;
  let runEventRepository: sinon.SinonStubbedInstance<RunEventRepository>;
  let runExecutionSnapshotRepository: sinon.SinonStubbedInstance<RunExecutionSnapshotRepository>;
  let messageRepository: sinon.SinonStubbedInstance<MessageRepository>;
  let conversationRepository: sinon.SinonStubbedInstance<ConversationRepository>;
  let contentMediaService: sinon.SinonStubbedInstance<ContentMediaService>;
  let runEngine: sinon.SinonStubbedInstance<RunEngine>;
  let runOrchestrator: sinon.SinonStubbedInstance<RunOrchestrator>;
  let modelService: sinon.SinonStubbedInstance<ModelService>;
  let instructionResolver: sinon.SinonStubbedInstance<InstructionResolver>;
  let promptsAppService: sinon.SinonStubbedInstance<PromptsAppService>;
  let messageContextService: sinon.SinonStubbedInstance<MessageContextService>;
  let chatSessionService: sinon.SinonStubbedInstance<ConversationContextService>;
  let memoryContextAppService: sinon.SinonStubbedInstance<MemoryContextAppService>;
  let assistantService: sinon.SinonStubbedInstance<AssistantService>;
  let conversationActivityService: sinon.SinonStubbedInstance<ConversationActivityService>;
  let conversationReadStateService: sinon.SinonStubbedInstance<ConversationReadStateService>;
  let runEventBus: sinon.SinonStubbedInstance<RunEventBus>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let metricsService: sinon.SinonStubbedInstance<MetricsService>;
  let runEventSequenceGenerator: sinon.SinonStubbedInstance<RunEventSequenceGenerator>;
  let runIntakePolicy: sinon.SinonStubbedInstance<RunIntakePolicy>;
  let runRecoverySnapshotService: sinon.SinonStubbedInstance<RunRecoverySnapshotService>;
  let runRecoveryProjectionService: sinon.SinonStubbedInstance<RunRecoveryProjectionService>;
  let runLiveEventBuffer: sinon.SinonStubbedInstance<RunLiveEventBuffer>;
  let toolApprovalNotificationService: sinon.SinonStubbedInstance<ToolApprovalNotificationService>;
  let service: RunAppServiceImpl;
  let sandbox: sinon.SinonSandbox;
  let workspaceRuns: sinon.SinonStubbedInstance<WorkspaceRunAppService>;
  const selectedComputer: Computer = {
    id: 'c7061db1-2b45-40c2-a2ed-f22fd4b1a690', userId: 'user-1', name: 'Test Computer', status: 'ready',
    placement: { profileId: 'test', profileRevision: 'test-revision', provider: 'docker' },
    revision: 1, assignmentGeneration: 1, createdAt: new Date(0), updatedAt: new Date(0),
  };
  let computers: sinon.SinonStubbedInstance<ComputerAppService>;
  let getRunSources: sinon.SinonStub;
  let executionConfig: sinon.SinonStubbedInstance<ConfigService>;
  let executionProviders: sinon.SinonStubbedInstance<LLMProviderRegistry>;
  let continuations: sinon.SinonStubbedInstance<RunContinuationRepository>;
  let executionApprovals: sinon.SinonStubbedInstance<RunApprovalService>;
  let processingLeases: sinon.SinonStubbedInstance<RunProcessingLeaseService>;
  let validateMaskSelection: sinon.SinonStub;
  let resolveEditTools: sinon.SinonStub;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    validateMaskSelection = sandbox.stub().resolves();
    resolveEditTools = sandbox.stub().resolves([{ name: 'edit_image' }]);
    processingLeases = {
      tryAcquire: sandbox.stub().resolves(true),
      release: sandbox.stub().resolves(),
      getMutationAuthority: sandbox.stub().callsFake(async (runId, ownerId) => ({ runId, ownerId })),
    } as unknown as sinon.SinonStubbedInstance<RunProcessingLeaseService>;
    workspaceRuns = {
      reconcileToolInvocation: sandbox.stub().resolves({ status: 'unknown' }),
      attachRunWorkspaces: sandbox.stub().resolves(),
      onRunTerminal: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<WorkspaceRunAppService>;
    computers = { resolveForAdmission: sandbox.stub().resolves(selectedComputer) } as unknown as sinon.SinonStubbedInstance<ComputerAppService>;
    executionConfig = sandbox.createStubInstance(ConfigService);
    executionConfig.getOptionalString.withArgs('toolApprovals.providerContinuationEncryptionKey').returns('a'.repeat(64));
    executionProviders = {
      getProvider: sandbox.stub(),
      getLlmProviderForModel: sandbox.stub().resolves({}),
    } as unknown as sinon.SinonStubbedInstance<LLMProviderRegistry>;
    continuations = { get: sandbox.stub(), save: sandbox.stub(), releaseTransientMedia: sandbox.stub().resolves([]) } as unknown as sinon.SinonStubbedInstance<RunContinuationRepository>;
    executionApprovals = {
      getActiveCheckpointForRun: sandbox.stub().resolves(null),
      getOwnedToolResultForDelivery: sandbox.stub().resolves(null),
      getPendingApprovalForRun: sandbox.stub().resolves(null),
    } as unknown as sinon.SinonStubbedInstance<RunApprovalService>;
    runRepository = {
      saveWithVoiceProposal: sandbox.stub(),
      save: sandbox.stub().resolves(),
      saveWithTrigger: sandbox.stub().callsFake(async (_run, message) => ({ ...message, sequence: 1 })),
      getById: sandbox.stub(),
      update: sandbox.stub().resolves(),
      resumeInterruptedRun: sandbox.stub().resolves(),
      listByConversation: sandbox.stub().resolves([]),
    } as unknown as sinon.SinonStubbedInstance<RunRepository>;
    runEventRepository = {
      append: sandbox.stub().resolves(),
      list: sandbox.stub().resolves([]),
    } as unknown as sinon.SinonStubbedInstance<RunEventRepository>;
    runExecutionSnapshotRepository = {
      save: sandbox.stub().resolves(),
      getByRunId: sandbox.stub(),
      deleteByRunId: sandbox.stub().resolves(),
      listRecoverableRuns: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunExecutionSnapshotRepository>;
    messageRepository = {
      save: sandbox.stub().callsFake(async (message) => ({
        ...message,
        id: message.id ?? 'saved-message-id',
        sequence: message.sequence ?? 1,
      })),
      deleteMessages: sandbox.stub(),
      getMessages: sandbox.stub().resolves([]),
      getLatestSequence: sandbox.stub(),
      getLatestSequences: sandbox.stub(),
      getMessage: sandbox.stub(),
      updateContent: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<MessageRepository>;
    conversationRepository = {
      getConversationById: sandbox.stub(),
      createConversation: sandbox.stub(),
      updateConversation: sandbox.stub(),
      deleteConversation: sandbox.stub(),
      getConversationsByUserId: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<ConversationRepository>;
    contentMediaService = {
      storeContentMedia: sandbox.stub().callsFake(async (content) => content.map((item: any) => (
        item.type === "image"
          ? { type: "image", mediaId: "11111111-1111-4111-8111-111111111111" }
          : item
      ))),
      resolveContentMedia: sandbox.stub().callsFake(async (content) => content),
      storeStructuredMedia: sandbox.stub().callsFake(async (value) => value),
      resolveStructuredMedia: sandbox.stub().callsFake(async (value) => value),
    } as unknown as sinon.SinonStubbedInstance<ContentMediaService>;
    runEngine = {
      startRun: sandbox.stub(),
      cancelRun: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunEngine>;
    runEngine.cancelRun.resolves({ runId: "run-1", status: "cancelling" });
    runOrchestrator = {
      dispatchRun: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunOrchestrator>;
    modelService = {
      getModels: sandbox.stub().resolves([]),
      resolveModel: sandbox.stub(),
      isValidModel: sandbox.stub(),
      getDefaultModel: sandbox.stub(),
      validateSettings: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ModelService>;
    instructionResolver = {
      resolve: sandbox.stub().callsFake(async ({ explicitInstructions }) => explicitInstructions ?? undefined),
    } as unknown as sinon.SinonStubbedInstance<InstructionResolver>;
    promptsAppService = {
      generatePromptText: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<PromptsAppService>;
    messageContextService = {
      trimToContextLimit: sandbox.stub().callsFake(async (_userId, messages) => messages),
    } as unknown as sinon.SinonStubbedInstance<MessageContextService>;
    chatSessionService = {
      getRecentMessages: sandbox.stub().resolves([]),
      invalidate: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ConversationContextService>;
    memoryContextAppService = {
      composeInstructions: sandbox.stub().callsFake(async (_userId, instructions) => instructions ?? ""),
    } as unknown as sinon.SinonStubbedInstance<MemoryContextAppService>;
    assistantService = {
      getAssistantForUser: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<AssistantService>;
    conversationActivityService = {
      recordMessageActivity: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ConversationActivityService>;
    conversationReadStateService = {
      markConversationRead: sandbox.stub(),
      recordImplicitReadForConversationOwner: sandbox.stub().resolves(),
      getConversationReadState: sandbox.stub(),
      getConversationReadStates: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<ConversationReadStateService>;
    runEventBus = {
      publish: sandbox.stub().resolves(),
      subscribe: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunEventBus>;
    loggerService = sandbox.createStubInstance(WinstonLoggerService);
    metricsService = {
      incrementRouteRequest: sandbox.stub(),
      incrementModelRequest: sandbox.stub(),
      recordRequestDuration: sandbox.stub(),
      incrementError: sandbox.stub(),
      incrementActiveRequests: sandbox.stub(),
      decrementActiveRequests: sandbox.stub(),
      recordRequestSize: sandbox.stub(),
      recordResponseSize: sandbox.stub(),
      incrementCounter: sandbox.stub(),
      recordHistogram: sandbox.stub(),
      addUpDownCounter: sandbox.stub(),
      setGauge: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<MetricsService>;
    runEventSequenceGenerator = {
      initialize: sandbox.stub().resolves(),
      next: sandbox.stub().resolves(1),
      clear: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<RunEventSequenceGenerator>;
    runIntakePolicy = {
      evaluateInteractiveDispatch: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunIntakePolicy>;
    runRecoverySnapshotService = {
      getSnapshot: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunRecoverySnapshotService>;
    runRecoveryProjectionService = {
      applyEvent: sandbox.stub().resolves(),
      refreshFromSnapshot: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<RunRecoveryProjectionService>;
    runLiveEventBuffer = {
      add: sandbox.stub().resolves(),
      list: sandbox.stub().resolves([]),
      acknowledgePersisted: sandbox.stub().resolves(),
      clear: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<RunLiveEventBuffer>;
    toolApprovalNotificationService = {
      notifyApprovalRequired: sandbox.stub().resolves(),
      resolveApprovalNotification: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ToolApprovalNotificationService>;

    getRunSources = sandbox.stub().resolves([]);
    service = new RunAppServiceImpl(runRepository,
      runEventRepository,
      runExecutionSnapshotRepository,
      messageRepository,
      conversationRepository,
      contentMediaService,
      conversationActivityService,
      conversationReadStateService,
      runEngine,
      runOrchestrator,
      modelService,
      instructionResolver,
      promptsAppService,
      messageContextService,
      chatSessionService,
      memoryContextAppService,
      assistantService,
      runEventBus,
      loggerService,
      metricsService,
      runEventSequenceGenerator,
      runIntakePolicy,
      runRecoverySnapshotService,
      runRecoveryProjectionService,
      runLiveEventBuffer,
      toolApprovalNotificationService,
      executionApprovals,
      undefined,
      undefined,
      undefined,
      undefined,
      executionConfig,
      workspaceRuns,
      executionProviders,
      continuations,
      processingLeases,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes,
      { resolveForUser: resolveEditTools },
      computers,
      { validateMaskSelection, edit: sandbox.stub(), getCapabilities: sandbox.stub(), uploadMask: sandbox.stub() },
      undefined, undefined, { getRunSources } as never,
    );

    modelService.resolveModel.resolves("gpt-5.4");
    modelService.isValidModel.resolves(true);
    modelService.getDefaultModel.returns("gpt-5.4");
    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      userId: "user-1",
      model: "gpt-5.4",
    } as any);
  });

  function childAdmissionFixture(execution?: ResolvedRunExecutionSettings) {
    const now = new Date();
    const model: LLMInfo = {
      id: 'fixture/child',
      provider: 'fixture',
      providerModel: 'child',
      displayName: 'Child fixture',
      type: 'llm',
      supportsTools: true
    };
    const provider: LLMProvider = {
      id: 'fixture',
      getModels: async () => [model],
      isValidModel: async () => true,
      getResponse: async () => ({ role: 'assistant', content: [{ type: 'text', text: 'Unused provider response' }] }),
    };
    const parent: Run = {
      id: 'requesting-parent',
      userId: 'user-1',
      conversationId: 'parent-conversation',
      triggerMessageId: 'parent-trigger',
      status: 'running',
      engineType: 'native',
      createdAt: now,
      updatedAt: now
    };
    const child: Run = {
      id: 'child-run',
      userId: parent.userId,
      conversationId: 'child-conversation',
      parentRunId: parent.id,
      rootRunId: parent.id,
      subagentId: 'retained-worker',
      triggerMessageId: 'child-trigger',
      status: 'queued',
      engineType: 'native',
      createdAt: now,
      updatedAt: now
    };
    const lease: SubagentDispatchLease = {
      token: 'owned-dispatch',
      expiresAt: new Date(now.getTime() + 60_000),
      subagent: {
        id: child.subagentId!,
        name: 'Retained reviewer',
        userId: parent.userId,
        parentRunId: 'origin-parent',
        rootRunId: 'origin-parent',
        parentConversationId: parent.conversationId,
        conversationId: child.conversationId,
        configuration: { model: model.id, tools: [], instructions: 'Review the assignment' },
        lifecycle: 'open',
        revision: 1,
        createdAt: now,
        updatedAt: now
      },
      admission: {
        runId: child.id,
        subagentId: child.subagentId!,
        userId: parent.userId,
        parentRunId: parent.id,
        rootRunId: parent.id,
        sequence: 2,
        content: [{ type: 'text', text: 'A new assignment for the retained worker' }],
        idempotencyKey: 'new-assignment',
        requestHash: 'accepted-assignment',
        state: 'dispatching',
        createdAt: now,
        updatedAt: now
      },
    };
    const parentSnapshot: RunExecutionSnapshot = {
      runId: parent.id,
      createdAt: now,
      updatedAt: now,
      input: {
        runId: parent.id,
        userId: parent.userId,
        conversationId: parent.conversationId,
        triggerMessageId: parent.triggerMessageId,
        model: 'fixture/parent',
        instructions: 'Coordinate reviewers',
        trimmedMessageHistory: [],
        subagentCoordination: true,
        ...(execution ? { execution } : {})
      }
    };
    const trigger: Message = {
      id: child.triggerMessageId,
      conversationId: child.conversationId,
      role: 'user',
      content: lease.admission.content,
      timestamp: now
    };

    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({
      enabled: true,
      maxToolCallRounds: 17, maxDurationMs: 60_000, context: { mode: 'auto' }
    });
    executionProviders.getLlmProviderForModel.resolves(provider);
    modelService.getModels.resolves([model]);
    runRepository.getById.withArgs(child.id).resolves(child);
    runRepository.getById.withArgs(parent.id).resolves(parent);
    runExecutionSnapshotRepository.getByRunId.resolves(null);
    runExecutionSnapshotRepository.getByRunId.withArgs(parent.id).resolves(parentSnapshot);
    conversationRepository.getConversationById.withArgs(child.conversationId).resolves({
      id: child.conversationId,
      title: 'Retained child',
      userId: child.userId,
      model: model.id,
    });
    messageRepository.getMessage.withArgs(child.triggerMessageId).resolves(trigger);
    messageRepository.getMessages.withArgs(child.conversationId).resolves([]);

    return { lease, child, parent, parentSnapshot, trigger, provider };
  }

  const unlimitedChildExecution: ResolvedRunExecutionSettings = {
    durable: true,
    maxToolCallRounds: null,
    maxDurationMs: null,
    context: { mode: 'auto', triggerRatio: 0.75, targetRatio: 0.5 },
    budget: {
      maxRequests: 170,
      maxAdmissions: null,
      maxReservedInputTokens: null,
      maxReservedOutputTokens: 900_000,
      maxReservedCostMicroUnits: null,
      deadlineAt: null
    }
  };

  it('retains the operator window when a child inherits disabled compaction', async () => {
    const f = childAdmissionFixture({ ...unlimitedChildExecution, context: { mode: 'disabled' } });
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({
      context: { mode: 'auto', contextWindowTokens: 16_384 },
    });

    const input = await service.prepareSubagentRun(f.lease);

    expect(input.execution?.defaultContextBudget).to.be.undefined;
    expect(messageContextService.trimToContextLimit.firstCall.args[4]?.contextWindowTokens).to.equal(16_384);
  });

  it('inherits durable child execution from the current requesting parent of a retained worker', async () => {
    const f = childAdmissionFixture(unlimitedChildExecution);
    const originSnapshot: RunExecutionSnapshot = {
      ...f.parentSnapshot,
      runId: 'origin-parent',
      input: {
        ...f.parentSnapshot.input,
        runId: 'origin-parent',
        execution: {
          durable: true,
          maxToolCallRounds: 1,
          maxDurationMs: 1000,
          context: { mode: 'disabled' },
        }
      }
    };

    runExecutionSnapshotRepository.getByRunId.withArgs('origin-parent').resolves(originSnapshot);

    const input = await service.prepareSubagentRun(f.lease);

    expect(input.execution).to.deep.equal({ ...unlimitedChildExecution, version: 1, defaultContextBudget: true });
    expect(input.execution?.deadlineAt).to.be.undefined;
    expect(input.subagentBudget).to.equal(true);
    expect(input.tools).to.deep.equal([{ name: 'subagent_progress' }]);
    sinon.assert.calledOnceWithExactly(modelService.validateSettings!, 'fixture/child', undefined);
    sinon.assert.calledOnceWithExactly(runExecutionSnapshotRepository.save, f.child.id, input);
  });

  it('preserves the parent absolute deadline when admitting a child later', async () => {
    const now = Date.parse('2026-10-23T20:00:00.000Z');

    sandbox.useFakeTimers({ now, toFake: ['Date'] });
    const deadlineAt = new Date(now + 12_000).toISOString();
    const f = childAdmissionFixture({ ...unlimitedChildExecution, maxDurationMs: 60_000, deadlineAt });

    const input = await service.prepareSubagentRun(f.lease);

    expect(input.execution?.deadlineAt).to.equal(deadlineAt);
    expect(input.execution?.maxDurationMs).to.equal(12_000);
    expect(input.execution?.maxToolCallRounds).to.be.null;
  });

  it('projects authorized retained child history before estimating the automatic budget', async () => {
    const f = childAdmissionFixture(unlimitedChildExecution);
    const history: Message[] = [{
      id: 'old-user',
      conversationId: f.child.conversationId,
      role: 'user',
      content: [{ type: 'text', text: 'Retain this earlier assignment' }]
    }, {
      id: 'old-result',
      conversationId: f.child.conversationId,
      role: 'assistant',
      content: [
        { type: 'reasoning_text', text: 'Private old reasoning' },
        {
          type: 'tool_invocation',
          toolInvocationId: 'old-invocation',
          toolId: 'workspace',
          functionName: 'workspace_exec',
          status: 'executing',
          displayArguments: { value: { command: 'original-action' } }
        },
      ],
    }, f.trigger];
    const original = JSON.stringify(history);

    messageRepository.getMessages.withArgs(f.child.conversationId).resolves(history);
    chatSessionService.getRecentMessages.resolves([f.trigger]);

    const input = await service.prepareSubagentRun(f.lease);

    expect(input.trimmedMessageHistory.map(message => message.id)).to.deep.equal(['old-user', 'old-result', f.trigger.id]);
    const projected = JSON.stringify(input.trimmedMessageHistory);

    expect(projected).to.include('original-action');
    expect(projected).to.include('unknown; do not infer that the action did not run');
    expect(projected).not.to.include('Private old reasoning');
    expect(JSON.stringify(history)).to.equal(original);
    expect(messageContextService.trimToContextLimit.firstCall.args[4]?.preserveProjection).to.equal(true);
    sinon.assert.notCalled(chatSessionService.getRecentMessages);
    sinon.assert.calledOnceWithExactly(messageRepository.getMessages, f.child.conversationId);
  });

  it('checkpoints a new child of a legacy parent without modifying the parent snapshot', async () => {
    const f = childAdmissionFixture();

    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: false, durableByDefault: false });
    const parentSnapshot = JSON.stringify(f.parentSnapshot);

    chatSessionService.getRecentMessages.resolves([f.trigger]);

    const input = await service.prepareSubagentRun(f.lease);

    expect(input.execution).to.include({ version: 1, durable: true, maxToolCallRounds: null, maxDurationMs: null });
    expect(f.parentSnapshot.input.execution).to.be.undefined;
    expect(JSON.stringify(f.parentSnapshot)).to.equal(parentSnapshot);
    sinon.assert.calledOnceWithExactly(runExecutionSnapshotRepository.save, f.child.id, input);
  });

  it('returns an existing child snapshot unchanged after execution policy or parent lineage changes', async () => {
    const f = childAdmissionFixture(unlimitedChildExecution);
    const saved: RunExecutionSnapshot = {
      ...f.parentSnapshot,
      runId: f.child.id,
      input: {
        ...f.parentSnapshot.input,
        runId: f.child.id,
        conversationId: f.child.conversationId,
        triggerMessageId: f.child.triggerMessageId,
        subagentCoordination: undefined,
        subagentBudget: true
      }
    };

    runExecutionSnapshotRepository.getByRunId.withArgs(f.child.id).resolves(saved);
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: false });
    executionConfig.getOptionalString.withArgs('toolApprovals.providerContinuationEncryptionKey').returns(undefined);
    runRepository.getById.withArgs(f.parent.id).resolves(null);

    expect(await service.prepareSubagentRun(f.lease)).to.equal(saved.input);

    sinon.assert.notCalled(executionProviders.getLlmProviderForModel);
    sinon.assert.notCalled(modelService.getModels);
    sinon.assert.notCalled(messageRepository.getMessages);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
  });

  for (const rejection of ['missing-encryption', 'unsupported-provider', 'lowered-round-ceiling'] as const) {
    it(`revalidates durable child admission against current ${rejection}`, async () => {
      const f = childAdmissionFixture(unlimitedChildExecution);

      if (rejection === 'missing-encryption')
        executionConfig.getOptionalString.withArgs('toolApprovals.providerContinuationEncryptionKey').returns(undefined);

      if (rejection === 'unsupported-provider')
        executionProviders.getLlmProviderForModel.rejects(new AppError(422, 'Model unavailable', { code: 'run_model_unavailable' }));

      if (rejection === 'lowered-round-ceiling')
        executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true, maximumToolCallRounds: 5 });

      const code = rejection === 'missing-encryption' ? 'run_continuation_encryption_unavailable'
        : rejection === 'unsupported-provider' ? 'run_model_unavailable' : 'run_execution_policy_rejected';

      await expect(service.prepareSubagentRun(f.lease)).to.be.rejectedWith(AppError).and.eventually.have.property('code', code);

      sinon.assert.notCalled(runExecutionSnapshotRepository.save);
      sinon.assert.notCalled(messageRepository.save);
    });
  }

  for (const mismatch of ['missing-parent', 'foreign-parent', 'missing-parent-snapshot', 'wrong-snapshot-owner',
    'wrong-snapshot-run', 'wrong-snapshot-conversation', 'wrong-child-parent'] as const) {
    it(`fails child admission closed for ${mismatch}`, async () => {
      const f = childAdmissionFixture(unlimitedChildExecution);

      if (mismatch === 'missing-parent') runRepository.getById.withArgs(f.parent.id).resolves(null);

      if (mismatch === 'foreign-parent') runRepository.getById.withArgs(f.parent.id).resolves({ ...f.parent, userId: 'foreign-owner' });

      if (mismatch === 'missing-parent-snapshot') runExecutionSnapshotRepository.getByRunId.withArgs(f.parent.id).resolves(null);

      if (mismatch === 'wrong-snapshot-owner') f.parentSnapshot.input.userId = 'foreign-owner';

      if (mismatch === 'wrong-snapshot-run') f.parentSnapshot.input.runId = 'other-parent';

      if (mismatch === 'wrong-snapshot-conversation') f.parentSnapshot.input.conversationId = 'other-conversation';

      if (mismatch === 'wrong-child-parent') f.child.parentRunId = 'other-parent';

      await expect(service.prepareSubagentRun(f.lease)).to.be.rejectedWith(AppError).and.eventually.have.property('code', 'run_not_found');

      sinon.assert.notCalled(runExecutionSnapshotRepository.save);
      sinon.assert.notCalled(messageRepository.save);
    });
  }

  for (const deadlineAt of ['2020-01-01T00:00:00.000Z', 'invalid-deadline']) {
    it(`rejects child admission with an expired or invalid parent deadline (${deadlineAt})`, async () => {
      const f = childAdmissionFixture({ ...unlimitedChildExecution, maxDurationMs: 60_000, deadlineAt });

      await expect(service.prepareSubagentRun(f.lease)).to.be.rejectedWith(AppError)
        .and.eventually.have.property('code', 'run_execution_deadline_exceeded');

      sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    });
  }

  it('reuses a linked watcher Run after admission, with only the persisted tool selection', async () => {
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({ executionId: 'execution' });
    const request = {
      userId: 'user-1', conversationId: 'conversation-1', content: [{ type: 'text' as const, text: 'Investigate this match' }],
      tools: [{ name: 'lookup_sku' }],
    };
    chatSessionService.getRecentMessages.resolves([{ id: 'other', conversationId: 'conversation-1', role: 'user', content: [{ type: 'text', text: 'Unrelated request' }] }]);
    const identity = { watcherId: 'watcher', checkId: 'check', phase: 'evaluate' as const };
    const first = await service.createWatcherRun(request, identity);
    const persisted = runRepository.saveWithTrigger.firstCall.args[0];
    expect(persisted).to.include({ origin: 'watcher', watcherId: 'watcher', watcherCheckId: 'check' });
    expect(runExecutionSnapshotRepository.save.firstCall.args[1].tools).to.deep.equal(request.tools);
    expect(runExecutionSnapshotRepository.save.firstCall.args[1].watcherEvaluation).to.equal(true);
    expect(runExecutionSnapshotRepository.save.firstCall.args[1].trimmedMessageHistory).to.have.length(1);
    sinon.assert.notCalled(chatSessionService.getRecentMessages);
    sinon.assert.notCalled(messageRepository.getMessages);

    runRepository.getById.resolves({ ...persisted, engineExecutionId: 'execution' });
    expect((await service.createWatcherRun(request, identity)).runId).to.equal(first.runId);
    sinon.assert.calledOnce(runRepository.saveWithTrigger);
    sinon.assert.calledOnce(runOrchestrator.dispatchRun);
  });

  it('recovers a workflow child by its owner, step and operation identity', async () => {
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({ executionId: 'execution' });
    const request = { userId: 'user-1', conversationId: 'conversation-1', content: [{ type: 'text' as const, text: 'Summarize' }], tools: [] };
    const identity = { workflowRunId: 'workflow-run', stepId: 'summarize', operationId: 'op-1',
      contextScope: { version: 1 as const, projectId: null, mode: 'default' as const } };
    const child = await service.createWorkflowRun(request, identity);
    const persisted = runRepository.saveWithTrigger.firstCall.args[0];
    expect(persisted).to.include({ origin: 'workflow', workflowRunId: 'workflow-run', workflowStepId: 'summarize', workflowOperationId: 'op-1' });
    runRepository.getById.resolves({ ...persisted, engineExecutionId: 'execution' });
    expect((await service.createWorkflowRun(request, identity)).runId).to.equal(child.runId);
    sinon.assert.calledOnce(runOrchestrator.dispatchRun);
  });

  it('keeps the full reader available when budgeted history is switched off', async () => {
    executionConfig.getOptionalBoolean.withArgs('conversationNavigation.budgetedHistory').returns(false);
    messageRepository.getPlainTextHistory = sandbox.stub<Parameters<NonNullable<MessageRepository['getPlainTextHistory']>>, ReturnType<NonNullable<MessageRepository['getPlainTextHistory']>>>();
    messageContextService.trimPlainTextHistory = sandbox.stub<Parameters<NonNullable<MessageContextService['trimPlainTextHistory']>>, ReturnType<NonNullable<MessageContextService['trimPlainTextHistory']>>>();
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});
    await service.createRun({
      userId: 'user-1', conversationId: 'conversation-1', content: [{ type: 'text', text: 'Continue' }],
    });
    sinon.assert.notCalled(messageContextService.trimPlainTextHistory);
    sinon.assert.calledOnceWithExactly(messageRepository.getMessages, 'conversation-1');
    sinon.assert.calledOnce(messageContextService.trimToContextLimit);
  });

  for (const plain of [true, false]) {
    it(plain ? 'snapshots only the exact affordable text suffix' : 'retains an earlier recording policy on text reader fallback', async () => {
      modelService.getMaxTokensForModel = sandbox.stub<Parameters<NonNullable<ModelService['getMaxTokensForModel']>>, ReturnType<NonNullable<ModelService['getMaxTokensForModel']>>>().resolves(375);
      modelService.getModelInfo = sandbox.stub<[string], Promise<LLMInfo | undefined>>().resolves({
        id: 'gpt-5.4', provider: 'test', providerModel: 'model', displayName: 'Model', type: 'llm',
        inputModalities: ['text', 'video'], inputLimits: { audioSegmentSeconds: 30 },
        videoUnderstanding: { allowedExecutionModes: ['client'], defaultExecutionMode: 'client', reviewModes: ['auto'] },
      });
      const context = new MessageContextService(loggerService, modelService, { countInputTokens: () => 19 });
      messageContextService.trimPlainTextHistory = sandbox.stub<Parameters<NonNullable<MessageContextService['trimPlainTextHistory']>>, ReturnType<NonNullable<MessageContextService['trimPlainTextHistory']>>>().callsFake(context.trimPlainTextHistory.bind(context));
      messageContextService.trimToContextLimit.callsFake(context.trimToContextLimit.bind(context));
      const history: Message[] = Array.from({ length: 200 }, (_, index) => ({
        id: 'm-' + index, sequence: index + 1, role: index % 2 ? 'assistant' : 'user',
        content: [{ type: 'text', text: 'User or assistant turn ' + index }],
      }));
      if (!plain) history[0].content = [{ type: 'video', mediaId: 'old-video' }];
      const read = sandbox.stub<Parameters<NonNullable<MessageRepository['getPlainTextHistory']>>, ReturnType<NonNullable<MessageRepository['getPlainTextHistory']>>>().callsFake(async (_id: string, accept: (message: Message) => boolean) => {
        if (!plain) return undefined;
        const selected: Message[] = [];
        for (const message of [...history].reverse()) {
          if (!accept(message)) break;
          selected.push(message);
        }
        return selected.reverse();
      });
      messageRepository.getPlainTextHistory = read;
      messageRepository.getMessages.resolves(history);
      runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
      runOrchestrator.dispatchRun.resolves({});
      await service.createRun({
        userId: 'user-1', conversationId: 'conversation-1', tools: [],
        content: [{ type: 'text', text: 'Latest question' }],
      });
      const snapshot = runExecutionSnapshotRepository.save.firstCall.args[1];
      const args = messageContextService.trimPlainTextHistory.firstCall.args;
      const expected = await context.trimToContextLimit(args[0], [...history, args[1]], args[2], args[3], args[4]);
      expect(snapshot.trimmedMessageHistory).to.deep.equal(expected);
      expect(snapshot.trimmedMessageHistory.length).to.be.lessThan(history.length);
      expect(snapshot.trimmedMessageHistory.at(-1)?.id).to.equal(snapshot.triggerMessageId);
      expect(snapshot.videoUnderstanding).to.deep.equal(plain ? undefined : { execution: 'client', review: 'auto' });
      expect(snapshot.deferAudio).to.equal(plain ? undefined : true);
      sinon.assert.calledOnce(read);
      sinon.assert.callCount(messageRepository.getMessages, plain ? 0 : 1);
      sinon.assert.calledOnce(runOrchestrator.dispatchRun);
    });
  }

  for (const mode of ['default', 'auto', 'disabled'] as const) {
    it(`loads every authorized message before applying the ${mode} context budget`, async () => {
      executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({
        context: { mode: 'auto', contextWindowTokens: 16_384 },
      });
      const history = Array.from({ length: 140 }, (_, index) => ({
        id: 'message-' + index, role: index % 2 ? 'assistant' as const : 'user' as const,
        content: [{ type: 'text' as const, text: 'History ' + index }],
      }));
      messageRepository.getMessages.resolves(history);
      chatSessionService.getRecentMessages.resolves(history.slice(-5));
      runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
      runOrchestrator.dispatchRun.resolves({});

      await service.createRun({
        userId: 'user-1', conversationId: 'conversation-1',
        content: [{ type: 'text', text: 'What did I ask first?' }],
        ...(mode !== 'default' && { execution: { context: { mode } } }),
      });

      const snapshot = runExecutionSnapshotRepository.save.firstCall.args[1];
      expect(snapshot.execution?.context?.mode).to.equal(mode === 'default' ? 'auto' : mode);
      expect(snapshot.trimmedMessageHistory).to.have.length(history.length + 1);
      expect(snapshot.trimmedMessageHistory[0].id).to.equal('message-0');
      sinon.assert.notCalled(chatSessionService.getRecentMessages);
      sinon.assert.calledOnce(messageContextService.trimToContextLimit);
      expect(snapshot.execution?.defaultContextBudget).to.equal(mode === 'disabled' ? undefined : true);
      expect(messageContextService.trimToContextLimit.firstCall.args[4]?.contextWindowTokens).to.equal(16_384);
      expect(messageContextService.trimToContextLimit.firstCall.args[4]?.preserveProjection)
        .to.equal(snapshot.execution?.defaultContextBudget);
    });
  }

  it('preserves authorized full history for durable compaction and freezes execution policy', async () => {
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true, maximumDurationMs: 60_000 });
    executionConfig.getOptionalNumber.withArgs('ai.llm.options.maxToolCallIterations').returns(100);
    messageRepository.getMessages.resolves(Array.from({ length: 12 }, (_, index) => ({
      id: `history-${index}`,
      conversationId: 'conversation-1',
      role: 'user' as const,
      content: [{ type: 'text' as const, text: `History ${index}` }],
    })));
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});

    await service.createRun({
      userId: 'user-1',
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Continue' }],
      execution: { durable: true, context: { mode: 'auto' } },
      computerId: 'd539ad18-1d13-4efe-b480-abd0a7cd217e',
    });

    const snapshot = runExecutionSnapshotRepository.save.firstCall.args[1];
    expect(snapshot.computerId).to.equal('d539ad18-1d13-4efe-b480-abd0a7cd217e');
    sinon.assert.calledOnceWithExactly(computers.resolveForAdmission, 'user-1', snapshot.computerId);
    expect(snapshot.trimmedMessageHistory).to.have.length(13);
    expect(snapshot.execution).to.include({ durable: true, maxToolCallRounds: null, maxDurationMs: 60_000 });
    expect(snapshot.execution?.deadlineAt).to.be.a('string');
    expect(messageContextService.trimToContextLimit.firstCall.args[4]?.preserveProjection).to.equal(true);
    sinon.assert.notCalled(chatSessionService.getRecentMessages);
    sinon.assert.calledOnceWithExactly(messageRepository.getMessages, 'conversation-1');
  });

  it('authorizes the saved Computer before dispatch and preserves an explicit Run destination', async () => {
    const preferred = sandbox.stub<[string, string], Promise<string | undefined>>().resolves('c7061db1-2b45-40c2-a2ed-f22fd4b1a690');
    computers.preferredComputerId = preferred;
    computers.resolveForAdmission.rejects(new Error('Placement unavailable'));
    const input = { userId: 'user-1', conversationId: 'conversation-1', content: [{ type: 'text' as const, text: 'Open my workspace' }] };
    await expect(service.createRun(input)).to.be.rejectedWith('Computer is unavailable');
    sinon.assert.calledOnceWithExactly(preferred, input.userId, input.conversationId);
    sinon.assert.calledOnceWithExactly(computers.resolveForAdmission, input.userId, 'c7061db1-2b45-40c2-a2ed-f22fd4b1a690');
    const computerId = 'd539ad18-1d13-4efe-b480-abd0a7cd217e';
    await expect(service.createRun({ ...input, computerId })).to.be.rejectedWith('Computer is unavailable');
    sinon.assert.calledOnce(preferred);
    sinon.assert.calledWithExactly(computers.resolveForAdmission, input.userId, computerId);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
  });

  for (const kind of ['hosted', 'enrolled', 'host-container'] as const) {
    it(`resolves execution policy for the saved ${kind} Computer before Run dispatch`, async () => {
      executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true, durableByDefault: false });
      computers.preferredComputerId = sandbox.stub<[string, string], Promise<string | undefined>>().resolves(selectedComputer.id);
      computers.resolveForSelection = sandbox.stub<[string, string], Promise<Computer>>().resolves(kind === 'hosted'
        ? { ...selectedComputer, hosted: { provider: 'azure-vm', location: 'eastus2' } } : selectedComputer);
      computers.requiresDurableExecution = sandbox.stub<[Computer], boolean>().returns(kind === 'enrolled');
      computers.prepareWorkspace = sandbox.stub();
      messageRepository.getMessages.resolves([]);
      runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
      runOrchestrator.dispatchRun.resolves({});
      await service.createRun({ userId: 'user-1', conversationId: 'conversation-1', content: [{ type: 'text', text: 'Use my Computer' }] });
      const input = runOrchestrator.dispatchRun.firstCall.args[0];
      expect(input.computerId).to.equal(selectedComputer.id);
      expect(input.execution?.durable).to.equal(true);
      sinon.assert.notCalled(computers.prepareWorkspace!);
    });
  }

  it('rejects incompatible Computer execution before saving the message or provisioning', async () => {
    const input = { userId: 'user-1', conversationId: 'conversation-1', computerId: selectedComputer.id,
      content: [{ type: 'text' as const, text: 'Use my Computer' }] };
    computers.resolveForSelection = sandbox.stub<[string, string], Promise<Computer>>().resolves({ ...selectedComputer, hosted: { provider: 'azure-vm', location: 'eastus2' } });
    computers.prepareWorkspace = sandbox.stub();
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true });
    await expect(service.createRun({ ...input, execution: { durable: false } })).to.be.rejectedWith('requires durable execution');
    executionConfig.getOptionalString.withArgs('toolApprovals.providerContinuationEncryptionKey').returns(undefined);
    await expect(service.createRun(input)).to.be.rejectedWith('encryption is not configured');
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runRepository.save);
    sinon.assert.notCalled(computers.prepareWorkspace!);
  });

  it('rejects an unauthorized Computer before saving messages, Runs or snapshots', async () => {
    computers.resolveForAdmission.rejects(new Error('Not owned'));
    await expect(service.createRun({ userId: 'user-1', conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Run elsewhere' }], computerId: 'd539ad18-1d13-4efe-b480-abd0a7cd217e',
    })).to.be.rejectedWith('Computer is unavailable');
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runRepository.save);
    sinon.assert.notCalled(messageRepository.save);
  });

  for (const contextMode of ['auto', 'disabled'] as const) {
    it(`projects historical tool activity before ${contextMode} context handling and keeps the current trigger last`, async () => {
      executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true });
      const history: Message[] = [
        { id: 'old-request', role: 'user', content: [{ type: 'text', text: 'Run uncertain.ts once' }] },
        {
          id: 'old-result',
          role: 'assistant',
          content: [
            { type: 'reasoning_text', text: 'Private old reasoning' },
            {
              type: 'tool_invocation',
              toolInvocationId: 'invocation-old',
              toolId: 'workspace',
              functionName: 'workspace_exec',
              status: 'executing',
              displayArguments: { value: { command: 'node uncertain.ts' } }
            },
          ],
        }
      ];
      const original = JSON.stringify(history);

      messageRepository.getMessages.resolves(history);
      chatSessionService.getRecentMessages.resolves(history);
      runRepository.listByConversation.resolves([{
        id: 'old-run', resultMessageId: 'old-result', status: 'cancelled',
      } as Run]);
      runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
      runOrchestrator.dispatchRun.resolves({});

      await service.createRun({
        userId: 'user-1', conversationId: 'conversation-1',
        instructions: 'Original permissions remain in force', content: [{ type: 'text', text: 'Run cancellation.ts' }],
        execution: { durable: true, context: { mode: contextMode } },
      });

      const snapshot = runExecutionSnapshotRepository.save.firstCall.args[1];

      expect(snapshot.instructions).to.equal('Original permissions remain in force');
      expect(snapshot.trimmedMessageHistory.at(-1)?.content).to.deep.equal([{ type: 'text', text: 'Run cancellation.ts' }]);
      const serialized = JSON.stringify(snapshot.trimmedMessageHistory);

      expect(serialized).to.include('recordedStatus\\":\\"executing');
      expect(serialized).to.include('runStatus\\":\\"cancelled');
      expect(serialized).not.to.include('Private old reasoning');
      expect(JSON.stringify(history)).to.equal(original);
      sinon.assert.calledOnceWithExactly(runRepository.listByConversation, 'conversation-1', 50);

      expect(messageContextService.trimToContextLimit.firstCall.args[1]).to.deep.equal(snapshot.trimmedMessageHistory);
    });
  }

  it('uses checkpointed task admission and projects prior tool outcomes without an execution flag', async () => {
    const history: Message[] = [{
      id: 'old-result',
      role: 'assistant',
      content: [
        {
          type: 'tool_invocation',
          toolInvocationId: 'old-tool',
          toolId: 'workspace',
          functionName: 'workspace_exec',
          status: 'executing'
        },
      ]
    }];
    const original = JSON.stringify(history);

    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: false, durableByDefault: false });
    messageRepository.getMessages.resolves(history);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});
    await service.createRun({
      userId: 'user-1',
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Continue' }]
    });
    const input = runExecutionSnapshotRepository.save.firstCall.args[1];

    expect(input.execution).to.include({ version: 1, durable: true, maxToolCallRounds: null, maxDurationMs: null });
    expect(JSON.stringify(input.trimmedMessageHistory)).to.include('unknown; do not infer that the action did not run');
    expect(JSON.stringify(history)).to.equal(original);
    sinon.assert.calledOnceWithExactly(runRepository.listByConversation, 'conversation-1', 50);
  });

  it('preserves an explicit unlimited request over legacy shared duration defaults', async () => {
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ maxDurationMs: null });
    executionConfig.getOptional.withArgs('runs.subagents.maxTaskDurationMs').returns(60_000);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});
    await service.createRun({
      userId: 'user-1',
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Continue' }],
      execution: { maxDurationMs: null }
    });
    const input = runExecutionSnapshotRepository.save.firstCall.args[1];

    expect(input.execution?.maxDurationMs).to.be.null;
    expect(input.execution?.deadlineAt).to.be.undefined;
    expect(input.execution?.budget?.deadlineAt).to.be.null;
  });

  describe('painted edit admission', () => {
    const source = '11111111-1111-4111-8111-111111111111';
    const mask = '22222222-2222-4222-8222-222222222222';
    const selection = { maskSourceMediaId: source, maskMediaId: mask, model: 'bfl/flux-3.1-image' };
    const input = { userId: 'user-1', conversationId: 'conversation-1', content: [{ type: 'image' as const, mediaId: source }],
      imageEditSelection: selection, tools: [{ name: 'generate_image' }, { name: 'imageEditing' }] };
    const info: LLMInfo = { id: 'openai/chat', provider: 'openai', displayName: 'Chat', providerModel: 'chat', type: 'llm', supportsTools: true };
    const provider: LLMProvider = { id: 'openai', isValidModel: async () => true, getModels: async () => [info],
      getResponse: async () => ({ role: 'assistant', content: [] }) };
    beforeEach(() => {
      executionProviders.getLlmProviderForModel.resolves(provider);
      modelService.getModelInfo = sandbox.stub<[string], Promise<LLMInfo | undefined>>().resolves(info);
      runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
      runOrchestrator.dispatchRun.resolves({});
    });

    it('snapshots the selected editor and mask, and limits the Run to the authorized edit tool', async () => {
      const mutable = { ...selection };
      const result = service.createRun({ ...input, imageEditSelection: mutable });
      mutable.model = 'another/editor';
      await result;
      const snapshot = runExecutionSnapshotRepository.save.firstCall.args[1];
      expect(snapshot.imageEditSelection).to.deep.equal(selection);
      expect(runRepository.saveWithTrigger.firstCall.args[1].content).to.deep.equal([
        { type: 'image', mediaId: source, editMaskMediaId: mask },
      ]);
      expect(snapshot.trimmedMessageHistory.at(-1)?.content).to.deep.equal([{ type: 'image', mediaId: source }]);
      expect(Object.isFrozen(snapshot.imageEditSelection)).to.equal(true);
      expect(snapshot.tools).to.deep.equal([{ name: 'edit_image' }]);
      expect(snapshot.subagentCoordination).to.be.undefined;
      sinon.assert.calledOnceWithExactly(validateMaskSelection, 'user-1', selection);
      sinon.assert.calledOnceWithExactly(resolveEditTools, 'user-1', [{ name: 'imageEditing' }], undefined, PERSONAL_CONTEXT_SCOPE);
    });

    it('rejects a mismatched first source, a mask attachment, a native route, and an unavailable tool before persisting anything', async () => {
      const differentImage = { type: 'image' as const, mediaId: '33333333-3333-4333-8333-333333333333' };
      await expect(service.createRun({ ...input, content: [differentImage, ...input.content] })).to.be.rejectedWith('first attached image');
      await expect(service.createRun({ ...input, content: [...input.content, { type: 'image', mediaId: mask }] })).to.be.rejectedWith('first attached image');
      executionProviders.getLlmProviderForModel.resolves({ ...provider, id: 'google', supportsConversationalImageEditing: () => true });
      await expect(service.createRun(input)).to.be.rejectedWith('approved image editing tools');
      executionProviders.getLlmProviderForModel.resolves(provider);
      resolveEditTools.resolves([]);
      await expect(service.createRun({ ...input, tools: [] })).to.be.rejectedWith('Enable the image editing tool');
      sinon.assert.notCalled(validateMaskSelection);
      sinon.assert.notCalled(contentMediaService.storeContentMedia);
      sinon.assert.notCalled(runRepository.saveWithTrigger);
    });

    it('rejects stale or unowned mask bindings before storing the trigger or dispatching', async () => {
      validateMaskSelection.rejects(new ImageEditingError('image_edit_invalid_mask', 'Invalid selection', 404));
      await expect(service.createRun(input)).to.be.rejectedWith(AppError).and.eventually.have.property('code', 'image_edit_invalid_mask');
      sinon.assert.notCalled(contentMediaService.storeContentMedia);
      sinon.assert.notCalled(runRepository.saveWithTrigger);
      sinon.assert.notCalled(runOrchestrator.dispatchRun);
    });
  });

  it('rejects explicit legacy execution before storing request media or a Run', async () => {
    await expect(service.createRun({
      userId: 'user-1',
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Continue' }],
      execution: { durable: false },
    })).to.be.rejectedWith('no longer supported');
    sinon.assert.notCalled(contentMediaService.storeContentMedia);
    sinon.assert.notCalled(runRepository.saveWithTrigger);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it('rejects default task admission without a configured continuation encryption key', async () => {
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true });
    executionConfig.getOptionalString.withArgs('toolApprovals.providerContinuationEncryptionKey').returns(undefined);

    await expect(service.createRun({
      userId: 'user-1',
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Continue' }],
    })).to.be.rejectedWith('encryption is not configured');

    sinon.assert.notCalled(messageRepository.save);
  });

  it('persists explicit workspace attachment intent before dispatch without launching compute during admission', async () => {
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true });
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});

    const result = await service.createRun({
      userId: 'user-1',
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Continue' }],
      execution: { durable: true },
      workspaceIds: ['retained-workspace'],
    });

    sinon.assert.calledOnce(runRepository.saveWithTrigger);
    sinon.assert.notCalled(workspaceRuns.attachRunWorkspaces!);
    sinon.assert.callOrder(runExecutionSnapshotRepository.save, runOrchestrator.dispatchRun);
    expect(runExecutionSnapshotRepository.save.firstCall.args[0]).to.equal(result.runId);
    expect(runExecutionSnapshotRepository.save.firstCall.args[1].workspaceIds).to.deep.equal(['retained-workspace']);
  });

  it('never launches workspace compute when persisting its attachment intent fails', async () => {
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true });
    runExecutionSnapshotRepository.save.rejects(new Error('Snapshot persistence failed'));
    runRepository.getById.callsFake(async () => runRepository.saveWithTrigger.firstCall.args[0]);
    runRepository.update.callsFake(async value => value);

    await expect(service.createRun({
      userId: 'user-1',
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Continue' }],
      execution: { durable: true },
      workspaceIds: ['retained-workspace'],
    })).to.be.rejectedWith('Snapshot persistence failed');

    sinon.assert.notCalled(workspaceRuns.attachRunWorkspaces!);
    sinon.assert.notCalled(workspaceRuns.onRunTerminal!);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
    expect(runRepository.update.firstCall.args[0].status).to.equal('failed');
    expect(runRepository.update.firstCall.args[1]?.ownerId).to.match(/^api-dispatch-failure:/);
    expect(runEventRepository.append.getCalls().filter(call => call.args[0].type === 'run.failed')).to.have.length(1);
  });

  it('never directly stops workspace compute when queue dispatch fails after recovery has started the Run', async () => {
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true });
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.callsFake(async () => {
      const saved = runRepository.saveWithTrigger.firstCall.args[0];

      runRepository.getById.resolves({ ...saved, status: 'running' });

      throw new Error('Queue dispatch unavailable');
    });

    await expect(service.createRun({
      userId: 'user-1',
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Continue' }],
      execution: { durable: true },
      workspaceIds: ['retained-workspace'],
    })).to.be.rejectedWith('Queue dispatch unavailable');

    sinon.assert.notCalled(workspaceRuns.attachRunWorkspaces!);
    sinon.assert.notCalled(workspaceRuns.onRunTerminal!);
    sinon.assert.notCalled(runExecutionSnapshotRepository.deleteByRunId);
    sinon.assert.notCalled(runRepository.update);
    expect(runEventRepository.append.getCalls().some(call => call.args[0].type === 'run.failed')).to.equal(false);
    expect(runExecutionSnapshotRepository.save.firstCall.args[1].workspaceIds).to.deep.equal(['retained-workspace']);
  });

  for (const boundary of ['missing', 'missing-capability', 'busy', 'acquire-error', 'lease-lost', 'release-error'] as const) {
    it(`preserves the admission exception without a false failure event when dispatch settlement is ${boundary}`, async () => {
      executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true });
      runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
      runOrchestrator.dispatchRun.callsFake(async () => {
        runRepository.getById.resolves({ ...runRepository.saveWithTrigger.firstCall.args[0], status: 'queued' });

        throw new Error('Original queue rejection');
      });

      if (boundary === 'missing') Object.assign(service, { processingLeases: undefined });

      if (boundary === 'missing-capability') processingLeases.getMutationAuthority = undefined;

      if (boundary === 'busy') processingLeases.tryAcquire.resolves(false);

      if (boundary === 'acquire-error') processingLeases.tryAcquire.rejects(new Error('Lease database unavailable'));

      if (boundary === 'lease-lost') runRepository.update.rejects(new RunExecutionLeaseLostError());

      if (boundary === 'release-error') {
        processingLeases.release.rejects(new Error('Release unavailable'));
        // Keep the row queued and return no terminal state from this unavailable adapter.
        runRepository.update.rejects(new RunExecutionLeaseLostError());
      }

      await expect(service.createRun({
        userId: 'user-1',
        conversationId: 'conversation-1',
        content: [{ type: 'text', text: 'Continue' }],
        execution: { durable: true },
        workspaceIds: ['retained-workspace'],
      })).to.be.rejectedWith('Original queue rejection');

      expect(runEventRepository.append.getCalls().some(call => call.args[0].type === 'run.failed')).to.equal(false);
      sinon.assert.notCalled(workspaceRuns.onRunTerminal!);

      if (boundary === 'missing' || boundary === 'missing-capability' || boundary === 'busy' || boundary === 'acquire-error')
        sinon.assert.notCalled(runRepository.update);
      else sinon.assert.calledOnce(processingLeases.release);
    });
  }

  function shadowFixture() {
    const speech = 'Please look up the weather in Detroit.';
    const input = {
      runId: 'sample', userId: 'user-1', conversationId: 'conversation-1', triggerMessageId: 'spoken',
      sessionId: 'call', taskId: 'sample-task', contextRevision: 3, caption: { entryId: 'entry', revision: 3 },
      tools: [{ name: 'lookup' }], model: 'openai/gpt-6-luna'
    };
    const { sessionId, userId, conversationId, contextRevision, tools, model } = input;
    const session = { sessionId, userId, conversationId, contextRevision, tools, status: 'active', epoch: 1,
      backendModels: { run: model, intent: model } };
    const user = { sessionId, epoch: 1, id: 'entry', revision: 3, speaker: 'user' as const, messageId: 'spoken', text: speech };
    const entries = [
      { ...user, id: 'hello', messageId: 'greeting', speaker: 'assistant' as const, text: 'How can I help?' },
      user,
      { ...user, id: 'reply', messageId: 'ack', speaker: 'assistant' as const, text: 'Checking.' }
    ];
    const history: Message[] = entries.map((entry, index) => ({
      id: entry.messageId, role: entry.speaker, sequence: index + 1, conversationId, content: [{ type: 'text', text: entry.text }],
      voice: { sessionId, kind: 'spoken' }, realtime: { source: { sessionId, entryId: entry.id } }
    }));
    messageRepository.getMessages.resolves(history);
    messageRepository.getMessage.resolves(history[1]);
    const getResponse = sandbox.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: JSON.stringify({
      action: 'tool', name: 'lookup', arguments: '{"city":"Detroit"}', resultAnswersRequest: true
    }) }] });
    executionProviders.getLlmProviderForModel.resolves({
      id: 'openai', getModels: async () => [], isValidModel: async () => true, getResponse,
      supportsVoiceFirstTool: () => true, supportsToolFreeCompletion: () => true
    });
    const voiceResources = sandbox.stub().resolves([]);
    const readVoiceAnswer = sandbox.stub();
    Object.assign(service, {
      voiceGuard: { assertProposalCurrent: sandbox.stub() },
      voiceSessions: { find: sandbox.stub().resolves(session), entries: sandbox.stub().resolves(entries) },
      toolCatalog: {
        names: () => new Set(['lookup']),
        voiceResources, readVoiceAnswer, voiceAnswerFunctions: () => ['lookup'],
        schemas: (names: string[]) => names.map(name => ({ name, description: 'Check the weather.',
          parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } }))
      }
    });
    resolveEditTools.resolves(tools);
    executionConfig.get.withArgs('voiceMedia.singleDecisionTools').returns(true);
    executionConfig.get.withArgs('voiceMedia.speculativeToolPlanningShadow').returns(true);
    const select = () => service.decideFirstTool(input, speech, 'sample', new AbortController().signal, 'shadow');
    return { input, session, user, speech, history, getResponse, voiceResources, readVoiceAnswer, select };
  }

  it('samples a saved first turn without tool resource reads, writes or dispatch and decides again at handoff', async () => {
    const { input, speech, getResponse, voiceResources, readVoiceAnswer, select } = shadowFixture();
    const shadow = await select();
    expect(shadow?.firstToolProposal).to.include({ name: 'lookup', receiptAnswersRequest: true, runId: 'sample' });
    sinon.assert.calledOnceWithExactly(resolveEditTools, input.userId, input.tools, input.conversationId, PERSONAL_CONTEXT_SCOPE);
    sinon.assert.notCalled(voiceResources);
    sinon.assert.notCalled(readVoiceAnswer);
    sinon.assert.notCalled(contentMediaService.storeContentMedia);
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runRepository.saveWithVoiceProposal as sinon.SinonStub);
    sinon.assert.notCalled(runRepository.save);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);

    const fresh = await service.decideFirstTool({ ...input, runId: 'real' }, speech, 'real', new AbortController().signal);
    sinon.assert.calledTwice(getResponse);
    sinon.assert.calledOnce(voiceResources);
    expect(fresh?.firstToolProposal?.runId).to.equal('real');
    expect(fresh?.firstToolProposal?.contextHash).to.equal(shadow?.firstToolProposal?.contextHash);
  });

  it('declines shadow planning before provider use when disabled or outside the saved spoken turn', async () => {
    const { input, session, user, history, getResponse, select } = shadowFixture();
    executionConfig.get.withArgs('voiceMedia.speculativeToolPlanningShadow').returns(false);
    expect(await select()).to.equal(undefined);
    sinon.assert.notCalled(messageRepository.getMessages);
    executionConfig.get.withArgs('voiceMedia.speculativeToolPlanningShadow').returns(true);
    session.contextRevision++;
    expect(await select()).to.equal(undefined);
    session.contextRevision--;
    user.revision++;
    expect(await select()).to.equal(undefined);
    user.revision--;
    history[1].realtime!.source!.entryId = 'another';
    expect(await select()).to.equal(undefined);
    history[1].realtime!.source!.entryId = input.caption.entryId;
    history[1].content.push({ type: 'image', mediaId: 'media' });
    expect(await select()).to.equal(undefined);
    history[1].content.pop();
    history.unshift({ id: 'prior', role: 'user', content: [{ type: 'text', text: 'Earlier conversation' }] });
    expect(await select()).to.equal(undefined);
    sinon.assert.notCalled(messageContextService.trimToContextLimit);
    sinon.assert.notCalled(getResponse);
  });

  it('respects tool availability for shadow planning', async () => {
    const { select, getResponse } = shadowFixture();
    resolveEditTools.resolves([]);
    expect(await select()).to.equal(undefined);
    sinon.assert.calledOnce(resolveEditTools);
    sinon.assert.notCalled(getResponse);
  });

  it('admits fresh and repaired accepted voice tasks with checkpoints while retaining voice authority', async () => {
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: false, durableByDefault: false });
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});
    const input = {
      runId: 'voice-run',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'voice-input',
      sessionId: 'voice-session',
      taskId: 'task',
      taskRevision: 3,
      contextRevision: 2
    };

    messageRepository.getMessage.resolves({
      id: input.triggerMessageId,
      conversationId: input.conversationId,
      role: 'user',
      content: [{ type: 'text', text: 'Voice task' }]
    });
    computers.preferredComputerId = sandbox.stub<[string, string], Promise<string | undefined>>().rejects(new Error('Voice must keep its live Computer routing'));

    await service.createVoiceRun(input);
    const admitted = runOrchestrator.dispatchRun.lastCall.args[0];

    expect(admitted.execution).to.include({ version: 1, durable: true, maxToolCallRounds: null, maxDurationMs: null });
    expect(admitted.voice).to.include({
      sessionId: input.sessionId,
      taskId: input.taskId,
      taskRevision: input.taskRevision,
      contextRevision: input.contextRevision
    });

    runRepository.getById.resolves({
      id: input.runId,
      userId: input.userId,
      conversationId: input.conversationId,
      triggerMessageId: input.triggerMessageId,
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    runExecutionSnapshotRepository.getByRunId.resolves(null);

    await service.createVoiceRun(input);

    expect(runOrchestrator.dispatchRun.lastCall.args[0].execution).to.deep.equal(admitted.execution);
    expect(runOrchestrator.dispatchRun.lastCall.args[0].voice).to.deep.equal(admitted.voice);
  });

  it('keeps the reviewed speech in the Run input when intake rewrites an operation', async () => {
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});
    messageRepository.getMessage.resolves({ id: 'voice-input', conversationId: 'conversation-1', role: 'user',
      content: [{ type: 'text', text: 'Two tacos. Also check out.' }] });
    const reviewed = 'Two tacos. One without cheese.';
    const assigned = 'Set the cart to two.';
    await service.createVoiceRun({ runId: 'voice-run', userId: 'user-1', conversationId: 'conversation-1',
      triggerMessageId: 'voice-input', sessionId: 'session', taskId: 'task', contextRevision: 3,
      acceptedInput: assigned, reviewedUtterances: [reviewed] });

    const input = runOrchestrator.dispatchRun.lastCall.args[0];
    expect(input.trimmedMessageHistory.at(-1)?.content).to.deep.equal([
      { type: 'text', text: JSON.stringify({ assignedTask: assigned, userUtterances: [reviewed] }) }
    ]);
    expect(input.instructions).to.include('A paraphrase cannot authorize replacing saved state');
  });

  it('rejects a first-tool proposal after the saved spoken trigger changes', async () => {
    messageRepository.getMessage.resolves({ id: 'voice-input', conversationId: 'conversation-1', role: 'user',
      content: [{ type: 'text', text: 'Actually, cancel that.' }] });
    await expect(service.createVoiceRun({
      runId: 'voice-run', userId: 'user-1', conversationId: 'conversation-1', triggerMessageId: 'voice-input',
      sessionId: 'session', taskId: 'task', contextRevision: 3, acceptedInput: 'Look up Detroit.',
      firstToolProposal: { runId: 'voice-run', messageId: 'voice-input', contextRevision: 3,
        sourceHash: 'obsolete', schemaHash: '', contextHash: '', name: 'lookup', arguments: '{}' }
    })).to.be.rejectedWith('reviewed voice input changed');
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it('uses the conditional Run insert when speech changes during context preparation', async () => {
    const original = 'Look up Detroit.';
    let current = original;
    messageRepository.getMessage.callsFake(async () => ({ id: 'voice-input', conversationId: 'conversation-1',
      role: 'user', content: [{ type: 'text', text: current }] }));
    messageRepository.getMessages.callsFake(async () => {
      current = 'Cancel that.';
      return [];
    });
    runRepository.saveWithVoiceProposal!.callsFake(async (_run, _session, proposal) => {
      if (voiceProposalHash(current) !== proposal.sourceHash)
        throw new AppError(409, 'The reviewed voice input changed.', { code: 'voice_input_changed' });
      throw new Error('Expected source replacement before insert');
    });
    await expect(service.createVoiceRun({ runId: 'voice-run', userId: 'user-1', conversationId: 'conversation-1',
      triggerMessageId: 'voice-input', sessionId: 'session', taskId: 'task', contextRevision: 3, acceptedInput: original,
      firstToolProposal: { runId: 'voice-run', messageId: 'voice-input', contextRevision: 3,
        sourceHash: voiceProposalHash(original), schemaHash: '', contextHash: '', name: 'lookup', arguments: '{}' }
    })).to.be.rejectedWith('reviewed voice input changed');
    sinon.assert.calledOnce(runRepository.saveWithVoiceProposal as sinon.SinonStub);
    sinon.assert.notCalled(runRepository.save);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it('rejects accepted voice tasks without checkpoint encryption before persisting or dispatching work', async () => {
    executionConfig.getOptionalString.withArgs('toolApprovals.providerContinuationEncryptionKey').returns(undefined);
    messageRepository.getMessage.resolves({
      id: 'voice-input',
      conversationId: 'conversation-1',
      role: 'user',
      content: [{ type: 'text', text: 'Voice task' }]
    });

    await expect(service.createVoiceRun({
      runId: 'voice-run',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'voice-input',
      sessionId: 'voice-session',
      taskId: 'task',
      contextRevision: 2,
    })).to.be.rejectedWith('encryption is not configured');
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runRepository.saveWithTrigger);
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it('reconciles a lost steering receipt only for its completed, durable Code run', async () => {
    const run = { id: 'run-1', userId: 'user-1', conversationId: 'conversation-1', status: 'completed' };
    const input = {
      runId: run.id, userId: run.userId, conversationId: run.conversationId,
      tools: [{ name: 'gaiaCodeRepository' }], execution: { durable: true },
    };
    const read = () => service.getRunSteeringSequence(run.id, run.userId, run.conversationId);

    for (const mismatch of [
      { id: 'other' }, { userId: 'other' }, { conversationId: 'other' },
      { status: 'running' }, { status: 'cancelled' }, { status: 'failed' }, { cancelRequestedAt: new Date() },
    ]) {
      runRepository.getById.resolves({ ...run, ...mismatch } as never);
      expect(await read()).to.be.null;
    }
    sinon.assert.notCalled(runExecutionSnapshotRepository.getByRunId);

    runRepository.getById.resolves(run as never);
    for (const mismatch of [
      { runId: 'other' }, { userId: 'other' }, { conversationId: 'other' },
      { tools: [] }, { execution: { durable: false } },
    ]) {
      runExecutionSnapshotRepository.getByRunId.resolves({ runId: run.id, input: { ...input, ...mismatch } } as never);
      expect(await read()).to.be.null;
    }
    sinon.assert.notCalled(continuations.get);

    runExecutionSnapshotRepository.getByRunId.resolves({ runId: run.id, input } as never);
    const state = {
      version: 1 as const, runId: run.id, revision: 1, rounds: 2, compactions: 0, steeringSequence: 2,
    };
    continuations.get.resolves(state);
    expect(await read()).to.be.null;
    continuations.get.resolves({ ...state, workingContext: ['protected'] });
    expect(await read()).to.equal(2);
    expect(await service.getRunExecutionStatus(run.id, run.userId)).to.not.have.property('steeringSequence');
  });

  it('includes the active checkpoint round when a Run is waiting for approval', async () => {
    runRepository.getById.resolves({ userId: 'user-1' } as never);
    continuations.get.resolves({ version: 1, revision: 1, runId: 'run-1', rounds: 2, compactions: 0 });
    executionApprovals.getActiveCheckpointForRun.resolves({ consumedRounds: 3, toolCalls: [] } as never);

    expect((await service.getRunExecutionStatus('run-1', 'user-1'))?.consumedToolRounds).to.equal(3);
  });

  it('authenticates before reading the separate safe tool-result delivery without falling back to originals', async () => {
    runRepository.getById.resolves({ userId: 'other-user' } as never);

    expect(await service.getRunToolResult('run-1', 'user-1', 'checkpoint', 'call')).to.be.null;
    sinon.assert.notCalled(executionApprovals.getOwnedToolResultForDelivery!);
    runRepository.getById.resolves({ userId: 'user-1' } as never);
    const result = { providerCallId: 'call', executionStatus: 'succeeded' as const, output: { text: 'complete output' } };
    executionApprovals.getOwnedToolResultForDelivery!.resolves({ kind: 'original', result });

    expect(await service.getRunToolResult('run-1', 'user-1', 'checkpoint', 'call')).to.equal(result);
    sinon.assert.calledOnceWithExactly(executionApprovals.getOwnedToolResultForDelivery!, 'run-1', 'user-1', 'checkpoint', 'call');
    const withheld = { ...result, output: { kind: 'tool_result_withheld', code: 'sensitive_tool_result_withheld' } };
    executionApprovals.getOwnedToolResultForDelivery!.resolves({ kind: 'withheld', result: withheld });
    expect(await service.getRunToolResult('run-1', 'user-1', 'checkpoint', 'call')).to.equal(withheld);
  });

  it('requires a model registry before admitting a durable Run', async () => {
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true });
    sinon.stub(service as unknown as { executionProviders?: LLMProviderRegistry }, 'executionProviders').value(undefined);

    await expect(service.createRun({
      userId: 'user-1',
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Continue' }],
    })).to.be.rejectedWith(AppError).and.eventually.have.property('code', 'run_model_registry_unavailable');
    sinon.assert.notCalled(messageRepository.save);
  });

  it('rejects unavailable model routes before saving the trigger', async () => {
    executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ enabled: true });
    executionProviders.getLlmProviderForModel.rejects(new AppError(422, 'Model unavailable', { code: 'run_model_unavailable' }));

    await expect(service.createRun({
      userId: 'user-1',
      conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Continue' }],
    })).to.be.rejectedWith('Model unavailable');

    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(contentMediaService.storeContentMedia);
  });

  it('does not expose execution state across owners', async () => {
    runRepository.getById.resolves({ userId: 'other-user' } as never);

    expect(await service.getRunExecutionStatus('run-1', 'user-1')).to.be.null;
    await expect(service.resumeInterruptedRun('run-1', 'user-1')).to.be.rejectedWith('Run not found');

    sinon.assert.notCalled(continuations.get);
  });

  it('leaves legacy snapshots unchanged and refuses recovery without checkpointed execution records', async () => {
    const input = {
      runId: 'legacy-run',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'legacy-trigger',
      model: 'test-model',
      instructions: '',
      trimmedMessageHistory: []
    };

    runRepository.getById.resolves({ userId: 'user-1', status: 'running', statusDetail: 'waiting_for_recovery' } as never);
    runExecutionSnapshotRepository.getByRunId.resolves({ input } as never);
    continuations.get.resolves(null);

    expect((await service.getRunExecutionStatus('legacy-run', 'user-1'))?.settings).to.be.undefined;
    await expect(service.resumeInterruptedRun('legacy-run', 'user-1')).to.be.rejectedWith('continuation is required');

    expect(input).not.to.have.property('execution');
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runRepository.resumeInterruptedRun!);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  for (const execution of [{ durable: true, version: 2 }, { durable: true, version: 1, deadlineAt: 'invalid-deadline' }]) {
    it(`refuses recovery of unsupported or invalid saved execution policy (${JSON.stringify(execution)})`, async () => {
      runRepository.getById.resolves({ userId: 'user-1', status: 'running', statusDetail: 'waiting_for_recovery' } as never);
      runExecutionSnapshotRepository.getByRunId.resolves({ input: { execution } } as never);
      continuations.get.resolves({ version: 1, revision: 1, runId: 'run-1', rounds: 2, compactions: 0 });

      await expect(service.resumeInterruptedRun('run-1', 'user-1')).to.be.rejectedWith(AppError);
      sinon.assert.notCalled(runRepository.resumeInterruptedRun!);
      sinon.assert.notCalled(runOrchestrator.dispatchRun);
    });
  }

  for (const limits of [{ maxToolCallRounds: null }, { maxToolCallRounds: 11 }, { deadlineAt: null },
  { deadlineAt: '2026-10-25T12:01:00.001Z' }]) {
    it(`rejects execution extensions above operator ceilings (${JSON.stringify(limits)})`, async () => {
      const extend = sandbox.stub().resolves();

      Object.assign(service, { executionPolicies: { extend } });
      runRepository.getById.resolves({ userId: 'user-1', createdAt: new Date('2026-10-25T12:00:00Z') } as never);
      executionConfig.getOptional.withArgs('ai.llm.options.execution').returns({ maximumToolCallRounds: 10, maximumDurationMs: 60_000 });

      await expect(service.extendExecutionPolicy('run-1', 'user-1', { idempotencyKey: 'extension', expectedRevision: 0, limits }))
        .to.be.rejectedWith(AppError).and.eventually.have.property('code', 'run_execution_policy_rejected');
      sinon.assert.notCalled(extend);
    });
  }

  function budgetPauseFixture() {
    const updatedAt = new Date();
    const run = {
      id: 'budget-run',
      userId: 'user-1',
      status: 'running' as const,
      statusDetail: 'waiting_for_budget' as const,
      updatedAt
    };
    const input = {
      runId: run.id,
      userId: run.userId,
      conversationId: 'conversation-1',
      triggerMessageId: 'trigger',
      model: 'fixture',
      instructions: '',
      trimmedMessageHistory: [],
      subagentCoordination: true as const,
      execution: { version: 1 as const, durable: true, maxToolCallRounds: 10 as number | null }
    };

    runRepository.getById.resolves(run as never);
    runExecutionSnapshotRepository.getByRunId.resolves({ input } as never);
    continuations.get.resolves({ version: 1, revision: 2, runId: run.id, rounds: 3, compactions: 1 });
    runRepository.resumeInterruptedRun!.resolves({ status: 'queued' } as never);

    return { run, input, updatedAt };
  }

  it('resumes an owned budget pause using captured policy and retained consumed work', async () => {
    const f = budgetPauseFixture();
    const assertExecutionBudgetActive = sandbox.stub().resolves();

    Object.assign(service, {
      sharedBudgets: {
        assertExecutionBudgetActive,
        getExecutionBudget: sandbox.stub().resolves({
          limits: {},
          modelRequestCount: 3,
          reservedInputTokens: 100,
          reservedOutputTokens: 40,
          reservedCostMicroUnits: 0
        }),
      }
    });
    const original = structuredClone(f.input);

    await service.resumeInterruptedRun(f.run.id, f.run.userId);

    expect(f.input).to.deep.equal(original);
    sinon.assert.calledOnceWithExactly(runRepository.resumeInterruptedRun!, f.run.id, f.run.userId, f.updatedAt);
    sinon.assert.calledOnceWithExactly(runOrchestrator.dispatchRun, f.input, { dispatchClass: 'interactive' });
    sinon.assert.calledOnceWithExactly(assertExecutionBudgetActive, f.run.userId, f.run.id, sinon.match.instanceOf(Date));
    sinon.assert.notCalled(continuations.save);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
  });

  it('requires budget headroom for an ordinary checkpointed task before reporting a successful resume', async () => {
    const f = budgetPauseFixture();

    Reflect.deleteProperty(f.input, 'subagentCoordination');
    const getExecutionBudget = sandbox.stub().resolves({
      limits: { maxRequests: 3 },
      modelRequestCount: 3,
      reservedInputTokens: 100,
      reservedOutputTokens: 40,
      reservedCostMicroUnits: 0
    });

    Object.assign(service, { sharedBudgets: { assertExecutionBudgetActive: sandbox.stub().resolves(), getExecutionBudget } });

    await expect(service.resumeInterruptedRun(f.run.id, f.run.userId)).to.be.rejectedWith(AppError);
    sinon.assert.notCalled(runRepository.resumeInterruptedRun!);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
    getExecutionBudget.resolves({
      limits: { maxRequests: 4 },
      modelRequestCount: 3,
      reservedInputTokens: 100,
      reservedOutputTokens: 40,
      reservedCostMicroUnits: 0
    });
    await service.resumeInterruptedRun(f.run.id, f.run.userId);

    sinon.assert.calledOnce(runOrchestrator.dispatchRun);
  });

  it('requires assignment headroom only for pending unadmitted assignment calls', async () => {
    const f = budgetPauseFixture();
    const getExecutionBudget = sandbox.stub().resolves({
      limits: { maxAdmissions: 1 },
      admissionCount: 1,
      modelRequestCount: 3,
      reservedInputTokens: 100,
      reservedOutputTokens: 40,
      reservedCostMicroUnits: 0
    });
    const getAdmissionByParentInvocation = sandbox.stub().resolves(undefined);

    Object.assign(service, {
      sharedBudgets: {
        assertExecutionBudgetActive: sandbox.stub().resolves(),
        getExecutionBudget,
        getAdmissionByParentInvocation
      }
    });
    const call = {
      providerCallId: 'pending-assignment',
      toolName: 'subagent_message',
      toolArguments: { subagentId: 'worker', task: 'continue' },
      executionStatus: 'pending',
      approvalStatus: 'not_required'
    };

    executionApprovals.getActiveCheckpointForRun.resolves({ toolCalls: [call] } as never);

    await expect(service.resumeInterruptedRun(f.run.id, f.run.userId)).to.be.rejectedWith(AppError);
    sinon.assert.notCalled(runRepository.resumeInterruptedRun!);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
    sinon.assert.calledWithExactly(getAdmissionByParentInvocation, f.run.userId, f.run.id, `${f.run.id}:pending-assignment`);
    getExecutionBudget.resolves({
      limits: { maxAdmissions: 2 },
      admissionCount: 1,
      modelRequestCount: 3,
      reservedInputTokens: 100,
      reservedOutputTokens: 40,
      reservedCostMicroUnits: 0
    });
    await service.resumeInterruptedRun(f.run.id, f.run.userId);

    sinon.assert.calledOnce(runOrchestrator.dispatchRun);
  });

  for (const costLimit of [0, 4]) {
    it(`leaves next-call monetary admission to the ledger at exactly consumed cost cap ${costLimit}`, async () => {
      const f = budgetPauseFixture();
      const getExecutionBudget = sandbox.stub().resolves({
        limits: { maxReservedCostMicroUnits: costLimit },
        modelRequestCount: 3,
        reservedInputTokens: 100,
        reservedOutputTokens: 40,
        reservedCostMicroUnits: costLimit
      });

      Object.assign(service, { sharedBudgets: { assertExecutionBudgetActive: sandbox.stub().resolves(), getExecutionBudget } });
      await service.resumeInterruptedRun(f.run.id, f.run.userId);

      sinon.assert.calledOnce(runOrchestrator.dispatchRun);
      runOrchestrator.dispatchRun.resetHistory();
      runRepository.resumeInterruptedRun!.resetHistory();
      getExecutionBudget.resolves({
        limits: { maxReservedCostMicroUnits: costLimit },
        modelRequestCount: 3,
        reservedInputTokens: 100,
        reservedOutputTokens: 40,
        reservedCostMicroUnits: costLimit + 1
      });

      await expect(service.resumeInterruptedRun(f.run.id, f.run.userId)).to.be.rejectedWith(AppError);
      sinon.assert.notCalled(runRepository.resumeInterruptedRun!);
      sinon.assert.notCalled(runOrchestrator.dispatchRun);
    });
  }

  for (const kind of ['accepted-replay', 'model-only-completion', 'unrelated-pending-tool'] as const) {
    it(`permits ${kind} at an exhausted assignment cap`, async () => {
      const f = budgetPauseFixture();
      const getAdmissionByParentInvocation = sandbox.stub().resolves({ runId: 'accepted-child' });

      Object.assign(service, {
        sharedBudgets: {
          assertExecutionBudgetActive: sandbox.stub().resolves(),
          getExecutionBudget: sandbox.stub().resolves({
            limits: { maxAdmissions: 1 },
            admissionCount: 1,
            modelRequestCount: 3,
            reservedInputTokens: 100,
            reservedOutputTokens: 40,
            reservedCostMicroUnits: 0
          }),
          getAdmissionByParentInvocation
        }
      });
      const toolCalls = kind === 'model-only-completion' ? [] : [{
        providerCallId: 'retained-call',
        toolName: kind === 'accepted-replay' ? 'subagent_spawn' : 'ordinary_tool',
        executionStatus: 'pending',
        approvalStatus: 'not_required'
      }];

      executionApprovals.getActiveCheckpointForRun.resolves({ toolCalls } as never);
      await service.resumeInterruptedRun(f.run.id, f.run.userId);

      sinon.assert.calledOnce(runOrchestrator.dispatchRun);

      if (kind !== 'accepted-replay') sinon.assert.notCalled(getAdmissionByParentInvocation);
    });
  }

  it('dispatches the post-CAS policy snapshot when an extension commits during resume validation', async () => {
    const f = budgetPauseFixture();
    const extended = { ...f.input, execution: { ...f.input.execution, maxToolCallRounds: 20 } };

    runExecutionSnapshotRepository.getByRunId.onFirstCall().resolves({ input: f.input } as never);
    runExecutionSnapshotRepository.getByRunId.onSecondCall().resolves({ input: extended } as never);
    await service.resumeInterruptedRun(f.run.id, f.run.userId);

    sinon.assert.calledOnceWithExactly(runOrchestrator.dispatchRun, extended, { dispatchClass: 'interactive' });
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
  });

  it('permits an initial budget pause without a continuation only when no checkpoint exists', async () => {
    const f = budgetPauseFixture();

    continuations.get.resolves(null);
    Object.assign(service, { recordedInvocations: { getByRunId: sandbox.stub().resolves([]) } });
    runEventRepository.list.resolves([{ type: 'run.created' }, { type: 'run.waiting_for_budget' }] as never);
    await service.resumeInterruptedRun(f.run.id, f.run.userId);

    sinon.assert.calledOnce(runOrchestrator.dispatchRun);
    runOrchestrator.dispatchRun.resetHistory();
    runRepository.resumeInterruptedRun!.resetHistory();
    executionApprovals.getActiveCheckpointForRun.resolves({ id: 'retained-checkpoint', toolCalls: [] } as never);

    await expect(service.resumeInterruptedRun(f.run.id, f.run.userId)).to.be.rejectedWith('continuation is required');
    sinon.assert.notCalled(runRepository.resumeInterruptedRun!);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  for (const evidence of ['missing-repository', 'missing-origin-event', 'tool-invocation', 'earlier-model-progress'] as const) {
    it(`rejects continuation-free budget resume with ${evidence}`, async () => {
      const f = budgetPauseFixture();

      continuations.get.resolves(null);
      const getByRunId = sandbox.stub().resolves([]);

      if (evidence !== 'missing-repository') Object.assign(service, { recordedInvocations: { getByRunId } });

      runEventRepository.list.resolves([{ type: 'run.created' }, { type: 'run.waiting_for_budget' }] as never);

      if (evidence === 'missing-origin-event') runEventRepository.list.resolves([]);

      if (evidence === 'tool-invocation') getByRunId.resolves([{ id: 'started-operation', status: 'executing' }]);

      if (evidence === 'earlier-model-progress') runEventRepository.list.resolves([{ type: 'run.created' },
      { type: 'message.delta', payload: { delta: 'Earlier output' } }, { type: 'run.waiting_for_budget' }] as never);

      await expect(service.resumeInterruptedRun(f.run.id, f.run.userId)).to.be.rejectedWith('requires a continuation');
      sinon.assert.notCalled(runRepository.resumeInterruptedRun!);
      sinon.assert.notCalled(runOrchestrator.dispatchRun);
    });
  }

  for (const cause of ['round-limit', 'checkpoint-round-limit', 'expired-deadline', 'shared-budget', 'shared-count', 'legacy-shared-usage', 'uncertain-action', 'pending-approval', 'foreign-owner', 'cancelled', 'terminal-legacy', 'cas-conflict'] as const) {
    it(`refuses unsafe budget resume for ${cause}`, async () => {
      const f = budgetPauseFixture();

      if (cause === 'round-limit') f.input.execution.maxToolCallRounds = 3;

      if (cause === 'checkpoint-round-limit') {
        f.input.execution.maxToolCallRounds = 4;
        executionApprovals.getActiveCheckpointForRun.resolves({ consumedRounds: 4, toolCalls: [] } as never);
      }

      if (cause === 'expired-deadline') Object.assign(f.input.execution, { deadlineAt: new Date(Date.now() - 1).toISOString() });

      if (cause === 'shared-count' || cause === 'legacy-shared-usage') Object.assign(service, {
        sharedBudgets: {
          assertExecutionBudgetActive: sandbox.stub().resolves(),
          getExecutionBudget: sandbox.stub().resolves({
            legacyUsagePolicyUnknown: cause === 'legacy-shared-usage',
            limits: { maxRequests: 3 },
            modelRequestCount: 3,
            reservedInputTokens: 100,
            reservedOutputTokens: 40,
            reservedCostMicroUnits: 0,
          }),
        }
      });

      if (cause === 'foreign-owner') runRepository.getById.resolves({ ...f.run, userId: 'other-owner' } as never);

      if (cause === 'shared-budget') Object.assign(service, {
        sharedBudgets: {
          assertExecutionBudgetActive: sandbox.stub().rejects(new SubagentStateError('budget_exhausted')),
        }
      });

      if (cause === 'uncertain-action') executionApprovals.getActiveCheckpointForRun.resolves({
        toolCalls: [{
          providerCallId: 'uncertain',
          toolName: 'external_action',
          executionStatus: 'executing',
        }]
      } as never);

      if (cause === 'pending-approval') executionApprovals.getActiveCheckpointForRun.resolves({ toolCalls: [{ approvalStatus: 'pending' }] } as never);

      if (cause === 'cancelled') runRepository.getById.resolves({ ...f.run, cancelRequestedAt: new Date() } as never);

      if (cause === 'terminal-legacy') runRepository.getById.resolves({
        ...f.run, status: 'failed',
        errorCode: 'execution_deadline_exceeded'
      } as never);

      if (cause === 'cas-conflict') runRepository.resumeInterruptedRun!.resolves(null);

      await expect(service.resumeInterruptedRun(f.run.id, f.run.userId)).to.be.rejectedWith(AppError);
      sinon.assert.notCalled(runOrchestrator.dispatchRun);
      sinon.assert.notCalled(continuations.save);
      sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    });
  }

  it('shows a budget pause in execution status without turning it into terminal failure', async () => {
    const f = budgetPauseFixture();
    const status = await service.getRunExecutionStatus(f.run.id, f.run.userId);

    expect(status).to.include({ budgetRequired: true, recoveryRequired: false, consumedToolRounds: 3 });
    expect(status?.settings).to.equal(f.input.execution);
  });

  it('refuses recovery with an uncertain tool action', async () => {
    runRepository.getById.resolves({ userId: 'user-1', status: 'running', statusDetail: 'waiting_for_recovery' } as never);
    runExecutionSnapshotRepository.getByRunId.resolves({ input: { execution: { durable: true } } } as never);
    continuations.get.resolves({ version: 1, revision: 1, runId: 'run-1', rounds: 3, compactions: 1 });
    executionApprovals.getActiveCheckpointForRun.resolves({ toolCalls: [{ executionStatus: 'executing' }] } as never);

    await expect(service.resumeInterruptedRun('run-1', 'user-1')).to.be.rejectedWith('Resolve uncertain');

    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it('resumes uncertain workspace calls only after the owned journal proves a completed result', async () => {
    runRepository.getById.resolves({ userId: 'user-1', status: 'running', statusDetail: 'waiting_for_recovery' } as never);
    runExecutionSnapshotRepository.getByRunId.resolves({ input: { runId: 'run-1', userId: 'user-1', execution: { durable: true } } } as never);
    continuations.get.resolves({ version: 1, revision: 1, runId: 'run-1', rounds: 1, compactions: 0 });
    executionApprovals.getActiveCheckpointForRun.resolves({
      toolCalls: [{
        executionStatus: 'executing', providerCallId: 'call', toolName: 'workspace_exec',
        toolArguments: { runId: 'workspace', command: 'build' },
      }]
    } as never);

    await expect(service.resumeInterruptedRun('run-1', 'user-1')).to.be.rejectedWith('Resolve uncertain');

    sinon.assert.notCalled(runOrchestrator.dispatchRun);
    workspaceRuns.reconcileToolInvocation!.resolves({ status: 'completed', executionStatus: 'succeeded', output: { exitCode: 0 } });
    runRepository.resumeInterruptedRun!.resolves({ status: 'queued' } as never);

    await service.resumeInterruptedRun('run-1', 'user-1');

    sinon.assert.calledOnce(runOrchestrator.dispatchRun);
    sinon.assert.calledWithExactly(workspaceRuns.reconcileToolInvocation!, {
      userId: 'user-1',
      parentRunId: 'run-1',
      providerToolCallId: 'call',
      toolName: 'workspace_exec',
      argumentsJson: JSON.stringify({ runId: 'workspace', command: 'build' }),
    });
  });

  it('redispatches a safe continuation without changing budgets or its original snapshot', async () => {
    const updatedAt = new Date();

    runRepository.getById.resolves({ userId: 'user-1', status: 'running', statusDetail: 'waiting_for_recovery', updatedAt } as never);
    const input = {
      runId: 'run-1',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'trigger',
      model: 'test-model',
      instructions: '',
      trimmedMessageHistory: [],
      execution: { durable: true, maxToolCallRounds: 150 },
    };

    runExecutionSnapshotRepository.getByRunId.resolves({ input } as never);
    continuations.get.resolves({ version: 1, revision: 2, runId: 'run-1', rounds: 100, compactions: 2 });
    runRepository.resumeInterruptedRun!.resolves({ status: 'queued' } as never);

    await service.resumeInterruptedRun('run-1', 'user-1');

    sinon.assert.calledOnceWithExactly(runRepository.resumeInterruptedRun!, 'run-1', 'user-1', updatedAt);
    sinon.assert.calledOnceWithExactly(runOrchestrator.dispatchRun, input, { dispatchClass: 'interactive' });
    sinon.assert.notCalled(continuations.save);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
  });

  for (const statusDetail of ['waiting_for_approval', 'waiting_for_voice_context']) {
    it(`retains the approval ID on voice release while ${statusDetail}`, async () => {
      const input = {
        runId: 'run-1', userId: 'user-1', conversationId: 'conversation', triggerMessageId: 'trigger',
        model: 'fixture', instructions: '', trimmedMessageHistory: [],
        voice: { sessionId: 'session', taskId: 'task', contextRevision: 1 },
      };
      runRepository.getById.resolves({ id: input.runId, userId: input.userId, status: 'running', statusDetail } as never);
      runExecutionSnapshotRepository.getByRunId.resolves({ input } as never);
      executionApprovals.getActiveCheckpointForRun.resolves({ status: 'approved', approvalRequestId: 'gate' } as never);
      await service.resumeVoiceTask(input.runId, input.userId);
      sinon.assert.calledOnceWithExactly(runOrchestrator.dispatchRun, input, {
        dispatchClass: 'interactive', approvalRequestId: 'gate',
      });
      executionApprovals.getActiveCheckpointForRun.resolves({ status: 'waiting', approvalRequestId: 'next' } as never);
      await service.resumeVoiceTask(input.runId, input.userId);
      if (statusDetail === 'waiting_for_approval') sinon.assert.calledOnce(runOrchestrator.dispatchRun);
      else sinon.assert.calledWithExactly(runOrchestrator.dispatchRun, input, { dispatchClass: 'interactive' });
    });
  }

  it("continues persisted event numbering when clarification arrives after restart", async () => {
    runRepository.getById.resolves({
      id: 'run-1',
      userId: 'user-1',
      status: 'running',
      statusDetail: 'waiting_for_voice_context'
    } as any);
    runEventRepository.list.resolves([{ sequence: 12 }, { sequence: 8 }] as any);
    runEventSequenceGenerator.next.resolves(13);

    await service.notifyVoiceTaskInput('run-1', 'user-1');

    sinon.assert.calledOnceWithExactly(runEventSequenceGenerator.initialize, 'run-1', 12);
    sinon.assert.callOrder(runEventSequenceGenerator.initialize, runEventSequenceGenerator.next, runEventRepository.append);
    expect(runEventRepository.append.firstCall.args[0]).to.include({ sequence: 13, type: 'voice.context.input' });
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it("releases only transient media from a terminal run trigger and its recovery snapshot", async () => {
    runRepository.getById.resolves({
      id: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "trigger-1",
      status: "completed",
      engineType: "native",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    messageRepository.getMessage.resolves({
      id: "trigger-1",
      conversationId: "conversation-1",
      role: "user",
      content: [
        { type: "text", text: "Describe" },
        { type: "image", mediaId: "transient-media" },
        { type: "image", mediaId: "retained-media" },
      ],
    });
    messageRepository.updateContent.resolves({} as never);

    continuations.releaseTransientMedia.resolves(["working-copy"]);

    const copies = await service.releaseTransientInputMedia("run-1", "user-1", ["transient-media"]);

    expect(copies).to.deep.equal(["working-copy"]);
    sinon.assert.callOrder(continuations.releaseTransientMedia, runExecutionSnapshotRepository.deleteByRunId, messageRepository.updateContent);
    sinon.assert.calledOnceWithExactly(continuations.releaseTransientMedia, "run-1", "user-1", ["transient-media"]);

    sinon.assert.calledOnceWithExactly(runExecutionSnapshotRepository.deleteByRunId, "run-1");
    sinon.assert.calledOnceWithExactly(messageRepository.updateContent, "trigger-1", [
      { type: "text", text: "Describe" },
      { type: "image", mediaId: "retained-media" },
      { type: "text", text: "[Ephemeral realtime analysis frame removed after processing.]" },
    ]);
  });

  it("keeps the original pinned until the working copies are claimed", async () => {
    runRepository.getById.resolves({
      id: "run-1", userId: "owner", triggerMessageId: "trigger", conversationId: "conversation-1",
      status: "completed", engineType: "native", createdAt: new Date(), updatedAt: new Date(),
    });
    continuations.releaseTransientMedia.onFirstCall().rejects(new Error("storage unavailable"));

    const release = () => service.releaseTransientInputMedia("run-1", "owner", ["frame"]);
    await expect(release()).to.be.rejectedWith("storage unavailable");
    sinon.assert.notCalled(runExecutionSnapshotRepository.deleteByRunId);
    sinon.assert.notCalled(messageRepository.updateContent);

    expect(await release()).to.deep.equal([]);
    sinon.assert.calledTwice(continuations.releaseTransientMedia);
    sinon.assert.calledOnceWithExactly(runExecutionSnapshotRepository.deleteByRunId, "run-1");
  });

  it("retries continuation cleanup after redaction and checks run ownership before touching media", async () => {
    runRepository.getById.resolves({
      id: "run-1", userId: "owner", triggerMessageId: "trigger", conversationId: "conversation-1",
      status: "cancelled", engineType: "native", createdAt: new Date(), updatedAt: new Date(),
    });
    await expect(service.releaseTransientInputMedia("run-1", "other", ["frame"])).to.be.rejectedWith("Run not found");
    sinon.assert.notCalled(continuations.releaseTransientMedia);
    sinon.assert.notCalled(runExecutionSnapshotRepository.deleteByRunId);

    messageRepository.getMessage.resolves({ id: "trigger", conversationId: "conversation-1", role: "user",
      content: [{ type: "text", text: "Already redacted" }] });
    await service.releaseTransientInputMedia("run-1", "owner", ["frame"]);

    sinon.assert.notCalled(messageRepository.updateContent);
    sinon.assert.calledOnceWithExactly(continuations.releaseTransientMedia, "run-1", "owner", ["frame"]);
  });

  it("does not release transient media while a run is active", async () => {
    runRepository.getById.resolves({
      id: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "trigger-1",
      status: "running",
      engineType: "native",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await expect(service.releaseTransientInputMedia("run-1", "user-1", ["media-1"]))
      .to.be.rejectedWith("Run input media cannot be released while execution is active");

    sinon.assert.notCalled(runExecutionSnapshotRepository.deleteByRunId);
    sinon.assert.notCalled(continuations.releaseTransientMedia);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('recovers voice admission without redispatching running, approved or terminal Runs', async () => {
    const input = {
      runId: 'reserved-run',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'input',
      sessionId: 'voice-session',
      taskId: 'task',
      contextRevision: 2
    };

    messageRepository.getMessage.resolves({
      id: 'input',
      conversationId: 'conversation-1',
      role: 'user',
      content: [{ type: 'text', text: 'Existing input' }]
    });

    for (const status of ['running', 'completed', 'failed', 'cancelled'] as const) {
      runRepository.getById.resolves({
        id: input.runId,
        userId: input.userId,
        conversationId: input.conversationId,
        triggerMessageId: input.triggerMessageId,
        status,
        engineType: 'native',
        createdAt: new Date(),
        updatedAt: new Date()
      });

      expect((await service.createVoiceRun(input)).status).to.equal(status);
    }

    sinon.assert.notCalled(runOrchestrator.dispatchRun);
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runRepository.save);
    sinon.assert.notCalled(runRepository.saveWithTrigger);
  });

  it('uses the voice model for fresh and repaired admission', async () => {
    const input = {
      runId: 'reserved-run',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'input',
      sessionId: 'voice-session',
      taskId: 'task',
      contextRevision: 2,
      model: 'azure/gpt-6-sol',
      reasoningEffort: 'none' as const
    };

    conversationRepository.getConversationById.resolves({
      id: 'conversation-1',
      userId: 'user-1',
      title: 'Voice settings',
      model: 'gpt-5.4',
      settings: { reasoningEffort: 'high', maxTokens: 4096 }
    });
    messageRepository.getMessage.resolves({
      id: 'input',
      conversationId: 'conversation-1',
      role: 'user',
      content: [{ type: 'text', text: 'Existing input' }]
    });
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});

    await service.createVoiceRun(input);

    expect(runOrchestrator.dispatchRun.lastCall.args[0].model).to.equal(input.model);
    expect(runOrchestrator.dispatchRun.lastCall.args[0].settings).to.deep.equal({ reasoningEffort: 'none', maxTokens: 4096 });

    runRepository.getById.resolves({
      id: input.runId,
      userId: input.userId,
      conversationId: input.conversationId,
      triggerMessageId: input.triggerMessageId,
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    runExecutionSnapshotRepository.getByRunId.resolves(null);

    await service.createVoiceRun(input);

    expect(runOrchestrator.dispatchRun.lastCall.args[0].model).to.equal(input.model);
    expect(runOrchestrator.dispatchRun.lastCall.args[0].settings).to.deep.equal({ reasoningEffort: 'none', maxTokens: 4096 });
  });

  for (const support of [undefined, false, true]) {
    it(`gates fresh and repaired Live delegation on explicit client support (${support})`, async () => {
      const input = {
        runId: 'reserved-run',
        userId: 'user-1',
        conversationId: 'conversation-1',
        triggerMessageId: 'input',
        sessionId: 'voice-session',
        taskId: 'task',
        contextRevision: 2,
        supportsSubagents: support
      };

      conversationRepository.getConversationById.resolves({
        id: input.conversationId,
        userId: input.userId,
        title: 'Opted in',
        model: 'gpt-5.4',
        delegation: { enabled: true }
      });
      messageRepository.getMessage.resolves({
        id: 'input',
        conversationId: input.conversationId,
        role: 'user',
        content: [{ type: 'text', text: 'Assigned work' }]
      });
      runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
      runOrchestrator.dispatchRun.resolves({});

      await service.createVoiceRun(input);

      expect(runOrchestrator.dispatchRun.lastCall.args[0].subagentCoordination).to.equal(support === true ? true : undefined);
      runRepository.getById.resolves({
        id: input.runId,
        userId: input.userId,
        conversationId: input.conversationId,
        triggerMessageId: input.triggerMessageId,
        status: 'queued',
        engineType: 'native',
        createdAt: new Date(),
        updatedAt: new Date()
      });
      runExecutionSnapshotRepository.getByRunId.resolves(null);
      await service.createVoiceRun(input);

      expect(runOrchestrator.dispatchRun.lastCall.args[0].subagentCoordination).to.equal(support === true ? true : undefined);
    });
  }

  it('redispatches an existing voice snapshot without replacing its captured reasoning', async () => {
    const input = {
      runId: 'reserved-run', userId: 'user-1', conversationId: 'conversation-1',
      triggerMessageId: 'input', sessionId: 'voice-session', taskId: 'task', contextRevision: 2,
      model: 'azure/gpt-6-sol', reasoningEffort: 'none' as const
    };
    messageRepository.getMessage.resolves({
      id: 'input', conversationId: 'conversation-1',
      role: 'user', content: [{ type: 'text', text: 'Existing input' }]
    });
    runRepository.getById.resolves({
      id: input.runId,
      userId: input.userId,
      conversationId: input.conversationId,
      triggerMessageId: input.triggerMessageId,
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    const savedInput = {
      runId: input.runId, userId: input.userId, conversationId: input.conversationId,
      triggerMessageId: input.triggerMessageId, instructions: '', trimmedMessageHistory: [],
      model: 'azure/gpt-6-astra', settings: { reasoningEffort: 'high' as const }
    };
    runExecutionSnapshotRepository.getByRunId.resolves({ input: savedInput } as never);

    await service.createVoiceRun(input);

    sinon.assert.calledOnceWithExactly(runOrchestrator.dispatchRun, savedInput, { dispatchClass: 'interactive' });
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
  });

  it('repairs a voice Run snapshot after an admission crash using the original Run and input IDs', async () => {
    const input = {
      runId: 'reserved-run',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'input',
      sessionId: 'voice-session',
      taskId: 'task',
      contextRevision: 2,
      tools: []
    };

    messageRepository.getMessage.resolves({
      id: 'input',
      conversationId: 'conversation-1',
      role: 'user',
      content: [{ type: 'text', text: 'Existing input' }]
    });
    runRepository.getById.resolves({
      id: input.runId,
      userId: input.userId,
      conversationId: input.conversationId,
      triggerMessageId: input.triggerMessageId,
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    runExecutionSnapshotRepository.getByRunId.resolves(null);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});

    expect((await service.createVoiceRun(input)).runId).to.equal('reserved-run');

    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runRepository.save);
    sinon.assert.notCalled(runRepository.saveWithTrigger);

    const dispatched = runOrchestrator.dispatchRun.firstCall.args[0];

    expect(dispatched.runId).to.equal('reserved-run');
    expect(dispatched.triggerMessageId).to.equal('input');
    expect(dispatched.voice).to.include({ sessionId: 'voice-session', taskId: 'task', contextRevision: 2 });
    expect(dispatched.tools).to.deep.equal([]);
    expect(dispatched.instructions).to.include('one delegated GAIA voice task');
    expect(dispatched.instructions).to.include('Do not call their tools');
    expect(messageContextService.trimToContextLimit.firstCall.args[2]).to.equal(dispatched.instructions);
    expect(dispatched.execution?.context?.mode).to.equal('auto');
    expect(dispatched.trimmedMessageHistory.at(-1)?.id).to.equal('input');
  });

  it('uses accepted request text and image IDs without changing the original chat message', async () => {
    const input = {
      runId: 'reserved-run',
      userId: 'user-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'input',
      sessionId: 'voice-session',
      taskId: 'task',
      contextRevision: 2,
      acceptedInput: 'Describe both accepted images.',
      requestMediaIds: ['image-one', 'image-two'],
      tools: []
    };
    const original = {
      id: 'input',
      conversationId: 'conversation-1',
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'and this one' }, { type: 'image' as const, mediaId: 'image-two' }]
    };

    messageRepository.getMessage.resolves(original);
    runRepository.getById.resolves({
      id: input.runId,
      userId: input.userId,
      conversationId: input.conversationId,
      triggerMessageId: input.triggerMessageId,
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    runExecutionSnapshotRepository.getByRunId.resolves(null);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});

    await service.createVoiceRun(input);

    const trigger = runOrchestrator.dispatchRun.firstCall.args[0].trimmedMessageHistory.at(-1)!;

    expect(trigger.id).to.equal('input');
    expect(trigger.content).to.deep.equal([
      { type: 'image', mediaId: 'image-one' },
      { type: 'image', mediaId: 'image-two' },
      { type: 'text', text: 'Describe both accepted images.' }
    ]);
    expect(original.content).to.deep.equal([{ type: 'text', text: 'and this one' }, { type: 'image', mediaId: 'image-two' }]);
    sinon.assert.notCalled(messageRepository.save);
  });

  it("retains explicit reasoning effort through Run creation and dispatch", async () => {
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: "dispatch", dispatchClass: "interactive" });
    runOrchestrator.dispatchRun.resolves({});

    await service.createRun({
      userId: "user-1",
      conversationId: "conversation-1",
      content: [{ type: "text", text: "Hello" }],
      settings: { reasoningEffort: "max", maxTokens: 4096 },
    });

    sinon.assert.calledOnce(runOrchestrator.dispatchRun);
    expect(runOrchestrator.dispatchRun.firstCall.args[0].settings).to.include({ reasoningEffort: "max", maxTokens: 4096 });
    sinon.assert.calledWith(
      modelService.validateSettings as sinon.SinonStub,
      "gpt-5.4",
      sinon.match({ reasoningEffort: "max" })
    );
  });

  it("rejects provider-incompatible settings before storing input or dispatching", async () => {
    (modelService.validateSettings as sinon.SinonStub).rejects(new Error("Model rejects max. Allowed: low, medium, high."));

    await expect(service.createRun({
      userId: "user-1",
      conversationId: "conversation-1",
      content: [{ type: "text", text: "Hello" }],
      settings: { reasoningEffort: "max" },
    })).to.be.rejectedWith("Model rejects max. Allowed: low, medium, high.");

    sinon.assert.notCalled(contentMediaService.storeContentMedia);
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it("defers immediate dispatch when intake policy reports queue pressure", async () => {
    runIntakePolicy.evaluateInteractiveDispatch.resolves({
      action: "defer",
      statusDetail: "queued_backpressure",
      reason: "queue_pressure",
      pressureLevel: "critical",
      queueName: "run-jobs",
      observedQueueDepth: 300,
      observedActiveCount: 50,
      observedOldestQueuedAgeMs: 45_000,
    });

    const result = await service.createRun({
      userId: "user-1",
      conversationId: "conversation-1",
      content: [{ type: "text", text: "Hello" }] as any,
    });

    expect(result.status).to.equal("queued");
    sinon.assert.calledOnce(runRepository.saveWithTrigger);
    sinon.assert.calledOnce(runRepository.update);
    sinon.assert.calledOnce(conversationActivityService.recordMessageActivity);
    expect((runRepository.update.getCall(0).args[0] as any).statusDetail).to.equal("queued_backpressure");
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
    sinon.assert.calledWith(
      metricsService.incrementCounter,
      "runs_deferred_total",
      1,
      sinon.match({
        reason: "queue_pressure",
        pressure_level: "critical",
      }),
    );
  });

  it("rejects an unavailable conversation model before persisting a message or run", async () => {
    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      userId: "user-1",
      model: "lmstudio/unavailable-model",
    } as any);
    modelService.isValidModel.withArgs("lmstudio/unavailable-model").resolves(false);

    let thrown: unknown;

    try {
      await service.createRun({
        userId: "user-1",
        conversationId: "conversation-1",
        content: [{ type: "text", text: "Hello" }] as any,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).to.be.instanceOf(AppError);
    expect((thrown as AppError).statusCode).to.equal(422);
    expect((thrown as AppError).code).to.equal("run_model_unavailable");
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runRepository.saveWithTrigger);
  });

  it("rejects unsupported trigger media before storing or persisting it", async () => {
    let thrown: unknown;

    try {
      await service.createRun({
        userId: "user-1",
        conversationId: "conversation-1",
        content: [{ type: "document", url: "data:text/plain;base64,aGVsbG8=" }] as any,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).to.have.property("code", "unsupported_media_input");
    sinon.assert.notCalled(contentMediaService.storeContentMedia);
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runRepository.saveWithTrigger);
  });

  for (const type of ['audio', 'video'] as const) {
    it(`rejects ${type} when the model has no declared capability before storing the trigger`, async () => {
      await expect(service.createRun({ userId: 'user-1', conversationId: 'conversation-1',
        content: [type === 'audio'
          ? { type: 'audio', mediaId: '11111111-1111-4111-8111-111111111111' }
          : { type: 'video', mediaId: '11111111-1111-4111-8111-111111111111' }],
      })).to.be.rejected.and.eventually.have.property('code', 'unsupported_media_input');

      sinon.assert.notCalled(contentMediaService.storeContentMedia);
      sinon.assert.notCalled(runRepository.saveWithTrigger);
    });
  }

  it('rejects disabled processing before storage and snapshots the displayed mode separately from the video', async () => {
    modelService.getModelInfo = sandbox.stub<[string], Promise<LLMInfo | undefined>>().resolves({
      id: 'test/model', provider: 'test', providerModel: 'model', displayName: 'Model', type: 'llm',
      inputModalities: ['text', 'video'],
      videoUnderstanding: { allowedExecutionModes: ['client'], defaultExecutionMode: 'client', reviewModes: ['auto', 'full', 'range'] },
    });
    const video = { type: 'video' as const, mediaId: '22222222-2222-4222-8222-222222222222' };
    const request = { userId: 'user-1', conversationId: 'conversation-1', content: [video] };
    await expect(service.createRun({ ...request, videoUnderstanding: { execution: 'server' } }))
      .to.be.rejected.and.eventually.have.property('code', 'video_processing_unavailable');
    sinon.assert.notCalled(contentMediaService.storeContentMedia);
    sinon.assert.notCalled(runRepository.saveWithTrigger);

    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});
    const review = { review: 'range' as const, startSeconds: 0.25, endSeconds: 1.25 };
    await service.createRun({ ...request, videoUnderstanding: review });

    expect(runRepository.saveWithTrigger.firstCall.args[1].content).to.deep.equal([video]);
    expect(runExecutionSnapshotRepository.save.firstCall.args[1].videoUnderstanding)
      .to.deep.equal({ ...review, execution: 'client' });
  });

  it('pins an explicit local preference for an earlier video on a text follow-up despite a hosted default', async () => {
    modelService.getModelInfo = sandbox.stub<[string], Promise<LLMInfo | undefined>>().resolves({
      id: 'test/model', provider: 'test', providerModel: 'model', displayName: 'Model', type: 'llm',
      inputModalities: ['text', 'video'],
      videoUnderstanding: { allowedExecutionModes: ['client', 'server'], defaultExecutionMode: 'server', reviewModes: ['auto'] },
    });
    const video = { type: 'video' as const, mediaId: '22222222-2222-4222-8222-222222222222' };
    const history = [{ role: 'user' as const, content: [video] }];
    chatSessionService.getRecentMessages.resolves(history);
    messageRepository.getMessages.resolves(history);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});

    await service.createRun({
      userId: 'user-1', conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'What happened at the end?' }],
      videoUnderstanding: { execution: 'client' },
    });

    const snapshot = runExecutionSnapshotRepository.save.firstCall.args[1];
    expect(snapshot.videoUnderstanding).to.deep.equal({ execution: 'client', review: 'auto' });
    expect(snapshot.trimmedMessageHistory[0].content).to.deep.equal([video]);
  });

  it('retains the editing reference without sending historical tool images to a text-only model', async () => {
    modelService.getModelInfo = sandbox.stub<[string], Promise<LLMInfo | undefined>>().resolves({
      id: 'test/text', provider: 'test', providerModel: 'text', displayName: 'Text', type: 'llm',
      inputModalities: ['text'],
    });
    const history: Message[] = [{
      role: 'assistant',
      content: [{
        type: 'tool_invocation', toolInvocationId: 'old-tool', toolId: 'generate_image',
        functionName: 'generate_image', status: 'completed',
        displayResult: { value: { type: 'image', mediaId: 'generated-image' } },
      }],
    }];
    messageRepository.getMessages.resolves(history);
    runRepository.listByConversation.resolves([]);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});
    await service.createRun({
      userId: 'user-1', conversationId: 'conversation-1', tools: [{ name: 'edit_image' }],
      content: [{ type: 'text', text: 'Which image did we generate?' }],
    });

    const messages = runExecutionSnapshotRepository.save.firstCall.args[1].trimmedMessageHistory;
    expect(messages[0].content.every(item => item.type === 'text')).to.equal(true);
    expect(JSON.stringify(messages[0])).to.include('[GAIA image reference: generated-image]');
    expect(messages.at(-1)?.content).to.deep.equal([{ type: 'text', text: 'Which image did we generate?' }]);
  });

  it('keeps the audio trigger canonical and withholds an earlier unsupported video from the run', async () => {
    modelService.getModelInfo = sandbox.stub<[string], Promise<LLMInfo | undefined>>().resolves({
      id: 'test/model', provider: 'test', providerModel: 'model', displayName: 'Model', type: 'llm',
      inputModalities: ['text', 'audio'],
    });
    const audio = { type: 'audio' as const, mediaId: '11111111-1111-4111-8111-111111111111' };
    const video = { type: 'video' as const, mediaId: '22222222-2222-4222-8222-222222222222' };
    const history = [
      { role: 'user' as const, content: [video, { type: 'text' as const, text: 'What changes?' }] },
      { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'The light turns blue.' }] },
    ];
    chatSessionService.getRecentMessages.resolves(history);
    messageRepository.getMessages.resolves(history);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});

    await service.createRun({ userId: 'user-1', conversationId: 'conversation-1', content: [audio] });

    expect(runRepository.saveWithTrigger.firstCall.args[1].content).to.deep.equal([audio]);
    const messages = runExecutionSnapshotRepository.save.firstCall.args[1].trimmedMessageHistory;
    expect(messages.at(-1)?.content).to.deep.equal([audio]);
    expect(JSON.stringify(messages)).to.include('cannot inspect the clip').and.include('The light turns blue.').and.not.include(video.mediaId);
    expect(history[0].content[0]).to.deep.equal(video);
  });

  it("externalizes trigger message images before saving a run", async () => {
    runIntakePolicy.evaluateInteractiveDispatch.resolves({
      action: "dispatch",
      dispatchClass: "interactive",
    });
    runOrchestrator.dispatchRun.resolves({});

    await service.createRun({
      userId: "user-1",
      conversationId: "conversation-1",
      content: [
        { type: "text", text: "What is in this image?" },
        { type: "image", url: "data:image/jpeg;base64,aGVsbG8=" },
      ] as any,
    });

    sinon.assert.calledOnce(contentMediaService.storeContentMedia);

    const savedMessage = runRepository.saveWithTrigger.getCall(0).args[1];

    expect(savedMessage.content).to.deep.equal([
      { type: "text", text: "What is in this image?" },
      {
        type: "image",
        mediaId: "11111111-1111-4111-8111-111111111111",
      },
    ]);

    const snapshotInput = runExecutionSnapshotRepository.save.getCall(0).args[1] as any;

    expect(snapshotInput.trimmedMessageHistory[0].content).to.deep.equal([
      { type: "text", text: "What is in this image?" },
      {
        type: "image",
        mediaId: "11111111-1111-4111-8111-111111111111",
      },
    ]);
  });

  it("runs independent intake side effects without changing observable results", async () => {
    runIntakePolicy.evaluateInteractiveDispatch.resolves({
      action: "dispatch",
      dispatchClass: "interactive",
      queueName: "run-jobs",
    } as any);
    runOrchestrator.dispatchRun.resolves({ executionId: "exec-1" } as any);

    const result = await service.createRun({
      userId: "user-1",
      conversationId: "conversation-1",
      content: [{ type: "text", text: "Hello" }] as any,
    });

    expect(result.status).to.equal("queued");
    sinon.assert.calledOnce(conversationReadStateService.recordImplicitReadForConversationOwner);
    sinon.assert.calledOnce(conversationActivityService.recordMessageActivity);
    sinon.assert.calledOnce(runRepository.saveWithTrigger);
    sinon.assert.calledOnce(runEventSequenceGenerator.initialize);
    sinon.assert.calledOnce(runOrchestrator.dispatchRun);
    sinon.assert.calledOnce(runRepository.update);
  });

  it('waits for the Run insert before initializing its durable event sequence', async () => {
    let saved = false;

    runRepository.saveWithTrigger.callsFake(async (_run, trigger) => {
      await new Promise<void>(resolve => setImmediate(resolve));
      saved = true;

      return trigger;
    });
    runEventSequenceGenerator.initialize.callsFake(async () => {
      expect(saved, 'The sequence foreign key requires a committed Run').to.equal(true);
    });
    runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
    runOrchestrator.dispatchRun.resolves({});
    await service.createRun({ userId: 'user-1', conversationId: 'conversation-1', content: [{ type: 'text', text: 'Hello' }] });

    sinon.assert.calledOnce(runEventSequenceGenerator.initialize);
    sinon.assert.calledOnce(runOrchestrator.dispatchRun);
  });

  it("still loads conversation history when conversation metadata does not hydrate latestMessageSequence", async () => {
    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      userId: "user-1",
      model: "gpt-5.4",
      latestMessageSequence: null,
    } as any);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({
      action: "dispatch",
      dispatchClass: "interactive",
      queueName: "run-jobs",
    } as any);
    runOrchestrator.dispatchRun.resolves({ executionId: "exec-1" } as any);

    await service.createRun({
      userId: "user-1",
      conversationId: "conversation-1",
      content: [{ type: "text", text: "Hello" }] as any,
    });

    sinon.assert.calledOnceWithExactly(
      messageRepository.getMessages,
      "conversation-1",
    );
  });

  it("returns terminal failure details from getRunResult when no result message exists", async () => {
    runRepository.getById.resolves({
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "failed",
      engineType: "native",
      errorMessage: "read ECONNRESET",
      createdAt: new Date("2026-03-26T03:17:27.000Z"),
      updatedAt: new Date("2026-03-26T03:18:33.000Z"),
    } as any);

    const result = await service.getRunResult("run-1", "user-1");

    expect(result).to.deep.equal({
      runId: "run-1",
      status: "failed",
      errorMessage: "GAIA could not complete this response. Please try again.",
      errorCode: "ai_execution_failed",
      errorRetryable: true,
    });
    sinon.assert.notCalled(messageRepository.getMessage);
  });

  for (const code of ["provider_authentication_failed", "provider_access_denied", "provider_model_unavailable"] as const) {
    it(`preserves safe ${code} details in polling, recovery and event replay`, async () => {
      const failure = classifyStoredAIExecutionFailure(code);
      const run = {
        id: "run-1",
        conversationId: "conversation-1",
        triggerMessageId: "message-1",
        userId: "user-1",
        status: "failed" as const,
        engineType: "native" as const,
        errorCode: code,
        errorMessage: "secret upstream response",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      runRepository.getById.resolves(run);
      runRecoverySnapshotService.getSnapshot.resolves({
        runId: run.id,
        conversationId: run.conversationId,
        status: "failed",
        latestSequence: 1,
        partialMessage: null,
        resultMessageId: null,
        errorCode: code,
        errorMessage: "secret upstream response",
        errorRetryable: true,
      });
      runEventRepository.list.resolves([
        {
          id: "event-1",
          runId: run.id,
          sequence: 1,
          type: "run.failed",
          payload: {
            type: "run.failed",
            code,
            error: "secret upstream response",
            retryable: true
          },
          createdAt: new Date(),
        }
      ]);

      for (const result of [
        await service.getRunResult(run.id, run.userId),
        await service.getRunRecovery(run.id, run.userId),
      ]) {
        expect(result).to.include({ errorCode: code, errorMessage: failure.message, errorRetryable: false });
      }

      const events = await service.getRunEvents(run.id, run.userId, 0);

      expect(events[0].payload).to.include({ code, error: failure.message, retryable: false });
      expect(JSON.stringify(events)).not.to.contain("secret upstream response");
    });
  }

  for (const code of ['run_recovery_required', 'context_management_failed', 'run_continuation_unavailable'] as const) {
    it(`sanitizes parked ${code} explanations in polling, recovery and event replay without changing retained content`, async () => {
      const failure = classifyStoredAIExecutionFailure(code);
      const run: Run = {
        id: 'run-1', userId: 'user-1', conversationId: 'conversation-1', triggerMessageId: 'trigger',
        status: 'running', statusDetail: 'waiting_for_recovery', engineType: 'native', errorCode: code,
        errorMessage: 'secret provider body', errorRetryable: true, createdAt: new Date(), updatedAt: new Date()
      };
      runRepository.getById.resolves(run);
      const partialMessage = { messageId: 'partial', contentItems: [{ type: 'text' as const, text: 'Retained partial output' }] };
      runRecoverySnapshotService.getSnapshot.resolves({
        runId: run.id, conversationId: run.conversationId,
        status: run.status, statusDetail: run.statusDetail, latestSequence: 1, partialMessage,
        errorCode: code, errorMessage: 'secret provider body', errorRetryable: true
      });
      runEventRepository.list.resolves([{
        id: 'event',
        runId: run.id,
        sequence: 1,
        type: 'run.recovery_required',
        payload: { runId: 'untrusted-run', code, error: 'secret provider body', retryable: true, token: 'private' },
        createdAt: new Date()
      }]);

      const polled = await service.getRun(run.id, run.userId);
      const recovery = await service.getRunRecovery(run.id, run.userId);

      for (const result of [polled, recovery]) {
        expect(result).to.include({ errorCode: code, errorMessage: failure.message, errorRetryable: false });
      }

      expect(recovery?.partialMessage).to.deep.equal(partialMessage);

      const events = await service.getRunEvents(run.id, run.userId, 0);

      expect(events[0]).to.include({ type: 'run.recovery_required', sequence: 1 });
      expect(events[0].payload).to.deep.equal({ runId: run.id, code, error: failure.message, retryable: false });
      sinon.assert.notCalled(runRepository.update);
      sinon.assert.notCalled(runOrchestrator.dispatchRun);
      sinon.assert.notCalled(messageRepository.save);
    });
  }

  it("replays safe failed-result identity without leaking malformed metadata", async () => {
    runRepository.getById.resolves({
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "trigger",
      userId: "user-1",
      status: "failed",
      engineType: "native",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    for (const resultMessageId of ["3763edf4-55b3-56de-83a7-6362b1dd3c47", null, {}, "", "https://secret.test/?token=private", "x".repeat(129)]) {
      runEventRepository.list.resolves([
        {
          id: "event-1",
          runId: "run-1",
          sequence: 1,
          type: "run.failed",
          createdAt: new Date(),
          payload: { code: "provider_timeout", error: "private provider body", resultMessageId },
        }
      ]);

      const events = await service.getRunEvents("run-1", "user-1", 0);

      const payload = events[0].payload as Record<string, unknown>;

      if (resultMessageId === "3763edf4-55b3-56de-83a7-6362b1dd3c47")
        expect(payload.resultMessageId).to.equal(resultMessageId);
      else
        expect(payload).not.to.have.property("resultMessageId");

      expect(JSON.stringify(events)).not.to.contain("private");
      expect(events[0].type).to.equal("run.failed");
    }
  });

  it("returns a recovery snapshot for an authorized run", async () => {
    const run = {
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'running',
      engineType: 'native',
      createdAt: new Date('2026-04-12T10:00:00.000Z'),
      updatedAt: new Date('2026-04-12T10:00:01.000Z'),
    };
    const snapshot = {
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 2,
      partialMessage: {
        messageId: null,
        contentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Hello' }],
      },
      resultMessageId: null,
      errorMessage: null,
      errorCode: null,
      errorRetryable: null,
    };

    runRepository.getById.resolves(run as any);
    runRecoverySnapshotService.getSnapshot.resolves(snapshot as any);

    const result = await service.getRunRecovery('run-1', 'user-1');

    expect(result).to.deep.equal(snapshot);
    sinon.assert.calledOnceWithExactly(runRecoverySnapshotService.getSnapshot, run as any);
  });

  it("projects only the latest failed answer for the owned Run's current voice hold", async () => {
    const taskControl = sandbox.stub().resolves({
      sessionId: 'call',
      taskId: 'task',
      taskRevision: 3,
      runId: 'run-1',
      hold: { id: 'hold', question: 'Which room?' }
    });
    const delegations = sandbox.stub().resolves([{
      providerDelegationId: 'gaia-text:answer-command',
      createdAt: 100,
      clarificationTarget: { taskId: 'task', holdId: 'hold' },
      status: 'superseded',
      requestReviewPending: false,
      intakeReview: { action: 'needs_attention' },
    }]);

    (service as any).voiceSessions = { taskControl, delegations };
    runRepository.getById.resolves({
      id: 'run-1',
      userId: 'user-1',
      status: 'running',
      statusDetail: 'waiting_for_voice_context'
    } as any);
    runRecoverySnapshotService.getSnapshot.callsFake(async () => ({
      runId: 'run-1',
      status: 'running',
      latestSequence: 2
    } as any));
    runExecutionSnapshotRepository.getByRunId.resolves({
      input: {
        voice: {
          sessionId: 'call',
          taskId: 'task',
          contextRevision: 3
        }
      }
    } as any);

    const result = await service.getRunRecovery('run-1', 'user-1');

    expect(result?.voiceContext).to.deep.equal({
      sessionId: 'call',
      taskId: 'task',
      taskRevision: 3,
      holdId: 'hold',
      question: 'Which room?',
      answerFailure: { commandId: 'answer-command' }
    });
    sinon.assert.calledOnceWithExactly(taskControl, 'call', 'user-1', 'task');
    sinon.assert.calledOnceWithExactly(delegations, 'call', 'user-1');

    taskControl.resolves({
      sessionId: 'call',
      taskId: 'task',
      taskRevision: 3,
      runId: 'another-run',
      hold: { id: 'hold', question: 'Which room?' }
    });

    expect((await service.getRunRecovery('run-1', 'user-1'))?.voiceContext).to.be.undefined;
    sinon.assert.calledOnce(delegations);

    expect(await service.getRunRecovery('run-1', 'other-user')).to.be.null;
    sinon.assert.calledTwice(taskControl);
    sinon.assert.calledOnce(delegations);
  });

  for (const includeSources of [true, false]) {
    it(`hydrates canonical saved content during authorized recovery with sources=${includeSources}`, async () => {
      runRepository.getById.resolves({
        id: 'run-1', userId: 'user-1', conversationId: 'conversation-1',
        status: 'completed', resultMessageId: 'saved',
      } as any);
      runRecoverySnapshotService.getSnapshot.callsFake(async () => ({
        runId: 'run-1', conversationId: 'conversation-1', status: 'completed', latestSequence: 5,
        partialMessage: { contentItems: [{ type: 'text', text: 'Outdated preview' }] },
      } as any));

      const content = [{ type: 'text' as const, text: '[Source](https://example.com/)' }];
      const webSources = { version: 1 as const, entries: [{
          sourceRef: 'capture', toolInvocationId: 'ti_web', url: 'https://example.com/',
          observedKind: 'search_result' as const, observedAt: new Date().toISOString(), citedInAnswer: true,
        }] };

      messageRepository.getMessage.resolves({
        id: 'saved', role: 'assistant', conversationId: 'conversation-1', content,
        ...(includeSources ? { webSources } : {}),
      });

      const result = await service.getRunRecovery('run-1', 'user-1');

      expect(result?.partialMessage).to.deep.equal({ messageId: 'saved', contentItems: content,
        ...(includeSources ? { webSources } : {}) });
      messageRepository.getMessage.resolves({
        id: 'saved', role: 'assistant', conversationId: 'another-conversation', content,
      });

      expect((await service.getRunRecovery('run-1', 'user-1'))?.partialMessage?.contentItems)
        .to.deep.equal([{ type: 'text', text: 'Outdated preview' }]);
      messageRepository.getMessage.resetHistory();

      expect(await service.getRunRecovery('run-1', 'another-user')).to.be.null;
      sinon.assert.notCalled(messageRepository.getMessage);
    });
  }

  it("retains voice task identity in an unfinished recovery preview", async () => {
    runRepository.getById.resolves({
      id: 'run-1',
      userId: 'user-1',
      status: 'running',
      statusDetail: 'waiting_for_voice_context'
    } as any);
    runRecoverySnapshotService.getSnapshot.resolves({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 2,
      partialMessage: { messageId: 'result', contentItems: [] }
    } as any);
    runExecutionSnapshotRepository.getByRunId.resolves({ input: { voice: { sessionId: 'call', taskId: 'task', contextRevision: 3 } } } as any);

    const result = await service.getRunRecovery('run-1', 'user-1');

    expect(result?.partialMessage).to.deep.equal({
      messageId: 'result',
      contentItems: [],
      voice: {
        sessionId: 'call',
        taskId: 'task',
        contextRevision: 3,
        kind: 'task_result'
      }
    });
  });

  it("overlays live buffered events onto recovery snapshots", async () => {
    const run = {
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'running',
      engineType: 'native',
      createdAt: new Date('2026-04-12T10:00:00.000Z'),
      updatedAt: new Date('2026-04-12T10:00:01.000Z'),
    };

    runRepository.getById.resolves(run as any);
    runRecoverySnapshotService.getSnapshot.resolves({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 2,
      partialMessage: {
        messageId: null,
        contentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Hello' }],
      },
      resultMessageId: null,
      errorMessage: null,
    } as any);
    runLiveEventBuffer.list.resolves([
      {
        id: 'event-3',
        runId: 'run-1',
        sequence: 3,
        type: 'message.delta',
        payload: { delta: ' world' },
        createdAt: new Date('2026-04-12T10:00:02.000Z'),
      },
    ] as any);

    const result = await service.getRunRecovery('run-1', 'user-1');

    expect(result).to.deep.equal({
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 3,
      partialMessage: {
        messageId: null,
        contentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Hello world' }],
      },
      resultMessageId: null,
      errorMessage: null,
      errorCode: null,
      errorRetryable: null,
    });
    sinon.assert.calledOnceWithExactly(runLiveEventBuffer.list, 'run-1', 0);
  });

  it("overlays pending approval details onto recovery snapshots", async () => {
    const pendingApproval = {
      approvalRequestId: "approval-1",
      checkpointId: "checkpoint-1",
      summary: "Approve tool action",
      status: "pending",
      createdAt: "2026-04-28T00:00:00.000Z",
      gatedToolCalls: [
        {
          providerCallId: "call-gated",
          toolName: "write_ticket",
          toolArgumentsHash: "hash-gated",
          summary: "Create ticket",
          approvalCategory: "external_write",
        },
      ],
      completedToolCalls: [
        {
          providerCallId: "call-safe",
          toolName: "lookup_ticket",
          executionStatus: "succeeded",
          outputPreview: { found: true },
        },
      ],
    };

    (service as any).runApprovalService = {
      getPendingApprovalForRun: sandbox.stub().resolves(pendingApproval),
    };
    const run = {
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'running',
      engineType: 'native',
      createdAt: new Date('2026-04-12T10:00:00.000Z'),
      updatedAt: new Date('2026-04-12T10:00:01.000Z'),
    };
    const snapshot = {
      runId: 'run-1',
      conversationId: 'conversation-1',
      status: 'running',
      latestSequence: 2,
      partialMessage: {
        messageId: null,
        contentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Need approval' }],
      },
      resultMessageId: null,
      errorMessage: null,
    };

    runRepository.getById.resolves(run as any);
    runRecoverySnapshotService.getSnapshot.resolves(snapshot as any);

    const result = await service.getRunRecovery('run-1', 'user-1');

    expect(result).to.deep.equal({
      ...snapshot,
      pendingApproval,
    });
  });

  it("merges buffered gaps before a later durable cursor without duplicating replay events", async () => {
    runRepository.getById.resolves({
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'running',
      engineType: 'native',
      createdAt: new Date('2026-04-12T10:00:00.000Z'),
      updatedAt: new Date('2026-04-12T10:00:01.000Z'),
    } as any);
    runEventRepository.list.resolves([
      {
        id: 'event-2',
        runId: 'run-1',
        sequence: 2,
        type: 'message.delta',
        payload: { delta: 'Hello' },
        createdAt: new Date('2026-04-12T10:00:01.000Z'),
      },
      {
        id: 'event-4',
        runId: 'run-1',
        sequence: 4,
        type: 'run.failed',
        payload: { code: 'provider_timeout' },
        createdAt: new Date('2026-04-12T10:00:03.000Z'),
      },
    ] as any);
    runLiveEventBuffer.list.resolves([
      {
        id: 'event-3',
        runId: 'run-1',
        sequence: 3,
        type: 'message.delta',
        payload: { delta: ' world' },
        createdAt: new Date('2026-04-12T10:00:02.000Z'),
      },
    ] as any);

    const result = await service.getRunEvents('run-1', 'user-1', 1);

    expect(result.map((event) => event.sequence)).to.deep.equal([2, 3, 4]);
    sinon.assert.calledOnceWithExactly(runEventRepository.list, 'run-1', 1);
    sinon.assert.calledOnceWithExactly(runLiveEventBuffer.list, 'run-1', 1);
  });

  it("returns null from getRunRecovery when the run is missing or not owned by the user", async () => {
    runRepository.getById.resolves({
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'other-user',
      status: 'running',
      engineType: 'native',
      createdAt: new Date('2026-04-12T10:00:00.000Z'),
      updatedAt: new Date('2026-04-12T10:00:01.000Z'),
    } as any);

    const result = await service.getRunRecovery('run-1', 'user-1');

    expect(result).to.be.null;
    sinon.assert.notCalled(runRecoverySnapshotService.getSnapshot);
  });

  it("still returns null from getRunResult while the run is non-terminal and has no result", async () => {
    runRepository.getById.resolves({
      id: "run-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      userId: "user-1",
      status: "running",
      engineType: "native",
      createdAt: new Date("2026-03-26T03:17:27.000Z"),
      updatedAt: new Date("2026-03-26T03:18:33.000Z"),
    } as any);

    const result = await service.getRunResult("run-1", "user-1");

    expect(result).to.be.null;
    sinon.assert.notCalled(messageRepository.getMessage);
  });

  it("archives pending approval notification when cancelling a waiting approval run", async () => {
    runRepository.getById.resolves({
      id: "run-1",
      userId: "user-1",
      status: "running",
      statusDetail: "waiting_for_approval",
    } as any);
    runEventRepository.list.resolves([
      {
        id: "event-1",
        runId: "run-1",
        sequence: 1,
        type: "approval.required",
        payload: {
          approvalRequestId: "approval-1",
        },
        createdAt: new Date(),
      } as any,
    ]);

    const result = await service.cancelRun("run-1", "user-1");

    expect(result).to.deep.equal({ runId: "run-1", status: "cancelling" });
    sinon.assert.calledOnceWithExactly(runEngine.cancelRun, "run-1");
    sinon.assert.calledOnceWithExactly(toolApprovalNotificationService.resolveApprovalNotification, {
      userId: "user-1",
      approvalRequestId: "approval-1",
      decision: "cancelled",
    });
  });

  it('does not load approval state before authenticating the Run owner', async () => {
    runRepository.getById.resolves(null);

    await expect(service.approveRunApproval('foreign-run', 'approval', 'owner')).to.be.rejectedWith('Run not found');

    sinon.assert.notCalled(runExecutionSnapshotRepository.getByRunId);
    sinon.assert.notCalled(runEventRepository.list);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  for (const decision of ['approved', 'rejected'] as const) {
    describe(`voice child ${decision} dispatch authority`, () => {
      const authority: RunApprovalVoiceChildAuthority = {
        sessionId: 'session',
        conversationId: 'parent-conversation',
        epoch: 2,
        generation: 3,
        contextRevision: 9,
        parentDelegationId: 'parent-delegation',
        decisionDelegationId: 'decision-delegation',
        messageId: 'decision-message',
        taskId: 'task',
        taskRevision: 2,
        parentRunId: 'parent',
        rootRunId: 'parent',
        childRunId: 'child',
        subagentId: 'worker',
        childConversationId: 'child-conversation',
        admissionSequence: 7,
        checkpointId: 'checkpoint',
        fingerprint: 'fingerprint',
      };
      const audit = { source: 'realtime' as const, clientClass: 'gpt-live-voice', voiceChildAuthority: authority };
      let child: Run;
      let approvals: {
        approve: sinon.SinonStub;
        reject: sinon.SinonStub;
        assertVoiceChildApprovalAuthority: sinon.SinonStub;
      };

      beforeEach(() => {
        child = {
          id: 'child',
          userId: 'owner',
          conversationId: 'child-conversation',
          parentRunId: 'parent',
          rootRunId: 'parent',
          subagentId: 'worker',
          status: 'running',
          statusDetail: 'waiting_for_approval',
          triggerMessageId: 'trigger',
          engineType: 'native',
          createdAt: new Date(),
          updatedAt: new Date()
        };
        const request = { id: 'request', runId: 'child', checkpointId: 'checkpoint', gatedToolCalls: [] } as unknown as RunApprovalRequest;

        approvals = {
          approve: sandbox.stub().resolves(request),
          reject: sandbox.stub().resolves(request),
          assertVoiceChildApprovalAuthority: sandbox.stub().resolves()
        };
        (service as unknown as { runApprovalService: typeof approvals }).runApprovalService = approvals;
        runRepository.getById.resolves(child);
        runRepository.update.resolves(child);
        runExecutionSnapshotRepository.getByRunId.resolves({ runId: 'child', input: { runId: 'child' } } as unknown as RunExecutionSnapshot);
        runEventSequenceGenerator.next.resolves(1);
      });
      const decide = () => decision === 'approved'
        ? service.approveRunApproval('child', 'request', 'owner', audit)
        : service.rejectRunApproval('child', 'request', 'owner', audit);

      it('rechecks canonical child authority after persistence and before dispatch', async () => {
        await decide();

        sinon.assert.calledOnceWithExactly(approvals.assertVoiceChildApprovalAuthority, 'child', 'request', 'owner', decision, authority);
        sinon.assert.callOrder(runRepository.update, approvals.assertVoiceChildApprovalAuthority, runOrchestrator.dispatchRun);
        sinon.assert.calledOnceWithExactly(decision === 'approved' ? approvals.approve : approvals.reject,
          'child', 'request', 'owner', audit);
      });

      for (const state of ['completed', 'failed', 'cancelled', 'cancelling'] as const)
        it(`uses the merged ${state} Run instead of dispatching its cached pre-decision state`, async () => {
          runRepository.update.resolves({
            ...child,
            ...(state === 'cancelling'
              ? { cancelRequestedAt: new Date() } : { status: state })
          });

          await expect(decide()).to.be.rejectedWith('child task is no longer accepting');
          sinon.assert.notCalled(runOrchestrator.dispatchRun);
          sinon.assert.notCalled(approvals.assertVoiceChildApprovalAuthority);
        });

      it('does not dispatch when a hold, correction or cancellation wins the final authority check', async () => {
        approvals.assertVoiceChildApprovalAuthority.rejects(new Error('Voice child approval authority changed'));

        await expect(decide()).to.be.rejectedWith('Voice child approval authority changed');
        sinon.assert.notCalled(runOrchestrator.dispatchRun);
      });

      it('does not persist or dispatch when the canonical commit refuses stale authority', async () => {
        (decision === 'approved' ? approvals.approve : approvals.reject).rejects(new Error('Voice child approval authority changed'));

        await expect(decide()).to.be.rejectedWith('Voice child approval authority changed');
        sinon.assert.notCalled(runRepository.update);
        sinon.assert.notCalled(runOrchestrator.dispatchRun);
      });
    });
  }

  for (const decision of ['approved', 'rejected'] as const)
    for (const state of [
      { status: 'running', cancelRequestedAt: new Date() },
      { status: 'cancelled' }, { status: 'completed' }, { status: 'failed' },
    ] as const)
      it(`does not record ${decision} consent after ${state.status}${'cancelRequestedAt' in state ? ' cancellation was requested' : ''}`, async () => {
        runRepository.getById.resolves({ id: 'run-1', userId: 'user-1', ...state } as Run);
        const approvals = { approve: sandbox.stub(), reject: sandbox.stub() };
        (service as unknown as { runApprovalService: Pick<RunApprovalService, 'approve' | 'reject'> }).runApprovalService = approvals;

        const deciding = decision === 'approved'
          ? service.approveRunApproval('run-1', 'approval-1', 'user-1')
          : service.rejectRunApproval('run-1', 'approval-1', 'user-1');

        await expect(deciding).to.be.rejectedWith('Run approval is unavailable after cancellation or completion');

        sinon.assert.notCalled(approvals.approve);
        sinon.assert.notCalled(approvals.reject);
        sinon.assert.notCalled(runExecutionSnapshotRepository.getByRunId);
        sinon.assert.notCalled(runEventRepository.append);
        sinon.assert.notCalled(runRepository.update);
        sinon.assert.notCalled(runOrchestrator.dispatchRun);
      });

  for (const decision of ['approved', 'rejected'] as const)
    it(`publishes ${decision} tool progress before dispatch with resumed event sequencing`, async () => {
      const run = {
        id: "run-1",
        userId: "user-1",
        conversationId: "conversation-1",
        status: "running",
        statusDetail: "waiting_for_approval",
        updatedAt: new Date(),
      } as any;
      const snapshot = {
        runId: "run-1",
        input: { runId: "run-1" },
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any;
      const approvalRequest = {
        id: "approval-1",
        runId: "run-1",
        userId: "user-1",
        checkpointId: "checkpoint-1",
        approvalBatchHash: "batch-hash",
        gatedToolCalls: [{ providerCallId: 'gated-call' }],
        status: decision,
        summary: "Approve tool execution",
        createdAt: new Date(),
      } as any;

      runRepository.getById.resolves(run);
      let releaseSnapshot!: () => void;

      runExecutionSnapshotRepository.getByRunId.callsFake(() => new Promise(resolve => {
        releaseSnapshot = () => resolve(snapshot);
      }));
      runEventRepository.list.resolves([
        { runId: "run-1", sequence: 2 } as any,
        { runId: "run-1", sequence: 6 } as any,
        { runId: "run-1", sequence: 4 } as any,
      ]);
      if (decision === 'approved')
        runEventRepository.getLatestSequence = sandbox.stub<[string], Promise<number>>().resolves(6);

      runEventSequenceGenerator.next.resolves(7);
      runOrchestrator.dispatchRun.resolves({} as any);
      const lifecycle = {
        publish: sandbox.stub().resolves(),
        publishCheckpointResults: sandbox.stub().resolves(),
        recover: sandbox.stub()
      } satisfies RunToolInvocationLifecycle;

      (service as unknown as { invocationLifecycle: RunToolInvocationLifecycle }).invocationLifecycle = lifecycle;
      (service as any).runApprovalService = {
        approve: sandbox.stub().resolves(approvalRequest),
        reject: sandbox.stub().resolves(approvalRequest),
      };

      const deciding = decision === 'approved'
        ? service.approveRunApproval("run-1", "approval-1", "user-1")
        : service.rejectRunApproval("run-1", "approval-1", "user-1");

      await new Promise<void>(resolve => setImmediate(resolve));

      sinon.assert.calledOnce(runExecutionSnapshotRepository.getByRunId);
      if (decision === 'approved') {
        sinon.assert.calledOnceWithExactly(runEventRepository.getLatestSequence!, 'run-1');
        sinon.assert.notCalled(runEventRepository.list);
      } else {
        sinon.assert.calledOnce(runEventRepository.list);
      }
      sinon.assert.notCalled(runRepository.update);
      sinon.assert.notCalled(runOrchestrator.dispatchRun);
      releaseSnapshot();

      await deciding;

      sinon.assert.calledOnceWithExactly(runEventSequenceGenerator.initialize, "run-1", 6);
      sinon.assert.calledOnce(runEventSequenceGenerator.next);
      sinon.assert.calledWithMatch(runEventRepository.append, {
        runId: "run-1",
        sequence: 7,
        type: `approval.${decision}`,
      });
      sinon.assert.calledOnceWithExactly(lifecycle.publish, 'run-1', ['gated-call'], decision);
      sinon.assert.callOrder(runEventRepository.append, lifecycle.publish, runOrchestrator.dispatchRun);
      sinon.assert.calledOnceWithExactly(runOrchestrator.dispatchRun, snapshot.input, {
        dispatchClass: "interactive",
        approvalRequestId: "approval-1",
      });
    });

  it('publishes the committed approval event without allocating or appending a second one', async () => {
    const run = { id: 'run-1', userId: 'owner', status: 'running', statusDetail: 'waiting_for_approval' } as Run;
    const decisionEvent = {
      id: 'stored', runId: run.id, sequence: 8, type: 'approval.approved',
      payload: { approvalRequestId: 'request' }, createdAt: new Date(),
    };
    runRepository.getById.resolves(run);
    runRepository.update.resolves(run);
    runExecutionSnapshotRepository.getByRunId.resolves({ input: { runId: run.id } } as never);
    runEventRepository.list.resolves([]);
    Object.assign(executionApprovals, { approve: sandbox.stub().resolves({
      id: 'request', runId: run.id, gatedToolCalls: [], decisionEvent,
    }) });
    await service.approveRunApproval(run.id, 'request', run.userId);
    sinon.assert.notCalled(runEventSequenceGenerator.next);
    sinon.assert.notCalled(runEventRepository.append);
    sinon.assert.calledOnceWithExactly(runEventBus.publish, decisionEvent);
    sinon.assert.calledOnceWithExactly(runRecoveryProjectionService.applyEvent, run, decisionEvent);
    sinon.assert.callOrder(runEventBus.publish, runOrchestrator.dispatchRun);
  });

  for (const fresh of [false, true]) {
    it(`expands only implicit tools for a delegated Run with no tool selection (fresh=${fresh})`, async () => {
      const names = sandbox.stub().withArgs('implicit').returns(new Set(['lookup']));
      Object.assign(service, {
        toolCatalog: { names },
        scopes: { resolve: async () => ({ ...PERSONAL_CONTEXT_SCOPE, fresh }) },
      });
      conversationRepository.getConversationById.resolves({
        id: 'conversation-1', userId: 'user-1', model: 'gpt-5.4', title: 'Chat', delegation: { enabled: true },
      });
      runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
      runOrchestrator.dispatchRun.resolves({});
      await service.createRun({
        userId: 'user-1', conversationId: 'conversation-1', content: [{ type: 'text', text: 'Hello' }],
      });
      sinon.assert.calledOnceWithExactly(names, 'implicit');
      expect(runOrchestrator.dispatchRun.firstCall.args[0].tools).to.deep.include({ name: 'lookup' });
    });
  }

  for (const source of ['conversation', 'assistant', 'assistant request', 'schedule request', 'personal request']) {
    it(`accepts explicit-only tools only with a personal per-run request (source=${source})`, async () => {
      const selected = [{ name: 'lookup' }, { name: 'dynamic' }, { name: 'panel' }, { name: ' render_panel ' }];
      const assistantBound = source.startsWith('assistant');
      const names = (kind = 'all') => new Set(kind === 'implicit' ? ['lookup'] : ['lookup', 'panel', 'render_panel']);
      Object.assign(service, { toolCatalog: { names } });

      conversationRepository.getConversationById.resolves({
        id: 'conversation-1', userId: 'user-1', model: 'gpt-5.4', title: 'Chat',
        assistantId: assistantBound ? 'assistant-1' : undefined,
        tools: source === 'conversation' ? selected : undefined,
      });
      assistantService.getAssistantForUser.resolves({
        id: 'assistant-1', name: 'Assistant', description: '', model: 'gpt-5.4',
        instructions: 'Be helpful', createdAt: new Date().toISOString(), createdBy: 'user-1', tools: selected,
      });
      runIntakePolicy.evaluateInteractiveDispatch.resolves({ action: 'dispatch', dispatchClass: 'interactive' });
      runOrchestrator.dispatchRun.resolves({});

      await service.createRun({
        userId: 'user-1', conversationId: 'conversation-1', content: [{ type: 'text', text: 'Hello' }],
        tools: source.endsWith('request') ? selected : undefined,
        origin: source === 'schedule request' ? 'schedule' : 'interactive',
      });

      const expected = source === 'personal request' ? selected : selected.slice(0, 2);
      expect(runExecutionSnapshotRepository.save.firstCall.args[1].tools).to.deep.equal(expected);
      expect(runOrchestrator.dispatchRun.firstCall.args[0].tools).to.deep.equal(expected);
    });
  }

  it("propagates assistant tools into the dispatched run when the conversation is assistant-bound", async () => {
    const assistantTools = [{ name: "search" }];

    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      userId: "user-1",
      model: "gpt-5.4",
      assistantId: "assistant-1",
    } as any);
    assistantService.getAssistantForUser.resolves({
      id: "assistant-1",
      name: "Assistant",
      description: "",
      model: "gpt-5.4",
      instructions: "Be helpful",
      createdAt: new Date().toISOString(),
      tools: assistantTools,
    } as any);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({
      action: "dispatch",
      dispatchClass: "interactive",
    } as any);
    runOrchestrator.dispatchRun.resolves({} as any);

    await service.createRun({
      userId: "user-1",
      conversationId: "conversation-1",
      content: [{ type: "text", text: "Hello" }] as any,
    });

    const snapshot = runExecutionSnapshotRepository.save.getCall(0).args[1] as any;

    expect(snapshot.tools).to.deep.equal(assistantTools);

    const dispatchInput = runOrchestrator.dispatchRun.getCall(0).args[0] as any;

    expect(dispatchInput.tools).to.deep.equal(assistantTools);
  });

  it("does not mutate cached conversation history when Run preparation fails", async () => {
    const cachedHistory = [
      {
        id: "message-1",
        conversationId: "conversation-1",
        role: "assistant",
        content: [{ type: "text", text: "Existing" }],
        timestamp: new Date(),
      }
    ] as any[];

    messageRepository.getMessages.resolves(cachedHistory);
    messageContextService.trimToContextLimit.rejects(new Error("context rejected"));

    let failure: unknown;

    try {
      await service.createRun({
        userId: "user-1",
        conversationId: "conversation-1",
        execution: { context: { mode: "disabled" } },
        content: [{ type: "text", text: "Unsaved" }] as any,
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error);
    expect(cachedHistory).to.have.length(1);
    expect(cachedHistory[0]?.id).to.equal("message-1");
    sinon.assert.notCalled(messageRepository.save);
  });

  it("preserves an explicit empty tool selection instead of inheriting Assistant tools", async () => {
    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      userId: "user-1",
      model: "gpt-5.4",
      assistantId: "assistant-1",
    } as any);
    assistantService.getAssistantForUser.resolves({
      id: "assistant-1",
      name: "Assistant",
      description: "",
      model: "gpt-5.4",
      instructions: "Be helpful",
      createdAt: new Date().toISOString(),
      tools: [{ name: "search" }],
    } as any);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({
      action: "dispatch",
      dispatchClass: "interactive",
    } as any);
    runOrchestrator.dispatchRun.resolves({} as any);

    await service.createRun({
      userId: "user-1",
      conversationId: "conversation-1",
      content: [{ type: "text", text: "Hello" }] as any,
      tools: [],
    });

    const snapshot = runExecutionSnapshotRepository.save.getCall(0).args[1] as any;

    expect(snapshot.tools).to.deep.equal([]);

    const dispatchInput = runOrchestrator.dispatchRun.getCall(0).args[0] as any;

    expect(dispatchInput.tools).to.deep.equal([]);
  });

  it("fails before persistence when an Assistant-bound Conversation loses its Assistant", async () => {
    conversationRepository.getConversationById.resolves({
      id: "conversation-1",
      userId: "user-1",
      model: "gpt-5.4",
      assistantId: "missing-assistant",
    } as any);
    assistantService.getAssistantForUser.resolves(null);

    let failure: unknown;

    try {
      await service.createRun({
        userId: "user-1",
        conversationId: "conversation-1",
        content: [{ type: "text", text: "Hello" }] as any,
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AppError);
    expect((failure as AppError).code).to.equal("run_assistant_unavailable");
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it("uses assistant instructions and appends memories when no conversation instructions exist", async () => {
    const conversation = {
      id: "conversation-1",
      userId: "user-1",
      model: "gpt-5.4",
      assistantId: "assistant-1",
    } as any;

    conversationRepository.getConversationById.resolves(conversation);
    const assistant = {
      id: "assistant-1",
      name: "Assistant",
      description: "",
      model: "gpt-5.4",
      instructions: "act like a cat",
      createdAt: new Date().toISOString(),
      tools: [],
    } as any;

    assistantService.getAssistantForUser.resolves(assistant);
    instructionResolver.resolve.resolves("act like a cat");
    memoryContextAppService.composeInstructions.resolves("act like a cat\n<memory>Saved fact</memory>");
    runIntakePolicy.evaluateInteractiveDispatch.resolves({
      action: "dispatch",
      dispatchClass: "interactive",
    } as any);
    runOrchestrator.dispatchRun.resolves({} as any);

    await service.createRun({
      userId: "user-1",
      conversationId: "conversation-1",
      content: [{ type: "text", text: "Hello" }] as any,
    });

    sinon.assert.calledOnceWithExactly(
      instructionResolver.resolve,
      {
        userId: "user-1",
        conversationId: "conversation-1",
        renderedPrompt: undefined,
        explicitInstructions: undefined,
        resolvedConversation: conversation,
        resolvedAssistant: assistant,
      },
    );
    sinon.assert.calledOnceWithExactly(
      memoryContextAppService.composeInstructions,
      "user-1",
      "act like a cat", PERSONAL_CONTEXT_SCOPE,
      { includeLearned: true, conversationId: "conversation-1", identityQuery: "Hello" });
    sinon.assert.calledWithExactly(metricsService.incrementModelRequest, "gpt-5.4");

    const executionSnapshot = runExecutionSnapshotRepository.save.getCall(0).args[1] as any;

    expect(executionSnapshot.instructions).to.equal("act like a cat");
    expect(executionSnapshot.memoryContextRange?.claims).to.have.length(1);

    const dispatchInput = runOrchestrator.dispatchRun.getCall(0).args[0] as any;

    expect(dispatchInput.instructions).to.equal("act like a cat");
  });

  it("snapshots project association with resolved instructions and memory before dispatch", async () => {
    const conversation = {
      id: "conversation-1",
      title: "Project chat",
      userId: "user-1",
      model: "gpt-5.4",
      assistantId: "assistant-1",
      projectId: "project-1",
    };

    conversationRepository.getConversationById.resolves(conversation);
    const assistant = {
      id: "assistant-1",
      name: "Assistant",
      description: "",
      model: "gpt-5.4",
      instructions: "Assistant and project context",
      createdAt: new Date().toISOString(),
      createdBy: "user-1",
      tools: [],
    };

    assistantService.getAssistantForUser.resolves(assistant);
    instructionResolver.resolve.resolves("Assistant and project context");
    memoryContextAppService.composeInstructions.resolves("Assistant and project context\n<memory>Saved fact</memory>");
    runIntakePolicy.evaluateInteractiveDispatch.resolves({
      action: "dispatch",
      dispatchClass: "interactive",
    });
    runOrchestrator.dispatchRun.resolves({});

    await service.createRun({
      userId: "user-1",
      conversationId: "conversation-1",
      content: [{ type: "text", text: "Hello" }],
    });

    sinon.assert.calledOnceWithExactly(
      instructionResolver.resolve,
      {
        userId: "user-1",
        conversationId: "conversation-1",
        renderedPrompt: undefined,
        explicitInstructions: undefined,
        resolvedConversation: conversation,
        resolvedAssistant: assistant,
      },
    );
    sinon.assert.calledOnceWithExactly(
      memoryContextAppService.composeInstructions,
      "user-1",
      "Assistant and project context", PERSONAL_CONTEXT_SCOPE,
      { includeLearned: true, conversationId: "conversation-1", identityQuery: "Hello" });
    sinon.assert.calledWithExactly(metricsService.incrementModelRequest, "gpt-5.4");

    const executionSnapshot = runExecutionSnapshotRepository.save.getCall(0).args[1];

    expect(runRepository.saveWithTrigger.firstCall.args[0].projectId).to.equal("project-1");
    expect(executionSnapshot.conversationSnapshot?.projectId).to.equal("project-1");
    expect(executionSnapshot.instructions).to.equal("Assistant and project context");
    expect(executionSnapshot.memoryContextRange?.claims).to.have.length(1);

    const dispatchInput = runOrchestrator.dispatchRun.getCall(0).args[0];

    expect(dispatchInput.instructions).to.equal("Assistant and project context");
  });

  it('leaves no read/activity effects or dispatch when project membership changes during preparation', async () => {
    runRepository.saveWithTrigger.rejects(new AppError(409, 'Conversation moved'));

    await expect(service.createRun({
      userId: 'user-1', conversationId: 'conversation-1',
      content: [{ type: 'text', text: 'Hello' }],
    })).to.be.rejectedWith('Conversation moved');

    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(conversationActivityService.recordMessageActivity);
    sinon.assert.notCalled(conversationReadStateService.recordImplicitReadForConversationOwner);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it('reads owned pending approval without rebuilding recovery and retains media resolution', async () => {
    const approval = { approvalRequestId: 'request', status: 'pending', gatedToolCalls: [] };
    const getPendingApprovalForRun = sandbox.stub().resolves(approval);

    (service as any).runApprovalService = { getPendingApprovalForRun };
    runRepository.getById.resolves({ id: 'run', userId: 'owner' } as any);

    expect(await service.getPendingRunApproval('run', 'owner')).to.deep.equal(approval);

    sinon.assert.calledOnceWithExactly(getPendingApprovalForRun, 'run');
    sinon.assert.calledOnceWithExactly(contentMediaService.resolveStructuredMedia, approval, 'delivery', 'owner');
    sinon.assert.notCalled(runRecoverySnapshotService.getSnapshot);
    sinon.assert.notCalled(runExecutionSnapshotRepository.getByRunId);
    sinon.assert.notCalled(runEventRepository.list);
  });

  it('does not expose focused approval state for an absent or differently owned Run', async () => {
    const getPendingApprovalForRun = sandbox.stub().resolves({ status: 'pending' });

    (service as any).runApprovalService = { getPendingApprovalForRun };
    runRepository.getById.onFirstCall().resolves(null);
    runRepository.getById.onSecondCall().resolves({ id: 'run', userId: 'other' } as any);

    expect(await service.getPendingRunApproval('run', 'owner')).to.be.null;
    expect(await service.getPendingRunApproval('run', 'owner')).to.be.null;
    sinon.assert.notCalled(getPendingApprovalForRun);
    sinon.assert.notCalled(contentMediaService.resolveStructuredMedia);
  });


  function guiDeliveryRun(status: Run['status'] = 'completed'): Run {
    return { id: 'run-1', userId: 'user-1', conversationId: 'conversation-1', triggerMessageId: 'trigger',
      resultMessageId: 'gui-message', status, engineType: 'native', createdAt: new Date(0), updatedAt: new Date(0) };
  }

  function guiDeliveryInvocation(): ToolInvocationContentItem {
    return { type: 'tool_invocation', toolId: 'workspace', toolInvocationId: 'gui-invocation', contentItemId: 'gui-content',
      functionName: 'workspace_gui_get_vnc_password', status: 'completed', displayArguments: { value: { workspaceId: 'workspace' } },
      displayResult: { value: { text: 'private-gui-result', media: { type: 'image', mediaId: 'private-image' } },
        redactions: [{ path: 'private-gui-result', reason: 'private-gui-result' }] } };
  }

  function assertGuiDelivery(value: unknown): void {
    expect(JSON.stringify(value)).to.contain('sensitive_tool_result_withheld');
    expect(JSON.stringify(value)).not.to.contain('private-gui-result');
    expect(JSON.stringify(value)).not.to.contain('private-image');
  }

  function assertInvocationOnlyMediaFixture(content: ContentItem[]): asserts content is ToolInvocationContentItem[] {
    if (!content.every(item => item.type === 'tool_invocation'))
      throw new Error('GUI media fixture requires only tool invocation content');
  }

  function guiDeliveryController(): RunsController {
    return new RunsController(executionConfig, service, runEventBus, loggerService,
      { register: sandbox.stub().returns(() => {}) },
      { recordAppendCompleted: sandbox.stub(), getAppendCompletedAt: sandbox.stub().returns(undefined) });
  }

  it('rechecks answer sources on replay, recovery and result reads without persisting titles', async () => {
    const source = { conversationId: 'original', messageId: 'earlier', title: 'Earlier discussion' };
    const message = { id: 'answer', conversationId: 'discussion', role: 'assistant', content: [] };
    const event: RunEvent = { id: 'event', runId: 'turn', sequence: 7, type: 'run.completed',
      createdAt: new Date(0), payload: { resultMessageId: message.id, message: {
        ...message, conversationSources: [{ ...source, title: 'Obsolete title' }],
      } } };
    executionConfig.getOptionalBoolean.withArgs('conversationRecall.enabled').returns(true);
    runRepository.getById.resolves({ id: 'turn', conversationId: 'discussion', userId: 'owner',
      resultMessageId: message.id, status: 'completed' } as never);
    messageRepository.getMessage.resolves(message as never);
    contentMediaService.resolveStructuredMedia.callsFake(async value => value);
    getRunSources.resolves([source]);
    runRecoverySnapshotService.getSnapshot.resolves({
      runId: 'turn', conversationId: 'discussion', status: 'completed',
      latestSequence: 7, resultMessageId: 'answer', partialMessage: null,
    } as RunRecoverySnapshot);
    expect(JSON.stringify(await service.getRunRecovery('turn', 'owner'))).to.contain(source.title);
    const replay = await service.resolveRunEventForDelivery(event);
    expect(JSON.stringify(replay)).to.contain(source.title).and.not.contain('Obsolete title');
    expect(JSON.stringify(await service.getRunResult('turn', 'owner'))).to.contain(source.title);
    getRunSources.resolves([]);
    expect(JSON.stringify(await service.getRunRecovery('turn', 'owner'))).not.to.contain('conversationSources');
    expect(JSON.stringify(await service.resolveRunEventForDelivery(event))).not.to.contain('conversationSources');
    expect(JSON.stringify(await service.getRunResult('turn', 'owner'))).not.to.contain('conversationSources');
    expect(JSON.stringify(event)).to.contain('Obsolete title');
    sinon.assert.notCalled(runEventRepository.append);
  });

  it('projects retained GUI invocation events before the media delivery fallback without changing the event', async () => {
    const event: RunEvent = { id: 'event', runId: 'run-1', sequence: 7, type: 'message.tool_invocation.updated',
      createdAt: new Date(0), payload: { toolInvocation: guiDeliveryInvocation() } };
    const before = JSON.stringify(event);
    contentMediaService.resolveStructuredMedia.callsFake(async value => {
      assertGuiDelivery(value);
      return value;
    });
    const result = await service.resolveRunEventForDelivery(event);
    assertGuiDelivery(result);
    expect(result).to.include({ id: event.id, sequence: event.sequence, type: event.type });
    expect(JSON.stringify(event)).to.equal(before);
    sinon.assert.notCalled(runEventRepository.append);
    sinon.assert.notCalled(messageRepository.save);
  });

  for (const type of ['message.completed', 'run.waiting_for_voice_context']) {
    it(`projects retained GUI ${type} displays before media while preserving voice fields`, async () => {
      const voice = { sessionId: 'session', taskId: 'task', contextRevision: 3, kind: 'task_result' };
      const payload = type === 'message.completed'
        ? { message: { id: 'gui-message', role: 'assistant', content: [guiDeliveryInvocation()], voice } }
        : { contentItems: [guiDeliveryInvocation()], voice };
      const event: RunEvent = { id: 'event', runId: 'run-1', sequence: 8, type, payload, createdAt: new Date(0) };
      const before = JSON.stringify(event);
      contentMediaService.resolveStructuredMedia.callsFake(async value => {
        assertGuiDelivery(value);
        return value;
      });
      const result = await service.resolveRunEventForDelivery(event);
      assertGuiDelivery(result);
      expect(JSON.stringify(result)).to.contain(JSON.stringify(voice));
      expect(JSON.stringify(event)).to.equal(before);
    });
  }

  it('delivers an owned Run result over the actual HTTP controller without resolving withheld GUI media', async () => {
    const run = guiDeliveryRun();
    const message: Message = { id: run.resultMessageId!, conversationId: run.conversationId, role: 'assistant',
      content: [guiDeliveryInvocation()], voice: { sessionId: 'session', taskId: 'task', kind: 'task_result', contextRevision: 4 } };
    const before = JSON.stringify(message);
    runRepository.getById.resolves(run);
    messageRepository.getMessage.resolves(message);
    contentMediaService.resolveContentMedia.callsFake(async content => {
      assertGuiDelivery(content);
      assertInvocationOnlyMediaFixture(content);
      return content;
    });
    const response = nodeMocksHttp.createResponse();
    const request = nodeMocksHttp.createRequest({ params: { runId: run.id }, userId: run.userId });
    await guiDeliveryController().getRunResult(request as AuthenticatedRequest, response);
    expect(response.statusCode).to.equal(200);
    const result = response._getJSONData();
    assertGuiDelivery(result);
    expect(result.message.voice).to.deep.equal(message.voice);
    expect(JSON.stringify(message)).to.equal(before);
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runRepository.update);
  });

  it('delivers owned recovery JSON after reconstruction without changing canonical partial content', async () => {
    const run = guiDeliveryRun('running');
    const snapshot: RunRecoverySnapshot = { runId: run.id, conversationId: run.conversationId, status: run.status,
      latestSequence: 31, partialMessage: { messageId: 'partial', contentItems: [guiDeliveryInvocation()],
        voice: { sessionId: 'session', taskId: 'task', kind: 'task_result', contextRevision: 4 } } };
    const before = JSON.stringify(snapshot);
    runRepository.getById.resolves(run);
    runRecoverySnapshotService.getSnapshot.resolves(snapshot);
    contentMediaService.resolveStructuredMedia.callsFake(async value => {
      assertGuiDelivery(value);
      return value;
    });
    const response = nodeMocksHttp.createResponse();
    const request = nodeMocksHttp.createRequest({ params: { runId: run.id }, userId: run.userId });
    await guiDeliveryController().getRunRecovery(request as AuthenticatedRequest, response);
    expect(response.statusCode).to.equal(200);
    const result = response._getJSONData();
    assertGuiDelivery(result);
    expect(result).to.include({ latestSequence: 31, runId: run.id });
    expect(result.partialMessage.voice).to.deep.equal(snapshot.partialMessage?.voice);
    expect(JSON.stringify(snapshot)).to.equal(before);
    sinon.assert.notCalled(runRecoveryProjectionService.refreshFromSnapshot);
    sinon.assert.notCalled(runEventRepository.append);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it('keeps unowned recovery and result requests closed before private reads or delivery media', async () => {
    runRepository.getById.resolves(guiDeliveryRun());
    expect(await service.getRunRecovery('run-1', 'other-owner')).to.be.null;
    expect(await service.getRunResult('run-1', 'other-owner')).to.be.null;
    sinon.assert.notCalled(messageRepository.getMessage);
    sinon.assert.notCalled(runRecoverySnapshotService.getSnapshot);
    sinon.assert.notCalled(contentMediaService.resolveStructuredMedia);
    sinon.assert.notCalled(contentMediaService.resolveContentMedia);
  });

  it('projects actual replay and buffered live SSE while preserving stored events and sequence order', async () => {
    const run = guiDeliveryRun();
    runRepository.getById.resolves(run);
    const replay: RunEvent = { id: 'replay', runId: run.id, sequence: 1, type: 'message.tool_invocation.updated',
      payload: { toolInvocation: guiDeliveryInvocation() }, createdAt: new Date(0) };
    const live: RunEvent = { id: 'live', runId: run.id, sequence: 2, type: 'run.completed',
      payload: { message: { id: 'gui-message', role: 'assistant', content: [guiDeliveryInvocation()] } }, createdAt: new Date(0) };
    const before = JSON.stringify([replay, live]);
    runEventRepository.list.resolves([replay]);
    const unsubscribe = sandbox.stub();
    runEventBus.subscribe.callsFake(async (_id, listener) => {
      listener(live);
      return unsubscribe;
    });
    contentMediaService.resolveStructuredMedia.callsFake(async value => {
      assertGuiDelivery(value);
      return value;
    });
    const response = nodeMocksHttp.createResponse();
    const writes: string[] = [];
    sandbox.stub(response, 'write').callsFake(value => { writes.push(String(value)); return true; });
    const request = nodeMocksHttp.createRequest({ params: { runId: run.id }, userId: run.userId });
    await guiDeliveryController().getRunEvents(request as AuthenticatedRequest, response);
    const frames = writes.filter(value => value.startsWith('id:'));
    expect(frames).to.have.length(2);
    expect(frames[0]).to.contain('id: 1\nevent: message.tool_invocation.updated');
    expect(frames[1]).to.contain('id: 2\nevent: run.completed');
    assertGuiDelivery(frames);
    expect(JSON.stringify([replay, live])).to.equal(before);
    sinon.assert.calledOnce(unsubscribe);
    sinon.assert.notCalled(runEventRepository.append);
    sinon.assert.notCalled(messageRepository.save);
  });

  it('refuses unowned SSE before subscribing or resolving retained content', async () => {
    runRepository.getById.resolves(guiDeliveryRun());
    const response = nodeMocksHttp.createResponse();
    const request = nodeMocksHttp.createRequest({ params: { runId: 'run-1' }, userId: 'other-owner' });
    await guiDeliveryController().getRunEvents(request as AuthenticatedRequest, response);
    expect(response.statusCode).to.equal(404);
    sinon.assert.notCalled(runEventBus.subscribe);
    sinon.assert.notCalled(contentMediaService.resolveStructuredMedia);
  });

  function retainedApprovalPreview(): PendingRunApproval {
    return { approvalRequestId: 'request', checkpointId: 'checkpoint', summary: 'ordinary approval', status: 'pending',
      createdAt: '2026-10-25T00:00:00.000Z', gatedToolCalls: [{ providerCallId: 'gated', toolName: 'ordinary', summary: 'approve' }],
      completedToolCalls: [{ providerCallId: 'gui-completed', toolName: 'workspace_gui_get_vnc_password', executionStatus: 'succeeded',
        displayArguments: { value: { workspaceId: 'workspace' }, redactions: [], collapsed: [] }, requestedPayloadPreview: { workspaceId: 'workspace' },
        outputPreview: { text: 'private-approval-preview', media: { type: 'image', mediaId: 'private-approval-image' } },
        errorPreview: 'private-approval-preview-error' }] };
  }

  function assertApprovalPreviewDelivery(value: unknown): void {
    expect(JSON.stringify(value)).to.contain('sensitive_tool_result_withheld');
    expect(JSON.stringify(value)).not.to.contain('private-approval-preview');
    expect(JSON.stringify(value)).not.to.contain('private-approval-image');
  }

  it('projects retained approval.required completed output/error previews through actual SSE replay before media', async () => {
    const run = guiDeliveryRun('running');
    const approval = retainedApprovalPreview();
    const replay: RunEvent = { id: 'approval-event', runId: run.id, sequence: 1, type: 'approval.required', createdAt: new Date(0),
      payload: { type: 'approval.required', approvalRequestId: approval.approvalRequestId, checkpointId: approval.checkpointId,
        summary: approval.summary, createdAt: approval.createdAt, gatedToolCalls: approval.gatedToolCalls, completedToolCalls: approval.completedToolCalls } };
    const terminal: RunEvent = { id: 'terminal', runId: run.id, sequence: 2, type: 'run.completed', createdAt: new Date(0), payload: { runId: run.id } };
    const before = JSON.stringify([replay, terminal, approval]);
    runRepository.getById.resolves(run);
    runEventRepository.list.resolves([replay]);
    runEventBus.subscribe.callsFake(async (_id, listener) => { listener(terminal); return sandbox.stub(); });
    contentMediaService.resolveStructuredMedia.callsFake(async value => {
      expect(JSON.stringify(value)).not.to.contain('private-approval-preview');
      expect(JSON.stringify(value)).not.to.contain('private-approval-image');
      return value;
    });
    const request = nodeMocksHttp.createRequest({ params: { runId: run.id }, userId: run.userId });
    const response = nodeMocksHttp.createResponse();
    const writes: string[] = [];
    sandbox.stub(response, 'write').callsFake(value => { writes.push(String(value)); return true; });
    await guiDeliveryController().getRunEvents(request as AuthenticatedRequest, response);
    const frames = writes.filter(value => value.startsWith('id:'));
    expect(frames).to.have.length(2);
    expect(frames[0]).to.contain('id: 1\nevent: approval.required');
    expect(frames[1]).to.contain('id: 2\nevent: run.completed');
    assertApprovalPreviewDelivery(frames[0]);
    const delivered = JSON.parse(frames[0].split('\ndata: ')[1].trim());
    expect(delivered.completedToolCalls[0]).not.to.have.property('errorPreview');
    expect(delivered.completedToolCalls[0]).to.include({ providerCallId: 'gui-completed', executionStatus: 'succeeded' });
    expect(delivered.gatedToolCalls).to.deep.equal(approval.gatedToolCalls);
    expect(JSON.stringify([replay, terminal, approval])).to.equal(before);
    sinon.assert.notCalled(runEventRepository.append);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it('projects the existing pending-approval contract in an owned recovery snapshot without rewriting it', async () => {
    const run = guiDeliveryRun('running');
    const approval = retainedApprovalPreview();
    const snapshot: RunRecoverySnapshot = { runId: run.id, conversationId: run.conversationId, status: run.status,
      latestSequence: 33, partialMessage: null, pendingApproval: approval };
    const before = JSON.stringify(snapshot);
    runRepository.getById.resolves(run);
    runRecoverySnapshotService.getSnapshot.resolves(snapshot);
    contentMediaService.resolveStructuredMedia.callsFake(async value => {
      assertApprovalPreviewDelivery(value);
      return value;
    });
    const request = nodeMocksHttp.createRequest({ params: { runId: run.id }, userId: run.userId });
    const response = nodeMocksHttp.createResponse();
    await guiDeliveryController().getRunRecovery(request as AuthenticatedRequest, response);
    const result = response._getJSONData();
    assertApprovalPreviewDelivery(result);
    expect(result).to.include({ latestSequence: 33, runId: run.id });
    expect(result.pendingApproval).to.include({ approvalRequestId: 'request', checkpointId: 'checkpoint', status: 'pending' });
    expect(result.pendingApproval.completedToolCalls[0]).not.to.have.property('errorPreview');
    expect(JSON.stringify(snapshot)).to.equal(before);
    sinon.assert.notCalled(runRecoveryProjectionService.refreshFromSnapshot);
    sinon.assert.notCalled(runEventRepository.append);
  });

  it('projects fresh pending approval merged into owned recovery HTTP JSON before media without changing either source', async () => {
    const run = guiDeliveryRun('running');
    const approval = retainedApprovalPreview();
    const snapshot: RunRecoverySnapshot = { runId: run.id, conversationId: run.conversationId, status: run.status,
      latestSequence: 34, partialMessage: null };
    const snapshotBefore = JSON.stringify(snapshot);
    const approvalBefore = JSON.stringify(approval);
    expect(snapshot).not.to.have.property('pendingApproval');
    runRepository.getById.resolves(run);
    runRecoverySnapshotService.getSnapshot.resolves(snapshot);
    executionApprovals.getPendingApprovalForRun.resolves(approval);
    contentMediaService.resolveStructuredMedia.callsFake(async value => {
      assertApprovalPreviewDelivery(value);
      expect(JSON.stringify(snapshot)).to.equal(snapshotBefore);
      expect(JSON.stringify(approval)).to.equal(approvalBefore);
      return value;
    });
    const request = nodeMocksHttp.createRequest({ params: { runId: run.id }, userId: run.userId });
    const response = nodeMocksHttp.createResponse();
    await guiDeliveryController().getRunRecovery(request as AuthenticatedRequest, response);
    expect(response.statusCode).to.equal(200);
    const result = response._getJSONData();
    assertApprovalPreviewDelivery(result);
    expect(result).to.include({ runId: run.id, conversationId: run.conversationId, status: run.status, latestSequence: 34 });
    expect(result.pendingApproval).to.include({ approvalRequestId: approval.approvalRequestId,
      checkpointId: approval.checkpointId, summary: approval.summary, status: approval.status, createdAt: approval.createdAt });
    expect(result.pendingApproval.gatedToolCalls).to.deep.equal(approval.gatedToolCalls);
    expect(result.pendingApproval.completedToolCalls[0]).to.include({ providerCallId: 'gui-completed',
      toolName: 'workspace_gui_get_vnc_password', executionStatus: 'succeeded' });
    expect(result.pendingApproval.completedToolCalls[0]).not.to.have.property('errorPreview');
    expect(JSON.stringify(snapshot)).to.equal(snapshotBefore);
    expect(snapshot).not.to.have.property('pendingApproval');
    expect(JSON.stringify(approval)).to.equal(approvalBefore);
    sinon.assert.calledOnceWithExactly(runRecoverySnapshotService.getSnapshot, run);
    sinon.assert.calledOnceWithExactly(executionApprovals.getPendingApprovalForRun, run.id);
    sinon.assert.calledOnce(contentMediaService.resolveStructuredMedia);
    expect(contentMediaService.resolveStructuredMedia.firstCall.args[1]).to.equal('delivery');
    sinon.assert.notCalled(runRecoveryProjectionService.refreshFromSnapshot);
    sinon.assert.notCalled(runEventRepository.append);
    sinon.assert.notCalled(runRepository.save);
    sinon.assert.notCalled(runRepository.update);
    if (!runRepository.resumeInterruptedRun)
      throw new Error('Run repository fixture requires the resumeInterruptedRun stub');
    sinon.assert.notCalled(runRepository.resumeInterruptedRun);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runExecutionSnapshotRepository.deleteByRunId);
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(messageRepository.updateContent);
    sinon.assert.notCalled(continuations.save);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it('projects inline pending-approval results in an owned Run result while preserving ordinary outer output', async () => {
    const run = guiDeliveryRun();
    const item: ToolInvocationContentItem = { ...guiDeliveryInvocation(), functionName: 'workspace_exec',
      displayResult: { value: 'ordinary result' }, pendingApproval: retainedApprovalPreview() };
    const message: Message = { id: run.resultMessageId!, role: 'assistant', conversationId: run.conversationId, content: [item] };
    const before = JSON.stringify(message);
    runRepository.getById.resolves(run);
    messageRepository.getMessage.resolves(message);
    contentMediaService.resolveContentMedia.callsFake(async value => {
      assertApprovalPreviewDelivery(value);
      assertInvocationOnlyMediaFixture(value);
      return value;
    });
    const request = nodeMocksHttp.createRequest({ params: { runId: run.id }, userId: run.userId });
    const response = nodeMocksHttp.createResponse();
    await guiDeliveryController().getRunResult(request as AuthenticatedRequest, response);
    const result = response._getJSONData();
    assertApprovalPreviewDelivery(result);
    expect(result.message.content[0].displayResult).to.deep.equal({ value: 'ordinary result' });
    expect(result.message.content[0].pendingApproval.completedToolCalls[0]).not.to.have.property('errorPreview');
    expect(JSON.stringify(message)).to.equal(before);
    sinon.assert.notCalled(messageRepository.save);
  });

  it('projects the typed pending-approval read contract before media and retains the owner guard', async () => {
    const run = guiDeliveryRun('running');
    const approval = retainedApprovalPreview();
    const before = JSON.stringify(approval);
    runRepository.getById.resolves(run);
    executionApprovals.getPendingApprovalForRun.resolves(approval);
    contentMediaService.resolveStructuredMedia.callsFake(async value => {
      assertApprovalPreviewDelivery(value);
      return value;
    });
    const result = await service.getPendingRunApproval(run.id, run.userId);
    assertApprovalPreviewDelivery(result);
    expect(result?.completedToolCalls?.[0]).not.to.have.property('errorPreview');
    expect(JSON.stringify(approval)).to.equal(before);
    executionApprovals.getPendingApprovalForRun.resetHistory();
    contentMediaService.resolveStructuredMedia.resetHistory();
    expect(await service.getPendingRunApproval(run.id, 'other-owner')).to.be.null;
    sinon.assert.notCalled(executionApprovals.getPendingApprovalForRun);
    sinon.assert.notCalled(contentMediaService.resolveStructuredMedia);
  });
});
