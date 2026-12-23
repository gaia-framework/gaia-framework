import 'reflect-metadata';
import assert from 'node:assert/strict';
import express, { type Router } from 'express';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import type { HttpApiContract } from '../../../src/shared/http/openapi/HttpApiContract.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { up as createInstructions } from '../../../src/core/infrastructure/persistence/db/knex/migrations/instructions/20250623005200_create_instructions_table.js';
import { up as createAssistants } from '../../../src/core/infrastructure/persistence/db/knex/migrations/assistants/20250623005307_create_assistants_table.js';
import { up as createConversations } from '../../../src/core/infrastructure/persistence/db/knex/migrations/conversations/20250623005427_create_conversations_table.js';
import { up as createRuns } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260322164829_create_runs_table.js';
import { up as addVoiceDelegationMode } from '../../../src/core/infrastructure/persistence/db/knex/migrations/assistants/20261121000100_add_assistant_voice_delegation_mode.js';
import { up as addSubagentConfiguration } from '../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261020000200_add_subagent_configuration.js';
import { up as createPrompts } from '../../../src/core/infrastructure/persistence/db/knex/migrations/prompts/20250727232527_create_prompts_table.js';
import { KnexAssistantDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexAssistantDao.js';
import { KnexPromptsDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexPromptsDao.js';
import { AssistantRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/assistants/AssistantRepositoryImpl.js';
import { AssistantServiceImpl } from '../../../src/core/domain/services/assistants/AssistantServiceImpl.js';
import { AssistantAppServiceImpl } from '../../../src/core/application/services/assistants/AssistantAppServiceImpl.js';
import { PromptsAppServiceImpl } from '../../../src/core/application/services/prompts/PromptsAppServiceImpl.js';
import { AssistantsController } from '../../../src/core/infrastructure/api/v1/controllers/assistants/AssistantsController.js';
import { PromptsController } from '../../../src/core/infrastructure/api/v1/controllers/prompts/PromptsController.js';
import { AssistantsRouter } from '../../../src/core/infrastructure/api/v1/routers/assistants/AssistantsRouter.js';
import { PromptsRouter } from '../../../src/core/infrastructure/api/v1/routers/prompts/PromptsRouter.js';
import { assistantsContract } from '../../../src/core/infrastructure/api/v1/routers/assistants/AssistantsRouter.openapi.js';
import { promptsContract } from '../../../src/core/infrastructure/api/v1/routers/prompts/PromptsRouter.openapi.js';
import { up as createExecutionRuns } from '../../../src/modules/executions/infrastructure/persistence/db/knex/migrations/execution_runs/20260221023111_create_execution_runs_table.js';
import { up as addIdempotencyKey } from '../../../src/modules/executions/infrastructure/persistence/db/knex/migrations/execution_runs/20260728000100_add_execution_run_idempotency_key.js';
import { KnexExecutionRunDao } from '../../../src/modules/executions/infrastructure/persistence/dao/knex/KnexExecutionRunDao.js';
import { ExecutionRunRepositoryImpl } from '../../../src/modules/executions/infrastructure/persistence/repositories/ExecutionRunRepositoryImpl.js';
import { ExecutionRunAppServiceImpl } from '../../../src/modules/executions/application/services/ExecutionRunAppServiceImpl.js';
import { AdminAuthorizationMiddlewareImpl } from '../../../src/infrastructure/api/v1/middleware/AdminAuthorizationMiddlewareImpl.js';
import { ExecutionRunController } from '../../../src/modules/executions/infrastructure/api/ExecutionRunController.js';
import { ExecutionRunRouter } from '../../../src/modules/executions/infrastructure/api/ExecutionRunRouter.js';
import { executionRunHttpContract } from '../../../src/modules/executions/infrastructure/api/openapi/ExecutionRunRouter.openapi.js';

import { ConfigService } from '@gaia-framework/config';
import type { AuthMiddleware } from '../../../src/core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import { up as createOAuthTokens } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/oauth_tokens/20260201220535_create_oauth_tokens_table.js';
import { KnexOAuthTokenDao } from '../../../src/modules/integrations/infrastructure/persistence/dao/knex/KnexOAuthTokenDao.js';
import { OAuthTokenRepositoryImpl } from '../../../src/modules/integrations/infrastructure/persistence/repositories/OAuthTokenRepositoryImpl.js';
import { OAuthTokenAppService } from '../../../src/modules/integrations/application/services/oauth/OAuthTokenAppService.js';
import { IntegrationAppServiceImpl } from '../../../src/modules/integrations/application/services/integrations/IntegrationAppServiceImpl.js';
import { GithubIntegrationAppService } from '../../../src/modules/integrations/application/services/providers/GithubIntegrationAppService.js';
import { IntegrationsController } from '../../../src/modules/integrations/infrastructure/api/IntegrationsController.js';
import { IntegrationsRouter } from '../../../src/modules/integrations/infrastructure/api/IntegrationsRouter.js';
import { integrationsHttpContract } from '../../../src/modules/integrations/infrastructure/api/openapi/IntegrationsRouter.openapi.js';

import { up as createScheduledTasks } from '../../../src/core/infrastructure/persistence/db/knex/migrations/scheduled_tasks/20260325000100_create_scheduled_task_tables.js';
import { up as addTaskVersions } from '../../../src/core/infrastructure/persistence/db/knex/migrations/scheduled_tasks/20260802000200_add_task_versions.js';
import { KnexTaskDefinitionDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexTaskDefinitionDao.js';
import { KnexTaskExecutionDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexTaskExecutionDao.js';
import { TaskDefinitionRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/tasks/TaskDefinitionRepositoryImpl.js';
import { TaskExecutionRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/tasks/TaskExecutionRepositoryImpl.js';
import { TaskDefinitionServiceImpl } from '../../../src/core/application/services/tasks/TaskDefinitionServiceImpl.js';
import { TaskScheduleService } from '../../../src/core/application/services/tasks/TaskScheduleService.js';
import { ScheduledTaskWakeupService } from '../../../src/core/application/services/tasks/ScheduledTaskWakeupService.js';
import { TaskDefinitionController } from '../../../src/core/infrastructure/api/v1/controllers/tasks/TaskDefinitionController.js';
import { TaskDefinitionsRouter } from '../../../src/core/infrastructure/api/v1/routers/tasks/TaskDefinitionsRouter.js';
import { tasksContract } from '../../../src/core/infrastructure/api/v1/routers/tasks/TaskDefinitionsRouter.openapi.js';
import { up as createAuthenticators } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/user_authenticators/20260331000100_create_user_authenticators_table.js';
import { KnexUserAuthenticatorDao } from '../../../src/modules/user/infrastructure/persistence/dao/knex/KnexUserAuthenticatorDao.js';
import { toCurrentUserResponseDto } from '../../../src/modules/user/application/dtos/responses/CurrentUserResponseDto.js';
import { usersHttpContract } from '../../../src/modules/user/infrastructure/api/v1/routers/openapi/UsersRouter.openapi.js';

function unused<T>(): T {
  return new Proxy({}, {
    get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); },
  }) as T;
}

const owner = 'contract-owner';

function authenticatedApp(router: Router, role?: string) {
  return express().use(
    express.json(),
    (req, _res, next) => {
      Object.assign(req, { userId: owner, ...(role && { user: { id: owner, role } }) });
      next();
    },
    router,
  );
}

function assertContractResponse(
  contract: HttpApiContract,
  path: string,
  method: 'get' | 'post' | 'put',
  response: { status: number; body: unknown },
): void {
  const document = createDocument({
    openapi: '3.1.1',
    info: { title: contract.router, version: 'test' },
    paths: contract.paths,
  });
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(document, 'persisted');
  const pointer = path.replace(/~/g, '~0').replace(/\//g, '~1');
  const validate = ajv.getSchema(
    `persisted#/paths/${pointer}/${method}/responses/${response.status}/content/application~1json/schema`,
  );
  assert(validate, `${method} ${path} HTTP ${response.status} must have a JSON response contract`);
  assert(validate(response.body), ajv.errorsText(validate.errors));
}

describe('Persisted HTTP responses match OpenAPI contracts', () => {
  const sandbox = sinon.createSandbox();
  let database: Knex;

  beforeEach(async () => {
    database = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    // Only the owner's ID is needed by these production migrations and adapter paths.
    await database.schema.createTable('users', (table) => table.string('id').primary());
    await database('users').insert({ id: owner });
    await createInstructions(database);
    await createAssistants(database);
    await createConversations(database);
    await createRuns(database);
    await addSubagentConfiguration(database);
    await addVoiceDelegationMode(database);
    await createPrompts(database);
    await createExecutionRuns(database);
    await addIdempotencyKey(database);
  });

  afterEach(async () => {
    sandbox.restore();

    await database?.destroy();
  });

  it('serializes SQLite passkey backup flags through the current-user DTO', async () => {
    await createAuthenticators(database);

    const dao = new KnexUserAuthenticatorDao(database, unused());
    const now = new Date();
    const user = {
      id: owner, type: 'user' as const, status: 'active' as const, role: 'user' as const,
      createdAt: now, updatedAt: now
    };

    for (const backedUp of [false, true, null]) {
      await database('user_authenticators').insert({
        id: `passkey-${backedUp}`,
        userId: owner,
        type: 'webauthn',
        backedUp,
        credentialId: `synthetic-${backedUp}`,
        publicKey: 'synthetic-public-key',
      });
    }

    const authenticators = await dao.findByUserId(owner);

    const body = JSON.parse(JSON.stringify(toCurrentUserResponseDto(user, [], authenticators)));
    const summaries = new Map<string, Record<string, unknown>>(
      body.authenticators.map((value: Record<string, unknown>) => [value.id, value]),
    );

    assert.equal(summaries.get('passkey-false')?.backedUp, 0);
    assert.equal(summaries.get('passkey-true')?.backedUp, 1);
    assert(!Object.hasOwn(summaries.get('passkey-null')!, 'backedUp'));
    assert(!JSON.stringify(body).includes('synthetic-public-key'));
    assertContractResponse(usersHttpContract, '/me', 'get', { status: 200, body });
  });

  it('retrieves and lists an API-created assistant with a null external ID', async () => {
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const repository = new AssistantRepositoryImpl(new KnexAssistantDao(logger, database));
    const service = new AssistantAppServiceImpl(logger, new AssistantServiceImpl(logger, repository), repository);
    const app = authenticatedApp(new AssistantsRouter(new AssistantsController(service, logger)).router);

    const created = await request(app).post('/').send({
      name: 'Research',
      description: '',
      model: 'configured-model',
      instructions: 'Cite sources.',
    }).expect(200);

    assertContractResponse(assistantsContract, '/', 'post', created);

    const retrieved = await request(app).get(`/${created.body.id}`).expect(200);

    assert.equal(retrieved.body.assistant.externalId, null);
    assert(!Object.hasOwn(retrieved.body.assistant, 'delegation'));
    assertContractResponse(assistantsContract, '/{assistantId}', 'get', retrieved);

    const listed = await request(app).get('/').expect(200);

    assert.equal(listed.body.assistants[0].externalId, null);
    assertContractResponse(assistantsContract, '/', 'get', listed);
  });

  it('persists explicit assistant delegation through the current schema and HTTP projection', async () => {
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const repository = new AssistantRepositoryImpl(new KnexAssistantDao(logger, database));
    const service = new AssistantAppServiceImpl(logger, new AssistantServiceImpl(logger, repository), repository);
    const app = authenticatedApp(new AssistantsRouter(new AssistantsController(service, logger)).router);
    const created = await request(app).post('/').send({
      name: 'Delegating reviewer',
      description: '',
      model: 'configured-model',
      instructions: 'Cite sources.',
      delegation: { enabled: true },
      voiceDelegationMode: 'responses',
    }).expect(200);

    assertContractResponse(assistantsContract, '/', 'post', created);
    const retrieved = await request(app).get(`/${created.body.id}`).expect(200);

    assert.deepEqual(retrieved.body.assistant.delegation, { enabled: true });
    assertContractResponse(assistantsContract, '/{assistantId}', 'get', retrieved);
    const listed = await request(app).get('/').expect(200);

    assert.equal(listed.body.assistants[0].voiceDelegationMode, 'responses');
    assert.equal(retrieved.body.assistant.voiceDelegationMode, 'responses');
    const endpoint = `/${created.body.id}`;
    await request(app).patch(endpoint).send({ name: 'Renamed' }).expect(200);
    assert.equal((await request(app).get(endpoint)).body.assistant.voiceDelegationMode, 'responses');
    await request(app).patch(endpoint).send({ voiceDelegationMode: 'invalid' }).expect(400);
    await request(app).patch(endpoint).send({ voiceDelegationMode: null }).expect(200);
    assert(!Object.hasOwn((await request(app).get(endpoint)).body.assistant, 'voiceDelegationMode'));
    assert.deepEqual(listed.body.assistants[0].delegation, { enabled: true });
    assertContractResponse(assistantsContract, '/', 'get', listed);
  });

  it('preserves null prompt descriptions and SQLite default timestamps across CRUD responses', async () => {
    const controller = new PromptsController(new PromptsAppServiceImpl(new KnexPromptsDao(database)));
    const app = authenticatedApp(new PromptsRouter(controller).router);

    const created = await request(app).post('/').send({
      name: 'Summary', content: [{ type: 'text', text: 'Summarize this.' }],
    }).expect(200);

    assert.equal(created.body.prompt.description, null);
    assert.match(created.body.prompt.createdAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assertContractResponse(promptsContract, '/', 'post', created);

    const retrieved = await request(app).get(`/${created.body.prompt.id}`).expect(200);

    assertContractResponse(promptsContract, '/{id}', 'get', retrieved);

    for (const path of ['/', '/user']) {
      const listed = await request(app).get(path).expect(200);

      assert.equal(listed.body.prompts[0].description, null);
      assertContractResponse(promptsContract, path, 'get', listed);
    }

    const updated = await request(app).put(`/${created.body.prompt.id}`).send({ name: 'Updated' }).expect(200);

    assert.equal(updated.body.prompt.description, null);
    assert.match(updated.body.prompt.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
    assertContractResponse(promptsContract, '/{id}', 'put', updated);
  });

  for (const status of ['queued', 'succeeded']) {
    it(`retrieves a persisted ${status} execution with nullable scalar fields`, async () => {
      const dao = new KnexExecutionRunDao(database);

      const run = await dao.createRun({ id: 'execution-1', type: 'scheduled_task', status });

      const service = new ExecutionRunAppServiceImpl(new ExecutionRunRepositoryImpl(dao));
      const app = authenticatedApp(new ExecutionRunRouter(new ExecutionRunController(service), new AdminAuthorizationMiddlewareImpl()).router, 'admin');

      const response = await request(app).get(`/${run.id}`).expect(200);

      for (const field of ['triggerKind', 'triggerId']) {
        assert.equal(response.body.run[field], null, field);
      }

      for (const field of [
        'queueProvider', 'queueName', 'queueJobId', 'idempotencyKey', 'lastError', 'metadata',
        'startedAt', 'finishedAt', 'processingToken', 'processingOwnerId', 'processingLeaseExpiresAt',
      ]) {
        assert(!Object.hasOwn(response.body.run, field), `${field} is omitted from status`);
      }

      assertContractResponse(executionRunHttpContract, '/{runId}', 'get', response);
    });
  }

  it('keeps worker diagnostics in persistence and out of execution history', async () => {
    const dao = new KnexExecutionRunDao(database);

    await dao.createRun({
      id: 'execution-1',
      type: 'scheduled_task',
      status: 'succeeded',
      triggerKind: 'task',
      triggerId: 'task-1',
      idempotencyKey: 'internal-key',
      lastError: 'internal-diagnostics',
    });

    const service = new ExecutionRunAppServiceImpl(new ExecutionRunRepositoryImpl(dao));
    const app = authenticatedApp(new ExecutionRunRouter(new ExecutionRunController(service), new AdminAuthorizationMiddlewareImpl()).router, 'admin');

    const response = await request(app).get('/').query({ triggerKind: 'task', triggerId: 'task-1' }).expect(200);

    assert.equal(response.body.runs[0].id, 'execution-1');
    assert(!Object.hasOwn(response.body.runs[0], 'idempotencyKey'));
    assert(!Object.hasOwn(response.body.runs[0], 'lastError'));
    const persisted = await service.getRunById('execution-1');
    assert.equal(persisted?.idempotencyKey, 'internal-key');
    assert.equal(persisted?.lastError, 'internal-diagnostics');
    assertContractResponse(executionRunHttpContract, '/', 'get', response);
  });
  it('lists GitHub repositories through the enabled owner route', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('integrations.github.enabled').returns(true);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const github = sandbox.createStubInstance(GithubIntegrationAppService);
    const repositories = [{ id: '719', fullName: 'example/app' }];
    github.listAppRepositories.withArgs(owner, '42').resolves(repositories);
    const controller = new IntegrationsController(
      unused(), logger, unused(), config, unused(), github, unused(), unused(),
    );
    const auth = { authenticate: (_req, _res, next) => Promise.resolve(next()) } as AuthMiddleware;
    const app = authenticatedApp(new IntegrationsRouter(controller, auth, config, logger).router);

    const response = await request(app).get('/github/app/installations/42/repositories').expect(200);
    assert.deepEqual(response.body.repositories, repositories);
    assert.equal(response.headers['cache-control'], 'no-store');
    assertContractResponse(integrationsHttpContract, '/github/app/installations/{installationId}/repositories', 'get', response);
  });

  it('normalizes persisted SQLite primary flags in connected-account responses', async () => {
    await createOAuthTokens(database);
    await database('oauth_tokens').insert({
      id: 'credential-example',
      userId: owner,
      provider: 'github',
      providerAccountId: 'account-example',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const config = sandbox.createStubInstance(ConfigService);

    config.getString.withArgs('integrations.oauthTokenEncryptionKey').returns('11'.repeat(32));
    config.getOptionalBoolean.withArgs('integrations.github.enabled').returns(true);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const store = new OAuthTokenAppService(new OAuthTokenRepositoryImpl(new KnexOAuthTokenDao(config, database)));
    const service = new IntegrationAppServiceImpl(store, unused(), unused(), unused(), unused(), logger);
    const controller = new IntegrationsController(
      unused(), logger, service, config, unused(), unused(), unused(), unused(),
    );
    const auth = { authenticate: (_req, _res, next) => Promise.resolve(next()) } as AuthMiddleware;
    const app = authenticatedApp(new IntegrationsRouter(controller, auth, config, logger).router);

    const response = await request(app).get('/connected').expect(200);

    assert.equal(response.body.integrations[0].isPrimary, false);
    assert.equal(response.body.integrations[0].providerAccountUsername, null);
    assertContractResponse(integrationsHttpContract, '/connected', 'get', response);

    assert(!Object.hasOwn(response.body.integrations[0], 'accessToken'));
    assert(!Object.hasOwn(response.body.integrations[0], 'refreshToken'));

    await database('oauth_tokens').where({ id: 'credential-example' }).update({
      isPrimary: true, providerAccountUsername: 'alex-example',
    });
    const primary = await request(app).get('/connected').expect(200);

    assert.equal(primary.body.integrations[0].isPrimary, true);
    assertContractResponse(integrationsHttpContract, '/connected', 'get', primary);
  });

  it('preserves scheduled Run execution limits through real HTTP creation, persistence and replacement', async () => {
    await createScheduledTasks(database);
    await addTaskVersions(database);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const tasks = new KnexTaskDefinitionDao(logger, database);
    const wakeup = sandbox.createStubInstance(ScheduledTaskWakeupService);

    wakeup.scheduleTask.resolves();
    const service = new TaskDefinitionServiceImpl(
      new TaskDefinitionRepositoryImpl(tasks),
      new TaskExecutionRepositoryImpl(new KnexTaskExecutionDao(logger, database)),
      new TaskScheduleService(sandbox.createStubInstance(ConfigService), logger), unused(), wakeup, logger,
    );
    const app = authenticatedApp(new TaskDefinitionsRouter(new TaskDefinitionController(service, logger)).router);
    const payload = { kind: 'run', content: [{ type: 'text', text: 'Synthetic scheduled work.' }] };
    const execution = {
      maxToolCallRounds: null,
      maxDurationMs: null,
      budget: { maxRequests: 40, maxReservedInputTokens: null },
      context: { mode: 'auto' }
    };
    const created = await request(app).post('/').send({
      executionMode: 'run',
      deliveryChannels: ['conversation'],
      schedule: { dueAt: new Date(Date.now() + 3_600_000).toISOString(), timezone: 'UTC' },
      payload: { ...payload, execution }
    }).expect(201);

    assertContractResponse(tasksContract, '/', 'post', created);
    const taskId = created.body.id;
    const read = await request(app).get(`/${taskId}`).expect(200);

    assert.deepEqual(read.body.payload.execution, execution);
    assertContractResponse(tasksContract, '/{taskId}', 'get', read);
    assert(!Object.hasOwn(read.body, 'version'));

    const unchanged = await request(app).put(`/${taskId}`).send({ deliveryChannels: ['conversation', 'websocket'] }).expect(200);

    assert.deepEqual(unchanged.body.payload.execution, execution);
    assertContractResponse(tasksContract, '/{taskId}', 'put', unchanged);

    for (const invalid of [{ maxToolCallRounds: 0 }, { budget: { maxRequests: -1 } }, { context: { mode: 'unknown' } }]) {
      const rejected = await request(app).put(`/${taskId}`).send({ payload: { ...payload, execution: invalid } }).expect(400);

      assertContractResponse(tasksContract, '/{taskId}', 'put', rejected);
      assert.deepEqual((await request(app).get(`/${taskId}`).expect(200)).body.payload.execution, execution);
    }

    const reset = await request(app).put(`/${taskId}`).send({ payload }).expect(200);

    assert(!Object.hasOwn(reset.body.payload, 'execution'));
    assertContractResponse(tasksContract, '/{taskId}', 'put', reset);
    const stored = await request(app).get(`/${taskId}`).expect(200);

    assert(!Object.hasOwn(stored.body.payload, 'execution'));
    assertContractResponse(tasksContract, '/{taskId}', 'get', stored);
  });

  it('reads a persisted task execution with nullable links and error fields', async () => {
    await createScheduledTasks(database);
    await addTaskVersions(database);

    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const tasks = new KnexTaskDefinitionDao(logger, database);
    const executions = new KnexTaskExecutionDao(logger, database);
    const now = new Date();

    await tasks.save({
      id: 'task-example',
      userId: owner,
      triggerType: 'schedule',
      executionMode: 'message',
      status: 'active',
      conversationRoutingPolicy: 'dedicated_conversation',
      deliveryChannels: ['conversation'],
      schedule: { dueAt: now, timezone: 'UTC' },
      payload: { kind: 'message', content: [{ type: 'text', text: 'Synthetic task.' }] },
      nextTriggerAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await executions.create({
      id: 'task-execution-example',
      taskDefinitionId: 'task-example',
      userId: owner,
      executionMode: 'message',
      status: 'running',
      deliveryChannels: ['conversation'],
      scheduledFor: now,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const service = new TaskDefinitionServiceImpl(
      new TaskDefinitionRepositoryImpl(tasks), new TaskExecutionRepositoryImpl(executions),
      unused(), unused(), unused(), logger,
    );
    const app = authenticatedApp(new TaskDefinitionsRouter(new TaskDefinitionController(service, logger)).router);

    const listed = await request(app).get('/task-example/executions').expect(200);

    for (const field of ['runId', 'messageId', 'errorMessage', 'skipReason']) {
      assert.equal(listed.body[0][field], null);
    }

    assert(!Object.hasOwn(listed.body[0], 'completedAt'));
    assertContractResponse(tasksContract, '/{taskId}/executions', 'get', listed);

    const retrieved = await request(app).get('/task-example/executions/task-execution-example').expect(200);

    assertContractResponse(tasksContract, '/{taskId}/executions/{executionId}', 'get', retrieved);
  });
});
