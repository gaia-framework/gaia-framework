import { applyContextScope } from './ContextScopeQuery.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import { inject, injectable } from 'inversify';
import { EmbeddingsDao } from '../EmbeddingsDao.js';
import { TextEmbedding } from '../../../../domain/models/embeddings/TextEmbedding.js';
import { v4 as uuidv4 } from 'uuid';
import { SimilarEmbedding } from '../../../../domain/models/embeddings/SimilarEmbedding.js';
import pgvector from 'pgvector';
import type { Knex } from 'knex';
import CoreTypes from '../../../di/types.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { createHash } from 'node:crypto';
import type { CanonicalEmbeddingChunkWrite, EmbeddingProjectionLease, ReadyEmbeddingProjectionSample } from '../../../../domain/models/embeddings/EmbeddingProjectionWrite.js';
import type { EmbeddingMetric } from '../../../../domain/models/embeddings/EmbeddingProfile.js';
import type { KnowledgeImportPage } from '../../../../domain/models/embeddings/KnowledgeImport.js';

interface KnowledgeImportRow {
  chunkGroupId: string;
  sourceName: string | null;
  createdAt: Date | string | number;
  chunkCount: string | number;
}

@injectable()
export class KnexEmbeddingsDao implements EmbeddingsDao {
  private readonly isPostgres: boolean;
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
    this.isPostgres = this.knexClient.client.config.client === 'pg';
  }

  async listKnowledgeImports(userId: string, offset: number, limit: number): Promise<KnowledgeImportPage> {
    const rows = await this.knexClient('embeddings')
      .where({ userId })
      .groupBy('chunkGroupId')
      .select('chunkGroupId')
      .min({ sourceName: 'sourceName', createdAt: 'createdAt' })
      .count<KnowledgeImportRow[]>({ chunkCount: '*' })
      .orderBy('createdAt', 'desc')
      .orderBy('chunkGroupId')
      .offset(offset)
      .limit(limit + 1);

    return {
      items: rows.slice(0, limit).map(row => ({
        id: String(row.chunkGroupId),
        sourceName: row.sourceName == null ? null : String(row.sourceName),
        chunkCount: Number(row.chunkCount),
        createdAt: this.importTimestamp(row.createdAt),
      })),
      hasMore: rows.length > limit,
    };
  }

  async deleteKnowledgeImport(userId: string, id: string): Promise<boolean> {
    // The FK cascade removes every vector generation, including pending indexing work.
    const deleted = await this.knexClient('embeddings')
      .where({ userId, chunkGroupId: id })
      .delete();

    return deleted > 0;
  }

  private importTimestamp(value: Date | string | number): Date {
    if (value instanceof Date) return value;

    // SQLite CURRENT_TIMESTAMP is UTC but omits the timezone suffix.
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
      return new Date(`${value.replace(' ', 'T')}Z`);
    }

    return new Date(value);
  }

  async createSet(input: {
    userId: string;
    chunkGroupId: string;
    projectId?: string | null;
    sourceName?: string;
    activeGenerationId: string;
    chunks: readonly CanonicalEmbeddingChunkWrite[];
  }): Promise<TextEmbedding[]> {
    const now = new Date();
    return this.knexClient.transaction(async trx => {
      const created: TextEmbedding[] = [];
      for (const chunk of input.chunks) {
        const id = uuidv4();
        const contentHash = createHash('sha256').update(chunk.text).digest('hex');
        await trx('embeddings').insert({
          projectId: input.projectId ?? null,
          id,
          text: chunk.text,
          chunkIndex: chunk.chunkIndex,
          chunkGroupId: input.chunkGroupId,
          contentHash,
          sourceName: input.sourceName ?? null,
          userId: input.userId,
          createdAt: now,
          updatedAt: now,
        });
        for (const projection of chunk.projections) {
          if (projection.embedding.length !== projection.dimension || projection.embedding.some(value => !Number.isFinite(value))) {
            throw new Error('Embedding projection failed validation.');
          }
          await trx('embedding_projections').insert({
            embeddingId: id,
            generationId: projection.generationId,
            userId: input.userId,
            embeddingSpaceKey: projection.embeddingSpaceKey,
            contentHash,
            embedding: this.isPostgres ? pgvector.toSql([...projection.embedding]) : JSON.stringify(projection.embedding),
            dimension: projection.dimension,
            status: 'ready',
            attemptCount: 0,
            nextAttemptAt: now,
            indexedAt: now,
            createdAt: now,
            updatedAt: now,
          });
        }
        const active = chunk.projections.find(projection => projection.generationId === input.activeGenerationId);
        if (!active) throw new Error('Active embedding projection is missing.');
        created.push({
          id,
          text: chunk.text,
          embedding: [...active.embedding],
          chunkIndex: chunk.chunkIndex,
          chunkGroupId: input.chunkGroupId,
          createdAt: now,
          updatedAt: now,
          userId: input.userId,
          model: active.model,
          dimension: active.dimension,
          embeddingSpaceKey: active.embeddingSpaceKey,
          projectionGenerationId: active.generationId,
        });
      }
      return created;
    });
  }

  async findSimilarInGeneration(input: {
    contextScope?: ContextScope;
    embedding: readonly number[];
    k: number;
    userId: string;
    generationId: string;
    embeddingSpaceKey: string;
    metric: EmbeddingMetric;
  }): Promise<SimilarEmbedding[]> {
    const queryEmbedding = [...input.embedding];
    if (this.isPostgres) {
      const vector = pgvector.toSql(queryEmbedding);
      const distanceExpression = this.postgresDistanceExpression('p.embedding', input.metric, queryEmbedding.length);
      const scoreExpression = this.postgresScoreExpression(distanceExpression, input.metric);
      const rows = await this.knexClient('embedding_projections as p')
        .join('embeddings as e', 'e.id', 'p.embeddingId')
        .modify(query => applyContextScope(query, 'e.projectId', input.userId, input.contextScope))
        .select('e.text', 'p.embedding', 'e.chunkIndex', 'e.chunkGroupId', this.knexClient.raw(`${scoreExpression} as score`, [vector]))
        .where({ 'p.userId': input.userId, 'p.generationId': input.generationId, 'p.embeddingSpaceKey': input.embeddingSpaceKey, 'p.status': 'ready', 'p.dimension': queryEmbedding.length })
        .orderByRaw(distanceExpression, [vector])
        .limit(input.k);
      return rows.map((row: { text: string; embedding: string; chunkIndex?: number; chunkGroupId?: string; score: string | number }) => ({
        text: row.text,
        embedding: this.parseDenseVector(row.embedding),
        chunkIndex: row.chunkIndex,
        chunkGroupId: row.chunkGroupId,
        score: Number(row.score),
      }));
    }

    const rows = await this.knexClient('embedding_projections as p')
      .join('embeddings as e', 'e.id', 'p.embeddingId')
      .modify(query => applyContextScope(query, 'e.projectId', input.userId, input.contextScope))
      .select('e.text', 'p.embedding', 'e.chunkIndex', 'e.chunkGroupId')
      .where({ 'p.userId': input.userId, 'p.generationId': input.generationId, 'p.embeddingSpaceKey': input.embeddingSpaceKey, 'p.status': 'ready', 'p.dimension': queryEmbedding.length });
    return rows.map((row: { text: string; embedding: string | number[]; chunkIndex?: number; chunkGroupId?: string }) => {
      const embedding = typeof row.embedding === 'string' ? JSON.parse(row.embedding) as number[] : row.embedding as number[];
      return {
        text: row.text,
        embedding,
        chunkIndex: row.chunkIndex,
        chunkGroupId: row.chunkGroupId,
        score: this.similarity(queryEmbedding, embedding, input.metric),
      };
    }).sort((left: SimilarEmbedding, right: SimilarEmbedding) => right.score - left.score).slice(0, input.k);
  }

  async getGenerationCoverage(generationId: string, userId: string): Promise<{ requiredCount: number; readyCount: number; failedCount: number }> {
    const required = await this.knexClient('embeddings').where({ userId }).count<{ count: string | number }[]>({ count: '*' }).first();
    const rows = await this.knexClient('embedding_projections as p')
      .join('embeddings as e', function joinCurrentEmbedding() {
        this.on('e.id', '=', 'p.embeddingId').andOn('e.userId', '=', 'p.userId').andOn('e.contentHash', '=', 'p.contentHash');
      })
      .where({ 'p.generationId': generationId, 'p.userId': userId })
      .groupBy('p.status')
      .select('p.status')
      .count<{ status: string; count: string | number }[]>({ count: '*' });
    const counts = new Map(rows.map(row => [row.status, Number(row.count)]));
    return { requiredCount: Number(required?.count ?? 0), readyCount: counts.get('ready') ?? 0, failedCount: counts.get('failed') ?? 0 };
  }

  async reconcileGeneration(generationId: string, userId: string, embeddingSpaceKey: string, limit: number): Promise<number> {
    const missing = await this.knexClient('embeddings as e')
      .leftJoin('embedding_projections as p', function joinProjection() {
        this.on('p.embeddingId', '=', 'e.id').andOnVal('p.generationId', '=', generationId);
      })
      .where('e.userId', userId)
      .whereNull('p.embeddingId')
      .select('e.id', 'e.contentHash')
      .orderBy('e.createdAt')
      .limit(limit);
    if (missing.length === 0) return 0;
    const now = new Date();
    const rows = missing.map(row => ({
      embeddingId: row.id,
      generationId,
      userId,
      embeddingSpaceKey,
      contentHash: row.contentHash,
      status: 'pending',
      attemptCount: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    }));
    const inserted = await this.knexClient('embedding_projections').insert(rows).onConflict(['embeddingId', 'generationId']).ignore();
    return Array.isArray(inserted) ? inserted.length : missing.length;
  }

  async claimPendingGeneration(input: { generationId: string; userId: string; now: Date; leaseDurationMs: number; limit: number }): Promise<readonly EmbeddingProjectionLease[]> {
    return this.knexClient.transaction(async trx => {
      const query = trx('embedding_projections as p')
        .join('embeddings as e', 'e.id', 'p.embeddingId')
        .where({ 'p.generationId': input.generationId, 'p.userId': input.userId })
        .andWhere(builder => builder
          .where(subquery => subquery.where('p.status', 'pending').andWhere('p.nextAttemptAt', '<=', input.now))
          .orWhere(subquery => subquery.where('p.status', 'processing').andWhere('p.leaseExpiresAt', '<=', input.now)))
        .select('p.embeddingId', 'p.generationId', 'p.userId', 'p.embeddingSpaceKey', 'p.contentHash', 'p.attemptCount', 'e.text')
        .orderBy('p.nextAttemptAt')
        .limit(input.limit);
      if (this.isPostgres) query.forUpdate().skipLocked();
      const candidates = await query;
      const leases: EmbeddingProjectionLease[] = [];
      for (const candidate of candidates) {
        const leaseToken = uuidv4();
        const updated = await trx('embedding_projections')
          .where({ embeddingId: candidate.embeddingId, generationId: candidate.generationId })
          .andWhere(builder => builder
            .where(subquery => subquery.where('status', 'pending').andWhere('nextAttemptAt', '<=', input.now))
            .orWhere(subquery => subquery.where('status', 'processing').andWhere('leaseExpiresAt', '<=', input.now)))
          .update({
            status: 'processing',
            leaseToken,
            leaseExpiresAt: new Date(input.now.getTime() + input.leaseDurationMs),
            attemptCount: Number(candidate.attemptCount) + 1,
            updatedAt: input.now,
          });
        if (updated === 1) leases.push({
          embeddingId: String(candidate.embeddingId),
          generationId: String(candidate.generationId),
          userId: String(candidate.userId),
          embeddingSpaceKey: String(candidate.embeddingSpaceKey),
          text: String(candidate.text),
          contentHash: String(candidate.contentHash),
          leaseToken,
          attemptCount: Number(candidate.attemptCount) + 1,
        });
      }
      return leases;
    });
  }

  async completeGenerationProjection(input: { lease: EmbeddingProjectionLease; embedding: readonly number[]; dimension: number; indexedAt: Date }): Promise<boolean> {
    const updated = await this.knexClient('embedding_projections')
      .where({ embeddingId: input.lease.embeddingId, generationId: input.lease.generationId, leaseToken: input.lease.leaseToken, status: 'processing', contentHash: input.lease.contentHash })
      .whereExists(this.knexClient('embeddings')
        .select(this.knexClient.raw('1'))
        .whereRaw('"embeddings"."id" = "embedding_projections"."embeddingId"')
        .whereRaw('"embeddings"."userId" = "embedding_projections"."userId"')
        .where('embeddings.contentHash', input.lease.contentHash))
      .update({
        embedding: this.isPostgres ? pgvector.toSql([...input.embedding]) : JSON.stringify(input.embedding),
        dimension: input.dimension,
        status: 'ready',
        leaseToken: null,
        leaseExpiresAt: null,
        indexedAt: input.indexedAt,
        lastErrorCode: null,
        updatedAt: input.indexedAt,
      });
    return updated === 1;
  }

  async failGenerationProjection(input: { lease: EmbeddingProjectionLease; errorCode: string; nextAttemptAt: Date; failed: boolean }): Promise<boolean> {
    const updated = await this.knexClient('embedding_projections')
      .where({ embeddingId: input.lease.embeddingId, generationId: input.lease.generationId, leaseToken: input.lease.leaseToken, status: 'processing' })
      .update({
        status: input.failed ? 'failed' : 'pending',
        nextAttemptAt: input.nextAttemptAt,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: input.errorCode,
        updatedAt: new Date(),
      });
    return updated === 1;
  }

  async getReadyGenerationSample(generationId: string, userId: string): Promise<ReadyEmbeddingProjectionSample | null> {
    const row = await this.knexClient('embedding_projections')
      .where({ generationId, userId, status: 'ready' })
      .whereNotNull('embedding')
      .select('embeddingId', 'embedding', 'embeddingSpaceKey')
      .first();
    if (!row) return null;
    return {
      embeddingId: String(row.embeddingId),
      embedding: this.isPostgres ? this.parseDenseVector(row.embedding) : JSON.parse(String(row.embedding)) as number[],
      embeddingSpaceKey: String(row.embeddingSpaceKey),
    };
  }

  async validateGenerationSelfRetrieval(generationId: string, userId: string, metric: EmbeddingMetric): Promise<boolean> {
    const sample = await this.knexClient('embedding_projections as p')
      .join('embeddings as e', function joinCurrentEmbedding() {
        this.on('e.id', '=', 'p.embeddingId').andOn('e.userId', '=', 'p.userId').andOn('e.contentHash', '=', 'p.contentHash');
      })
      .where({ 'p.generationId': generationId, 'p.userId': userId, 'p.status': 'ready' })
      .whereNotNull('p.embedding')
      .select('p.embeddingId', 'p.embedding', 'p.dimension')
      .first();
    if (!sample) return false;
    const vector = this.isPostgres ? this.parseDenseVector(sample.embedding) : JSON.parse(String(sample.embedding)) as number[];
    if (!Array.isArray(vector) || vector.length !== Number(sample.dimension) || vector.some(value => !Number.isFinite(value))) return false;

    if (this.isPostgres) {
      const distanceExpression = this.postgresDistanceExpression('p.embedding', metric, vector.length);
      const nearest = await this.knexClient('embedding_projections as p')
        .join('embeddings as e', function joinCurrentEmbedding() {
          this.on('e.id', '=', 'p.embeddingId').andOn('e.userId', '=', 'p.userId').andOn('e.contentHash', '=', 'p.contentHash');
        })
        .where({ 'p.generationId': generationId, 'p.userId': userId, 'p.status': 'ready', 'p.dimension': vector.length })
        .orderByRaw(distanceExpression, [pgvector.toSql(vector)])
        .select('p.embeddingId')
        .first();
      return nearest?.embeddingId === sample.embeddingId;
    }

    const rows = await this.knexClient('embedding_projections as p')
      .join('embeddings as e', function joinCurrentEmbedding() {
        this.on('e.id', '=', 'p.embeddingId').andOn('e.userId', '=', 'p.userId').andOn('e.contentHash', '=', 'p.contentHash');
      })
      .where({ 'p.generationId': generationId, 'p.userId': userId, 'p.status': 'ready', 'p.dimension': vector.length })
      .select('p.embeddingId', 'p.embedding');
    const nearest = rows
      .map(row => ({ embeddingId: row.embeddingId, score: this.similarity(vector, JSON.parse(String(row.embedding)) as number[], metric) }))
      .sort((left, right) => right.score - left.score)[0];
    return nearest?.embeddingId === sample.embeddingId && Number.isFinite(nearest.score);
  }

  async create(data: {
    text: string;
    embedding: number[];
    userId: string;
    chunkIndex?: number;
    chunkGroupId?: string;
    model?: string;
    sourceName?: string;
  }): Promise<TextEmbedding> {
    const target = await this.knexClient('embedding_projection_targets').where({ feature: 'knowledge', scopeKey: data.userId }).first();
    if (!target?.activeGenerationId) throw new Error('Knowledge embedding generation is not initialized.');
    const generation = await this.knexClient('embedding_projection_generations as g').join('embedding_spaces as s', 's.key', 'g.embeddingSpaceKey').where('g.id', target.activeGenerationId).select('g.id', 'g.embeddingSpaceKey', 's.provider', 's.providerModel').first();
    if (!generation) throw new Error('Knowledge embedding generation is unavailable.');
    const [created] = await this.createSet({
      userId: data.userId,
      chunkGroupId: data.chunkGroupId ?? uuidv4(),
      sourceName: data.sourceName,
      activeGenerationId: generation.id,
      chunks: [{
        text: data.text,
        chunkIndex: data.chunkIndex ?? 0,
        projections: [{
          generationId: generation.id,
          embeddingSpaceKey: generation.embeddingSpaceKey,
          model: `${generation.provider}/${generation.providerModel}`,
          dimension: data.embedding.length,
          embedding: data.embedding,
        }],
      }],
    });
    return created!;
  }

  async findSimilar(queryEmbedding: number[], k: number, userId: string, contextScope?: ContextScope): Promise<SimilarEmbedding[]> {
    const target = await this.knexClient('embedding_projection_targets').where({ feature: 'knowledge', scopeKey: userId }).first();
    if (!target?.activeGenerationId) return [];
    const generation = await this.knexClient('embedding_projection_generations as g')
      .join('embedding_spaces as s', 's.key', 'g.embeddingSpaceKey')
      .where('g.id', target.activeGenerationId)
      .select('g.id', 'g.embeddingSpaceKey', 's.metric')
      .first();
    if (!generation) return [];
    return this.findSimilarInGeneration({ contextScope, embedding: queryEmbedding, k, userId, generationId: generation.id, embeddingSpaceKey: generation.embeddingSpaceKey, metric: generation.metric as EmbeddingMetric });
  }

  private parseDenseVector(value: string): number[] {
    const embedding = pgvector.fromSql(value);

    if (!Array.isArray(embedding)) {
      throw new Error('Expected a dense vector embedding from PostgreSQL');
    }

    return embedding;
  }

  private cosineSimilarity(a: number[], b: number[]): number {
    const dot = a.reduce((sum, val, i) => sum + val * b[i], 0);
    const magA = Math.sqrt(a.reduce((sum, val) => sum + val * val, 0));
    const magB = Math.sqrt(b.reduce((sum, val) => sum + val * val, 0));
    return dot / (magA * magB);
  }

  private similarity(left: readonly number[], right: readonly number[], metric: EmbeddingMetric): number {
    if (metric === 'cosine') return this.cosineSimilarity([...left], [...right]);
    if (metric === 'dot_product') return left.reduce((sum, value, index) => sum + value * right[index]!, 0);
    const squaredDistance = left.reduce((sum, value, index) => sum + (value - right[index]!) ** 2, 0);
    return 1 / (1 + Math.sqrt(squaredDistance));
  }

  private postgresDistanceExpression(column: string, metric: EmbeddingMetric, dimension: number): string {
    if (!Number.isSafeInteger(dimension) || dimension <= 0 || dimension > 16_000) throw new Error('Invalid embedding dimension.');
    const operator = metric === 'cosine' ? '<=>' : metric === 'dot_product' ? '<#>' : '<->';
    return `(${column}::vector(${dimension})) ${operator} ?::vector(${dimension})`;
  }

  private postgresScoreExpression(distanceExpression: string, metric: EmbeddingMetric): string {
    if (metric === 'cosine') return `1 - (${distanceExpression})`;
    if (metric === 'dot_product') return `-(${distanceExpression})`;
    return `1 / (1 + (${distanceExpression}))`;
  }
}
