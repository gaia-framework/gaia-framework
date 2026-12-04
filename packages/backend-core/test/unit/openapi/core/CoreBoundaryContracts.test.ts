import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import nodeMocksHttp from 'node-mocks-http';
import knex from 'knex';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { ConfigService } from '@gaia-framework/config';
import type { z } from 'zod';
import { createGaiaOpenApiDocument, gaiaRouterMounts } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { joinHttpPaths } from '../../../../src/infrastructure/api/openapi/composeDocument.js';
import { coreHttpContracts } from '../../../../src/core/infrastructure/api/v1/openapi/coreContracts.js';
import { CreateAssistantRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/assistants/CreateAssistantRequestSchema.js';
import { UpdateAssistantRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/assistants/UpdateAssistantRequestSchema.js';
import { CreatePromptRequestSchema, UpdatePromptRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/prompts/PromptRequestSchemas.js';
import { CreateLocalAgentSessionRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/sessions/VerifyLocalAgentSessionRequestSchema.js';
import { AuthMiddlewareImpl } from '../../../../src/infrastructure/api/v1/middleware/AuthMiddlewareImpl.js';
import { TokenServiceImpl } from '../../../../src/modules/auth/infrastructure/services/TokenServiceImpl.js';
import { ApiKeyAppServiceImpl } from '../../../../src/modules/auth/application/services/api-keys/ApiKeyAppServiceImpl.js';
import { UserServiceImpl } from '../../../../src/modules/user/domain/services/UserServiceImpl.js';
import { AuthorizationSessionServiceImpl } from '../../../../src/modules/auth/application/services/sessions/AuthorizationSessionServiceImpl.js';
import { BrowserSessionCookieService } from '../../../../src/modules/auth/infrastructure/api/v1/services/BrowserSessionCookieService.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { MessagesController } from '../../../../src/core/infrastructure/api/v1/controllers/messages/MessagesController.js';
import { MessageAppServiceImpl } from '../../../../src/core/application/services/messages/MessageAppServiceImpl.js';
import { ConversationController } from '../../../../src/core/infrastructure/api/v1/controllers/conversations/ConversationController.js';
import { SessionsController } from '../../../../src/core/infrastructure/api/v1/controllers/conversations/SessionsController.js';
import { LocalAgentToolService } from '../../../../src/core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js';
import { ConversationServiceImpl } from '../../../../src/core/domain/services/conversations/ConversationServiceImpl.js';
import { ConversationAppServiceImpl } from '../../../../src/core/application/services/conversations/ConversationAppServiceImpl.js';
import { ConversationRepositoryImpl } from '../../../../src/core/infrastructure/persistence/repositories/conversations/ConversationRepositoryImpl.js';
import { MessageRepositoryImpl } from '../../../../src/core/infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js';
import { ConversationReadStateServiceImpl } from '../../../../src/core/domain/services/conversations/ConversationReadStateServiceImpl.js';
import { InstructionResolverImpl } from '../../../../src/core/application/services/instructions/InstructionResolverImpl.js';
import { UserConversationEventPublisherImpl } from '../../../../src/core/domain/services/conversations/UserConversationEventPublisherImpl.js';
import type { Conversation } from '../../../../src/core/domain/models/conversation/Conversation.js';
import { MessageMapper } from '../../../../src/core/application/mappers/messages/MessageMapper.js';
import { savedWebMessageExample } from '../../../../src/core/infrastructure/api/v1/openapi/messageExamples.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';
import { KnexConversationDao } from '../../../../src/core/infrastructure/persistence/dao/knex/KnexConversationDao.js';
import { up as createConversationsTable } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/conversations/20250623005427_create_conversations_table.js';

function unused<T>(): T {
  return new Proxy({}, {
    get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); },
  }) as T;
}

describe('Core HTTP boundary normalization and middleware contracts', () => {
  const sandbox = sinon.createSandbox();
  const document = createGaiaOpenApiDocument();
  const ajv = new Ajv2020({ strict: false, allErrors: true });

  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(document, 'core-boundaries');

  afterEach(() => sandbox.restore());

  function schemaAt(path: string, suffix: string) {
    const pointer = path.replaceAll('~', '~0').replaceAll('/', '~1');
    const validate = ajv.getSchema(`core-boundaries#/paths/${pointer}/${suffix}`);

    assert(validate, `${path}/${suffix} must have a schema`);

    return validate;
  }

  function assertResponse(path: string, method: string, status: number, body: unknown) {
    const validate = schemaAt(path, `${method}/responses/${status}/content/application~1json/schema`);
    assert(validate(body), `${method} ${path} HTTP ${status}: ${ajv.errorsText(validate.errors)}`);
  }

  function compareRequests(path: string, method: string, runtime: z.ZodType, bodies: unknown[]) {
    const validate = schemaAt(`/api/v1${path}`, `${method}/requestBody/content/application~1json/schema`);
    for (const body of bodies) {
      assert.equal(validate(body), runtime.safeParse(body).success, `${method} ${path}: ${JSON.stringify(body)}`);
    }
  }

  for (const fixture of [
    { path: '/assistants', method: 'post', schema: CreateAssistantRequestSchema,
      base: { name: 'Fixture', description: '', model: 'fixture-model' } },
    { path: '/assistants/{assistantId}', method: 'patch', schema: UpdateAssistantRequestSchema, base: {} },
  ]) {
    it(`preserves nonblank trimmed instructions for ${fixture.method} ${fixture.path}`, () => {
      compareRequests(fixture.path, fixture.method, fixture.schema,
        ['', ' ', '\t\n', '\u00a0', '\ufeff', 'Follow instructions', ' \nFollow instructions\t ']
          .map(instructions => ({ ...fixture.base, instructions })));
    });
  }

  for (const fixture of [
    { path: '/prompts', method: 'post', schema: CreatePromptRequestSchema, base: { content: [] } },
    { path: '/prompts/{id}', method: 'put', schema: UpdatePromptRequestSchema, base: {} },
  ]) {
    it(`preserves nonblank trimmed prompt names for ${fixture.method} ${fixture.path}`, () => {
      compareRequests(fixture.path, fixture.method, fixture.schema,
        ['', ' ', '\t\n', '\u00a0', 'Name', ' Name '].map(name => ({ ...fixture.base, name })));
    });

    it(`preserves nonblank trimmed template variables for ${fixture.method} ${fixture.path}`, () => {
      compareRequests(fixture.path, fixture.method, fixture.schema,
        ['', ' ', '\t\n', '\u00a0', 'topic', ' topic ']
          .map(name => ({ name: 'Fixture', content: [{ type: 'input_variable', name }] })));
    });
  }

  it('describes trimmed session labels without rejecting valid padded maximum-length text', () => {
    compareRequests('/sessions/local-agent', 'post', CreateLocalAgentSessionRequestSchema,
      ['', ' ', '\t\n', '\u00a0', 'Laptop', 'x'.repeat(120), ` ${'x'.repeat(120)} `,
        ' '.repeat(120) + 'x', 'x'.repeat(121), 'first\nsecond']
        .map(label => ({ label })));
    compareRequests('/sessions/local-agent', 'post', CreateLocalAgentSessionRequestSchema,
      ['', ' ', '\t\n', '\u00a0', 'conversation-1', ' conversation-1 '].map(conversationId => ({ conversationId })));
    const property = document.paths?.['/api/v1/sessions/local-agent']?.post?.requestBody;

    assert(property && !('$ref' in property));
    assert(JSON.stringify(property).includes('Unicode code points'));
  });

  function authFixture() {
    const tokens = sandbox.createStubInstance(TokenServiceImpl);
    const apiKeys = sandbox.createStubInstance(ApiKeyAppServiceImpl);
    const users = sandbox.createStubInstance(UserServiceImpl);
    const cookies = sandbox.createStubInstance(BrowserSessionCookieService);
    const sessions = sandbox.createStubInstance(AuthorizationSessionServiceImpl);
    const config = sandbox.createStubInstance(ConfigService);

    sessions.validateActive.resolves(true);

    return {
      tokens, apiKeys, users, cookies,
      middleware: new AuthMiddlewareImpl(tokens, apiKeys, users, unused(), sandbox.createStubInstance(WinstonLoggerService),
        config, sessions, cookies, unused()),
    };
  }

  function assertEveryCoreResponse(status: number, body: unknown) {
    const methods = new Set(['get', 'post', 'put', 'patch', 'delete']);
    let checked = 0;

    for (const contract of coreHttpContracts) {
      for (const [relativePath, path] of Object.entries(contract.paths)) {
        for (const method of Object.keys(path ?? {}).filter(method => methods.has(method))) {
          assertResponse(joinHttpPaths('/api/v1', gaiaRouterMounts[contract.router], relativePath), method, status, body);
          checked++;
        }
      }
    }

    assert(checked > 0);
  }

  it('accepts actual missing-authentication and scoped-key failures across every core operation', async () => {
    const { middleware, apiKeys } = authFixture();
    const missing = nodeMocksHttp.createResponse();
    const next = sandbox.spy();

    await middleware.authenticate(nodeMocksHttp.createRequest(), missing, next);

    assert.equal(missing.statusCode, 401);
    assertEveryCoreResponse(401, missing._getJSONData());
    apiKeys.findByRawSecret.resolves({
      id: 'key-1', userId: 'user-1', name: 'Fixture', hashedSecret: 'synthetic',
      createdAt: new Date(), authorizationMode: 'scoped',
    });
    const scoped = nodeMocksHttp.createResponse();

    await middleware.authenticate(nodeMocksHttp.createRequest({ headers: { 'x-api-key': 'sk-gaia-synthetic' } }), scoped, next);

    assert.equal(scoped.statusCode, 403);
    assertEveryCoreResponse(403, scoped._getJSONData());

    sinon.assert.notCalled(next);
  });

  it('accepts actual browser CSRF failures on both message operations', async () => {
    const { middleware, tokens, cookies, users } = authFixture();

    cookies.access.returns('synthetic-cookie-token');
    tokens.validateBearerToken.returns({ isValid: true, decoded: {
      sub: 'user-1', token_use: 'access', aud: 'gaia-api', sid: 'session-1', azp: 'gaia-web',
      scope: 'openid', auth_time: 1, amr: ['password'], acr: 'baseline',
      gaiaAssuranceLevel: 'baseline', gaiaSessionVersion: 0,
    } });
    users.findByUserId.resolves({ id: 'user-1', status: 'active', type: 'user', role: 'user',
      authSessionVersion: 0, createdAt: new Date(), updatedAt: new Date() });
    const response = nodeMocksHttp.createResponse();
    const next = sandbox.spy();

    await middleware.authenticate(nodeMocksHttp.createRequest({ method: 'POST' }), response, next);

    assert.equal(response.statusCode, 403);
    assert.deepEqual(response._getJSONData(), { error: 'CSRF validation failed', code: 'csrf_validation_failed' });

    for (const method of ['get', 'post']) {
      assertResponse('/api/v1/conversations/{conversationId}/messages', method, 403, response._getJSONData());
    }

    sinon.assert.notCalled(next);
  });

  it('retains the actual message controller ownership envelope alongside middleware failures', async () => {
    const service = sandbox.createStubInstance(ConversationServiceImpl);

    service.getConversationById.resolves({ id: 'conversation-1', title: 'Other conversation', userId: 'other-user', model: 'model' });
    const controller = new MessagesController(sandbox.createStubInstance(MessageAppServiceImpl), service,
      sandbox.createStubInstance(WinstonLoggerService));

    for (const [method, handler] of [['get', 'getMessages'], ['post', 'addMessage']] as const) {
      const response = nodeMocksHttp.createResponse();

      await controller[handler](nodeMocksHttp.createRequest({ userId: 'user-1', params: { conversationId: 'conversation-1' },
        body: { content: [{ type: 'text', text: 'Hello' }] } }) as never, response);

      assert.equal(response.statusCode, 403);
      const body = JSON.parse(JSON.stringify(response._getData()));

      assert.deepEqual(body, { message: 'Not authorized to access this conversation' });
      assertResponse('/api/v1/conversations/{conversationId}/messages', method, 403, body);
    }
  });

  it('serializes saved web provenance and omitted legacy metadata in conversation history', async () => {
    const service = sandbox.createStubInstance(ConversationServiceImpl);

    service.getConversationById.resolves({ id: 'conversation-1', title: 'Research', userId: 'user-1', model: 'model' });
    const messages = sandbox.createStubInstance(MessageAppServiceImpl);
    const { webSources: _sources, ...legacy } = savedWebMessageExample;

    messages.getMessages.resolves([savedWebMessageExample, legacy].map(message => MessageMapper.toDto({
      ...message, timestamp: new Date('2026-10-25T12:00:00.000Z'),
    })));
    const controller = new MessagesController(messages, service, sandbox.createStubInstance(WinstonLoggerService));
    const response = nodeMocksHttp.createResponse();

    await controller.getMessages(nodeMocksHttp.createRequest({
      userId: 'user-1', params: { conversationId: 'conversation-1' },
    }) as never, response);

    assert.equal(response.statusCode, 200);
    const body = response._getJSONData();

    assert.deepEqual(body[0].webSources, savedWebMessageExample.webSources);
    assert.equal(body[0].timestamp, '2026-10-25T12:00:00.000Z');
    assert.equal(Object.hasOwn(body[1], 'webSources'), false);
    assertResponse('/api/v1/conversations/{conversationId}/messages', 'get', 200, body);
    const validate = schemaAt('/api/v1/conversations/{conversationId}/messages',
      'get/responses/200/content/application~1json/schema');

    assert.equal(validate([{ ...body[0], webSources: null }]), false);
    assert.equal(validate([{ ...body[0], webSources: { version: 2, entries: [] } }]), false);
    sinon.assert.calledOnceWithExactly(messages.getMessages, 'conversation-1', {}, 'user-1');
  });

  it('describes and delivers the painted preview only on its original user image', async () => {
    const conversations = sandbox.createStubInstance(ConversationServiceImpl);
    conversations.getConversationById.resolves({ id: 'conversation-1', title: 'Edit', userId: 'owner', model: 'model' });
    const messages = sandbox.createStubInstance(MessageAppServiceImpl);
    const expiresAt = '2026-12-03T20:00:00.000Z';
    const image = { type: 'image' as const, mediaId: 'source', url: 'https://media.example/source', urlExpiresAt: expiresAt };
    const editSelection = { maskMediaId: '11111111-1111-4111-8111-111111111111',
      maskUrl: 'https://media.example/mask', maskUrlExpiresAt: expiresAt };
    messages.getMessages.resolves([
      MessageMapper.toDto({ role: 'user', content: [{ ...image, editSelection }, image] }),
      MessageMapper.toDto({ role: 'assistant', content: [image] }),
    ]);
    const controller = new MessagesController(messages, conversations, sandbox.createStubInstance(WinstonLoggerService));
    const response = nodeMocksHttp.createResponse();
    await controller.getMessages(nodeMocksHttp.createRequest({ userId: 'owner', params: { conversationId: 'conversation-1' } }) as never, response);
    assert.equal(response.statusCode, 200);
    const body = response._getJSONData();
    assert.deepEqual(body[0].content, [{ ...image, editSelection }, image]);
    assert.deepEqual(body[1].content, [image]);
    assertResponse('/api/v1/conversations/{conversationId}/messages', 'get', 200, body);
  });

  it('describes the 422 response for a standalone internal mask on a user message', async () => {
    const conversations = sandbox.createStubInstance(ConversationServiceImpl);
    conversations.getConversationById.resolves({ id: 'conversation-1', title: 'Edit', userId: 'owner', model: 'model' });
    const messages = sandbox.createStubInstance(MessageAppServiceImpl);
    messages.saveMessage.rejects(new AppError(422, 'Attach the original image and supply its painted selection separately.', { code: 'image_edit_invalid_mask' }));
    const controller = new MessagesController(messages, conversations, sandbox.createStubInstance(WinstonLoggerService));
    const response = nodeMocksHttp.createResponse();
    await controller.addMessage(nodeMocksHttp.createRequest({ userId: 'owner', params: { conversationId: 'conversation-1' },
      body: { content: [{ type: 'image', mediaId: '11111111-1111-4111-8111-111111111111' }] } }) as never, response);
    assert.equal(response.statusCode, 422);
    assert.equal(response._getJSONData().code, 'image_edit_invalid_mask');
    assertResponse('/api/v1/conversations/{conversationId}/messages', 'post', 422, response._getJSONData());
  });

  it('describes serialized managed-conversation conflicts and mutation ownership misses', async () => {
    const application = sandbox.createStubInstance(ConversationAppServiceImpl);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const controller = new ConversationController(application, unused(), unused(), logger, unused());
    const managed = new AppError(409, 'Use the Subagents API to manage this Conversation.', { code: 'subagent_conversation_managed' });
    const notFound = new AppError(404, 'Conversation not found');
    const fixtures = [
      { method: 'put', suffix: '', handler: 'updateConversation', service: 'updateConversation', failures: [managed, notFound] },
      { method: 'post', suffix: '/clear', handler: 'clearConversation', service: 'clearConversationContext', failures: [managed, notFound] },
      { method: 'patch', suffix: '/model', handler: 'updateConversationModel', service: 'updateConversationModel', failures: [managed, notFound] },
      { method: 'delete', suffix: '', handler: 'deleteConversation', service: 'deleteConversation', failures: [managed,
        new AppError(409, 'Child tasks are still closing. Retry deletion after they settle.', { code: 'subagent_cleanup_pending' })] },
    ] as const;

    for (const fixture of fixtures) for (const failure of fixture.failures) {
      application[fixture.service].rejects(failure);
      const response = nodeMocksHttp.createResponse();

      await controller[fixture.handler](nodeMocksHttp.createRequest({ userId: 'user-1', params: { conversationId: 'child-conversation' },
        body: { title: 'Updated', model: 'configured-model' } }) as never, response);

      assert.equal(response.statusCode, failure.statusCode);
      const body = response._getJSONData();

      assert.deepEqual(body, JSON.parse(JSON.stringify(failure.toJSON())));
      assertResponse(`/api/v1/conversations/{conversationId}${fixture.suffix}`, fixture.method, failure.statusCode, body);
    }

    const conversations = sandbox.createStubInstance(ConversationServiceImpl);

    conversations.getConversationById.resolves({ id: 'child-conversation', userId: 'user-1', title: 'Child', model: 'model', purpose: 'subagent' });
    const messages = sandbox.createStubInstance(MessageAppServiceImpl);
    const messageController = new MessagesController(messages, conversations, logger);

    messages.saveMessage.rejects(managed);
    const response = nodeMocksHttp.createResponse();

    await messageController.addMessage(nodeMocksHttp.createRequest({ userId: 'user-1', params: { conversationId: 'child-conversation' },
      body: { content: [{ type: 'text', text: 'New instruction' }] } }) as never, response);

    assert.equal(response.statusCode, 409);
    assertResponse('/api/v1/conversations/{conversationId}/messages', 'post', 409, response._getJSONData());
  });

  for (const mutation of ['owner-change', 'deletion'] as const) {
    it(`serializes the concrete SQLite ${mutation} between message controller and application reads without side effects`, async () => {
      const database = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
      const logger = sandbox.createStubInstance(WinstonLoggerService);
      const forbiddenAccess = sandbox.spy();
      const forbiddenPort = <T>(): T => new Proxy({}, { get: (_target, name) => {
        forbiddenAccess(name);
        throw new Error(`Unexpected side effect: ${String(name)}`);
      } }) as T;

      try {
        await database.schema.createTable('instructions', table => {
          table.string('id').primary();
          table.text('content');
        });
        await createConversationsTable(database);
        await database('conversations').insert({ id: 'conversation-1', userId: 'user-1', title: 'Chat', model: 'model' });
        const dao = new KnexConversationDao(logger, database, unused(), unused());
        const conversations = new ConversationServiceImpl(unused(), new ConversationRepositoryImpl(dao), logger);
        const application = new MessageAppServiceImpl(forbiddenPort(), forbiddenPort(), forbiddenPort(), conversations, forbiddenPort());
        const controllerRead = sandbox.createStubInstance(ConversationServiceImpl);

        controllerRead.getConversationById.callsFake(async id => {
          const snapshot = await conversations.getConversationById(id);

          assert.equal(snapshot.userId, 'user-1');
          // Retain the controller's owned snapshot while changing the actual row
          // before the application performs its independent authority check.
          const row = database('conversations').where({ id });

          if (mutation === 'owner-change') await row.update({ userId: 'other-user' });
          else await row.delete();

          return snapshot;
        });
        const controller = new MessagesController(application, controllerRead, logger);
        const response = nodeMocksHttp.createResponse();

        await controller.addMessage(nodeMocksHttp.createRequest({ userId: 'user-1', params: { conversationId: 'conversation-1' },
          body: { content: [{ type: 'text', text: 'New instruction' }] } }) as never, response);
        const status = mutation === 'owner-change' ? 404 : 500;

        assert.equal(response.statusCode, status);
        assert.deepEqual(response._getJSONData(), mutation === 'owner-change'
          ? { error: 'Conversation not found', status: 404 }
          : { error: 'An error occurred while adding message' });
        assertResponse('/api/v1/conversations/{conversationId}/messages', 'post', status, response._getJSONData());

        sinon.assert.calledOnceWithExactly(controllerRead.getConversationById, 'conversation-1');
        sinon.assert.notCalled(forbiddenAccess);
      } finally {
        await database.destroy();
      }
    });
  }

  it('allows omitted bodies for default local-agent session creation and marking a conversation read', async () => {
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const sessions = sandbox.createStubInstance(LocalAgentToolService);
    const session = { sessionId: 'session-1', userId: 'user-1', status: 'pending' as const,
      createdAt: '2026-10-24T12:00:00.000Z', updatedAt: '2026-10-24T12:00:00.000Z', expiresAt: '2026-10-24T12:30:00.000Z' };

    sessions.createSession.resolves(session);
    sessions.toSessionView.callsFake(record => LocalAgentToolService.prototype.toSessionView.call(sessions, record));
    const sessionController = new SessionsController(logger, sessions, unused(), unused());
    const request = nodeMocksHttp.createRequest({ userId: 'user-1' });

    request.body = undefined;
    const created = nodeMocksHttp.createResponse();

    await sessionController.createLocalAgentSession(request, created);

    assert.equal(created.statusCode, 201);
    assertResponse('/api/v1/sessions/local-agent', 'post', 201, created._getJSONData());

    sinon.assert.calledOnceWithExactly(sessions.createSession, 'user-1', { deviceId: undefined });

    const application = sandbox.createStubInstance(ConversationAppServiceImpl);

    application.markConversationRead.resolves({ conversationId: 'conversation-1', lastReadMessageSequence: 12 });
    const controller = new ConversationController(application, unused(), unused(), logger, unused());
    const readRequest = nodeMocksHttp.createRequest({ userId: 'user-1', params: { conversationId: 'conversation-1' } });

    readRequest.body = undefined;
    const marked = nodeMocksHttp.createResponse();

    await controller.markConversationRead(readRequest as never, marked);

    assert.equal(marked.statusCode, 200);
    assertResponse('/api/v1/conversations/{conversationId}/read', 'post', 200, marked._getJSONData());

    sinon.assert.calledOnceWithExactly(application.markConversationRead, 'conversation-1', 'user-1', undefined);

    for (const path of ['/api/v1/sessions/local-agent', '/api/v1/conversations/{conversationId}/read']) {
      const body = document.paths?.[path]?.post?.requestBody;

      assert(body && !('$ref' in body));
      assert.equal(body.required, false);
    }
  });

  it('preserves unvalidated conversation settings through the real app, domain service and controller', async () => {
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const repository = sandbox.createStubInstance(ConversationRepositoryImpl);
    const stored = new Map<string, Conversation>();

    repository.saveConversation.callsFake(async conversation => {
      stored.set(conversation.id!, conversation);
      return conversation;
    });
    repository.getConversation.callsFake(async filters => stored.get(filters.id!) ?? null);
    repository.getConversationById.callsFake(async id => stored.get(id)!);
    const messages = sandbox.createStubInstance(MessageRepositoryImpl);

    messages.getLatestSequence.resolves(null);
    const instructions = sandbox.createStubInstance(InstructionResolverImpl);

    instructions.resolveConversationPersonalizationSnapshot.resolves(null);
    const publisher = sandbox.createStubInstance(UserConversationEventPublisherImpl);

    publisher.publishConversationUpdated.resolves();
    const readStates = sandbox.createStubInstance(ConversationReadStateServiceImpl);

    readStates.getConversationReadState.resolves(null);
    const application = new ConversationAppServiceImpl(unused(), new ConversationServiceImpl(messages, repository, logger),
      readStates, messages, unused(), instructions, logger, publisher, unused(), unused());
    const controller = new ConversationController(application, unused(), unused(), logger, unused());

    for (const settings of [{ temperature: 0.5, customOption: true }, '{"temperature":0.5}', null, false, [1, 'legacy']]) {
      const created = nodeMocksHttp.createResponse();
      const next = sandbox.spy();

      await controller.createConversation(nodeMocksHttp.createRequest({ userId: 'user-1',
        body: { title: 'Fixture', model: 'model', settings } }) as never, created, next);

      sinon.assert.notCalled(next);
      assert.equal(created.statusCode, 200);
      assert.deepEqual(created._getJSONData().settings, settings);
      assertResponse('/api/v1/conversations', 'post', 200, created._getJSONData());
      const retrieved = nodeMocksHttp.createResponse();

      await controller.getConversationById(nodeMocksHttp.createRequest({ userId: 'user-1',
        params: { conversationId: created._getJSONData().id } }) as never, retrieved);
      const retrievedBody = JSON.parse(JSON.stringify(retrieved._getData()));

      assert.deepEqual(retrievedBody.settings, settings);
      assertResponse('/api/v1/conversations/{conversationId}', 'get', 200, retrievedBody);
    }
  });
});
