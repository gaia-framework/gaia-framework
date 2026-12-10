import { up as addCognition } from '../../../src/core/infrastructure/persistence/db/knex/migrations/memories/20261208000100_add_cognitive_memory.js';
import { up as addDefaultAssistant, down as dropDefaultAssistant } from '../../../src/core/infrastructure/persistence/db/knex/migrations/conversations/20261116000300_add_project_default_assistant.js';
import { up as addPins, down as dropPins } from '../../../src/core/infrastructure/persistence/db/knex/migrations/conversations/20261116000200_add_project_pinning.js';
import { down as dropContextScope } from '../../../src/core/infrastructure/persistence/db/knex/migrations/conversations/20261116000100_add_project_context_scope.js';
import { randomUUID } from 'node:crypto';
import { KnexMemoryDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexMemoryDao.js';
import { KnexMemorySearchRepository } from '../../../src/core/infrastructure/persistence/repositories/memory/KnexMemorySearchRepository.js';
import { up as createMemorySearch } from '../../../src/core/infrastructure/persistence/db/knex/migrations/memories/20260713000100_create_memory_search_tables.js';
import { computeMemoryContentHash } from '../../../src/core/domain/services/memory/MemoryPolicy.js';
import { addProjectContextSchema } from '../../../src/core/infrastructure/persistence/ProjectContextSchema.test.fixture.js';
import { KnexMessageDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexMessageDao.js';
import { up as createMessages } from '../../../src/core/infrastructure/persistence/db/knex/migrations/messages/20250623010752_create_messages_table.js';
import { BOT_EXTERNAL_IDENTITY_PROVIDERS } from '../../../src/shared/types/BotServiceAuthority.js';
import assert from 'node:assert/strict';
import express from 'express';
import createKnex, { type Knex } from 'knex';
import request from 'supertest';
import sinon from 'sinon';
import { KnexProjectRepository } from '../../../src/core/infrastructure/persistence/repositories/projects/KnexProjectRepository.js';
import { ProjectAppService } from '../../../src/core/application/services/projects/ProjectAppService.js';
import { ProjectsController } from '../../../src/core/infrastructure/api/v1/controllers/projects/ProjectsController.js';
import { ProjectsRouter } from '../../../src/core/infrastructure/api/v1/routers/projects/ProjectsRouter.js';
import { ProjectSchema } from '../../../src/core/infrastructure/api/v1/routers/projects/ProjectsRouter.openapi.js';
import {
  up,
  down,
} from '../../../src/core/infrastructure/persistence/db/knex/migrations/conversations/20261115000100_add_projects.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { UserConversationEventPublisherImpl } from '../../../src/core/domain/services/conversations/UserConversationEventPublisherImpl.js';
import type { UserEventDispatcher } from '../../../src/core/domain/services/user-events/UserEventDispatcher.js';
import { KnexRunDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexRunDao.js';
import type { MediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import type { Run } from '../../../src/core/domain/models/runs/Run.js';

const conversationId = '11111111-1111-4111-8111-111111111111';
const foreignId = '22222222-2222-4222-8222-222222222222';

for (const dialect of ['sqlite', ...(process.env.GAIA_PROJECT_CONTEXT_PG_PORT ? ['postgres'] : [])]) {
describe(`Private projects persistence and HTTP contracts (${dialect})`, () => {
  const sandbox = sinon.createSandbox();
  let database: Knex;
  let schema: string | undefined;
  let repository: KnexProjectRepository;
  let app: express.Express;
  let runs: KnexRunDao;

  beforeEach(async () => {
    if (dialect === 'postgres') {
      schema = `project_context_${randomUUID().replaceAll('-', '')}`;
      database = createKnex({
        client: 'pg',
        connection: { host: '127.0.0.1', port: Number(process.env.GAIA_PROJECT_CONTEXT_PG_PORT),
          database: 'gaia_project_context', user: 'postgres', password: 'disposable_project_context' },
        searchPath: [schema], pool: { min: 0, max: 4 },
      });
      await database.raw('CREATE SCHEMA ??', [schema]);
    } else {
      database = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
      await database.raw('PRAGMA foreign_keys = ON');
    }
    await database.schema.createTable('users', (table) =>
      table.string('id').primary(),
    );
    await database.schema.createTable('instructions', (table) => {
      table.uuid('id').primary();
      table.string('userId').notNullable();
      table.text('content').notNullable();
      table.timestamp('createdAt');
      table.timestamp('updatedAt');
    });
    await database.schema.createTable('conversations', (table) => {
      table.string('id').primary();
      table.string('userId');
      table.string('purpose').defaultTo('chat');
      table.string('sourceServiceUserId');
      table.timestamp('sourceServiceBoundAt');
      table.string('source');
      table.text('instructions');
      table.timestamp('lastActivityAt');
    });
    await database.schema.createTable('conversation_participants', (table) => {
      table.string('conversationId');
      table.string('userId');
    });
    await database.schema.createTable('runs', (table) => {
      table.string('id').primary();
      table.string('conversationId');
      table.string('userId');
      table.string('triggerMessageId');
      table.string('status');
      table.string('engineType');
      table.timestamp('createdAt');
      table.timestamp('updatedAt');
    });
    await database('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await database('conversations').insert([
      {
        id: conversationId,
        userId: 'owner',
        instructions: 'Keep this chat preference',
        lastActivityAt: new Date(1000),
      },
      { id: foreignId, userId: 'other' },
    ]);
    await up(database);
    await addProjectContextSchema(database);
    await createMessages(database);
    await database.schema.createTable('admission_side_effects', table => {
      table.string('kind');
      table.string('ownerId');
    });

    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const publisher = sandbox.createStubInstance(
      UserConversationEventPublisherImpl,
    );
    const events = {
      dispatch: sandbox.stub().resolves(),
    } as unknown as UserEventDispatcher;
    repository = new KnexProjectRepository(database);
    const media: MediaReferenceRecorder = {
      addReferences: async (trx, _type, ownerId) => {
        await trx('admission_side_effects').insert({ kind: 'media', ownerId });
      },
      replaceReferences: async () => {},
      deleteReferences: async () => {},
      deleteReferencesForOwners: async () => {},
    };
    const messages = new KnexMessageDao(logger, database, {
      markDirty: async (trx, input) => {
        await trx('admission_side_effects').insert({ kind: 'recall', ownerId: input.conversationId });
      },
    }, media);
    runs = new KnexRunDao(logger, database, media, messages);
    const service = new ProjectAppService(
      repository,
      publisher,
      events,
      logger,
    );
    app = express().use(
      express.json(),
      (req, _res, next) => {
        Object.assign(req, {
          userId:
            req.headers['x-test-user'] === 'anonymous'
              ? undefined
              : (req.headers['x-test-user'] ?? 'owner'),
        });
        next();
      },
      new ProjectsRouter(new ProjectsController(service, logger)).router,
    );
  });

  it('keeps memory mode immutable and requires explicit emptying of Project-only projects', async () => {
    const created = await request(app).post('/').send({ name: 'Private', memoryMode: 'project-only' }).expect(201);
    const project = created.body;
    assert.equal(project.memoryMode, 'project-only');
    await request(app).patch(`/${project.id}`).send({ memoryMode: 'default', expectedRevision: project.revision }).expect(400);
    await repository.moveConversation(conversationId, 'owner', project.id);
    await assert.rejects(repository.delete(project.id, 'owner'), /Move or delete/);
    assert.equal((await database('conversations').where({ id: conversationId }).first()).projectId, project.id);
    await repository.moveConversation(conversationId, 'owner', null);
    await repository.delete(project.id, 'owner');
  });

  it('blocks moves while realtime context is leased and permits them after release', async () => {
    const { KnexConversationContextLeaseRepository } = await import('../../../src/core/infrastructure/persistence/repositories/projects/KnexConversationContextLeaseRepository.js');
    const leases = new KnexConversationContextLeaseRepository(database);
    const created = await request(app).post('/').send({ name: 'Target' }).expect(201);
    await leases.acquire('connection', conversationId, 'owner', Date.now() + 30000);
    await assert.rejects(repository.moveConversation(conversationId, 'owner', created.body.id), /voice sessions/);
    await leases.release('connection');
    await repository.moveConversation(conversationId, 'owner', created.body.id);
  });

  it('ignores inactive call history but fences a disconnected call with a live lease', async () => {
    const created = await request(app).post('/').send({ name: 'Target' }).expect(201);
    await database('realtime_sessions').insert({ id: 'old-call', conversationId, status: 'disconnected' });
    await database('voice_sessions').insert({ sessionId: 'old-call', conversationId, status: 'disconnected', leaseExpiresAt: 0 });
    await repository.moveConversation(conversationId, 'owner', created.body.id);

    await database('voice_sessions').where({ sessionId: 'old-call' }).update({ leaseExpiresAt: Date.now() + 30_000 });
    await assert.rejects(repository.moveConversation(conversationId, 'owner', null), /voice sessions/);
    await assert.rejects(repository.delete(created.body.id, 'owner'), /voice sessions/);

    await database('voice_sessions').where({ sessionId: 'old-call' }).update({ leaseExpiresAt: 0 });
    // The detailed session is canonical even if an old realtime projection was not updated.
    await database('realtime_sessions').where({ id: 'old-call' }).update({ status: 'active' });
    await repository.delete(created.body.id, 'owner');
    assert.equal((await database('conversations').where({ id: conversationId }).first()).projectId, null);
  });

  afterEach(async () => {
    sandbox.restore();
    if (schema) await database.raw('DROP SCHEMA ?? CASCADE', [schema]);
    await database?.destroy();
    schema = undefined;
  });

  it('filters semantic ranking before limits, deduplicates per scope and preserves cleanup receipts on account removal', async () => {
    await createMemorySearch(database);
    const now = new Date();
    await database('projects').insert(['a', 'b'].map(id => ({
      id, userId: 'owner', name: id, memoryMode: 'project-only', createdAt: now, updatedAt: now,
    })));
    await addCognition(database);
    const dao = new KnexMemoryDao(database);
    const search = new KnexMemorySearchRepository(database, sandbox.createStubInstance(WinstonLoggerService));
    const a = { version: 1, projectId: 'a', mode: 'project-only' } as const;
    const b = { version: 1, projectId: 'b', mode: 'project-only' } as const;
    const personal = { version: 1, projectId: null, mode: 'default' } as const;
    const input = { userId: 'owner', content: 'Synthetic marker', contentHash: computeMemoryContentHash('Synthetic marker') };
    const records = await Promise.all([a, b, personal].map(contextScope => dao.saveMemory({ ...input, contextScope })));
    assert.equal(new Set(records.map(record => record.id)).size, 3);
    assert.equal((await dao.saveMemory({ ...input, contextScope: a })).id, records[0].id);

    const key = `es_${'1'.repeat(64)}`;
    const generationId = randomUUID();
    await database('embedding_spaces').insert({ key, profileId: 'fixture', provider: 'fixture', providerModel: 'fixture', dimension: 2,
      modality: 'text', metric: 'cosine', normalization: 'provider', documentProfile: 'document', queryProfile: 'query',
      profileVersion: 1, definitionHash: '1'.repeat(64) });
    await database('embedding_projection_generations').insert({ id: generationId, feature: 'memory', scopeKey: 'owner',
      profileId: 'fixture', embeddingSpaceKey: key, sourceSchemaVersion: 1, chunkerVersion: 1, projectionVersion: 1,
      status: 'active', requiredCount: 3, readyCount: 3, failedCount: 0 });
    for (const [index, memory] of records.entries()) {
      await database('memory_embeddings').insert({ memoryId: memory.id, userId: 'owner', generationId, embeddingSpaceKey: key,
        model: 'fixture', contentHash: input.contentHash, embedding: JSON.stringify(index === 0 ? [0.8, 0.2] : [1, 0]),
        dimension: 2, status: 'ready' });
    }

    for (const [index, contextScope] of [a, b, personal].entries()) {
      const result = await search.searchSemantic({ userId: 'owner', contextScope, generationId, embeddingSpaceKey: key,
        model: 'fixture', embedding: [1, 0], dimension: 2, minSimilarity: 0, limit: 1 });
      assert.deepEqual(result.map(item => item.memory.id), [records[index].id]);
      assert.deepEqual((await search.searchLexical('owner', 'marker', 1, contextScope)).map(item => item.memory.id), [records[index].id]);
    }
    assert.equal(await dao.deleteMemoryForUser(records[1].id, 'owner', a), false);
    assert.equal(await dao.moveMemory(records[0].id, 'other', null), false);

    const documentId = randomUUID();
    await database('knowledge_documents').insert({ id: documentId, userId: 'owner', projectId: 'a', sourceName: 'fixture.txt',
      contentType: 'text/plain', byteLength: 1, contentHash: '1'.repeat(64), location: '{"key":"synthetic-original"}',
      provider: 'local', status: 'ready', createdAt: Date.now(), updatedAt: Date.now() });
    await database('users').where({ id: 'owner' }).del();
    assert.deepEqual(await database('memories'), []);
    assert.deepEqual(await database('memory_embeddings'), []);
    assert.deepEqual(await database('projects'), []);
    const receipt = await database('knowledge_documents').where({ id: documentId }).first();
    assert.equal(receipt.projectId, null);
    assert.equal(receipt.location, '{"key":"synthetic-original"}');
  });

  async function createProject() {
    const response = await request(app)
      .post('/')
      .send({ name: ' Aurora ', instructions: 'Use metric units.' })
      .expect(201);
    return ProjectSchema.parse(response.body);
  }

  it('serializes private projects, normalizes names and isolates list/get/update/delete by owner', async () => {
    const project = await createProject();

    assert.equal(project.name, 'Aurora');
    assert.equal(project.revision, 1);
    assert.equal((await request(app).get('/').expect(200)).body.length, 1);
    assert.deepEqual(
      (await request(app).get('/').set('x-test-user', 'other').expect(200))
        .body,
      [],
    );
    await request(app)
      .get(`/${project.id}`)
      .set('x-test-user', 'other')
      .expect(404);
    await request(app)
      .patch(`/${project.id}`)
      .set('x-test-user', 'other')
      .send({ expectedRevision: 1, name: 'Other' })
      .expect(404);
    await request(app)
      .delete(`/${project.id}`)
      .set('x-test-user', 'other')
      .expect(404);
    await request(app).get('/').set('x-test-user', 'anonymous').expect(401);
  });

  it('accepts only owned default Assistants and clears deleted defaults', async () => {
    const own = randomUUID();
    const foreign = randomUUID();
    await database('assistants').insert([{ id: own, createdBy: 'owner' }, { id: foreign, createdBy: 'other' }]);
    await request(app).post('/').send({ name: 'Invalid', defaultAssistantId: foreign }).expect(404);

    const created = await request(app).post('/').send({ name: 'Research', defaultAssistantId: own }).expect(201);
    assert.equal(ProjectSchema.parse(created.body).defaultAssistantId, own);
    const path = `/${created.body.id}`;
    await request(app).patch(path).send({ expectedRevision: 1, defaultAssistantId: foreign }).expect(404);
    await request(app).patch(path).send({ expectedRevision: 1, defaultAssistantId: 'invalid' }).expect(400);
    const cleared = await request(app).patch(path).send({ expectedRevision: 1, defaultAssistantId: null }).expect(200);
    assert.equal(Object.hasOwn(cleared.body, 'defaultAssistantId'), false);

    await request(app).patch(path).send({ expectedRevision: 2, defaultAssistantId: own }).expect(200);
    await database('assistants').where({ id: own }).delete();
    const reloaded = await request(app).get(path).expect(200);
    assert.equal(Object.hasOwn(reloaded.body, 'defaultAssistantId'), false);
  });

  it('upgrades and rolls back the optional Assistant without modifying project chat membership', async () => {
    const project = await createProject();
    await repository.moveConversation(conversationId, 'owner', project.id);

    await dropDefaultAssistant(database);
    assert.equal(await database.schema.hasColumn('projects', 'defaultAssistantId'), false);
    await addDefaultAssistant(database);
    assert.equal((await repository.get(project.id, 'owner'))?.defaultAssistantId, undefined);
    assert.equal((await database('conversations').where({ id: conversationId }).first()).projectId, project.id);
  });

  it('persists owner-only pins and sorts both groups alphabetically', async () => {
    const create = async (name: string) => ProjectSchema.parse(
      (await request(app).post('/').send({ name, instructions: 'Keep this instruction.' }).expect(201)).body,
    );
    const zulu = await create('Zulu');
    const alpha = await create('alpha');
    const beta = await create('Beta');
    const names = async () => (await request(app).get('/').expect(200)).body.map((p: { name: string }) => p.name);

    assert.equal(zulu.pinned, false);
    assert.deepEqual(await names(), ['alpha', 'Beta', 'Zulu']);
    await request(app).patch(`/${zulu.id}`).set('x-test-user', 'other').send({ pinned: true, expectedRevision: 1 }).expect(404);
    await request(app).patch(`/${alpha.id}`).send({ pinned: 'true', expectedRevision: 1 }).expect(400);
    for (const project of [zulu, beta]) {
      await request(app).patch(`/${project.id}`).send({ pinned: true, expectedRevision: 1 }).expect(200);
    }

    assert.deepEqual(await names(), ['Beta', 'Zulu', 'alpha']);
    await request(app).patch(`/${zulu.id}`).send({ pinned: false, expectedRevision: 1 }).expect(409);
    assert.equal((await repository.get(zulu.id, 'owner'))?.pinned, true);
    const unpinned = await request(app).patch(`/${zulu.id}`).send({ pinned: false, expectedRevision: 2 }).expect(200);
    assert.equal(unpinned.body.instructions, 'Keep this instruction.');
    assert.deepEqual(await names(), ['Beta', 'alpha', 'Zulu']);
  });

  it('defaults existing projects to unpinned on upgrade and retains their chats on rollback', async () => {
    const project = await createProject();
    await repository.moveConversation(conversationId, 'owner', project.id);
    await dropPins(database);
    await addPins(database);

    assert.equal((await repository.get(project.id, 'owner'))?.pinned, false);
    assert.equal((await database('conversations').where({ id: conversationId }).first()).projectId, project.id);
  });

  it('rejects invalid and stale edits without overwriting project instructions', async () => {
    const project = await createProject();
    await request(app).post('/').send({ name: ' ' }).expect(400);
    await request(app)
      .post('/')
      .send({ name: 'Valid', userId: 'other' })
      .expect(400);
    await request(app)
      .patch(`/${project.id}`)
      .send({ expectedRevision: 1 })
      .expect(400);
    await request(app)
      .patch(`/${project.id}`)
      .send({ name: 'Renamed', expectedRevision: 1 })
      .expect(200);
    await request(app)
      .patch(`/${project.id}`)
      .send({ instructions: 'Stale', expectedRevision: 1 })
      .expect(409);

    const canonical = await repository.get(project.id, 'owner');
    assert.equal(canonical?.instructions, 'Use metric units.');
    assert.equal(canonical?.revision, 2);
  });

  it('owns normalized instruction records and cleans replacements without changing chat instructions', async () => {
    const project = await createProject();
    const initial = await database('projects')
      .where({ id: project.id })
      .first();
    assert(initial.instructionsId);
    assert.equal(initial.instructions, undefined);
    assert.equal(
      (
        await database('instructions')
          .where({ id: initial.instructionsId })
          .first()
      ).userId,
      'owner',
    );

    const changed = await repository.update(project.id, 'owner', {
      expectedRevision: 1,
      instructions: ' New instructions ',
    });
    assert.equal(changed.instructions, 'New instructions');
    assert.equal(
      await database('instructions')
        .where({ id: initial.instructionsId })
        .first(),
      undefined,
    );
    assert.equal((await database('instructions')).length, 1);

    await repository.update(project.id, 'owner', {
      expectedRevision: 2,
      instructions: '',
    });
    assert.equal((await database('instructions')).length, 0);
    assert.equal(
      (await database('conversations').where({ id: conversationId }).first())
        .instructions,
      'Keep this chat preference',
    );
  });

  it('moves and detaches chats while preserving personalization and activity order', async () => {
    const project = await createProject();

    await request(app)
      .put(`/conversations/${conversationId}`)
      .send({ projectId: project.id })
      .expect(204);
    const moved = await database('conversations')
      .where({ id: conversationId })
      .first();
    assert.equal(moved.projectId, project.id);
    assert.equal(moved.instructions, 'Keep this chat preference');
    assert.equal(new Date(moved.lastActivityAt).getTime(), 1000);

    await request(app)
      .put(`/conversations/${conversationId}`)
      .send({ projectId: null })
      .expect(204);
    assert.equal(
      (await database('conversations').where({ id: conversationId }).first())
        .projectId,
      null,
    );
  });

  it('prevents foreign, shared, bot and internal chats from entering a project', async () => {
    const project = await createProject();
    await request(app)
      .put(`/conversations/${foreignId}`)
      .send({ projectId: project.id })
      .expect(404);
    await request(app)
      .put(`/conversations/${conversationId}`)
      .set('x-test-user', 'other')
      .send({ projectId: project.id })
      .expect(404);

    await database('conversation_participants').insert({
      conversationId,
      userId: 'other',
    });
    await request(app)
      .put(`/conversations/${conversationId}`)
      .send({ projectId: project.id })
      .expect(409);
    await database('conversation_participants').del();
    await database('conversations')
      .where({ id: conversationId })
      .update({ sourceServiceUserId: 'bot' });
    await request(app)
      .put(`/conversations/${conversationId}`)
      .send({ projectId: project.id })
      .expect(409);
    await database('conversations')
      .where({ id: conversationId })
      .update({ sourceServiceUserId: null, purpose: 'subagent' });
    await request(app)
      .put(`/conversations/${conversationId}`)
      .send({ projectId: project.id })
      .expect(404);
  });

  for (const source of [...BOT_EXTERNAL_IDENTITY_PROVIDERS, 'deleted-service']) {
    it(`rejects a private-project move for retained bot history: ${source}`, async () => {
      const project = await createProject();
      await database('conversations').where({ id: conversationId }).update({
        source: source === 'deleted-service' ? 'custom' : source,
        sourceServiceUserId: null,
        sourceServiceBoundAt: source === 'deleted-service' ? new Date(0) : null,
      });

      await request(app).put(`/conversations/${conversationId}`)
        .send({ projectId: project.id }).expect(409);

      assert.equal((await database('conversations').where({ id: conversationId }).first()).projectId, null);
    });
  }

  it('blocks moves and project deletion while a Run is active, retaining every chat on deletion', async () => {
    const project = await createProject();
    await repository.moveConversation(conversationId, 'owner', project.id);
    await database('runs').insert({
      id: 'run',
      conversationId,
      status: 'running',
    });

    await request(app)
      .put(`/conversations/${conversationId}`)
      .send({ projectId: null })
      .expect(409);
    await request(app).delete(`/${project.id}`).expect(409);
    assert.equal(
      (await database('conversations').where({ id: conversationId }).first())
        .projectId,
      project.id,
    );

    await database('runs').update({ status: 'completed' });
    await request(app).delete(`/${project.id}`).expect(204);
    assert.equal(await repository.get(project.id, 'owner'), null);
    assert.equal(
      (await database('conversations').where({ id: conversationId }).first())
        .projectId,
      null,
    );
    assert.equal((await database('conversations')).length, 2);
  });

  it('rejects a Run prepared before a move and admits a Run prepared for the current project', async () => {
    const project = await createProject();
    const run: Run = {
      id: 'run',
      conversationId,
      projectId: null,
      userId: 'owner',
      triggerMessageId: 'message',
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await repository.moveConversation(conversationId, 'owner', project.id);

    await assert.rejects(runs.save(run), /Conversation moved/);
    assert.equal((await database('runs')).length, 0);

    await runs.save({ ...run, projectId: project.id });
    await assert.rejects(
      repository.moveConversation(conversationId, 'owner', null),
      /active Run/,
    );
    assert.equal((await runs.getById('run'))?.projectId, project.id);
  });

  it('rolls the migration down without removing conversations', async () => {
    await createProject();

    await dropContextScope(database);
    await down(database);

    assert.equal(await database.schema.hasTable('projects'), false);
    assert.equal(
      await database.schema.hasColumn('conversations', 'projectId'),
      false,
    );
    assert.equal((await database('conversations')).length, 2);
  });

  it('rolls back a new trigger with rejected admission and retains existing scheduled inputs', async () => {
    const project = await createProject();
    const trigger = {
      id: '33333333-3333-4333-8333-333333333333',
      conversationId,
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'Synthetic input' }],
      timestamp: new Date(),
    };
    const run: Run = {
      id: 'atomic-run',
      conversationId,
      triggerMessageId: trigger.id,
      userId: 'owner',
      projectId: null,
      status: 'queued',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    await repository.moveConversation(conversationId, 'owner', project.id);

    await assert.rejects(runs.saveWithTrigger(run, trigger), /Conversation moved/);
    assert.equal((await database('messages')).length, 0);
    assert.equal((await database('runs')).length, 0);
    assert.equal((await database('admission_side_effects')).length, 0);
    assert.equal(new Date((await database('conversations').where({ id: conversationId }).first()).lastActivityAt).getTime(), 1000);

    const saved = await runs.saveWithTrigger({ ...run, projectId: project.id }, trigger);
    assert.equal(saved.sequence, 1);
    assert.equal((await database('messages')).length, 1);
    assert.equal((await database('runs')).length, 1);
    await assert.rejects(repository.moveConversation(conversationId, 'owner', null), /active Run/);

    // A failed Run insert must roll back the message insert too.
    await assert.rejects(runs.saveWithTrigger(
      { ...run, projectId: project.id, triggerMessageId: 'second' },
      { ...trigger, id: 'second' },
    ));
    assert.equal((await database('messages')).length, 1);
    assert.equal((await database('admission_side_effects')).length, 2);

    // Retained inputs from earlier scheduled attempts are reused, not duplicated/deleted.
    await database('runs').del();
    await runs.saveWithTrigger({ ...run, projectId: project.id }, trigger);
    assert.equal((await database('messages')).length, 1);
  });
});

}
