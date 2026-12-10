import { randomUUID } from "node:crypto";
import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import pgvector from "pgvector";
import type { EmbeddingMetric } from "../../../../domain/models/embeddings/EmbeddingProfile.js";
import {
  CompleteMemoryEmbeddingProjectionInput,
  FailMemoryEmbeddingProjectionInput,
  MemoryEmbeddingProjectionLease,
  MemoryEmbeddingProjectionStats,
} from "../../../../domain/models/memories/MemoryEmbeddingProjection.js";
import { MemoryEmbeddingProjectionRepository } from "../../../../domain/ports/repositories/knowledge/MemoryEmbeddingProjectionRepository.js";
import CoreTypes from "../../../di/types.js";

interface ProjectionCandidateRow {
  memoryId: string;
  userId: string;
  content: string;
  contentHash: string;
  generationId: string;
  embeddingSpaceKey: string;
  model: string;
  attemptCount: number;
  status: "pending" | "processing" | "failed";
}

interface ProjectionStatusCountRow {
  status: "pending" | "processing" | "ready" | "failed";
  count: string | number;
}

@injectable()
export class KnexMemoryEmbeddingProjectionRepository implements MemoryEmbeddingProjectionRepository {
  private readonly isPostgres: boolean;

  constructor(@inject(CoreTypes.KnexClient) private readonly knexClient: Knex) {
    this.isPostgres = knexClient.client.config.client === "pg";
  }

  async ensureProjection(input: {
    memoryId: string;
    userId: string;
    contentHash: string;
    generationId: string;
    embeddingSpaceKey: string;
    model: string;
  }): Promise<void> {
    const generationId = input.generationId;
    const embeddingSpaceKey = input.embeddingSpaceKey;
    const now = new Date();
    const reset = {
      userId: input.userId,
      contentHash: input.contentHash,
      embedding: null,
      dimension: null,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: now,
      leaseToken: null,
      leaseExpiresAt: null,
      indexedAt: null,
      lastErrorCode: null,
      updatedAt: now,
    };
    const updated = await this.knexClient("memory_embeddings")
      .where({ memoryId: input.memoryId, generationId })
      .whereNot({ contentHash: input.contentHash })
      .update(reset);
    if (updated > 0) {
      return;
    }

    await this.knexClient("memory_embeddings")
      .insert({
        memoryId: input.memoryId,
        userId: input.userId,
        model: input.model,
        generationId,
        embeddingSpaceKey,
        contentHash: input.contentHash,
        status: "pending",
        attemptCount: 0,
        nextAttemptAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflict(["memoryId", "generationId"])
      .ignore();
  }

  async ensurePendingProjections(model: string, limit: number, generationId: string, embeddingSpaceKey: string, scopeKey: string): Promise<number> {
    const rows = await this.knexClient("eligible_memories as m")
      .leftJoin("memory_embeddings as e", function joinProjection() {
        this.on("e.memoryId", "=", "m.id").andOnVal("e.generationId", "=", generationId);
      })
      .select("m.id as memoryId", "m.userId", "m.contentHash")
      .where(builder => {
        builder.whereNull("e.memoryId").orWhereRaw('e."contentHash" <> m."contentHash"');
      })
      .where("m.userId", scopeKey)
      .orderBy("m.updatedAt", "desc")
      .limit(limit);

    let changed = 0;
    for (const row of rows) {
      const updated = await this.knexClient("memory_embeddings")
        .where({ memoryId: row.memoryId, generationId })
        .whereNot({ contentHash: row.contentHash })
        .update({
          userId: row.userId,
          contentHash: row.contentHash,
          embedding: null,
          dimension: null,
          status: "pending",
          attemptCount: 0,
          nextAttemptAt: new Date(),
          leaseToken: null,
          leaseExpiresAt: null,
          indexedAt: null,
          lastErrorCode: null,
          updatedAt: new Date(),
        });
      if (updated > 0) {
        changed += 1;
        continue;
      }

      const inserted = await this.knexClient("memory_embeddings")
        .insert({
          memoryId: row.memoryId,
          userId: row.userId,
          model,
          generationId,
          embeddingSpaceKey,
          contentHash: row.contentHash,
          status: "pending",
          attemptCount: 0,
          nextAttemptAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .onConflict(["memoryId", "generationId"])
        .ignore();
      changed += Array.isArray(inserted) ? inserted.length : Number(inserted ?? 0);
    }
    return changed;
  }

  async claimPendingProjections(input: {
    model: string;
    generationId: string;
    limit: number;
    leaseDurationMs: number;
    now: Date;
  }): Promise<MemoryEmbeddingProjectionLease[]> {
    const generationId = input.generationId;
    return this.knexClient.transaction(async transaction => {
      const query = transaction<ProjectionCandidateRow>("memory_embeddings as e")
        .join("eligible_memories as m", function joinMemory() {
          this.on("m.id", "=", "e.memoryId").andOn("m.userId", "=", "e.userId");
        })
        .select(
          "e.memoryId",
          "e.userId",
          "m.content",
          "e.contentHash",
          "e.generationId",
          "e.embeddingSpaceKey",
          "e.model",
          "e.attemptCount",
          "e.status",
        )
        .where("e.generationId", generationId)
        .whereRaw('e."contentHash" = m."contentHash"')
        .andWhere(builder => {
          builder
            .where(subquery => {
              subquery
                .whereIn("e.status", ["pending", "failed"])
                .andWhere("e.nextAttemptAt", "<=", input.now);
            })
            .orWhere(subquery => {
              subquery
                .where("e.status", "processing")
                .andWhere("e.leaseExpiresAt", "<=", input.now);
            });
        })
        .orderBy("e.nextAttemptAt", "asc")
        .limit(input.limit);

      if (this.isPostgres) {
        query.forUpdate("e").skipLocked();
      }

      const candidates = await query;
      const leases: MemoryEmbeddingProjectionLease[] = [];
      for (const candidate of candidates) {
        const leaseToken = randomUUID();
        // SQLite has no row-level SKIP LOCKED, so the observed state is the claim's compare-and-swap guard.
        const updated = await transaction("memory_embeddings")
          .where({
            memoryId: candidate.memoryId,
            generationId,
            contentHash: candidate.contentHash,
            status: candidate.status,
            attemptCount: candidate.attemptCount,
          })
          .update({
            status: "processing",
            attemptCount: transaction.raw('"attemptCount" + 1'),
            leaseToken,
            leaseExpiresAt: new Date(input.now.getTime() + input.leaseDurationMs),
            updatedAt: input.now,
          });
        if (updated === 1) {
          leases.push({
            ...candidate,
            attemptCount: candidate.attemptCount + 1,
            leaseToken,
            recoveredLease: candidate.status === "processing",
          });
        }
      }
      return leases;
    });
  }

  async completeProjection(input: CompleteMemoryEmbeddingProjectionInput): Promise<boolean> {
    const embedding = this.isPostgres
      ? pgvector.toSql([...input.embedding])
      : JSON.stringify(input.embedding);
    const updated = await this.knexClient("memory_embeddings")
      .where({
        memoryId: input.memoryId,
        generationId: input.generationId,
        contentHash: input.contentHash,
        leaseToken: input.leaseToken,
        status: "processing",
      })
      .whereExists(function currentMemoryStillMatches() {
        this.select(1)
          .from("eligible_memories as m")
          .whereRaw('m."id" = "memory_embeddings"."memoryId"')
          .whereRaw('m."userId" = "memory_embeddings"."userId"')
          .where("m.contentHash", input.contentHash);
      })
      .update({
        embedding,
        dimension: input.dimension,
        status: "ready",
        indexedAt: input.indexedAt,
        nextAttemptAt: input.indexedAt,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
        updatedAt: input.indexedAt,
      });
    return updated === 1;
  }

  async renewProjectionLease(input: {
    memoryId: string;
    generationId: string;
    model: string;
    contentHash: string;
    leaseToken: string;
    now: Date;
    leaseExpiresAt: Date;
  }): Promise<boolean> {
    const updated = await this.knexClient("memory_embeddings")
      .where({
        memoryId: input.memoryId,
        generationId: input.generationId,
        contentHash: input.contentHash,
        leaseToken: input.leaseToken,
        status: "processing",
      })
      .andWhere("leaseExpiresAt", ">", input.now)
      .update({ leaseExpiresAt: input.leaseExpiresAt, updatedAt: input.now });
    return updated === 1;
  }

  async failProjection(input: FailMemoryEmbeddingProjectionInput): Promise<boolean> {
    const updated = await this.knexClient("memory_embeddings")
      .where({
        memoryId: input.memoryId,
        generationId: input.generationId,
        contentHash: input.contentHash,
        leaseToken: input.leaseToken,
        status: "processing",
      })
      .update({
        status: input.failed ? "failed" : "pending",
        nextAttemptAt: input.nextAttemptAt,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: input.errorCode,
        updatedAt: new Date(),
      });
    return updated === 1;
  }

  async getProjectionStats(generationId: string): Promise<MemoryEmbeddingProjectionStats> {
    const generation = await this.knexClient("embedding_projection_generations").where({ id: generationId }).first();
    const requiredRow = generation
      ? await this.knexClient("eligible_memories").where({ userId: generation.scopeKey }).count<{ count: string | number }[]>({ count: "*" }).first()
      : undefined;
    const rows = await this.knexClient("memory_embeddings as e")
      .join("eligible_memories as m", function joinCurrentMemory() {
        this.on("m.id", "=", "e.memoryId").andOn("m.userId", "=", "e.userId").andOn("m.contentHash", "=", "e.contentHash");
      })
      .select("e.status as status")
      .count({ count: "*" })
      .where("e.generationId", generationId)
      .groupBy("e.status") as ProjectionStatusCountRow[];
    const counts = new Map(rows.map(row => [row.status, Number(row.count)]));
    const oldestRow = await this.currentProjections()
      .min({ oldestPendingAt: "nextAttemptAt" })
      .where("generationId", generationId)
      .whereIn("status", ["pending", "failed"])
      .first() as { oldestPendingAt?: Date | string | null } | undefined;
    const oldestPendingAt = oldestRow?.oldestPendingAt
      ? new Date(oldestRow.oldestPendingAt)
      : undefined;

    return {
      required: requiredRow ? Number(requiredRow.count) : undefined,
      pending: counts.get("pending") ?? 0,
      processing: counts.get("processing") ?? 0,
      ready: counts.get("ready") ?? 0,
      failed: counts.get("failed") ?? 0,
      oldestPendingAt: oldestPendingAt && Number.isFinite(oldestPendingAt.getTime())
        ? oldestPendingAt
        : undefined,
    };
  }

  private currentProjections() {
    return this.knexClient("memory_embeddings").whereExists(function eligibleHash() {
      this.select(1).from("eligible_memories as m")
        .whereRaw('m.id = "memory_embeddings"."memoryId" AND m."userId" = "memory_embeddings"."userId" AND m."contentHash" = "memory_embeddings"."contentHash"');
    });
  }

  async validateSelfRetrieval(generationId: string): Promise<boolean> {
    const generation = await this.knexClient("embedding_projection_generations as g")
      .join("embedding_spaces as s", "s.key", "g.embeddingSpaceKey")
      .where("g.id", generationId)
      .select("s.metric")
      .first();
    if (!generation) return false;
    const metric = generation.metric as EmbeddingMetric;
    const sample = await this.knexClient("memory_embeddings as e")
      .join("eligible_memories as m", function joinCurrentMemory() {
        this.on("m.id", "=", "e.memoryId").andOn("m.userId", "=", "e.userId").andOn("m.contentHash", "=", "e.contentHash");
      })
      .where({ "e.generationId": generationId, "e.status": "ready" })
      .whereNotNull("e.embedding")
      .select("e.memoryId", "e.embedding", "e.dimension")
      .first();
    if (!sample) return false;
    const vector = this.isPostgres ? pgvector.fromSql(sample.embedding) : JSON.parse(String(sample.embedding)) as number[];
    if (!Array.isArray(vector) || vector.length !== Number(sample.dimension) || vector.every(value => value === 0)) return false;
    if (this.isPostgres) {
      const operator = metric === "cosine" ? "<=>" : metric === "dot_product" ? "<#>" : "<->";
      const nearest = await this.currentProjections()
        .where({ generationId, status: "ready", dimension: vector.length })
        .orderByRaw(`"embedding" ${operator} ?::vector`, [pgvector.toSql(vector)])
        .select("memoryId")
        .first();
      return nearest?.memoryId === sample.memoryId;
    }
    const rows = await this.currentProjections().where({ generationId, status: "ready", dimension: vector.length }).select("memoryId", "embedding");
    const nearest = rows.map(row => ({ memoryId: row.memoryId, score: similarity(vector, JSON.parse(String(row.embedding)) as number[], metric) }))
      .sort((left, right) => right.score - left.score)[0];
    return nearest?.memoryId === sample.memoryId && Number.isFinite(nearest.score);
  }
}

function similarity(left: readonly number[], right: readonly number[], metric: EmbeddingMetric): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  let squaredDistance = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index]! * right[index]!;
    leftNorm += left[index]! ** 2;
    rightNorm += right[index]! ** 2;
    squaredDistance += (left[index]! - right[index]!) ** 2;
  }
  if (metric === "dot_product") return dot;
  if (metric === "euclidean") return 1 / (1 + Math.sqrt(squaredDistance));
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}
