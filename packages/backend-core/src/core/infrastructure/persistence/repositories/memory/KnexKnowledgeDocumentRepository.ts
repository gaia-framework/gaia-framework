import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type { KnowledgeDocumentRepository } from '../../../../domain/ports/repositories/knowledge/KnowledgeDocumentRepository.js';
import type {
  ExtractedDocument,
  KnowledgeDocument,
  KnowledgeDocumentSummary,
  PreparedDocumentEmbeddings,
} from '../../../../domain/models/knowledge/KnowledgeDocument.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { KnexEmbeddingsDao } from '../../dao/knex/KnexEmbeddingsDao.js';
import CoreTypes from '../../../di/types.js';
import { DocumentFailure } from '../../../../domain/models/knowledge/KnowledgeDocument.js';
import type { BlobLocation } from '../../../../domain/models/files/BlobLocation.js';

type DocumentRow = Omit<KnowledgeDocument, 'location' | 'extracted'> & {
  location: string;
  extracted: string | null;
};

@injectable()
export class KnexKnowledgeDocumentRepository implements KnowledgeDocumentRepository {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly knex: Knex,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {}

  async create(document: KnowledgeDocument): Promise<boolean> {
    const existingImport = await this.knex('embeddings')
      .where({ userId: document.userId, chunkGroupId: document.id })
      .first('id');
    if (existingImport) return false;

    const rows = await this.knex('knowledge_documents')
      .insert({
        ...document,
        location: JSON.stringify(document.location),
        extracted: null,
      })
      .onConflict('id')
      .ignore()
      .returning('id');

    return rows.length > 0;
  }

  async get(userId: string, id: string): Promise<KnowledgeDocument | null> {
    const row = await this.knex<DocumentRow>('knowledge_documents').where({ userId, id }).first();
    return row ? this.hydrate(row) : null;
  }

  async list(userId: string, offset: number, limit: number, projectId?: string | null) {
    const documents = this.knex('knowledge_documents')
      .where({ userId })
      .whereNot('status', 'deleting')
      .select(
        'id',
        'sourceName',
        'projectId',
        'status',
        'errorCode',
        'provider',
        'createdAt',
        this.knex.raw('1 as "originalAvailable"'),
      )
      .orderBy('createdAt', 'desc')
      .orderBy('id')
      .limit(offset + limit + 1);
    const legacy = this.knex('embeddings as e')
      .where('e.userId', userId)
      .whereNotExists(
        this.knex('knowledge_documents as d')
          .select('d.id')
          .whereRaw('?? = ??', ['d.id', 'e.chunkGroupId'])
          .whereRaw('?? = ??', ['d.userId', 'e.userId']),
      )
      .groupBy('e.chunkGroupId', 'e.projectId')
      .select('e.chunkGroupId as id', 'e.projectId')
      .min({ sourceName: 'e.sourceName', createdAt: 'e.createdAt' })
      .select(
        this.knex.raw('\'ready\' as status, NULL as "errorCode", NULL as provider, 0 as "originalAvailable"'),
      )
      .orderBy('createdAt', 'desc')
      .orderBy('id')
      .limit(offset + limit + 1);

    if (projectId !== undefined) {
      documents.where({ projectId });
      legacy.where({ 'e.projectId': projectId });
    }

    // Fetch legacy and durable records independently: SQLite timestamps have different storage types.
    const [owned, old] = await Promise.all([documents, legacy]);
    const items: KnowledgeDocumentSummary[] = [...owned, ...old]
      .map((row) => ({
        id: String(row.id),
        sourceName: row.sourceName,
        projectId: row.projectId ?? null,
        status: row.status,
        errorCode: row.errorCode,
        provider: row.provider,
        originalAvailable: Boolean(row.originalAvailable),
        createdAt: this.timestamp(row.createdAt, Boolean(row.originalAvailable)),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));

    return { items: items.slice(offset, offset + limit), hasMore: items.length > offset + limit };
  }

  async move(userId: string, id: string, projectId: string | null): Promise<boolean> {
    return this.knex.transaction(async trx => {
      if (projectId && !(await trx('projects').where({ id: projectId, userId }).forUpdate().first()))
        throw new DocumentFailure('project_not_found', 'Project not found.', 404);

      const document = await trx('knowledge_documents').where({ userId, id }).forUpdate().first();
      if (document && !['ready', 'failed'].includes(document.status))
        throw new DocumentFailure('document_busy', 'Wait for document processing before moving it.', 409);

      if (document) await trx('knowledge_documents').where({ userId, id }).update({ projectId, updatedAt: Date.now() });
      const chunks = await trx('embeddings').where({ userId, chunkGroupId: id }).update({ projectId });
      return Boolean(document || chunks);
    });
  }

  async queue(userId: string, id: string, location: BlobLocation): Promise<boolean> {
    const updated = await this.knex('knowledge_documents')
      .where({ userId, id, status: 'uploading', location: JSON.stringify(location) })
      .update({ status: 'queued', updatedAt: Date.now(), leaseExpiresAt: null });

    return updated > 0;
  }

  async failUpload(document: KnowledgeDocument): Promise<void> {
    await this.knex.transaction(async (trx) => {
      const location = JSON.stringify(document.location);
      const identity = { userId: document.userId, id: document.id, location };
      const now = Date.now();
      const updated = await trx('knowledge_documents')
        .where({ ...identity, status: 'uploading' })
        .update({ status: 'deleting', updatedAt: now });
      if (updated > 0) return;

      // Queueing may have committed before its caller observed a connection failure.
      const retained = await trx('knowledge_documents')
        .where(identity)
        .whereNot('status', 'deleting')
        .first('id');
      if (retained) return;

      // A stale cleanup may already have checked/deleted the original before this write settled.
      // A fresh receipt cannot be consumed by that cleaner or mutate a replacement's request ID.
      await trx('knowledge_documents').insert({
        ...document,
        id: randomUUID(),
        location,
        status: 'deleting',
        extracted: null,
        errorCode: null,
        leaseToken: null,
        leaseExpiresAt: null,
        createdAt: now,
        updatedAt: now,
      });
    });
  }

  async retry(userId: string, id: string): Promise<boolean> {
    return this.knex.transaction(async (trx) => {
      const row = await trx<DocumentRow>('knowledge_documents')
        .where({ userId, id, status: 'failed' })
        .first();
      if (!row) return false;

      const updated = await trx('knowledge_documents')
        .where({ userId, id, status: 'failed', location: row.location })
        .update({
          status: row.extracted ? 'indexing' : 'queued',
          errorCode: null,
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: Date.now(),
        });
      return updated > 0;
    });
  }

  async requestDeletion(userId: string, id: string): Promise<boolean> {
    return this.knex.transaction(async (trx) => {
      // Repeated deletion must not revoke a cleanup lease or reset its retry deadline.
      const updated = await trx('knowledge_documents')
        .where({ userId, id })
        .whereNot('status', 'deleting')
        .update({
          status: 'deleting',
          leaseToken: null,
          extracted: null,
          updatedAt: Date.now(),
        });
      const deleted = await trx('embeddings').where({ userId, chunkGroupId: id }).delete();
      if (updated > 0 || deleted > 0) return true;

      return Boolean(await trx('knowledge_documents').where({ userId, id, status: 'deleting' }).first('id'));
    });
  }

  async claim(now: number, leaseMs: number): Promise<KnowledgeDocument | null> {
    // Keep storage receipts after account removal until the worker can delete the originals.
    await this.knex('knowledge_documents')
      .whereNot('status', 'deleting')
      .whereNotExists(
        this.knex('users').select('id').whereRaw('?? = ??', ['users.id', 'knowledge_documents.userId']),
      )
      .update({ status: 'deleting', extracted: null, leaseToken: null, updatedAt: now });

    // Never silently repeat an uncertain paid extraction after a crash. An explicit retry is required.
    await this.knex('knowledge_documents')
      .whereIn('status', ['extracting', 'indexing'])
      .whereNotNull('leaseToken')
      .where('leaseExpiresAt', '<', now)
      .update({
        status: 'failed',
        errorCode: 'processing_interrupted',
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: now,
      });
    await this.knex('knowledge_documents')
      .where({ status: 'uploading' })
      .where('leaseExpiresAt', '<', now)
      .update({ status: 'deleting', updatedAt: now });

    const candidate = await this.knex<DocumentRow>('knowledge_documents')
      .whereIn('status', ['queued', 'indexing'])
      .whereNull('leaseToken')
      .orderBy('createdAt')
      .first();
    if (!candidate) return null;

    const leaseToken = randomUUID();
    const status = candidate.extracted ? 'indexing' : 'extracting';
    const updated = await this.knex('knowledge_documents')
      .where({
        id: candidate.id,
        userId: candidate.userId,
        status: candidate.status,
        location: candidate.location,
      })
      .whereNull('leaseToken')
      .update({ status, leaseToken, leaseExpiresAt: now + leaseMs, updatedAt: now });

    return updated ? this.hydrate({ ...candidate, status, leaseToken, leaseExpiresAt: now + leaseMs }) : null;
  }

  async saveExtraction(document: KnowledgeDocument, extracted: ExtractedDocument): Promise<boolean> {
    const updated = await this.ownedLease(this.knex, document).update({
      extracted: JSON.stringify(extracted),
      status: 'indexing',
      updatedAt: Date.now(),
    });
    return updated > 0;
  }

  async isLeaseActive(document: KnowledgeDocument): Promise<boolean> {
    return Boolean(await this.ownedLease(this.knex, document).select('id').first());
  }

  async complete(
    document: KnowledgeDocument,
    embeddings: PreparedDocumentEmbeddings,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return this.knex.transaction(async (trx) => {
      signal?.throwIfAborted();
      // Fence deletion, stale workers and retries before writing any searchable content.
      const updated = await this.ownedLease(trx, document).update({
        status: 'ready',
        errorCode: null,
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: Date.now(),
      });
      if (!updated) return false;

      // The successful update holds the row lock. A claim candidate can predate an
      // owner's move/retry, so publish against this canonical association.
      const current = await trx('knowledge_documents').where({ id: document.id, userId: document.userId }).first('projectId');

      signal?.throwIfAborted();
      await new KnexEmbeddingsDao(this.logger, trx).createSet({
        ...embeddings,
        userId: document.userId,
        projectId: current.projectId ?? null,
        chunkGroupId: document.id,
        sourceName: document.sourceName,
      });
      signal?.throwIfAborted();
      return true;
    });
  }

  async fail(document: KnowledgeDocument, code: string): Promise<void> {
    await this.ownedLease(this.knex, document).update({
      status: 'failed',
      errorCode: code,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: Date.now(),
    });
  }

  async claimDeletion(now: number, leaseMs: number): Promise<KnowledgeDocument | null> {
    const candidate = await this.eligibleDeletion(now).orderBy('updatedAt').orderBy('id').first();
    if (!candidate) return null;

    const leaseToken = randomUUID();
    const leaseExpiresAt = now + leaseMs;
    const updated = await this.eligibleDeletion(now)
      .where({ id: candidate.id, userId: candidate.userId, location: candidate.location })
      .update({ leaseToken, leaseExpiresAt, updatedAt: now });

    return updated ? this.hydrate({ ...candidate, leaseToken, leaseExpiresAt }) : null;
  }

  async finishDeletion(document: KnowledgeDocument): Promise<void> {
    await this.ownedDeletion(document).delete();
  }

  async deferDeletion(document: KnowledgeDocument, retryAt: number): Promise<void> {
    await this.ownedDeletion(document).update({
      leaseToken: null,
      leaseExpiresAt: retryAt,
      updatedAt: Date.now(),
    });
  }

  private eligibleDeletion(now: number) {
    // For deletion, leaseExpiresAt also persists the earliest allowed cleanup retry.
    return this.knex<DocumentRow>('knowledge_documents')
      .where({ status: 'deleting' })
      .where((query) => query.whereNull('leaseExpiresAt').orWhere('leaseExpiresAt', '<=', now));
  }

  private ownedDeletion(document: KnowledgeDocument) {
    return this.knex('knowledge_documents')
      .where({
        id: document.id,
        userId: document.userId,
        status: 'deleting',
        location: JSON.stringify(document.location),
        leaseToken: document.leaseToken,
      })
      .whereNotNull('leaseToken')
      .where('leaseExpiresAt', '>', Date.now());
  }

  private ownedLease(knex: Knex, document: KnowledgeDocument) {
    return knex('knowledge_documents')
      .where({
        id: document.id,
        userId: document.userId,
        leaseToken: document.leaseToken,
        location: JSON.stringify(document.location),
      })
      .whereExists(knex('users').select('id').where({ id: document.userId }))
      .whereIn('status', ['extracting', 'indexing'])
      .where('leaseExpiresAt', '>', Date.now());
  }

  private hydrate(row: DocumentRow): KnowledgeDocument {
    return {
      ...row,
      location: JSON.parse(row.location),
      extracted: row.extracted ? JSON.parse(row.extracted) : null,
      createdAt: Number(row.createdAt),
      updatedAt: Number(row.updatedAt),
      leaseExpiresAt: row.leaseExpiresAt === null ? null : Number(row.leaseExpiresAt),
    };
  }

  private timestamp(value: string | number | Date, numeric: boolean): string {
    if (numeric) return new Date(Number(value)).toISOString();
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))
      return new Date(value.replace(' ', 'T') + 'Z').toISOString();
    return new Date(value).toISOString();
  }
}
