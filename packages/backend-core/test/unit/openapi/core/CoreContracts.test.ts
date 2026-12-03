import 'reflect-metadata';
import { KnowledgeImportQuerySchema } from '../../../../src/core/infrastructure/api/v1/requests/embeddings/KnowledgeImportRequestSchemas.js';
import { KnowledgeDocumentQuerySchema } from '../../../../src/core/infrastructure/api/v1/requests/embeddings/KnowledgeDocumentRequestSchemas.js';
import { personalContextScopes } from '../../../../src/core/application/services/projects/PersonalContextScopes.test.fixture.js';
import { KnowledgeDocumentsController } from '../../../../src/core/infrastructure/api/v1/controllers/memory/KnowledgeDocumentsController.js';
import { KnowledgeDocumentService } from '../../../../src/core/application/services/knowledge/KnowledgeDocumentService.js';
import { ProjectsController } from '../../../../src/core/infrastructure/api/v1/controllers/projects/ProjectsController.js';
import { ProjectAppService } from '../../../../src/core/application/services/projects/ProjectAppService.js';
import { ContextScopeResolverImpl } from '../../../../src/core/application/services/projects/ContextScopeResolverImpl.js';
import { projectsContract } from '../../../../src/core/infrastructure/api/v1/routers/projects/ProjectsRouter.openapi.js';
import { embeddingsContract } from '../../../../src/core/infrastructure/api/v1/routers/memory/openapi/EmbeddingsRouter.openapi.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';
import { ProjectError } from '../../../../src/core/domain/models/projects/Project.js';
import { expect } from 'chai';
import sinon from 'sinon';
import { EventEmitter } from 'node:events';
import nodeMocksHttp from 'node-mocks-http';
import { ConfigService } from '@gaia-framework/config';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { FormatsPlugin } from 'ajv-formats';
import { AssistantsController } from '../../../../src/core/infrastructure/api/v1/controllers/assistants/AssistantsController.js';
import { AssistantAppServiceImpl } from '../../../../src/core/application/services/assistants/AssistantAppServiceImpl.js';
import { TaskDefinitionController } from '../../../../src/core/infrastructure/api/v1/controllers/tasks/TaskDefinitionController.js';
import { TaskDefinitionServiceImpl } from '../../../../src/core/application/services/tasks/TaskDefinitionServiceImpl.js';
import { MemoriesController } from '../../../../src/core/infrastructure/api/v1/controllers/memory/MemoriesController.js';
import { MemoryAppServiceImpl } from '../../../../src/core/application/services/memory/MemoryAppServiceImpl.js';
import { RunsController } from '../../../../src/core/infrastructure/api/v1/controllers/runs/RunsController.js';
import { RunAppServiceImpl } from '../../../../src/core/application/services/runs/RunAppServiceImpl.js';
import { ModelsController } from '../../../../src/core/infrastructure/api/v1/controllers/models/ModelsController.js';
import { ModelAppServiceImpl } from '../../../../src/core/application/services/models/ModelAppServiceImpl.js';
import { PromptsController } from '../../../../src/core/infrastructure/api/v1/controllers/prompts/PromptsController.js';
import { PromptsAppServiceImpl } from '../../../../src/core/application/services/prompts/PromptsAppServiceImpl.js';
import { InMemoryRunEventBus } from '../../../../src/core/infrastructure/events/run-events/InMemoryRunEventBus.js';
import { InMemoryRunSseConnectionTracker } from '../../../../src/core/infrastructure/services/runs/live-events/InMemoryRunSseConnectionTracker.js';
import { InMemoryRunEventTimingTracker } from '../../../../src/core/infrastructure/services/runs/live-events/InMemoryRunEventTimingTracker.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import {
  AssistantSchema,
  assistantsContract,
} from '../../../../src/core/infrastructure/api/v1/routers/assistants/AssistantsRouter.openapi.js';
import {
  memoriesContract,
  MemoryPageSchema,
  MemorySchema,
} from '../../../../src/core/infrastructure/api/v1/routers/memory/openapi/MemoriesRouter.openapi.js';
import {
  RunFailureSchema,
  RunSchema,
  runsContract,
} from '../../../../src/core/infrastructure/api/v1/routers/runs/openapi/RunsRouter.openapi.js';
import {
  CreateTaskHttpSchema,
  TaskDefinitionSchema,
} from '../../../../src/core/infrastructure/api/v1/routers/tasks/TaskDefinitionsRouter.openapi.js';
import { CreateTaskDefinitionRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/tasks/TaskDefinitionRequestSchema.js';
import { ValidationErrorSchema } from '../../../../src/core/infrastructure/api/v1/openapi/coreSchemas.js';
import { ModelsResponseSchema } from '../../../../src/core/infrastructure/api/v1/routers/models/ModelsRouter.openapi.js';
import {
  PromptSchema,
  promptsContract,
} from '../../../../src/core/infrastructure/api/v1/routers/prompts/PromptsRouter.openapi.js';
import { CreateRunRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/runs/CreateRunRequestSchema.js';
import { composeHttpDocument } from '../../../../src/infrastructure/api/openapi/composeDocument.js';
import type { ModelInfo } from '../../../../src/core/domain/models/models/ModelInfo.js';
import type { Assistant } from '../../../../src/core/domain/models/assistants/Assistant.js';
import type { TaskDefinition } from '../../../../src/core/domain/models/tasks/TaskDefinition.js';
import type { Run } from '../../../../src/core/domain/models/runs/Run.js';

const time = '2026-10-23T12:00:00.000Z';

describe('Core HTTP contracts against controller output', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('restricts project query validation to document management without changing legacy import pagination', () => {
    const query = { projectId: 'not-a-project', limit: '2' };
    expect(KnowledgeImportQuerySchema.parse(query)).to.deep.equal({ offset: 0, limit: 2 });
    expect(KnowledgeDocumentQuerySchema.safeParse(query).success).to.equal(false);
    expect(KnowledgeDocumentQuerySchema.parse({ projectId: 'personal' }).projectId).to.be.null;
  });

  function contextContracts() {
    const document = composeHttpDocument([
      { contract: memoriesContract, mountPath: '/memories' },
      { contract: embeddingsContract, mountPath: '/embeddings' },
      { contract: projectsContract, mountPath: '/projects' },
    ], { title: 'Project context contracts', version: 'test' });
    const ajv = new Ajv2020({ strict: false });
    (addFormats as unknown as FormatsPlugin)(ajv);
    ajv.addSchema(JSON.parse(JSON.stringify(document)), 'context');

    return (path: string, method: string, status: number, body: unknown) => {
      const pointer = path.replaceAll('~', '~0').replaceAll('/', '~1');
      const validate = ajv.getSchema(`context#/paths/${pointer}/${method}/responses/${status}/content/application~1json/schema`);
      expect(validate, `${method} ${path}: ${status} must be documented`).not.to.be.undefined;
      expect(validate?.(body), JSON.stringify(validate?.errors)).to.equal(true);
    };
  }

  it('validates scoped and legacy memory envelopes including nullable association and provenance', async () => {
    const assertResponse = contextContracts();
    const service = sandbox.createStubInstance(MemoryAppServiceImpl);
    const controller = new MemoriesController(service, sandbox.createStubInstance(WinstonLoggerService), personalContextScopes);
    const projectId = '44444444-4444-4444-8444-444444444444';
    const memory = { id: 'memory-1', userId: 'user-1', content: 'Aurora marker', projectId, sourceConversationId: 'chat-1' };
    service.getUserMemories.resolves([{ ...memory, projectId: null, sourceConversationId: null }]);
    service.listMemories.resolves({ memories: [memory], total: 1 });

    for (const query of [{}, { projectId }]) {
      const response = nodeMocksHttp.createResponse();
      await controller.getMemories(nodeMocksHttp.createRequest({ userId: 'user-1', query }) as never, response);
      assertResponse('/memories', 'get', response.statusCode, response._getJSONData());
    }
    sinon.assert.calledWithExactly(service.listMemories, 'user-1', { projectId });
  });

  it('documents unavailable project responses for memory creation, listing and scoped clear', async () => {
    const assertResponse = contextContracts();
    const service = sandbox.createStubInstance(MemoryAppServiceImpl);
    const scopes = sandbox.createStubInstance(ContextScopeResolverImpl);
    const controller = new MemoriesController(service, sandbox.createStubInstance(WinstonLoggerService), scopes);
    const missing = new AppError(404, 'Project not found');
    scopes.forProject.rejects(missing);
    service.listMemories.rejects(missing);
    service.clearMemoriesForUser.rejects(missing);
    const projectId = '44444444-4444-4444-8444-444444444444';

    for (const [method, handler] of [
      ['post', controller.createMemory], ['get', controller.getMemories], ['delete', controller.clearMemories],
    ] as const) {
      const response = nodeMocksHttp.createResponse();
      await handler.call(controller, nodeMocksHttp.createRequest({
        userId: 'user-1', query: { projectId }, body: { memory: 'Remember Aurora', projectId },
      }) as never, response);
      expect(response.statusCode).to.equal(404);
      assertResponse('/memories', method, response.statusCode, response._getJSONData());
    }
    sinon.assert.notCalled(service.createMemory);
  });

  it('documents unavailable projects on multipart upload and document listing', async () => {
    const assertResponse = contextContracts();
    const service = sandbox.createStubInstance(KnowledgeDocumentService);
    const controller = new KnowledgeDocumentsController(service);
    service.upload.rejects(new AppError(404, 'Project not found'));
    service.list.rejects(new AppError(404, 'Project not found'));
    const projectId = '44444444-4444-4444-8444-444444444444';

    for (const [method, handler] of [['post', controller.upload], ['get', controller.list]] as const) {
      const response = nodeMocksHttp.createResponse({ eventEmitter: EventEmitter });
      const request = nodeMocksHttp.createRequest({
        userId: 'user-1', query: { projectId }, body: { projectId },
        file: { originalname: 'Aurora.txt', buffer: Buffer.from('Synthetic document') },
      });
      await handler(request as never, response);
      expect(response.statusCode).to.equal(404);
      assertResponse('/embeddings/documents', method, response.statusCode, response._getJSONData());
    }
  });

  it('validates document associations and rejects storage locations in the public schema', async () => {
    const assertResponse = contextContracts();
    const service = sandbox.createStubInstance(KnowledgeDocumentService);
    const controller = new KnowledgeDocumentsController(service);
    const projectId = '44444444-4444-4444-8444-444444444444';
    service.list.resolves({ items: [{
      id: '55555555-5555-4555-8555-555555555555', projectId, sourceName: 'Aurora.txt',
      status: 'ready', errorCode: null, provider: 'local', originalAvailable: true, createdAt: time,
    }], hasMore: false });
    const response = nodeMocksHttp.createResponse();

    await controller.list(nodeMocksHttp.createRequest({ userId: 'user-1', query: { projectId } }) as never, response);

    assertResponse('/embeddings/documents', 'get', response.statusCode, response._getJSONData());
    sinon.assert.calledOnceWithExactly(service.list, 'user-1', 0, 20, projectId);
    const leaked = response._getJSONData();
    leaked.items[0].location = { key: 'must-not-be-public' };
    expect(() => assertResponse('/embeddings/documents', 'get', 200, leaked)).to.throw('must NOT have additional properties');
  });

  it('validates project mode serialization, immutable-mode rejection and guarded deletion', async () => {
    const assertResponse = contextContracts();
    const service = sandbox.createStubInstance(ProjectAppService);
    const controller = new ProjectsController(service, sandbox.createStubInstance(WinstonLoggerService));
    const id = '44444444-4444-4444-8444-444444444444';
    service.create.resolves({ id, userId: 'user-1', name: 'Aurora', pinned: false, instructions: '', memoryMode: 'project-only',
      revision: 1, createdAt: new Date(time), updatedAt: new Date(time) });
    const created = nodeMocksHttp.createResponse();
    await controller.create(nodeMocksHttp.createRequest({ userId: 'user-1', body: { name: 'Aurora', memoryMode: 'project-only' } }) as never, created);
    assertResponse('/projects', 'post', created.statusCode, created._getJSONData());

    const updated = nodeMocksHttp.createResponse();
    await controller.update(nodeMocksHttp.createRequest({ userId: 'user-1', params: { id },
      body: { expectedRevision: 1, name: 'Aurora', memoryMode: 'default' } }) as never, updated);
    expect(updated.statusCode).to.equal(400);
    assertResponse('/projects/{id}', 'patch', updated.statusCode, updated._getJSONData());
    sinon.assert.notCalled(service.update);

    service.delete.rejects(new ProjectError(409, 'Move or delete the project contents first.'));
    const removed = nodeMocksHttp.createResponse();
    await controller.delete(nodeMocksHttp.createRequest({ userId: 'user-1', params: { id } }) as never, removed);
    expect(removed.statusCode).to.equal(409);
    assertResponse('/projects/{id}', 'delete', removed.statusCode, removed._getJSONData());
  });

  it('describes mixed model capabilities and the default model from the real handler', async () => {
    const service = sandbox.createStubInstance(ModelAppServiceImpl);
    const controller = new ModelsController(service, sandbox.createStubInstance(WinstonLoggerService));
    const base = { providerModel: 'provider-model', displayName: 'Configured model', provider: 'configured-provider' };
    const models: ModelInfo[] = [
      {
        ...base,
        id: 'llm',
        type: 'llm',
        supportsTools: true,
        supportedReasoningEfforts: ['none', 'high'],
        inputModalities: ['text', 'image'],
        defaultSettings: { temperature: 0.5 },
      },
      {
        ...base,
        id: 'embedding',
        type: 'embedding',
        defaultDimension: 1536,
        supportedDimensions: [512, 1536],
        modalities: ['text'],
        supportedPurposes: ['document', 'query'],
      },
      {
        ...base,
        id: 'image',
        type: 'image',
        capabilities: {
          qualities: ['high'],
          backgrounds: ['transparent'],
          outputFormats: ['png'],
          outputCompression: false,
          sizes: ['1024x1024'],
        },
      },
      {
        ...base,
        id: 'video',
        type: 'video',
        capabilities: {
          textToVideo: true,
          imageToVideo: true,
          referenceImages: false,
          firstLastFrames: false,
          aspectRatios: ['16:9'],
          resolutions: ['720p'],
          maxReferences: 0,
          videoEditing: false,
          videoExtension: false,
          durationControl: true,
        },
      },
      { ...base, id: 'stt', type: 'speech_to_text' },
      { ...base, id: 'tts', type: 'text_to_speech', supportsInstructions: true },
    ];
    service.getModels.resolves(models);
    service.getDefaultModel.returns('llm');
    const response = nodeMocksHttp.createResponse();
    await controller.getModels(nodeMocksHttp.createRequest(), response);
    expect(ModelsResponseSchema.parse(JSON.parse(JSON.stringify(response._getData())))).to.deep.equal({
      models,
      defaultModel: 'llm',
    });
  });

  it('preserves private prompt ownership and the template content response envelope', async () => {
    const service = sandbox.createStubInstance(PromptsAppServiceImpl);
    const controller = new PromptsController(service);
    const prompt = {
      id: '44444444-4444-4444-8444-444444444444',
      userId: 'user-1',
      name: 'Summary',
      content: [{ type: 'input_variable' as const, name: 'topic' }],
      createdAt: time,
      updatedAt: time,
    };
    service.createPrompt.resolves(prompt);
    const response = nodeMocksHttp.createResponse();
    await controller.createPrompt(
      nodeMocksHttp.createRequest({ userId: 'user-1', body: { name: prompt.name, content: prompt.content } }) as never,
      response,
    );
    expect(PromptSchema.parse(response._getJSONData().prompt)).to.deep.equal(prompt);
    sinon.assert.calledOnceWithExactly(service.createPrompt, {
      name: prompt.name,
      content: prompt.content,
      userId: 'user-1',
    });
  });

  it('retains nonempty updates and mutually exclusive media references in emitted JSON Schema', () => {
    const document = composeHttpDocument(
      [
        { contract: assistantsContract, mountPath: '/assistants' },
        { contract: promptsContract, mountPath: '/prompts' },
        { contract: runsContract, mountPath: '/runs' },
      ],
      { title: 'Core request validation', version: 'test' },
    );
    const ajv = new Ajv2020({ strict: false });
    (addFormats as unknown as FormatsPlugin)(ajv);
    ajv.addSchema(JSON.parse(JSON.stringify(document)), 'core');
    for (const [path, method] of [
      ['~1assistants~1{assistantId}', 'patch'],
      ['~1prompts~1{id}', 'put'],
    ]) {
      const validate = ajv.getSchema(`core#/paths/${path}/${method}/requestBody/content/application~1json/schema`);
      expect(validate, `${method} ${path}`).to.not.be.undefined;
      expect(validate?.({})).to.equal(false);
      expect(validate?.({ name: 'Updated' })).to.equal(true);
    }
    const validate = ajv.getSchema('core#/paths/~1runs/post/requestBody/content/application~1json/schema');
    expect(validate).to.not.be.undefined;
    const mediaId = '44444444-4444-4444-8444-444444444444';
    for (const type of ['image', 'audio', 'video', 'document']) {
      for (const reference of [
        {},
        { url: '' },
        { url: 'https://example.org/media', mediaId },
        { url: 'https://example.org/media' },
        { mediaId },
        { mediaId, url: '' },
      ]) {
        const request = { conversationId: 'conversation-1', content: [{ type, ...reference }] };
        expect(validate?.(request), JSON.stringify(request)).to.equal(
          CreateRunRequestSchema.safeParse(request).success,
        );
      }
    }
  });

  it('preserves bare assistant creation and wrapped assistant retrieval', async () => {
    const service = sandbox.createStubInstance(AssistantAppServiceImpl);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const controller = new AssistantsController(service, logger);
    const assistant: Assistant = {
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Research',
      description: '',
      model: 'model',
      instructions: 'Cite sources',
      createdAt: time,
      createdBy: 'user-1',
    };
    service.createAssistant.resolves(assistant);
    service.getAssistant.resolves(assistant);
    const created = nodeMocksHttp.createResponse();
    const next = sandbox.spy();
    await controller.createAssistant(
      nodeMocksHttp.createRequest({
        userId: 'user-1',
        body: { name: assistant.name, description: '', model: 'model', instructions: 'Cite sources' },
      }) as never,
      created,
      next,
    );
    expect(next.called).to.equal(false);
    expect(created.statusCode).to.equal(200);
    expect(AssistantSchema.parse(created._getJSONData())).to.deep.equal(assistant);
    expect(created._getJSONData()).not.to.have.property('assistant');
    const retrieved = nodeMocksHttp.createResponse();
    await controller.getAssistant(
      nodeMocksHttp.createRequest({ userId: 'user-1', params: { assistantId: assistant.id } }) as never,
      retrieved,
      next,
    );
    expect(retrieved._getJSONData()).to.have.property('assistant');
    expect(AssistantSchema.parse(retrieved._getJSONData().assistant)).to.deep.equal(assistant);
    expect(assistantsContract.paths['/']?.post?.responses).to.have.property('200');
  });

  it('describes the task wire dates and excludes the internal version', async () => {
    const service = sandbox.createStubInstance(TaskDefinitionServiceImpl);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const controller = new TaskDefinitionController(service, logger);
    const task: TaskDefinition = {
      id: 'task-1',
      userId: 'user-1',
      triggerType: 'schedule',
      executionMode: 'message',
      status: 'active',
      conversationRoutingPolicy: 'dedicated_conversation',
      deliveryChannels: ['conversation'],
      schedule: { dueAt: new Date(time), timezone: 'UTC' },
      payload: { kind: 'message', content: [{ type: 'text', text: 'Reminder' }] },
      nextTriggerAt: new Date(time),
      createdAt: new Date(time),
      updatedAt: new Date(time),
      version: 7,
    };
    service.getTask.resolves(task);
    const response = nodeMocksHttp.createResponse();
    await controller.getTask(
      nodeMocksHttp.createRequest({ userId: 'user-1', params: { taskId: task.id } }) as never,
      response,
    );
    const wire = response._getJSONData();
    expect(wire).not.to.have.property('version');
    expect(wire.schedule.dueAt).to.equal(time);
    expect(TaskDefinitionSchema.safeParse(wire).success).to.equal(true);
    expect(TaskDefinitionSchema.safeParse(task).success).to.equal(false);
  });

  it('keeps task JSON schedule requests aligned with the live coercing parser', () => {
    const request = {
      executionMode: 'message',
      deliveryChannels: ['conversation'],
      schedule: { dueAt: time, timezone: 'UTC' },
      payload: { kind: 'message', content: [{ type: 'text', text: 'Reminder' }] },
    };
    expect(CreateTaskHttpSchema.safeParse(request).success).to.equal(true);
    const parsed = CreateTaskDefinitionRequestSchema.parse(request);
    expect(parsed.schedule.dueAt).to.be.instanceOf(Date);
    expect(parsed.schedule.dueAt?.toISOString()).to.equal(time);
    expect(CreateTaskHttpSchema.safeParse({ ...request, schedule: { dueAt: 'not-a-date' } }).success).to.equal(false);
  });

  it('distinguishes legacy memory lists from paginated search', async () => {
    const service = sandbox.createStubInstance(MemoryAppServiceImpl);
    const controller = new MemoriesController(service,
      sandbox.createStubInstance(WinstonLoggerService),
      personalContextScopes);
    const memory = { id: 'memory-1', content: 'Remember this', userId: 'user-1', createdAt: new Date(time) };
    service.getUserMemories.resolves([memory]);
    service.listMemories.resolves({ memories: [memory], total: 8, nextCursor: 'next-page' });
    const legacy = nodeMocksHttp.createResponse();
    await controller.getMemories(nodeMocksHttp.createRequest({ userId: 'user-1' }) as never, legacy);
    expect(legacy._getJSONData()).not.to.have.property('total');
    expect(MemorySchema.safeParse(legacy._getJSONData().memories[0]).success).to.equal(true);
    const paged = nodeMocksHttp.createResponse();
    await controller.getMemories(
      nodeMocksHttp.createRequest({ userId: 'user-1', query: { limit: '2' } }) as never,
      paged,
    );
    expect(MemoryPageSchema.safeParse(paged._getJSONData()).success).to.equal(true);
    expect(paged._getJSONData().total).to.equal(8);
    sinon.assert.calledOnceWithExactly(service.listMemories, 'user-1', { limit: 2 });
  });

  it('accepts serialized Zod validation errors emitted by the memory controller', async () => {
    const service = sandbox.createStubInstance(MemoryAppServiceImpl);
    const controller = new MemoriesController(service,
      sandbox.createStubInstance(WinstonLoggerService),
      personalContextScopes);
    const response = nodeMocksHttp.createResponse();
    await controller.createMemory(
      nodeMocksHttp.createRequest({ userId: 'user-1', body: { memory: '' } }) as never,
      response,
    );
    expect(response.statusCode).to.equal(400);
    expect(ValidationErrorSchema.safeParse(response._getJSONData()).success).to.equal(true);
    sinon.assert.notCalled(service.createMemory);
  });

  function runController() {
    const service = sandbox.createStubInstance(RunAppServiceImpl);
    const bus = sandbox.createStubInstance(InMemoryRunEventBus);
    const tracker = sandbox.createStubInstance(InMemoryRunSseConnectionTracker);
    const timing = sandbox.createStubInstance(InMemoryRunEventTimingTracker);
    tracker.register.returns(() => undefined);
    bus.subscribe.resolves(() => undefined);
    service.resolveRunEventForDelivery.callsFake(async (event) => event);
    return {
      service,
      controller: new RunsController(
        sandbox.createStubInstance(ConfigService),
        service,
        bus,
        sandbox.createStubInstance(WinstonLoggerService),
        tracker,
        timing,
      ),
    };
  }

  it('keeps invalid Run intake errors distinct from error-string envelopes', async () => {
    const { service, controller } = runController();
    const response = nodeMocksHttp.createResponse();
    await controller.createRun(
      nodeMocksHttp.createRequest({
        userId: 'user-1',
        body: { conversationId: 'conversation-1', content: [] },
      }) as never,
      response,
    );
    expect(response.statusCode).to.equal(400);
    expect(RunFailureSchema.safeParse(response._getJSONData()).success).to.equal(true);
    expect(response._getJSONData()).not.to.have.property('error');
    sinon.assert.notCalled(service.createRun);
  });

  it('validates serialized Run dates and lifecycle detail from a real handler', async () => {
    const { service, controller } = runController();
    const run: Run = {
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'running',
      statusDetail: 'waiting_for_approval',
      engineType: 'native',
      createdAt: new Date(time),
      updatedAt: new Date(time),
    };
    service.getRun.resolves(run);
    const response = nodeMocksHttp.createResponse();
    await controller.getRun(
      nodeMocksHttp.createRequest({ userId: 'user-1', params: { runId: 'run-1' } }) as never,
      response,
    );
    expect(RunSchema.safeParse(response._getJSONData()).success).to.equal(true);
  });

  it('matches SSE cursor precedence, payload-only data and terminal closure', async () => {
    const { service, controller } = runController();
    const run: Run = {
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-1',
      userId: 'user-1',
      status: 'completed',
      engineType: 'native',
      createdAt: new Date(time),
      updatedAt: new Date(time),
    };
    service.getRun.resolves(run);
    service.getRunEvents.resolves([
      {
        id: 'event-9',
        runId: 'run-1',
        sequence: 9,
        type: 'run.completed',
        payload: { runId: 'run-1', resultMessageId: 'message-2' },
        createdAt: new Date(time),
      },
    ]);
    const response = nodeMocksHttp.createResponse();
    await controller.getRunEvents(
      nodeMocksHttp.createRequest({
        userId: 'user-1',
        params: { runId: 'run-1' },
        query: { after: '8' },
        headers: { 'last-event-id': '3' },
      }) as never,
      response,
    );
    sinon.assert.calledOnceWithExactly(service.getRunEvents, 'run-1', 'user-1', 8);
    expect(response.getHeader('Content-Type')).to.equal('text/event-stream');
    expect(response._getData()).to.equal(
      'retry: 3000\n\nid: 9\nevent: run.completed\ndata: {"runId":"run-1","resultMessageId":"message-2"}\n\n',
    );
    expect(response._isEndCalled()).to.equal(true);
    expect(runsContract.paths['/{runId}/events']?.get?.responses).to.have.property('200');
  });
});
