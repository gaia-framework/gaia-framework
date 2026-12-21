import { ContextScopeResolverImpl } from '../projects/ContextScopeResolverImpl.js';
import { personalContextScopes } from '../projects/PersonalContextScopes.test.fixture.js';
import type { ConfigService } from '@gaia-framework/config';
import type { LLMProviderRegistry } from '../../../domain/ports/ai/llm/LLMProviderRegistry.js';
import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
use(chaiAsPromised);
import sinon from "sinon";
import { v5 as uuidv5 } from "uuid";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import { TaskExecution } from "../../../domain/models/tasks/TaskExecution.js";
import { ConversationRepositoryImpl } from "../../../infrastructure/persistence/repositories/conversations/ConversationRepositoryImpl.js";
import { MessageRepositoryImpl } from "../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js";
import { RunEventRepositoryImpl } from "../../../infrastructure/persistence/repositories/runs/RunEventRepositoryImpl.js";
import { RunExecutionSnapshotRepositoryImpl } from "../../../infrastructure/persistence/repositories/runs/RunExecutionSnapshotRepositoryImpl.js";
import { RunRepositoryImpl } from "../../../infrastructure/persistence/repositories/runs/RunRepositoryImpl.js";
import { TelemetryMetricsService } from "../../../infrastructure/services/telemetry/TelemetryMetricsService.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { MessageContextService } from "../../../domain/services/chat/MessageContextService.js";
import ModelServiceImpl from "../../../domain/services/models/ModelServiceImpl.js";
import { InMemoryRunEventBus } from "../../../infrastructure/events/run-events/InMemoryRunEventBus.js";
import { InMemoryRunEventSequenceGenerator } from "../../../infrastructure/events/run-events/InMemoryRunEventSequenceGenerator.js";
import { ConfigDrivenRunIntakePolicy } from "../../../infrastructure/services/runs/intake/ConfigDrivenRunIntakePolicy.js";
import { InMemoryRunOrchestrator } from "../../../infrastructure/orchestration/InMemoryRunOrchestrator.js";
import type { InstructionResolver } from '../instructions/InstructionResolver.js';
import { ScheduledRunDispatchService } from "./ScheduledRunDispatchService.js";
import { ConversationActivityService } from "../../../domain/services/conversations/ConversationActivityService.js";

describe("ScheduledRunDispatchService", () => {
  const TRIGGER_MESSAGE_NAMESPACE = "5bc87767-ae90-46fb-81b3-1092f9cebd75";
  let runRepository: sinon.SinonStubbedInstance<RunRepositoryImpl>;
  let runEventRepository: sinon.SinonStubbedInstance<RunEventRepositoryImpl>;
  let runExecutionSnapshotRepository: sinon.SinonStubbedInstance<RunExecutionSnapshotRepositoryImpl>;
  let messageRepository: sinon.SinonStubbedInstance<MessageRepositoryImpl>;
  let conversationRepository: sinon.SinonStubbedInstance<ConversationRepositoryImpl>;
  let runOrchestrator: sinon.SinonStubbedInstance<InMemoryRunOrchestrator>;
  let modelService: sinon.SinonStubbedInstance<ModelServiceImpl>;
  let instructionResolver: sinon.SinonStubbedInstance<InstructionResolver>;
  let messageContextService: sinon.SinonStubbedInstance<MessageContextService>;
  let runEventBus: sinon.SinonStubbedInstance<InMemoryRunEventBus>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let metricsService: sinon.SinonStubbedInstance<TelemetryMetricsService>;
  let runEventSequenceGenerator: sinon.SinonStubbedInstance<InMemoryRunEventSequenceGenerator>;
  let runIntakePolicy: sinon.SinonStubbedInstance<ConfigDrivenRunIntakePolicy>;
  let conversationActivityService: sinon.SinonStubbedInstance<ConversationActivityService>;
  let service: ScheduledRunDispatchService;
  let scopes: sinon.SinonStubbedInstance<ContextScopeResolverImpl>;
  let configValues: Record<string, unknown>;
  let config: ConfigService;
  let providers: LLMProviderRegistry;
  let getProvider: sinon.SinonStub;

  const task: TaskDefinition = {
    id: "task-1",
    userId: "user-1",
    triggerType: "schedule",
    executionMode: "run",
    status: "active",
    originConversationId: "conv-1",
    conversationRoutingPolicy: "dedicated_conversation",
    deliveryChannels: ["conversation"],
    schedule: {
      recurrenceRule: "0 * * * *",
      timezone: "UTC",
    },
    payload: {
      kind: "run",
      content: [{ type: "text", text: "Generate a status brief" }],
      instructions: "Stay concise",
      providerStreamingEnabled: true,
    },
    nextTriggerAt: new Date("2026-03-25T12:00:00.000Z"),
    createdAt: new Date("2026-03-25T11:00:00.000Z"),
    updatedAt: new Date("2026-03-25T11:00:00.000Z"),
  };

  const execution: TaskExecution = {
    id: "execution-1",
    taskDefinitionId: "task-1",
    userId: "user-1",
    executionMode: "run",
    status: "running",
    scheduledFor: new Date("2026-03-25T12:00:00.000Z"),
    startedAt: new Date("2026-03-25T12:00:01.000Z"),
    createdAt: new Date("2026-03-25T12:00:01.000Z"),
    updatedAt: new Date("2026-03-25T12:00:01.000Z"),
    deliveryChannels: ["conversation"],
  };

  beforeEach(() => {
    runRepository = sinon.createStubInstance(RunRepositoryImpl);
    runRepository.saveWithTrigger.callsFake(async (_run, trigger) => trigger);
    runRepository.getById.resolves(null);
    runRepository.update.callsFake(async (run) => run);

    runEventRepository = sinon.createStubInstance(RunEventRepositoryImpl);
    runEventRepository.append.resolves();

    runExecutionSnapshotRepository = sinon.createStubInstance(RunExecutionSnapshotRepositoryImpl);
    runExecutionSnapshotRepository.save.resolves();

    messageRepository = sinon.createStubInstance(MessageRepositoryImpl);
    messageRepository.save.callsFake(async (message) => message);
    messageRepository.getMessage.resolves(null);

    conversationRepository = sinon.createStubInstance(ConversationRepositoryImpl);
    conversationRepository.getConversationById.resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-4o",
      title: "Scheduled task thread",
    });

    runOrchestrator = sinon.createStubInstance(InMemoryRunOrchestrator);
    runOrchestrator.dispatchRun.resolves({ executionId: "engine-1" });

    modelService = sinon.createStubInstance(ModelServiceImpl);
    modelService.resolveModel.resolves("gpt-4o");

    instructionResolver = {
      resolve: sinon.stub().callsFake(async ({ explicitInstructions }) => explicitInstructions ?? undefined),
    } as unknown as sinon.SinonStubbedInstance<InstructionResolver>;

    messageContextService = sinon.createStubInstance(MessageContextService);
    messageContextService.trimToContextLimit.callsFake(async (_userId, history) => history);


    runEventBus = sinon.createStubInstance(InMemoryRunEventBus);
    runEventBus.publish.resolves();

    loggerService = sinon.createStubInstance(WinstonLoggerService);

    metricsService = sinon.createStubInstance(TelemetryMetricsService);
    conversationActivityService = {
      recordMessageActivity: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ConversationActivityService>;

    runEventSequenceGenerator = sinon.createStubInstance(InMemoryRunEventSequenceGenerator);
    runEventSequenceGenerator.initialize.resolves();
    runEventSequenceGenerator.next.onFirstCall().resolves(1);
    runEventSequenceGenerator.next.onSecondCall().resolves(2);
    runEventSequenceGenerator.clear.resolves();

    runIntakePolicy = sinon.createStubInstance(ConfigDrivenRunIntakePolicy);
    runIntakePolicy.evaluateInteractiveDispatch.resolves({
      action: "dispatch",
      dispatchClass: "interactive",
    });

    configValues = { 'toolApprovals.providerContinuationEncryptionKey': 'a'.repeat(64) };
    config = {
      getOptional: (key: string) => configValues[key],
      getOptionalString: (key: string) => configValues[key],
      getOptionalNumber: (key: string) => configValues[key],
    } as ConfigService;
    getProvider = sinon.stub().resolves({});
    providers = { getLlmProviderForModel: getProvider } as unknown as LLMProviderRegistry;
    messageRepository.getMessages.resolves([]);
    scopes = sinon.createStubInstance(ContextScopeResolverImpl);
    scopes.resolve.callsFake(personalContextScopes.resolve);
    service = new ScheduledRunDispatchService(runRepository,
      runEventRepository,
      runExecutionSnapshotRepository,
      messageRepository,
      conversationRepository,
      conversationActivityService,
      runOrchestrator,
      modelService,
      instructionResolver,
      messageContextService,
      runEventBus,
      loggerService,
      metricsService,
      runEventSequenceGenerator,
      runIntakePolicy,
      config,
      providers,
      undefined,
      scopes,
      () => ({ names: mode => new Set(mode === 'implicit' ? ['weather'] : ['weather', 'interactiveAnswers', 'present_ui']) })
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  it('excludes per-request tools from inherited scheduled run snapshots', async () => {
    conversationRepository.getConversationById.resolves({
      id: 'conv-1', userId: 'user-1', title: 'Task', model: 'model',
      tools: ['weather', 'interactiveAnswers', 'present_ui', 'custom'].map(name => ({ name })),
    });
    messageRepository.getMessages.resolves([]);
    await service.dispatch(task, execution, 'conv-1');

    const expected = [{ name: 'weather' }, { name: 'custom' }];
    expect(runExecutionSnapshotRepository.save.firstCall.args[1].tools).to.deep.equal(expected);
    expect(messageContextService.trimToContextLimit.firstCall.args[4]?.tools).to.deep.equal(expected);
  });

  it('keeps a text-only scheduled follow-up usable after a model switch away from image support', async () => {
    messageRepository.getMessages.resolves([{ role: 'user', content: [{ type: 'image', mediaId: 'old-photo' }] }]);
    modelService.getModelInfo.resolves({
      id: 'test/text', type: 'llm', provider: 'test', providerModel: 'text', displayName: 'Text',
      inputModalities: ['text'],
    });
    await service.dispatch(task, execution, 'conv-1');

    const history = runExecutionSnapshotRepository.save.firstCall.args[1].trimmedMessageHistory;
    expect(JSON.stringify(history[0])).to.include('cannot inspect it directly').and.not.include('old-photo');
    expect(history.at(-1)?.content).to.deep.equal(task.payload.content);
  });

  it('pins the processing default for an earlier video before queueing a scheduled run', async () => {
    const video = { type: 'video' as const, mediaId: 'owned-clip' };
    const history = [{ role: 'user' as const, content: [video], conversationId: 'conv-1', id: 'old' }];
    messageRepository.getMessages.resolves(history);
    modelService.getModelInfo.resolves({
      id: 'test/video', type: 'llm', provider: 'test', providerModel: 'video', displayName: 'Video',
      inputModalities: ['text', 'video'],
      videoUnderstanding: { allowedExecutionModes: ['server'], defaultExecutionMode: 'server', reviewModes: ['auto'] },
    });

    await service.dispatch(task, execution, 'conv-1');

    const snapshot = runExecutionSnapshotRepository.save.firstCall.args[1];
    expect(snapshot.videoUnderstanding).to.deep.equal({ execution: 'server', review: 'auto' });
    expect(snapshot.trimmedMessageHistory[0].content).to.deep.equal([video]);
  });

  it('captures the scheduled destination scope without injecting automatic personal memory', async () => {
    const strict = { version: 1, projectId: 'project-a', mode: 'project-only' } as const;
    scopes.resolve.resolves(strict);
    await service.dispatch(task, execution, 'conv-1');

    const captured = runExecutionSnapshotRepository.save.firstCall.args[1];
    expect(captured.contextScope).to.deep.equal(strict);
    expect(captured.instructions).to.equal('Stay concise');
    sinon.assert.calledOnceWithExactly(scopes.resolve, 'user-1', 'conv-1');
  });

  it("captures unlimited version 1 defaults and an explicit optional policy", async () => {
    await service.dispatch(task, execution, 'conv-1');
    const captured = runExecutionSnapshotRepository.save.firstCall.args[1].execution!;

    expect(captured).to.include({ version: 1, durable: true, maxToolCallRounds: null });
    expect(captured.deadlineAt).to.be.undefined;
    expect(captured.budget).to.deep.equal({
      maxRequests: null,
      maxAdmissions: null,
      maxReservedInputTokens: null,
      maxReservedOutputTokens: null,
      maxReservedCostMicroUnits: null,
      deadlineAt: null
    });
    runExecutionSnapshotRepository.save.resetHistory();
    await service.dispatch({
      ...task,
      payload: {
        ...task.payload,
        kind: 'run',
        execution: { maxToolCallRounds: 8, maxDurationMs: 60000, budget: { maxRequests: 12 } }
      }
    }, execution, 'conv-1');
    const explicit = runExecutionSnapshotRepository.save.firstCall.args[1].execution!;

    expect(explicit.maxToolCallRounds).to.equal(8);
    expect(explicit.budget?.maxRequests).to.equal(12);
    expect(Date.parse(explicit.deadlineAt!)).to.be.greaterThan(Date.now());
  });

  it("preflights encryption and provider support before writing trigger or Run state", async () => {
    delete configValues['toolApprovals.providerContinuationEncryptionKey'];
    await expect(service.dispatch(task, execution, 'conv-1')).to.be.rejectedWith('encryption');
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runRepository.saveWithTrigger);
    configValues['toolApprovals.providerContinuationEncryptionKey'] = 'a'.repeat(64);
    getProvider.rejects(new Error('Model unavailable'));
    await expect(service.dispatch(task, execution, 'conv-1')).to.be.rejectedWith('Model unavailable');
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(runRepository.saveWithTrigger);
  });

  it("respects the scheduled context window when compaction is disabled", async () => {
    configValues['ai.llm.options.execution'] = { context: { mode: 'disabled', contextWindowTokens: 16_384 } };

    await service.dispatch(task, execution, 'conv-1');

    const budget = messageContextService.trimToContextLimit.firstCall.args[4];
    expect(budget?.contextWindowTokens).to.equal(16_384);
    expect(budget?.preserveProjection).to.be.undefined;
  });

  it("uses full authorized history for automatic context and preserves explicitly requested unlimited duration", async () => {
    configValues['ai.llm.options.execution'] = { context: { mode: 'auto' }, maxDurationMs: null };
    configValues['runs.subagents.maxTaskDurationMs'] = 60000;
    messageRepository.getMessages.resolves([{
      id: 'old',
      role: 'user',
      conversationId: 'conv-1',
      content: [{ type: 'text', text: 'retained full history' }]
    }]);
    await service.dispatch({
      ...task, payload: {
        ...task.payload, kind: 'run',
        execution: { maxDurationMs: null }
      }
    }, execution, 'conv-1');
    sinon.assert.calledWith(messageRepository.getMessages, 'conv-1');
    expect(messageContextService.trimToContextLimit.firstCall.args[4]?.preserveProjection).to.equal(true);
    const snapshot = runExecutionSnapshotRepository.save.firstCall.args[1];

    expect(snapshot.trimmedMessageHistory[0].id).to.equal('old');
    expect(snapshot.execution?.deadlineAt).to.be.undefined;
  });

  it("captures a finite legacy scheduled-task deadline when the unified operator duration is unlimited", async () => {
    configValues['ai.llm.options.execution'] = { maxDurationMs: null };
    configValues['runs.subagents.maxTaskDurationMs'] = 60000;
    await service.dispatch(task, execution, 'conv-1');
    const run = runRepository.saveWithTrigger.firstCall.args[0];
    const captured = runExecutionSnapshotRepository.save.firstCall.args[1].execution!;

    expect(captured.maxDurationMs).to.equal(60000);
    expect(captured.deadlineAt).to.equal(new Date(run.createdAt.getTime() + 60000).toISOString());
    expect(captured.budget?.deadlineAt).to.be.null;
  });

  it("returns existing scheduled runs idempotently without recreating state", async () => {
    (runRepository.getById as sinon.SinonStub).resolves({
      id: "existing-run",
      triggerMessageId: "existing-trigger",
      conversationId: "conv-1",
      userId: "user-1",
      status: "queued",
      engineType: "native",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    delete configValues['toolApprovals.providerContinuationEncryptionKey'];
    const result = await service.dispatch(task, execution, "conv-1");

    sinon.assert.notCalled(getProvider);
    expect(result).to.deep.equal({
      runId: "existing-run",
      triggerMessageId: "existing-trigger",
    });
    sinon.assert.notCalled(runRepository.saveWithTrigger as sinon.SinonStub);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save as sinon.SinonStub);
    sinon.assert.notCalled(runOrchestrator.dispatchRun as sinon.SinonStub);
  });

  it('does not publish a scheduled message or dispatch after rejected project admission', async () => {
    runRepository.saveWithTrigger.rejects(new Error('Conversation moved'));

    await expect(service.dispatch(task, execution, 'conv-1')).to.be.rejectedWith('Conversation moved');

    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.notCalled(conversationActivityService.recordMessageActivity);
    sinon.assert.notCalled(runExecutionSnapshotRepository.save);
    sinon.assert.notCalled(runOrchestrator.dispatchRun);
  });

  it("creates a scheduled run, persists its snapshot, and dispatches it through the run orchestrator", async () => {
    const result = await service.dispatch(task, execution, "conv-1");

    expect(result.runId).to.be.a("string");
    expect(result.triggerMessageId).to.be.a("string");
    sinon.assert.notCalled(messageRepository.save);
    sinon.assert.calledOnce(conversationActivityService.recordMessageActivity as sinon.SinonStub);
    expect((conversationActivityService.recordMessageActivity as sinon.SinonStub).firstCall.args[1]).to.equal('scheduled_task_message');
    sinon.assert.calledOnce(runRepository.saveWithTrigger as sinon.SinonStub);
    sinon.assert.calledOnce(runExecutionSnapshotRepository.save as sinon.SinonStub);
    sinon.assert.calledOnce(runEventRepository.append as sinon.SinonStub);
    sinon.assert.calledOnce(runEventBus.publish as sinon.SinonStub);
    sinon.assert.calledOnce(runOrchestrator.dispatchRun as sinon.SinonStub);
    sinon.assert.calledWith(metricsService.incrementCounter as sinon.SinonStub, "runs_created_total", 1, sinon.match.object);
    const updatedRun = (runRepository.update as sinon.SinonStub).lastCall.args[0];

    expect(updatedRun.engineExecutionId).to.equal("engine-1");
  });

  it("does not duplicate the scheduled trigger message when canonical history already includes it", async () => {
    const triggerMessageId = uuidv5(execution.id, TRIGGER_MESSAGE_NAMESPACE);

    messageRepository.getMessages.resolves([
      {
        id: triggerMessageId,
        role: "user",
        content: [{ type: "text", text: "Generate a status brief" }],
        conversationId: "conv-1",
      },
    ] as any);

    await service.dispatch(task, execution, "conv-1");

    const snapshot = runExecutionSnapshotRepository.save.firstCall.args[1];
    expect(snapshot.execution?.context?.mode).to.equal('auto');
    expect(snapshot.execution?.defaultContextBudget).to.equal(true);
    expect(messageContextService.trimToContextLimit.firstCall.args[4]?.preserveProjection).to.equal(true);
    const trimmedHistory = snapshot.trimmedMessageHistory;

    expect(trimmedHistory).to.have.length(1);
    expect(trimmedHistory[0].id).to.equal(triggerMessageId);
  });

  it("defers scheduled run dispatch when intake policy applies backpressure", async () => {
    (runIntakePolicy.evaluateInteractiveDispatch as sinon.SinonStub).resolves({
      action: "defer",
      statusDetail: "queued_backpressure",
      reason: "queue_pressure",
      pressureLevel: "critical",
    });

    const result = await service.dispatch(task, execution, "conv-1");

    expect(result.runId).to.be.a("string");
    sinon.assert.notCalled(runOrchestrator.dispatchRun as sinon.SinonStub);
    const updatedRun = (runRepository.update as sinon.SinonStub).lastCall.args[0];

    expect(updatedRun.statusDetail).to.equal("queued_backpressure");
  });

  it("fails the run and emits an error event when snapshot persistence fails", async () => {
    const snapshotError = new Error("snapshot failed");

    (runExecutionSnapshotRepository.save as sinon.SinonStub).rejects(snapshotError);
    (runRepository.getById as sinon.SinonStub)
      .onFirstCall().resolves(null)
      .onSecondCall().resolves({
        id: "failed-run",
        triggerMessageId: "trigger-1",
        conversationId: "conv-1",
        userId: "user-1",
        origin: "schedule",
        taskDefinitionId: task.id,
        taskExecutionId: execution.id,
        status: "queued",
        engineType: "native",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

    await expect(service.dispatch(task, execution, "conv-1")).to.be.rejectedWith("snapshot failed");

    const updatedRun = (runRepository.update as sinon.SinonStub).firstCall.args[0];

    expect(updatedRun.status).to.equal("failed");
    expect(updatedRun.errorMessage).to.equal("GAIA could not complete this response. Please try again.");
    expect(updatedRun.errorCode).to.equal("ai_execution_failed");
    expect(updatedRun.errorRetryable).to.equal(true);
    sinon.assert.calledOnce(runEventRepository.append as sinon.SinonStub);
    sinon.assert.calledOnce(runEventBus.publish as sinon.SinonStub);
    sinon.assert.calledOnce(runEventSequenceGenerator.clear as sinon.SinonStub);
  });
});
