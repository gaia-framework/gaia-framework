import { addProjectContextSchema } from '../../../src/core/infrastructure/persistence/ProjectContextSchema.test.fixture.js';
import { personalContextScopes } from '../../../src/core/application/services/projects/PersonalContextScopes.test.fixture.js';
import 'reflect-metadata';
import { KnowledgeDocumentsController } from '../../../src/core/infrastructure/api/v1/controllers/memory/KnowledgeDocumentsController.js';
import { KnowledgeDocumentService } from '../../../src/core/application/services/knowledge/KnowledgeDocumentService.js';
import { KnexKnowledgeDocumentRepository } from '../../../src/core/infrastructure/persistence/repositories/memory/KnexKnowledgeDocumentRepository.js';
import { ObjectStorageServiceAdapter } from '../../../src/core/infrastructure/services/storage/ObjectStorageServiceAdapter.js';
import { ConfigService } from '@gaia-framework/config';
import { up as createDocuments } from '../../../src/core/infrastructure/persistence/db/knex/migrations/embeddings/20261115010000_create_knowledge_documents.js';
import { expect } from 'chai';
import express from 'express';
import createKnex, { type Knex } from 'knex';
import request from 'supertest';
import sinon from 'sinon';
import { EmbeddingAppServiceImpl } from '../../../src/core/application/services/memory/EmbeddingAppServiceImpl.js';
import { EmbeddingServiceImpl } from '../../../src/core/domain/services/memory/EmbeddingServiceImpl.js';
import type { EmbeddingModelProvider } from '../../../src/core/domain/ports/ai/embedding/EmbeddingModelProvider.js';
import { EmbeddingProviderRegistryImpl } from '../../../src/core/infrastructure/ai/embedding/EmbeddingProviderRegistryImpl.js';
import { EmbeddingsController } from '../../../src/core/infrastructure/api/v1/controllers/memory/EmbeddingsController.js';
import { EmbeddingsRouter } from '../../../src/core/infrastructure/api/v1/routers/memory/EmbeddingsRouter.js';
import { KnexEmbeddingsDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexEmbeddingsDao.js';
import { EmbeddingRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/memory/EmbeddingRepositoryImpl.js';
import { KnexEmbeddingProjectionGenerationRepository } from '../../../src/core/infrastructure/persistence/repositories/memory/KnexEmbeddingProjectionGenerationRepository.js';
import { up as createEmbeddings } from '../../../src/core/infrastructure/persistence/db/knex/migrations/embeddings/20250623011256_create_embeddings_table.js';
import { up as addSourceName, down as removeSourceName } from '../../../src/core/infrastructure/persistence/db/knex/migrations/embeddings/20261114210000_add_knowledge_source_name.js';
import type { AuthenticatedRequest } from '../../../src/shared/types/authTypes.js';

describe('Knowledge import ownership and lifecycle', () => {
  let database: Knex;
  let app: express.Express;
  let providerCalls: number;
  let service: EmbeddingServiceImpl;
  let afterEmbedding: (() => void) | undefined;

  beforeEach(async () => {
    database = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await database.raw('PRAGMA foreign_keys = ON');
    await database.schema.createTable('users', table => table.string('id').primary());
    await database('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await createEmbeddings(database);
    await addSourceName(database);
    await createDocuments(database);
    await addProjectContextSchema(database);

    providerCalls = 0;
    afterEmbedding = undefined;
    const provider: EmbeddingModelProvider = {
      id: 'openai',
      enabled: true,
      embed: async input => {
        providerCalls++;
        afterEmbedding?.();
        return [{ text: input.text, chunkIndex: 0, space: input.space, embedding: Array.from({ length: 1536 }, () => 0.1) }];
      },
      createEmbedding: async () => [],
      getEmbeddingModels: () => [],
      isValidModel: () => true,
    };
    const registry = sinon.createStubInstance(EmbeddingProviderRegistryImpl);
    registry.getProvider.returns(provider);
    registry.getAllModels.returns([{
      id: 'openai/text-embedding-3-small', provider: 'openai', providerModel: 'text-embedding-3-small',
      displayName: 'Fixture', type: 'embedding', dimension: 1536,
    }]);

    const dao = new KnexEmbeddingsDao({ debug() {}, info() {}, warn() {}, error() {} }, database);
    service = new EmbeddingServiceImpl(registry, new EmbeddingRepositoryImpl(dao), undefined,
      new KnexEmbeddingProjectionGenerationRepository(database));
    const controller = new EmbeddingsController(new EmbeddingAppServiceImpl(service));
    app = express();
    app.use(express.json());
    // Synthetic actor middleware only; production authentication is unchanged.
    app.use((req: AuthenticatedRequest, _res, next) => {
      req.userId = req.header('x-test-user');
      next();
    });
    const documents = new KnowledgeDocumentService(new KnexKnowledgeDocumentRepository(database, { debug() {}, info() {}, warn() {}, error() {} }),
      sinon.createStubInstance(ObjectStorageServiceAdapter),
      sinon.createStubInstance(ConfigService),
      personalContextScopes
    );
    app.use('/embeddings', new EmbeddingsRouter(controller, new KnowledgeDocumentsController(documents)).router);
  });

  afterEach(async () => {
    sinon.restore();
    await database.destroy();
  });

  async function upload(sourceName?: string, user = 'owner') {
    const response = await request(app).post('/embeddings').set('x-test-user', user)
      .send({ text: 'The synthetic manual describes a blue triangle.', sourceName }).expect(201);

    return String(response.body.embeddings[0].chunkGroupId);
  }

  it('persists source names and lists imports without exposing text or vectors', async () => {
    const id = await upload('Manual.txt');
    await upload('Private.txt', 'other');

    const response = await request(app).get('/embeddings/imports').set('x-test-user', 'owner').expect(200);

    expect(response.body.items).to.have.length(1);
    expect(response.body.items[0]).to.include({ id, sourceName: 'Manual.txt', chunkCount: 1 });
    expect(Object.keys(response.body.items[0]).sort()).to.deep.equal(['chunkCount', 'createdAt', 'id', 'sourceName']);
    expect(response.body.items[0].createdAt).to.match(/Z$/);
    expect(response.body.hasMore).to.equal(false);
  });

  it('removes canonical text and every projection without deleting another owner’s import', async () => {
    const id = await upload('Manual.txt');
    const otherId = await upload('Other.txt', 'other');

    await request(app).delete(`/embeddings/imports/${id}`).set('x-test-user', 'other').expect(404);
    expect(await database('embedding_projections').where({ userId: 'owner' })).to.have.length(1);

    await request(app).delete(`/embeddings/imports/${id}`).set('x-test-user', 'owner').expect(204);
    await request(app).delete(`/embeddings/imports/${id}`).set('x-test-user', 'owner').expect(404);

    expect(await database('embeddings').where({ userId: 'owner' })).to.have.length(0);
    expect(await database('embedding_projections').where({ userId: 'owner' })).to.have.length(0);
    expect(await database('embeddings').where({ chunkGroupId: otherId })).to.have.length(1);
    const search = await request(app).post('/embeddings/search').set('x-test-user', 'owner').send({ query: 'triangle' }).expect(200);
    expect(search.body).to.deep.equal([]);
  });

  it('keeps unnamed existing imports manageable and paginates deterministically', async () => {
    await upload();
    await upload('New.txt');

    const first = await request(app).get('/embeddings/imports?limit=1').set('x-test-user', 'owner').expect(200);
    const second = await request(app).get('/embeddings/imports?limit=1&offset=1').set('x-test-user', 'owner').expect(200);

    expect(first.body.hasMore).to.equal(true);
    expect(second.body.hasMore).to.equal(false);
    expect(first.body.items[0].id).not.to.equal(second.body.items[0].id);
    expect([...first.body.items, ...second.body.items].map(item => item.sourceName)).to.include(null);
  });

  it('does not commit canonical chunks when cancellation arrives during generation', async () => {
    const controller = new AbortController();
    afterEmbedding = () => controller.abort();
    let failure: unknown;

    try {
      await service.createAndStoreEmbedding('Reference text', 'owner', undefined, undefined, undefined, controller.signal, 'Manual.txt');
    } catch (error) {
      failure = error;
    }

    expect(failure).to.have.property('code', 'embedding_cancelled');
    expect(await database('embeddings')).to.have.length(0);
    expect(await database('embedding_projections')).to.have.length(0);
  });

  it('validates management inputs and requires an authenticated owner before touching data', async () => {
    await request(app).get('/embeddings/imports').expect(401);
    await request(app).delete('/embeddings/imports/not-a-uuid').expect(401);
    await request(app).delete('/embeddings/imports/not-a-uuid').set('x-test-user', 'owner').expect(400);
    await request(app).get('/embeddings/imports?limit=101').set('x-test-user', 'owner').expect(400);
    await request(app).get('/embeddings/imports?offset=-1').set('x-test-user', 'owner').expect(400);
    await request(app).post('/embeddings').set('x-test-user', 'owner').send({ text: 'text', sourceName: 'x'.repeat(256) }).expect(400);

    expect(providerCalls).to.equal(0);
  });

  it('adds nullable metadata without losing preexisting text during migration and rollback', async () => {
    const id = await upload();
    await removeSourceName(database);
    await addSourceName(database);

    const response = await request(app).get('/embeddings/imports').set('x-test-user', 'owner').expect(200);

    expect(response.body.items[0]).to.include({ id, sourceName: null });
    expect(await database('embedding_projections')).to.have.length(1);
  });
});
