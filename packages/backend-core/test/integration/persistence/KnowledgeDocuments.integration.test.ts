import { up as addScope, down as dropScope } from '../../../src/core/infrastructure/persistence/db/knex/migrations/conversations/20261116000100_add_project_context_scope.js';
import { ContextScopeResolverImpl } from '../../../src/core/application/services/projects/ContextScopeResolverImpl.js';
import { KnexProjectRepository } from '../../../src/core/infrastructure/persistence/repositories/projects/KnexProjectRepository.js';
import type { ConversationRepository } from '../../../src/core/domain/ports/repositories/conversations/ConversationRepository.js';
import { addProjectContextSchema } from '../../../src/core/infrastructure/persistence/ProjectContextSchema.test.fixture.js';
import 'reflect-metadata';
import { expect } from 'chai';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import { PDFDocument } from 'pdf-lib';
import { ConfigService } from '@gaia-framework/config';
import { up as createEmbeddings } from '../../../src/core/infrastructure/persistence/db/knex/migrations/embeddings/20250623011256_create_embeddings_table.js';
import { up as addSourceName } from '../../../src/core/infrastructure/persistence/db/knex/migrations/embeddings/20261114210000_add_knowledge_source_name.js';
import {
  up as createDocuments,
  down as dropDocuments,
} from '../../../src/core/infrastructure/persistence/db/knex/migrations/embeddings/20261115010000_create_knowledge_documents.js';
import { KnexKnowledgeDocumentRepository } from '../../../src/core/infrastructure/persistence/repositories/memory/KnexKnowledgeDocumentRepository.js';
import { KnexEmbeddingProjectionGenerationRepository } from '../../../src/core/infrastructure/persistence/repositories/memory/KnexEmbeddingProjectionGenerationRepository.js';
import { KnexEmbeddingsDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexEmbeddingsDao.js';
import { EmbeddingRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/memory/EmbeddingRepositoryImpl.js';
import { EmbeddingProviderRegistryImpl } from '../../../src/core/infrastructure/ai/embedding/EmbeddingProviderRegistryImpl.js';
import { EmbeddingServiceImpl } from '../../../src/core/domain/services/memory/EmbeddingServiceImpl.js';
import { EmbeddingAppServiceImpl } from '../../../src/core/application/services/memory/EmbeddingAppServiceImpl.js';
import { KnowledgeDocumentService } from '../../../src/core/application/services/knowledge/KnowledgeDocumentService.js';
import { KnowledgeDocumentWorker } from '../../../src/core/application/services/knowledge/KnowledgeDocumentWorker.js';
import { DocumentEmbeddingPreparation } from '../../../src/core/application/services/knowledge/DocumentEmbeddingPreparation.js';
import { LocalDocumentExtractor } from '../../../src/core/infrastructure/services/knowledge/LocalDocumentExtractor.js';
import { AzureDocumentExtractor } from '../../../src/core/infrastructure/services/knowledge/AzureDocumentExtractor.js';
import { FilesystemBlobStorageService } from '../../../src/core/infrastructure/services/storage/filesystem/FilesystemBlobStorageService.js';
import { ObjectStorageServiceAdapter } from '../../../src/core/infrastructure/services/storage/ObjectStorageServiceAdapter.js';
import { KnowledgeDocumentsController } from '../../../src/core/infrastructure/api/v1/controllers/memory/KnowledgeDocumentsController.js';
import { EmbeddingsController } from '../../../src/core/infrastructure/api/v1/controllers/memory/EmbeddingsController.js';
import { EmbeddingsRouter } from '../../../src/core/infrastructure/api/v1/routers/memory/EmbeddingsRouter.js';
import type { AuthenticatedRequest } from '../../../src/shared/types/authTypes.js';
import { MediaRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/media/MediaRepositoryImpl.js';
import {
  DOCUMENT_CLEANUP_BUDGET_MS,
  DOCUMENT_DEADLINE_MS,
  DOCUMENT_MAX_BYTES,
  DocumentFailure,
} from '../../../src/core/domain/models/knowledge/KnowledgeDocument.js';

describe('Durable knowledge documents', function () {
  this.timeout(20_000);
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const sandbox = sinon.createSandbox();
  let database: Knex;
  let directory: string;
  let repository: KnexKnowledgeDocumentRepository;
  let service: KnowledgeDocumentService;
  let worker: KnowledgeDocumentWorker;
  let storage: ObjectStorageServiceAdapter;
  let azure: sinon.SinonStubbedInstance<AzureDocumentExtractor>;
  let local: LocalDocumentExtractor;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let app: express.Express;
  let embeddingCalls: number;
  let failEmbedding: boolean;
  let embeddings: EmbeddingServiceImpl;
  let generations: KnexEmbeddingProjectionGenerationRepository;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-document-test-'));
    database = createKnex({
      client: 'better-sqlite3',
      connection: { filename: join(directory, 'test.sqlite') },
      useNullAsDefault: true,
    });
    await database.raw('PRAGMA foreign_keys = ON');
    await database.schema.createTable('users', (table) => table.string('id').primary());
    await database('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await createEmbeddings(database);
    await addSourceName(database);
    await createDocuments(database);
    await addProjectContextSchema(database);

    config = sandbox.createStubInstance(ConfigService);
    config.getString.callsFake(
      (key) =>
        ({
          'objectStorage.filesystem.rootDirectory': directory,
          'objectStorage.filesystem.bucketName': 'private',
          apiBaseUrl: 'http://localhost:1',
        })[String(key)] ?? '',
    );
    config.getNumber.returns(3600);
    const filesystem = new FilesystemBlobStorageService(
      config,
      sandbox.createStubInstance(MediaRepositoryImpl),
    );
    await filesystem.ensureTargetExists();
    storage = new ObjectStorageServiceAdapter(filesystem);
    repository = new KnexKnowledgeDocumentRepository(database, logger);
    service = new KnowledgeDocumentService(repository, storage, config, new ContextScopeResolverImpl({} as ConversationRepository, new KnexProjectRepository(database)));
    const registry = sandbox.createStubInstance(EmbeddingProviderRegistryImpl);
    embeddingCalls = 0;
    failEmbedding = false;
    registry.getProvider.returns({
      id: 'openai',
      enabled: true,
      createEmbedding: async () => [],
      getEmbeddingModels: () => [],
      isValidModel: () => true,
      embed: async (input) => {
        embeddingCalls++;
        if (failEmbedding) throw new Error('Synthetic embedding failure');
        return [
          {
            text: input.text,
            chunkIndex: 0,
            space: input.space,
            embedding: Array.from({ length: 1536 }, () => 0.1),
          },
        ];
      },
    });
    registry.getAllModels.returns([
      {
        id: 'openai/text-embedding-3-small',
        provider: 'openai',
        providerModel: 'text-embedding-3-small',
        displayName: 'Fixture',
        type: 'embedding',
        dimension: 1536,
      },
    ]);
    generations = new KnexEmbeddingProjectionGenerationRepository(database);
    embeddings = new EmbeddingServiceImpl(
      registry,
      new EmbeddingRepositoryImpl(new KnexEmbeddingsDao(logger, database)),
      undefined,
      generations,
    );
    local = new LocalDocumentExtractor();
    azure = sandbox.createStubInstance(AzureDocumentExtractor);
    worker = new KnowledgeDocumentWorker(
      repository,
      storage,
      local,
      azure,
      new DocumentEmbeddingPreparation(embeddings, generations, config),
      logger,
    );

    app = express();
    app.use(express.json());
    app.use((req: AuthenticatedRequest, res, next) => {
      req.userId = req.header('x-test-user');
      if (!req.userId) {
        res.status(401).end();
        return;
      }
      next();
    });
    app.use(
      '/embeddings',
      new EmbeddingsRouter(
        new EmbeddingsController(new EmbeddingAppServiceImpl(embeddings)),
        new KnowledgeDocumentsController(service),
      ).router,
    );
  });

  afterEach(async () => {
    sandbox.restore();
    await database?.destroy();
    // Directory is created by this fixture; never target a configured storage root.
    if (directory?.startsWith(join(tmpdir(), 'gaia-document-test-')))
      await rm(directory, { recursive: true, force: true });
  });

  async function pdf(
    text?: string,
    imageText?: { text: string; y: number; fullPage: boolean },
  ): Promise<Buffer> {
    const document = await PDFDocument.create();
    const page = document.addPage();
    if (text) page.drawText(text);
    else {
      const image = await document.embedPng(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3e8AAAAASUVORK5CYII=',
          'base64',
        ),
      );
      page.drawImage(image, {
        x: 0,
        y: 0,
        width: imageText?.fullPage ? page.getWidth() : 100,
        height: imageText?.fullPage ? page.getHeight() : 100,
      });

      if (imageText) page.drawText(imageText.text, { x: 40, y: imageText.y, size: 10 });
    }
    return Buffer.from(await document.save());
  }

  async function upload(
    bytes: Buffer = Buffer.from('A synthetic blue triangle.'),
    filename = 'Reference.txt',
  ): Promise<string> {
    const response = await request(app)
      .post('/embeddings/documents')
      .set('x-test-user', 'owner')
      .attach('file', bytes, filename)
      .expect(202);
    return response.body.id;
  }

  it('publishes project chunks, rejects cross-project retries and moves originals without re-embedding', async () => {
    const a = randomUUID();
    const b = randomUUID();
    const now = new Date();
    await database('projects').insert([
      { id: a, userId: 'owner', name: 'A', memoryMode: 'project-only', createdAt: now, updatedAt: now },
      { id: b, userId: 'other', name: 'Other', memoryMode: 'project-only', createdAt: now, updatedAt: now },
    ]);
    const id = randomUUID();
    const bytes = Buffer.from('Synthetic private amber marker.');
    await request(app).post('/embeddings/documents').set('x-test-user', 'owner')
      .field('requestId', id).field('projectId', a).attach('file', bytes, 'Private.txt').expect(202);
    await request(app).post('/embeddings/documents').set('x-test-user', 'owner')
      .field('requestId', id).attach('file', bytes, 'Private.txt').expect(409);
    await worker.runCycle(new AbortController().signal);
    expect((await repository.get('owner', id))?.projectId).to.equal(a);
    expect((await database('embeddings').where({ chunkGroupId: id })).every(row => row.projectId === a)).to.equal(true);
    const target = await generations.getTarget('knowledge', 'owner');
    const generation = target!.buildingGeneration!;
    const dao = new KnexEmbeddingsDao(logger, database);
    const coverage = await dao.getGenerationCoverage(generation.id, 'owner');
    await generations.validateAndActivate({ feature: 'knowledge', scopeKey: 'owner', generationId: generation.id,
      ...coverage, selfRetrievalValidated: await dao.validateGenerationSelfRetrieval(generation.id, 'owner', 'cosine'), activationSoakMs: 0 });
    const scope = { version: 1, projectId: a, mode: 'project-only' } as const;
    expect(await embeddings.searchSimilarText('marker', 5, 'owner')).to.have.length(0);
    expect(await embeddings.searchSimilarText('marker', 5, 'owner', undefined, undefined, scope)).to.have.length(1);
    expect((await service.list('owner', 0, 20, a)).items).to.have.length(1);
    expect((await service.download('owner', id)).bytes.equals(bytes)).to.equal(true);
    const requests = embeddingCalls;
    await request(app).put(`/embeddings/documents/${id}/project`).set('x-test-user', 'owner').send({ projectId: b }).expect(404);
    await request(app).put(`/embeddings/documents/${id}/project`).set('x-test-user', 'other').send({ projectId: null }).expect(404);
    await request(app).put(`/embeddings/documents/${id}/project`).set('x-test-user', 'owner').send({ projectId: null }).expect(204);
    expect(embeddingCalls).to.equal(requests);
    expect(await embeddings.searchSimilarText('marker', 5, 'owner', undefined, undefined, scope)).to.have.length(0);
    expect(await embeddings.searchSimilarText('marker', 5, 'owner')).to.have.length(1);
    expect((await service.download('owner', id)).bytes.equals(bytes)).to.equal(true);
  });

  it('publishes the canonical private association after a claim candidate races a move and retry', async () => {
    const projectId = randomUUID();
    const now = new Date();
    await database('projects').insert({ id: projectId, userId: 'owner', name: 'Private',
      memoryMode: 'project-only', createdAt: now, updatedAt: now });
    const id = await upload(Buffer.from('Private claim race marker'), 'Race.txt');
    const makeRunner = database.client.runner.bind(database.client);
    let moved = false;

    sandbox.stub(database.client, 'runner').callsFake((builderValue: unknown) => {
      const builder = builderValue as Knex.QueryBuilder;
      const runner = makeRunner(builder) as { run(): Promise<unknown> };
      const run = runner.run.bind(runner);

      runner.run = async () => {
        const result = await run();
        const query = builder.toSQL();

        if (!moved && query.method === 'first' && query.sql.includes('knowledge_documents')
          && query.bindings?.includes('queued')) {
          moved = true;
          const otherHost = new KnexKnowledgeDocumentRepository(database, logger);
          const claim = await otherHost.claim(Date.now(), 60_000);
          expect(claim?.id).to.equal(id);
          await otherHost.fail(claim!, 'processing_interrupted');
          await service.move('owner', id, projectId);
          await service.retry('owner', id);
        }

        return result;
      };

      return runner;
    });

    await worker.runCycle(new AbortController().signal);

    expect(moved).to.equal(true);
    expect((await repository.get('owner', id))?.status).to.equal('ready');
    const chunks = await database('embeddings').where({ chunkGroupId: id });
    expect(chunks).to.have.length(1);
    expect(chunks[0].projectId).to.equal(projectId);
    expect(await database('embeddings').where({ chunkGroupId: id }).whereNull('projectId')).to.have.length(0);
  });

  it('persists original bytes, indexes once and lists durable status after reconstruction', async () => {
    const bytes = await pdf('A synthetic blue triangle.');
    const id = await upload(bytes, 'Manual.pdf');
    expect((await repository.get('owner', id))?.status).to.equal('queued');

    await worker.runCycle(new AbortController().signal);
    await worker.runCycle(new AbortController().signal);

    expect(embeddingCalls).to.equal(1);
    expect((await new KnexKnowledgeDocumentRepository(database, logger).get('owner', id))?.status).to.equal(
      'ready',
    );
    expect(await database('embeddings').where({ chunkGroupId: id })).to.have.length(1);
    expect((await service.download('owner', id)).bytes.equals(bytes)).to.equal(true);
    const list = await request(app).get('/embeddings/documents').set('x-test-user', 'owner').expect(200);
    expect(list.body.items).to.have.length(1);
    expect(list.body.items[0]).to.include({ id, status: 'ready', originalAvailable: true });
    expect(list.body.items[0]).not.to.have.property('location');
  });

  it('routes PDF extraction to Azure only when configured and keeps text local', async () => {
    config.getOptional.withArgs('knowledge.extraction.provider').returns('azure');
    azure.extract.resolves({ pages: [{ pageNumber: 1, text: 'Synthetic OCR text' }] });
    const localCall = sandbox.spy(local, 'extract');
    await upload(await pdf(), 'Scan.pdf');
    await worker.runCycle(new AbortController().signal);
    await upload();
    await worker.runCycle(new AbortController().signal);

    expect(azure.extract.callCount).to.equal(1);
    expect(localCall.callCount).to.equal(0);
    expect(embeddingCalls).to.equal(2);
  });

  it('reports OCR-required PDFs without indexing an empty document', async () => {
    const id = await upload(await pdf(), 'Scan.pdf');
    await worker.runCycle(new AbortController().signal);

    expect((await repository.get('owner', id))?.errorCode).to.equal('document_ocr_required');
    expect(embeddingCalls).to.equal(0);
    expect((await service.download('owner', id)).bytes.length).to.be.greaterThan(0);
  });

  it('keeps intentional blank PDF pages without requiring OCR', async () => {
    const document = await PDFDocument.create();
    document.addPage().drawText('A manual with a separator page.');
    document.addPage();
    const id = await upload(Buffer.from(await document.save()), 'Blank separator.pdf');

    await worker.runCycle(new AbortController().signal);

    const saved = await repository.get('owner', id);
    expect(saved?.status).to.equal('ready');
    expect(saved?.extracted?.pages).to.have.length(2);
  });

  for (const y of [20, 810]) {
    it(`rejects a page-sized scan with only margin text at ${y} before indexing`, async () => {
      const bytes = await pdf(undefined, { text: 'Digitally stamped copy', y, fullPage: true });
      const id = await upload(bytes, 'Stamped scan.pdf');

      await worker.runCycle(new AbortController().signal);

      const saved = await repository.get('owner', id);
      expect(saved).to.include({ status: 'failed', errorCode: 'document_ocr_required', extracted: null });
      expect(embeddingCalls).to.equal(0);
      expect(azure.extract.called).to.equal(false);
      expect(await database('embeddings').where({ chunkGroupId: id })).to.have.length(0);
      expect((await service.download('owner', id)).bytes.equals(bytes)).to.equal(true);
    });
  }

  for (const sample of [
    { text: 'Readable OCR body text', y: 400, fullPage: true },
    { text: 'Footer beside a small logo', y: 20, fullPage: false },
  ]) {
    it(`preserves extraction of ${sample.text}`, async () => {
      const id = await upload(await pdf(undefined, sample), 'Searchable document.pdf');

      await worker.runCycle(new AbortController().signal);

      const saved = await repository.get('owner', id);
      expect(saved?.status).to.equal('ready');
      expect(saved?.extracted?.pages[0].text).to.include(sample.text);
      expect(embeddingCalls).to.equal(1);
    });
  }

  it('detects a stamped scan inside a transformed PDF form', async () => {
    const source = await pdf(undefined, { text: 'Digitally stamped copy', y: 20, fullPage: true });
    const document = await PDFDocument.create();
    const [embedded] = await document.embedPdf(source);
    const page = document.addPage([embedded.width / 2, embedded.height / 2]);
    page.drawPage(embedded, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
    const id = await upload(Buffer.from(await document.save()), 'Embedded scan.pdf');

    await worker.runCycle(new AbortController().signal);

    expect(await repository.get('owner', id)).to.include({
      status: 'failed',
      errorCode: 'document_ocr_required',
    });
    expect(embeddingCalls).to.equal(0);
  });

  it('retains originals without indexing when Azure reports incomplete extraction', async () => {
    config.getOptional.withArgs('knowledge.extraction.provider').returns('azure');
    azure.extract.rejects(new DocumentFailure('document_incomplete_extraction', 'Incomplete pages', 502));
    const bytes = await pdf('Reference document');
    const id = await upload(bytes, 'Reference.pdf');

    await worker.runCycle(new AbortController().signal);

    expect(await repository.get('owner', id)).to.include({
      status: 'failed',
      errorCode: 'document_incomplete_extraction',
      extracted: null,
    });
    expect(embeddingCalls).to.equal(0);
    expect((await service.download('owner', id)).bytes.equals(bytes)).to.equal(true);

    const response = await request(app).get('/embeddings/documents').set('x-test-user', 'owner').expect(200);
    expect(response.body.items[0]).to.include({
      status: 'failed',
      errorCode: 'document_incomplete_extraction',
      originalAvailable: true,
    });
  });

  it('reuses saved Azure extraction after an embedding failure and explicit retry', async () => {
    config.getOptional.withArgs('knowledge.extraction.provider').returns('azure');
    azure.extract.resolves({ pages: [{ pageNumber: 1, text: 'Synthetic OCR text' }] });
    failEmbedding = true;
    const id = await upload(await pdf(), 'Scan.pdf');
    await worker.runCycle(new AbortController().signal);

    expect((await repository.get('owner', id))?.status).to.equal('failed');
    expect(await database('embeddings')).to.have.length(0);
    failEmbedding = false;
    await service.retry('owner', id);
    await worker.runCycle(new AbortController().signal);

    expect((await repository.get('owner', id))?.status).to.equal('ready');
    expect(azure.extract.callCount).to.equal(1);
  });

  for (const phase of ['read', 'extract'] as const) {
    it(`bounds a noncooperative document ${phase} and ignores its late result`, async () => {
      config.getOptional.withArgs('knowledge.extraction.provider').returns('azure');
      const bytes = await pdf();
      const id = await upload(bytes, 'Reference.pdf');
      const deadline = new AbortController();
      const timeout = sandbox.stub(AbortSignal, 'timeout').callThrough();
      timeout.withArgs(DOCUMENT_DEADLINE_MS).returns(deadline.signal);
      let notifyStarted!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const save = sandbox.spy(repository, 'saveExtraction');
      if (phase === 'read') {
        sandbox.stub(storage, 'getObject').callsFake(async () => {
          notifyStarted();
          await pending;
          return bytes;
        });
      } else {
        azure.extract.callsFake(async () => {
          notifyStarted();
          await pending;
          return { pages: [{ pageNumber: 1, text: 'Late text' }] };
        });
      }
      const shutdown = new AbortController();
      const cycle = worker.runCycle(shutdown.signal);
      await started;

      try {
        if (phase === 'read') deadline.abort(new Error('Document deadline'));
        else shutdown.abort(new Error('Shutdown'));
        const stopped = await Promise.race([
          cycle.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
        ]);

        expect(stopped, 'processing must not wait for an uncooperative operation').to.equal(true);
        release();
        await new Promise<void>((resolve) => setImmediate(resolve));
        sinon.assert.notCalled(save);
        if (phase === 'read') sinon.assert.notCalled(azure.extract);
        expect(embeddingCalls).to.equal(0);
        expect(await database('embeddings')).to.have.length(0);
        expect((await repository.get('owner', id))?.status).not.to.equal('ready');
      } finally {
        release();
        await cycle;
      }
    });
  }

  it('cancels in-flight extraction on shutdown without publishing or automatic retries', async () => {
    config.getOptional.withArgs('knowledge.extraction.provider').returns('azure');
    let started!: () => void;
    const admitted = new Promise<void>((resolve) => {
      started = resolve;
    });
    azure.extract.callsFake(
      async (_bytes, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          started();
        }),
    );
    const id = await upload(await pdf(), 'Scan.pdf');
    const shutdown = new AbortController();

    const running = worker.runCycle(shutdown.signal);
    await admitted;
    shutdown.abort();
    await running;
    await worker.runCycle(new AbortController().signal);

    expect((await repository.get('owner', id))?.errorCode).to.equal('processing_interrupted');
    expect(azure.extract.callCount).to.equal(1);
    expect(embeddingCalls).to.equal(0);
  });

  it('does not start generation setup after a cancelled embedding-space lookup settles', async () => {
    const id = await upload();
    const resolveSpace = embeddings.resolveSpace.bind(embeddings);
    let release!: () => void;
    let notifyStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lookup = sandbox.stub(embeddings, 'resolveSpace').callsFake(async (selector) => {
      notifyStarted();
      await pending;
      return resolveSpace(selector);
    });
    const ensureTarget = sandbox.spy(generations, 'ensureTarget');
    const shutdown = new AbortController();
    const cycle = worker.runCycle(shutdown.signal);
    await started;

    try {
      shutdown.abort();
      const stopped = await Promise.race([
        cycle.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
      ]);
      expect(stopped).to.equal(true);

      release();
      await lookup.firstCall.returnValue;
      await new Promise<void>((resolve) => setImmediate(resolve));
      sinon.assert.notCalled(ensureTarget);
      expect(embeddingCalls).to.equal(0);
      expect((await repository.get('owner', id))?.extracted).not.to.be.null;
    } finally {
      release();
      await cycle;
    }
  });

  for (const phase of ['claim', 'failure'] as const) {
    it(`bounds stalled ${phase} persistence without starting later processing`, async () => {
      const id = await upload();
      let release!: () => void;
      let notifyStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const claim = repository.claim.bind(repository);
      const fail = repository.fail.bind(repository);
      if (phase === 'claim') {
        sandbox.stub(repository, 'claim').callsFake(async (...args) => {
          notifyStarted();
          await pending;
          return claim(...args);
        });
      } else {
        sandbox.stub(storage, 'getObject').rejects(new Error('Synthetic read failure'));
        sandbox.stub(repository, 'fail').callsFake(async (...args) => {
          notifyStarted();
          await pending;
          await fail(...args);
        });
      }
      const deadline = new AbortController();
      sandbox.stub(AbortSignal, 'timeout').callThrough()
        .withArgs(DOCUMENT_DEADLINE_MS).returns(deadline.signal);
      const cycle = worker.runCycle(new AbortController().signal);
      await started;

      try {
        deadline.abort(new Error('Document deadline'));
        const stopped = await Promise.race([
          cycle.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
        ]);
        expect(stopped).to.equal(true);
        release();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(embeddingCalls).to.equal(0);
        expect((await repository.get('owner', id))?.status).not.to.equal('ready');
      } finally {
        release();
        await cycle;
      }
    });
  }

  it('rolls back document publication when cancellation arrives during chunk persistence', async () => {
    const id = await upload();
    let release!: () => void;
    let notifyStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const createSet = KnexEmbeddingsDao.prototype.createSet;
    sandbox.stub(KnexEmbeddingsDao.prototype, 'createSet').callsFake(async function (
      this: KnexEmbeddingsDao,
      input: Parameters<KnexEmbeddingsDao['createSet']>[0],
    ) {
      notifyStarted();
      await pending;
      return createSet.call(this, input);
    });
    const complete = sandbox.spy(repository, 'complete');
    const shutdown = new AbortController();
    const cycle = worker.runCycle(shutdown.signal);
    await started;

    try {
      shutdown.abort();
      const stopped = await Promise.race([
        cycle.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
      ]);
      expect(stopped, 'shutdown cannot wait for the publication transaction').to.equal(true);

      release();
      await complete.firstCall.returnValue.catch(() => undefined);
      expect(await database('embeddings')).to.have.length(0);
      expect((await repository.get('owner', id))?.status).not.to.equal('ready');
    } finally {
      release();
      await cycle;
    }
  });

  it('rolls back ready status and chunks together if projection persistence fails', async () => {
    const id = await upload();
    const document = (await repository.claim(Date.now(), 60_000))!;
    let rejected = false;

    try {
      await repository.complete(document, {
        activeGenerationId: randomUUID(),
        chunks: [
          {
            text: 'A synthetic chunk',
            chunkIndex: 0,
            projections: [
              {
                generationId: randomUUID(),
                embeddingSpaceKey: 'missing',
                model: 'fixture',
                dimension: 2,
                embedding: [1],
              },
            ],
          },
        ],
      });
    } catch {
      rejected = true;
    }

    expect(rejected).to.equal(true);
    expect((await repository.get('owner', id))?.status).to.equal('extracting');
    expect(await database('embeddings')).to.have.length(0);
  });

  it('bounds extracted text and rejects malformed PDF content without provider calls', async () => {
    const textId = await upload(Buffer.from('x'.repeat(1_000_001)), 'large.txt');
    await worker.runCycle(new AbortController().signal);
    expect((await repository.get('owner', textId))?.errorCode).to.equal('document_too_much_text');

    const pdfId = await upload(Buffer.from('%PDF-malformed'), 'broken.pdf');
    await worker.runCycle(new AbortController().signal);

    expect((await repository.get('owner', pdfId))?.errorCode).to.equal('document_invalid_pdf');
    expect(embeddingCalls).to.equal(0);
    expect(azure.extract.called).to.equal(false);
  });

  it('fences completion after deletion and removes projections and originals', async () => {
    const id = await upload();
    await worker.runCycle(new AbortController().signal);
    const document = (await repository.get('owner', id))!;

    await request(app).delete(`/embeddings/imports/${id}`).set('x-test-user', 'owner').expect(204);
    expect(await database('embeddings').where({ chunkGroupId: id })).to.have.length(0);
    expect(await database('embedding_projections')).to.have.length(0);
    await worker.runCycle(new AbortController().signal);

    expect(await repository.get('owner', id)).to.be.null;
    expect(await storage.objectExists(document.location)).to.equal(false);
    await request(app).get(`/embeddings/documents/${id}/content`).set('x-test-user', 'owner').expect(404);
  });

  it('indexes text exactly at the embedding limit including its page label', async () => {
    const text = 'x'.repeat(1_000_000 - '[Page 1]\n'.length);
    const id = await upload(Buffer.from(text));

    await worker.runCycle(new AbortController().signal);

    expect((await repository.get('owner', id))?.status).to.equal('ready');
    const chunks = await database('embeddings').where({ chunkGroupId: id }).orderBy('chunkIndex');
    expect(chunks).to.have.length.greaterThan(1);
    expect(chunks[0].text).to.equal(`[Page 1]\n${text}`.slice(0, 24_000));
    expect(embeddingCalls).to.equal(chunks.length);
  });

  it('reports page-label overflow before any embedding request and retains the original', async () => {
    const bytes = Buffer.from('x'.repeat(1_000_000));
    const id = await upload(bytes);

    await worker.runCycle(new AbortController().signal);

    const document = (await repository.get('owner', id))!;
    expect(document.status).to.equal('failed');
    expect(document.errorCode).to.equal('document_too_much_text');
    expect(embeddingCalls).to.equal(0);
    expect(await database('embeddings')).to.have.length(0);
    expect((await service.download('owner', id)).bytes).to.deep.equal(bytes);
  });

  it('includes all page labels and separators when checking the indexing budget', async () => {
    config.getOptional.withArgs('knowledge.extraction.provider').returns('azure');
    azure.extract.resolves({
      pages: Array.from({ length: 500 }, (_, index) => ({
        pageNumber: index + 1,
        text: 'x'.repeat(2_000),
      })),
    });
    const id = await upload(Buffer.from('%PDF-fixture'), 'Many pages.pdf');

    await worker.runCycle(new AbortController().signal);

    expect((await repository.get('owner', id))?.errorCode).to.equal('document_too_much_text');
    expect(azure.extract.callCount).to.equal(1);
    expect(embeddingCalls).to.equal(0);
    expect(await database('embeddings')).to.have.length(0);
  });

  it('does not publish a worker result after its owner deletes the document', async () => {
    const id = await upload();
    const claimed = (await repository.claim(Date.now(), 60_000))!;
    await service.delete('owner', id);

    expect(
      await repository.saveExtraction(claimed, { pages: [{ pageNumber: 1, text: 'Late text' }] }),
    ).to.equal(false);
    expect(await repository.complete(claimed, { activeGenerationId: randomUUID(), chunks: [] })).to.equal(
      false,
    );
    expect(await database('embeddings')).to.have.length(0);
  });

  it('claims cleanup exclusively and preserves its lease on repeated deletion', async () => {
    const id = await upload();
    await service.delete('owner', id);
    const otherHost = new KnexKnowledgeDocumentRepository(database, logger);

    const claims = await Promise.all([
      repository.claimDeletion(Date.now(), 60_000),
      otherHost.claimDeletion(Date.now(), 60_000),
    ]);
    const claimed = claims.find((document) => document !== null)!;

    expect(claims.filter(Boolean)).to.have.length(1);
    expect(await service.delete('owner', id)).to.equal(true);
    expect((await repository.get('owner', id))?.leaseToken).to.equal(claimed.leaseToken);
    expect(await otherHost.claimDeletion(Date.now(), 60_000)).to.be.null;
  });

  it('fences expired cleanup completion and deferral after another host reclaims it', async () => {
    const id = await upload();
    await service.delete('owner', id);
    const stale = (await repository.claimDeletion(Date.now(), 60_000))!;
    await database('knowledge_documents').where({ id }).update({ leaseExpiresAt: Date.now() - 1 });
    const current = (await repository.claimDeletion(Date.now(), 60_000))!;

    await repository.finishDeletion(stale);
    await repository.deferDeletion(stale, Date.now() + 600_000);

    const retained = (await repository.get('owner', id))!;
    expect(retained.leaseToken).to.equal(current.leaseToken);
    expect(retained.leaseExpiresAt).to.equal(current.leaseExpiresAt);

    await storage.deleteObject(current.location);
    await repository.finishDeletion(current);
    expect(await repository.get('owner', id)).to.be.null;
  });

  it('keeps a replacement original and receipt safe from a delayed cleanup worker', async () => {
    const id = await upload();
    await service.delete('owner', id);
    const deleteObject = storage.deleteObject.bind(storage);
    let notifyStarted!: () => void;
    let releaseDeletion!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseDeletion = resolve;
    });
    let calls = 0;
    sandbox.stub(storage, 'deleteObject').callsFake(async (location) => {
      if (++calls === 1) {
        notifyStarted();
        await release;
      }

      await deleteObject(location);
    });
    const delayedWorker = worker.runCycle(new AbortController().signal);
    await started;

    try {
      const original = (await repository.get('owner', id))!;
      await database('knowledge_documents').where({ id }).update({ leaseExpiresAt: Date.now() - 1 });
      await worker.runCycle(new AbortController().signal);
      const bytes = Buffer.from('A replacement original with the same request ID.');
      await service.upload('owner', original.sourceName, bytes, id);
      await service.delete('owner', id);
      const replacement = (await repository.claimDeletion(Date.now(), 60_000))!;

      releaseDeletion();
      await delayedWorker;

      expect(replacement.location.key).not.to.equal(original.location.key);
      expect((await repository.get('owner', id))?.leaseToken).to.equal(replacement.leaseToken);
      expect(await storage.getObject(replacement.location)).to.deep.equal(bytes);
      expect(await storage.objectExists(original.location)).to.equal(false);
    } finally {
      releaseDeletion();
      await delayedWorker;
    }
  });

  it('does not delete a ready replacement when an expired upload fails late', async () => {
    const id = randomUUID();
    const ensureObject = storage.ensureObject.bind(storage);
    let notifyStarted!: () => void;
    let releaseUpload!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    let calls = 0;
    sandbox.stub(storage, 'ensureObject').callsFake(async (location, bytes, options) => {
      await ensureObject(location, bytes, options);
      if (++calls !== 1) return;

      notifyStarted();
      await release;
      throw new Error('Delayed upload failure after writing');
    });
    const pending = service
      .upload('owner', 'Reference.txt', Buffer.from('Old upload'), id)
      .then(() => null, (error: unknown) => error);
    await started;

    try {
      const original = (await repository.get('owner', id))!;
      await database('knowledge_documents').where({ id }).update({ leaseExpiresAt: Date.now() - 1 });
      await repository.claim(Date.now(), 60_000);
      await worker.runCycle(new AbortController().signal);
      expect(await repository.get('owner', id)).to.be.null;

      const replacement = Buffer.from('New searchable content');
      await service.upload('owner', 'Reference.txt', replacement, id);
      await worker.runCycle(new AbortController().signal);
      const before = (await repository.get('owner', id))!;
      const chunks = await database('embeddings').where({ chunkGroupId: id });

      releaseUpload();
      const failure = await pending;

      expect((failure as DocumentFailure).code).to.equal('document_upload_failed');
      expect(before.status).to.equal('ready');
      expect(before.location.key).not.to.equal(original.location.key);
      expect(await repository.get('owner', id)).to.deep.equal(before);
      expect(await database('embeddings').where({ chunkGroupId: id })).to.deep.equal(chunks);
      expect((await service.download('owner', id)).bytes).to.deep.equal(replacement);
    } finally {
      releaseUpload();
      await pending;
    }
  });

  it('keeps a cleanup receipt for an upload that fails after writing its own original', async () => {
    const id = randomUUID();
    const ensureObject = storage.ensureObject.bind(storage);
    sandbox.stub(storage, 'ensureObject').callsFake(async (location, bytes, options) => {
      await ensureObject(location, bytes, options);
      throw new Error('Upload failed after writing');
    });
    let failure: unknown;

    try {
      await service.upload('owner', 'Reference.txt', Buffer.from('Incomplete upload'), id);
    } catch (error) {
      failure = error;
    }

    const receipt = (await repository.get('owner', id))!;
    expect((failure as DocumentFailure).code).to.equal('document_upload_failed');
    expect(receipt.status).to.equal('deleting');
    expect(await storage.objectExists(receipt.location)).to.equal(true);
    expect(embeddingCalls).to.equal(0);

    await database('knowledge_documents').where({ id }).update({ leaseExpiresAt: Date.now() - 1 });
    await worker.runCycle(new AbortController().signal);

    expect(await repository.get('owner', id)).to.be.null;
    expect(await storage.objectExists(receipt.location)).to.equal(false);
  });

  for (const scenario of [
    { outcome: 'success', interruption: 'none' },
    { outcome: 'failure', interruption: 'none' },
    { outcome: 'success', interruption: 'cancel' },
    { outcome: 'failure', interruption: 'timeout' },
  ] as const) {
    const { outcome, interruption } = scenario;
    it(`retains cleanup for a late upload ${outcome} after receipt removal (${interruption})`, async () => {
      const id = randomUUID();
      const ensureObject = storage.ensureObject.bind(storage);
      let notifyStarted!: () => void;
      let releaseUpload!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const release = new Promise<void>((resolve) => {
        releaseUpload = resolve;
      });
      let calls = 0;
      sandbox.stub(storage, 'ensureObject').callsFake(async (location, bytes, options) => {
        if (++calls === 1) {
          notifyStarted();
          await release;
          await ensureObject(location, bytes, { ...options, abortSignal: undefined });
          if (outcome === 'failure') throw new Error('Late failure after publishing');
          return;
        }

        await ensureObject(location, bytes, options);
      });
      const controller = new AbortController();
      if (interruption === 'timeout') {
        sandbox.stub(AbortSignal, 'timeout').callThrough()
          .withArgs(DOCUMENT_DEADLINE_MS).onFirstCall().returns(controller.signal);
      }
      let notifyCleanup!: () => void;
      const cleanupStarted = new Promise<void>((resolve) => {
        notifyCleanup = resolve;
      });
      const failUpload = repository.failUpload.bind(repository);
      const failedUpload = sandbox.stub(repository, 'failUpload').callsFake((document) => {
        notifyCleanup();
        return failUpload(document);
      });
      const pending = service.upload(
        'owner', 'Old.txt', Buffer.from('Old original'), id,
        interruption === 'cancel' ? controller.signal : undefined,
      )
        .then(() => null, (error: unknown) => error);
      await started;

      try {
        if (interruption !== 'none') {
          controller.abort();
          const failure = await Promise.race([
            pending,
            new Promise<string>((resolve) => setTimeout(() => resolve('still pending'), 250)),
          ]);
          expect(failure).to.have.property('code', 'document_upload_failed');
          sinon.assert.notCalled(failedUpload);
        }
        const original = (await repository.get('owner', id))!;
        await database('knowledge_documents').where({ id }).update({ leaseExpiresAt: Date.now() - 1 });
        await repository.claim(Date.now(), 60_000);
        await worker.runCycle(new AbortController().signal);
        expect(await repository.get('owner', id)).to.be.null;
        expect(await storage.objectExists(original.location)).to.equal(false);

        const bytes = Buffer.from('Replacement searchable content');
        await service.upload('owner', 'New.txt', bytes, id);
        await worker.runCycle(new AbortController().signal);
        const replacement = await repository.get('owner', id);
        const chunks = await database('embeddings').where({ chunkGroupId: id });

        releaseUpload();
        // The caller may have already returned; observe the retained cleanup continuation separately.
        await cleanupStarted;
        await failedUpload.firstCall.returnValue;
        const failure = await pending;
        expect((failure as DocumentFailure).code).to.equal('document_upload_failed');
        expect(await storage.objectExists(original.location)).to.equal(true);

        // Cleanup must survive another storage outage and a reconstructed repository.
        const receipt = await database('knowledge_documents').where({ status: 'deleting' }).first();
        expect(receipt, 'late original needs a durable cleanup receipt').to.exist;
        expect(receipt.id).not.to.equal(id);
        expect(JSON.parse(receipt.location)).to.deep.equal(original.location);
        expect((await service.list('owner', 0, 20)).items.map((item) => item.id)).to.deep.equal([id]);
        const deletion = sandbox.stub(storage, 'deleteObject').rejects(new Error('Temporary storage outage'));
        await worker.runCycle(new AbortController().signal);
        const recovered = new KnexKnowledgeDocumentRepository(database, logger);
        expect((await recovered.get('owner', receipt.id))?.status).to.equal('deleting');

        deletion.restore();
        await database('knowledge_documents').where({ id: receipt.id }).update({ leaseExpiresAt: Date.now() - 1 });
        await worker.runCycle(new AbortController().signal);

        expect(await storage.objectExists(original.location)).to.equal(false);
        expect(await recovered.get('owner', receipt.id)).to.be.null;
        expect(await repository.get('owner', id)).to.deep.equal(replacement);
        expect(await database('embeddings').where({ chunkGroupId: id })).to.deep.equal(chunks);
        expect((await service.download('owner', id)).bytes).to.deep.equal(bytes);
      } finally {
        releaseUpload();
        await pending;
        await cleanupStarted;
        await failedUpload.firstCall.returnValue;
      }
    });
  }

  it('does not schedule original cleanup when queueing committed before reporting a failure', async () => {
    const queue = repository.queue.bind(repository);
    sandbox.stub(repository, 'queue').callsFake(async (...args) => {
      await queue(...args);
      throw new Error('Connection lost after commit');
    });
    const id = randomUUID();
    let failure: unknown;

    try {
      await service.upload('owner', 'Reference.txt', Buffer.from('Committed original'), id);
    } catch (error) {
      failure = error;
    }

    expect((failure as DocumentFailure).code).to.equal('document_upload_failed');
    expect((await repository.get('owner', id))?.status).to.equal('queued');
    expect(await database('knowledge_documents').where({ status: 'deleting' })).to.have.length(0);
    await worker.runCycle(new AbortController().signal);
    expect((await service.download('owner', id)).bytes.toString()).to.equal('Committed original');
  });

  it('preserves a committed upload when cancellation precedes a delayed queue error', async () => {
    let notifyQueued!: () => void;
    let release!: () => void;
    const queued = new Promise<void>((resolve) => {
      notifyQueued = resolve;
    });
    const pendingQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = repository.queue.bind(repository);
    sandbox.stub(repository, 'queue').callsFake(async (...args) => {
      await queue(...args);
      notifyQueued();
      await pendingQueue;
      throw new Error('Delayed queue response failure');
    });
    let notifyCleanup!: () => void;
    const cleanupStarted = new Promise<void>((resolve) => {
      notifyCleanup = resolve;
    });
    const failUpload = repository.failUpload.bind(repository);
    const cleanup = sandbox.stub(repository, 'failUpload').callsFake((document) => {
      notifyCleanup();
      return failUpload(document);
    });
    const controller = new AbortController();
    const id = randomUUID();
    const operation = service.upload('owner', 'Reference.txt', Buffer.from('Keep this original'), id, controller.signal)
      .then(() => null, (error: unknown) => error);
    await queued;

    try {
      controller.abort();
      const failure = await Promise.race([
        operation,
        new Promise<string>((resolve) => setTimeout(() => resolve('still pending'), 250)),
      ]);
      expect(failure).to.have.property('code', 'document_upload_failed');
      sinon.assert.notCalled(cleanup);

      release();
      await cleanupStarted;
      await cleanup.firstCall.returnValue;
      expect((await repository.get('owner', id))?.status).to.equal('queued');
      expect(await database('knowledge_documents').where({ status: 'deleting' })).to.have.length(0);
      expect((await service.download('owner', id)).bytes.toString()).to.equal('Keep this original');
    } finally {
      release();
      await operation;
      await cleanupStarted;
      await cleanup.firstCall.returnValue;
    }
  });

  it('returns the documented upload failure while storage is stalled past its deadline', async () => {
    const deadline = new AbortController();
    sandbox.stub(AbortSignal, 'timeout').callThrough()
      .withArgs(DOCUMENT_DEADLINE_MS).onFirstCall().returns(deadline.signal);
    let notifyStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const storageWrite = sandbox.stub(storage, 'ensureObject').callsFake(async () => {
      notifyStarted();
      await pending;
    });
    const id = randomUUID();
    const response = request(app).post('/embeddings/documents').set('x-test-user', 'owner')
      .field('requestId', id).attach('file', Buffer.from('Stalled original'), 'Reference.txt')
      .then((result) => result);
    await started;

    try {
      deadline.abort();
      const result = await Promise.race([
        response,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
      ]);
      expect(result?.status).to.equal(503);
      expect(result?.body).to.deep.equal({
        error: 'Document upload did not complete.', code: 'document_upload_failed',
      });
      expect(storageWrite.firstCall.args[2]?.abortSignal?.aborted).to.equal(true);
    } finally {
      release();
      await response;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  });

  it('keeps late-write cleanup independent of an old cleaner and a removed account', async () => {
    const id = await upload();
    const original = (await repository.get('owner', id))!;
    await service.delete('owner', id);
    const oldCleaner = (await repository.claimDeletion(Date.now(), 60_000))!;
    await storage.deleteObject(original.location);
    await database('users').where({ id: 'owner' }).delete();

    await storage.ensureObject(original.location, Buffer.from('A synthetic blue triangle.'), {
      path: original.location.key.slice(0, original.location.key.lastIndexOf('/')),
      fileName: 'original',
      extension: 'txt',
      contentHash: original.contentHash,
    });
    await repository.failUpload(original);
    await repository.finishDeletion(oldCleaner);

    const receipts = await database('knowledge_documents').where({ status: 'deleting' });
    expect(receipts).to.have.length(1);
    expect(receipts[0].id).not.to.equal(id);
    await worker.runCycle(new AbortController().signal);

    expect(await storage.objectExists(original.location)).to.equal(false);
    expect(await database('knowledge_documents')).to.have.length(0);
  });

  it('does not queue or fail a replacement using a stale upload location', async () => {
    const id = await upload();
    const original = (await repository.get('owner', id))!;
    await service.delete('owner', id);
    await worker.runCycle(new AbortController().signal);
    await repository.create({
      ...original,
      location: { ...original.location, key: 'replacement' },
      status: 'uploading',
    });

    expect(await repository.queue('owner', id, original.location)).to.equal(false);
    await repository.failUpload(original);

    const replacement = (await repository.get('owner', id))!;
    expect(replacement.status).to.equal('uploading');
    expect(await repository.queue('owner', id, replacement.location)).to.equal(true);
  });

  for (const status of ['queued', 'indexing'] as const) {
    it(`does not lease a replacement swapped after selecting a candidate in ${status}`, async () => {
      const id = await upload(Buffer.from('Old document'));
      await database('knowledge_documents').where({ id }).update({
        status,
        extracted: status === 'indexing'
          ? JSON.stringify({ pages: [{ pageNumber: 1, text: 'Stale extraction' }] })
          : null,
      });
      const makeRunner = database.client.runner.bind(database.client);
      let replaced = false;
      sandbox.stub(database.client, 'runner').callsFake((builderValue: unknown) => {
        const builder = builderValue as Knex.QueryBuilder;
        const runner = makeRunner(builder) as { run(): Promise<unknown> };
        const run = runner.run.bind(runner);
        runner.run = async () => {
          const result = await run();
          const query = builder.toSQL();
          if (
            !replaced &&
            query.method === 'first' &&
            query.sql.includes('knowledge_documents') &&
            query.bindings?.includes('queued')
          ) {
            replaced = true;
            // The SELECT connection has been released: another host completes deletion and reuses the ID.
            await service.delete('owner', id);
            await worker.runCycle(new AbortController().signal);
            await service.upload('owner', 'Reference.txt', Buffer.from('Replacement content'), id);
            await database('knowledge_documents').where({ id }).update({ status });
          }

          return result;
        };
        return runner;
      });

      const claimed = await repository.claim(Date.now(), 60_000);

      expect(replaced).to.equal(true);
      expect(claimed).to.be.null;
      expect((await repository.get('owner', id))?.leaseToken).to.be.null;
      await worker.runCycle(new AbortController().signal);
      expect((await repository.get('owner', id))?.status).to.equal('ready');
      const chunks = await database('embeddings').where({ chunkGroupId: id });
      expect(chunks).to.have.length(1);
      expect(chunks[0].text).to.equal('[Page 1]\nReplacement content');
    });
  }

  it('backs off failed cleanup receipts so later healthy deletions are attempted', async () => {
    const failingKeys = new Set<string>();
    const failedIds: string[] = [];
    for (let index = 0; index < 20; index++) {
      const id = await upload();
      failedIds.push(id);
      failingKeys.add((await repository.get('owner', id))!.location.key);
      await service.delete('owner', id);
    }
    const healthyId = await upload();
    const healthy = (await repository.get('owner', healthyId))!;
    await service.delete('owner', healthyId);
    // Make the failing batch deterministically older than the healthy receipt.
    await database('knowledge_documents').whereIn('id', failedIds).update({ updatedAt: 1 });
    const deleteObject = storage.deleteObject.bind(storage);
    const deletion = sandbox.stub(storage, 'deleteObject').callsFake(async (location) => {
      if (failingKeys.has(location.key)) throw new Error('Synthetic storage failure');

      await deleteObject(location);
    });

    await worker.runCycle(new AbortController().signal);
    const deferred = (await repository.get('owner', failedIds[0]))!;
    await service.delete('owner', failedIds[0]);
    await worker.runCycle(new AbortController().signal);

    expect(deletion.callCount).to.equal(21);
    expect(await repository.get('owner', healthyId)).to.be.null;
    expect(await storage.objectExists(healthy.location)).to.equal(false);
    expect(deferred.leaseToken).to.be.null;
    expect(deferred.leaseExpiresAt).to.be.greaterThan(Date.now());
    expect((await repository.get('owner', failedIds[0]))?.leaseExpiresAt).to.equal(deferred.leaseExpiresAt);
    const restarted = new KnexKnowledgeDocumentRepository(database, logger);
    expect(await restarted.claimDeletion(Date.now(), 60_000)).to.be.null;

    deletion.restore();
    await database('knowledge_documents').whereIn('id', failedIds).update({ leaseExpiresAt: Date.now() - 1 });
    await worker.runCycle(new AbortController().signal);

    expect(await database('knowledge_documents')).to.have.length(0);
  });

  for (const phase of ['exists', 'delete'] as const) {
    it(`stops waiting for stalled cleanup ${phase} on shutdown without discarding its receipt`, async () => {
      const id = await upload();
      await service.delete('owner', id);
      let release!: () => void;
      let notifyStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const finish = sandbox.spy(repository, 'finishDeletion');
      if (phase === 'exists') {
        sandbox.stub(storage, 'objectExists').callsFake(async () => {
          notifyStarted();
          await pending;
          return true;
        });
      } else {
        sandbox.stub(storage, 'deleteObject').callsFake(async () => {
          notifyStarted();
          await pending;
        });
      }
      const shutdown = new AbortController();
      const cycle = worker.runCycle(shutdown.signal);
      await started;

      try {
        shutdown.abort(new Error('Test shutdown'));
        const stopped = await Promise.race([
          cycle.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
        ]);

        expect(stopped, 'shutdown must not wait for storage').to.equal(true);
        expect((await repository.get('owner', id))?.status).to.equal('deleting');
        release();
        await new Promise<void>((resolve) => setImmediate(resolve));
        sinon.assert.notCalled(finish);
      } finally {
        release();
        await cycle;
      }
    });
  }

  for (const phase of ['exists', 'delete'] as const) {
    it(`resumes document processing when cleanup ${phase} exceeds its batch budget`, async () => {
      const deletedId = await upload();
      await service.delete('owner', deletedId);
      const queuedId = await upload(Buffer.from('New document still progresses'));
      const deadline = new AbortController();
      const timeout = sandbox.stub(AbortSignal, 'timeout').callThrough();
      timeout.withArgs(DOCUMENT_CLEANUP_BUDGET_MS).onFirstCall().returns(deadline.signal);
      let release!: () => void;
      let notifyStarted!: () => void;
      let storageSignal: AbortSignal | undefined;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const finish = sandbox.spy(repository, 'finishDeletion');
      const operation = phase === 'exists'
        ? sandbox.stub(storage, 'objectExists').callsFake(async (_location, options) => {
          storageSignal = options?.abortSignal;
          notifyStarted();
          await pending;
          return true;
        })
        : sandbox.stub(storage, 'deleteObject').callsFake(async (_location, options) => {
          storageSignal = options?.abortSignal;
          notifyStarted();
          await pending;
        });
      const cycle = worker.runCycle(new AbortController().signal);
      await started;

      try {
        deadline.abort(new Error('Synthetic cleanup deadline'));
        const completed = await Promise.race([
          cycle.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
        ]);

        expect(completed, 'queued work must not wait for stale cleanup').to.equal(true);
        expect(storageSignal?.aborted).to.equal(true);
        expect((await repository.get('owner', queuedId))?.status).to.equal('ready');
        expect((await repository.get('owner', deletedId))?.status).to.equal('deleting');
        release();
        await new Promise<void>((resolve) => setImmediate(resolve));
        sinon.assert.notCalled(finish);

        operation.restore();
        timeout.restore();
        await database('knowledge_documents').where({ id: deletedId }).update({ leaseExpiresAt: Date.now() - 1 });
        await worker.runCycle(new AbortController().signal);
        expect(await repository.get('owner', deletedId)).to.be.null;
      } finally {
        release();
        await cycle;
      }
    });
  }

  it('does not automatically retry uncertain extraction after lease expiry', async () => {
    const id = await upload();
    await repository.claim(Date.now(), 1000);
    await database('knowledge_documents')
      .where({ id })
      .update({ leaseExpiresAt: Date.now() - 1 });

    await worker.runCycle(new AbortController().signal);

    expect((await repository.get('owner', id))?.errorCode).to.equal('processing_interrupted');
    expect(embeddingCalls).to.equal(0);
    await request(app).post(`/embeddings/documents/${id}/retry`).set('x-test-user', 'owner').expect(202);
    await worker.runCycle(new AbortController().signal);
    expect((await repository.get('owner', id))?.status).to.equal('ready');
  });

  it('fences account removal and retains the storage receipt until cleanup succeeds', async () => {
    const id = await upload();
    const claimed = (await repository.claim(Date.now(), 60_000))!;

    await database('users').where({ id: 'owner' }).delete();

    expect(await repository.isLeaseActive(claimed)).to.equal(false);
    expect(await repository.complete(claimed, { activeGenerationId: randomUUID(), chunks: [] })).to.equal(
      false,
    );
    await worker.runCycle(new AbortController().signal);
    expect((await repository.get('owner', id))?.status).to.equal('deleting');
    expect(await storage.objectExists(claimed.location)).to.equal(true);

    await database('knowledge_documents')
      .where({ id })
      .update({ leaseExpiresAt: Date.now() - 1 });
    await worker.runCycle(new AbortController().signal);

    expect(await repository.get('owner', id)).to.be.null;
    expect(await storage.objectExists(claimed.location)).to.equal(false);
    expect(embeddingCalls).to.equal(0);
  });

  for (const method of ['get', 'head'] as const) {
    it(`bounds a stalled ${method.toUpperCase()} original read and preserves the saved document`, async () => {
      const id = await upload();
      const original = await repository.get('owner', id);
      const deadline = new AbortController();
      sandbox.stub(AbortSignal, 'timeout').callThrough()
        .withArgs(DOCUMENT_DEADLINE_MS).returns(deadline.signal);
      let notifyStarted!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const read = sandbox.stub(storage, 'getObject').callsFake(async () => {
        notifyStarted();
        await pending;
        return Buffer.from('Late bytes');
      });
      const response = request(app)[method](`/embeddings/documents/${id}/content`)
        .set('x-test-user', 'owner').then((result) => result);
      await started;

      try {
        deadline.abort();
        const result = await Promise.race([
          response,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
        ]);

        expect(result?.status).to.equal(503);
        if (method === 'get') {
          expect(result?.body).to.deep.equal({
            error: 'Document download did not complete.', code: 'document_download_failed',
          });
        } else {
          expect(result?.text).to.be.undefined;
        }
        expect(read.firstCall.args[1]?.abortSignal?.aborted).to.equal(true);
        expect(await repository.get('owner', id)).to.deep.equal(original);
      } finally {
        release();
        await response;
      }
    });
  }

  for (const phase of ['lookup', 'storage'] as const) {
    it(`cancels a noncooperative download ${phase} without further reads or mutations`, async () => {
      const id = await upload();
      const original = await repository.get('owner', id);
      const get = repository.get.bind(repository);
      const getObject = storage.getObject.bind(storage);
      let notifyStarted!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const lookup = sandbox.stub(repository, 'get').callsFake(async (...args) => {
        if (phase === 'lookup') {
          notifyStarted();
          await pending;
        }
        return get(...args);
      });
      const read = sandbox.stub(storage, 'getObject').callsFake(async (...args) => {
        notifyStarted();
        await pending;
        return getObject(args[0], { maxBytes: args[1]?.maxBytes ?? DOCUMENT_MAX_BYTES });
      });
      const controller = new AbortController();
      const operation = service.download('owner', id, controller.signal)
        .then(() => null, (error: unknown) => error);
      await started;

      try {
        controller.abort();
        const failure = await Promise.race([
          operation,
          new Promise<string>((resolve) => setTimeout(() => resolve('still pending'), 250)),
        ]);
        expect(failure).to.have.property('code', 'document_download_failed');
      } finally {
        release();
        await operation;
        await lookup.firstCall.returnValue;
        if (read.called) await read.firstCall.returnValue;
      }

      if (phase === 'lookup') sinon.assert.notCalled(read);
      expect(await get('owner', id)).to.deep.equal(original);
    });
  }

  it('returns matching download and HEAD headers and rejects a corrupted original', async () => {
    const bytes = Buffer.from('An original reference.');
    const id = await upload(bytes, "Reference's.md");

    const downloaded = await request(app)
      .get(`/embeddings/documents/${id}/content`)
      .set('x-test-user', 'owner')
      .expect(200);
    const head = await request(app)
      .head(`/embeddings/documents/${id}/content`)
      .set('x-test-user', 'owner')
      .expect(200);

    expect(downloaded.text).to.equal(bytes.toString());
    expect(downloaded.headers['content-type']).to.include('text/markdown');
    expect(head.headers['content-length']).to.equal(String(bytes.length));
    expect(head.headers['content-disposition']).to.equal(downloaded.headers['content-disposition']);
    expect(head.headers['content-disposition']).to.include('Reference%27s.md');
    expect(head.text).to.be.undefined;

    await database('knowledge_documents')
      .where({ id })
      .update({ contentHash: '0'.repeat(64) });
    await request(app).get(`/embeddings/documents/${id}/content`).set('x-test-user', 'owner').expect(503);
  });

  it('requires ownership for listing, download, retry and deletion', async () => {
    const id = await upload();

    await request(app).get('/embeddings/documents').expect(401);
    const list = await request(app).get('/embeddings/documents').set('x-test-user', 'other').expect(200);
    expect(list.body.items).to.deep.equal([]);
    await request(app).get(`/embeddings/documents/${id}/content`).set('x-test-user', 'other').expect(404);
    await request(app).post(`/embeddings/documents/${id}/retry`).set('x-test-user', 'other').expect(404);
    await request(app).delete(`/embeddings/documents/${id}`).set('x-test-user', 'other').expect(404);
  });

  it('deduplicates a repeated upload ID and rejects changed bytes', async () => {
    const id = randomUUID();
    for (let attempt = 0; attempt < 2; attempt++) {
      await request(app)
        .post('/embeddings/documents')
        .set('x-test-user', 'owner')
        .field('requestId', id)
        .attach('file', Buffer.from('same text'), 'same.txt')
        .expect(202);
    }
    await request(app)
      .post('/embeddings/documents')
      .set('x-test-user', 'owner')
      .field('requestId', id)
      .attach('file', Buffer.from('changed'), 'same.txt')
      .expect(409);
    expect(await database('knowledge_documents')).to.have.length(1);
  });

  it('does not replace an existing legacy import or hide one belonging to another owner', async () => {
    const legacy = await request(app)
      .post('/embeddings')
      .set('x-test-user', 'owner')
      .send({ text: 'An older reference.' })
      .expect(201);
    const id = legacy.body.embeddings[0].chunkGroupId;

    await request(app)
      .post('/embeddings/documents')
      .set('x-test-user', 'owner')
      .field('requestId', id)
      .attach('file', Buffer.from('Replacement'), 'New.txt')
      .expect(409);
    await request(app)
      .post('/embeddings/documents')
      .set('x-test-user', 'other')
      .field('requestId', id)
      .attach('file', Buffer.from('Unrelated document'), 'Other.txt')
      .expect(202);

    const list = await service.list('owner', 0, 20);
    expect(list.items).to.have.length(1);
    expect(list.items[0]).to.include({ id, originalAvailable: false });
    expect((await database('embeddings').where({ userId: 'owner' }))[0].text).to.equal('An older reference.');
  });

  it('rejects invalid type, malformed PDF, empty text and oversized uploads before processing', async () => {
    for (const [name, bytes, status] of [
      ['script.exe', Buffer.from('hello'), 415],
      ['fake.pdf', Buffer.from('hello'), 400],
      ['empty.txt', Buffer.alloc(0), 413],
      ['large.txt', Buffer.alloc(20 * 1024 * 1024 + 1), 413],
    ] as const) {
      await request(app)
        .post('/embeddings/documents')
        .set('x-test-user', 'owner')
        .attach('file', bytes, name)
        .expect(status);
    }
    expect(embeddingCalls).to.equal(0);
    expect(await database('knowledge_documents')).to.have.length(0);
  });

  it('retains legacy references through migration rollback without inventing originals', async () => {
    const legacy = await request(app)
      .post('/embeddings')
      .set('x-test-user', 'owner')
      .send({ text: 'Earlier text import' })
      .expect(201);
    const id = legacy.body.embeddings[0].chunkGroupId;
    const list = await service.list('owner', 0, 20);

    expect(list.items[0]).to.include({ id, originalAvailable: false, sourceName: null });
    await dropScope(database);
    await dropDocuments(database);
    expect(await database('embeddings')).to.have.length(1);
    await createDocuments(database);
    await addScope(database);
    expect((await service.list('owner', 0, 20)).items).to.have.length(1);
  });
});
