import { randomUUID } from "node:crypto";
import { setImmediate as yieldToIo } from "node:timers/promises";
import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import pgvector from "pgvector";
import type { EmbeddingMetric } from "../../../../domain/models/embeddings/EmbeddingProfile.js";
import type {
  ConversationRecallCanonicalConversation,
  ConversationRecallChunk,
  ConversationRecallChunkDraft,
  ConversationRecallEmbeddingLease,
  ConversationRecallIndexLease,
  ConversationRecallProjectionStats,
} from "../../../../domain/models/conversation-recall/ConversationRecall.js";
import type { ConversationRecallIndexRepository } from "../../../../domain/ports/repositories/conversations/ConversationRecallIndexRepository.js";
import { sanitizeConversationRecallTitle } from "../../../../domain/services/conversation-recall/ConversationRecallPolicy.js";
import CoreTypes from "../../../di/types.js";
import type { ConversationRecallMutationRecorder } from "./KnexConversationRecallMutationRecorder.js";
import { retireConversationRecallRevisions } from "./retireConversationRecallRevisions.js";

interface IndexStateRow {
  conversationId: string;
  desiredRevision: string | number;
  activeLexicalRevision?: string | number | null;
  activeSemanticRevision?: string | number | null;
  activeSemanticGenerationId?: string | null;
  activeSemanticEmbeddingSpaceKey?: string | null;
  dirtyFromSequence?: string | number | null;
  fullRebuildRequired: boolean | number;
  chunkerVersion: number;
  projectionSchemaVersion: number;
  extractionPolicyVersion: number;
  attemptCount: number;
  leaseToken?: string | null;
  leaseExpiresAt?: Date | string | null;
  updatedAt: Date | string;
}

type Publication = Parameters<ConversationRecallIndexRepository["publishLexicalRevision"]>[0];

@injectable()
export class KnexConversationRecallIndexRepository implements ConversationRecallIndexRepository {
  private readonly isPostgres: boolean;

  constructor(
    @inject(CoreTypes.KnexClient) private readonly knexClient: Knex,
    @inject(CoreTypes.ConversationRecallMutationRecorder)
    private readonly mutationRecorder: ConversationRecallMutationRecorder,
  ) {
    this.isPostgres = knexClient.client.config.client === "pg";
  }

  async markBackfillBatch(input: { defaultEnabled: boolean; afterConversationId?: string; limit: number }): Promise<{ marked: number; lastConversationId?: string }> {
    return this.knexClient.transaction(async transaction => {
      const query = transaction("conversations as c")
        .select("c.id")
        .whereExists(this.enabledParticipantSubquery(transaction, "c.id", input.defaultEnabled))
        .orderBy("c.id", "asc")
        .limit(input.limit);
      if (input.afterConversationId) query.where("c.id", ">", input.afterConversationId);
      const rows = await query;
      for (const row of rows) {
        await this.mutationRecorder.markDirty(transaction, {
          conversationId: row.id,
          dirtyFromSequence: 1,
          fullRebuildRequired: true,
        });
      }
      return { marked: rows.length, lastConversationId: rows.at(-1)?.id };
    });
  }

  async reconcileEligibleConversations(defaultEnabled: boolean, limit: number): Promise<number> {
    return this.knexClient.transaction(async transaction => {
      const rows = await transaction("conversations as c")
        .leftJoin("conversation_recall_index_state as s", "s.conversationId", "c.id")
        .select("c.id as conversationId")
        .whereNull("s.conversationId")
        .whereExists(this.enabledParticipantSubquery(transaction, "c.id", defaultEnabled))
        .orderBy("c.createdAt", "asc")
        .limit(limit);
      for (const row of rows) {
        await this.mutationRecorder.markDirty(transaction, {
          conversationId: row.conversationId,
          dirtyFromSequence: 1,
          fullRebuildRequired: true,
        });
      }
      return rows.length;
    });
  }

  async claimDirtyConversations(input: {
    defaultEnabled: boolean;
    limit: number;
    leaseDurationMs: number;
    now: Date;
    chunkerVersion: number;
    projectionSchemaVersion: number;
    extractionPolicyVersion: number;
  }): Promise<ConversationRecallIndexLease[]> {
    return this.knexClient.transaction(async transaction => {
      await transaction("conversation_recall_index_state as s")
        .whereExists(this.enabledParticipantSubquery(transaction, "s.conversationId", input.defaultEnabled))
        .andWhere(version => version
          .whereNot("s.chunkerVersion", input.chunkerVersion)
          .orWhereNot("s.projectionSchemaVersion", input.projectionSchemaVersion)
          .orWhereNot("s.extractionPolicyVersion", input.extractionPolicyVersion))
        .update({
          desiredRevision: transaction.raw('"desiredRevision" + 1'),
          dirtyFromSequence: 1,
          fullRebuildRequired: true,
          chunkerVersion: input.chunkerVersion,
          projectionSchemaVersion: input.projectionSchemaVersion,
          extractionPolicyVersion: input.extractionPolicyVersion,
          nextAttemptAt: input.now,
          lastErrorCode: null,
          updatedAt: input.now,
        });
      const query = transaction<IndexStateRow>("conversation_recall_index_state as s")
        .select("s.*")
        .whereExists(this.enabledParticipantSubquery(transaction, "s.conversationId", input.defaultEnabled))
        .andWhere(builder => builder
          .where(subquery => subquery
            .where(q => q
              .whereNotNull("s.dirtyFromSequence")
              .orWhere("s.fullRebuildRequired", true)
              .orWhereRaw('s."activeLexicalRevision" IS NULL OR s."desiredRevision" <> s."activeLexicalRevision"'))
            .andWhere("s.nextAttemptAt", "<=", input.now)
            .andWhere(q => q.whereNull("s.leaseToken").orWhere("s.leaseExpiresAt", "<=", input.now)))
          .orWhere(subquery => subquery.whereNotNull("s.leaseToken").andWhere("s.leaseExpiresAt", "<=", input.now)))
        .orderBy("s.nextAttemptAt", "asc")
        .limit(input.limit);
      if (this.isPostgres) query.forUpdate("s").skipLocked();
      const rows = await query;
      const leases: ConversationRecallIndexLease[] = [];
      for (const row of rows) {
        const leaseToken = randomUUID();
        const requiresVersionRebuild = row.chunkerVersion !== input.chunkerVersion
          || row.projectionSchemaVersion !== input.projectionSchemaVersion
          || row.extractionPolicyVersion !== input.extractionPolicyVersion;
        const updated = await transaction("conversation_recall_index_state")
          .where({
            conversationId: row.conversationId,
            desiredRevision: row.desiredRevision,
            attemptCount: row.attemptCount,
          })
          .where(q => row.leaseToken ? q.where("leaseToken", row.leaseToken) : q.whereNull("leaseToken"))
          .update({
            leaseToken,
            leaseExpiresAt: new Date(input.now.getTime() + input.leaseDurationMs),
            attemptCount: transaction.raw('"attemptCount" + 1'),
            chunkerVersion: input.chunkerVersion,
            projectionSchemaVersion: input.projectionSchemaVersion,
            extractionPolicyVersion: input.extractionPolicyVersion,
            updatedAt: input.now,
          });
        if (updated === 1) {
          leases.push({
            ...this.mapState(row),
            fullRebuildRequired: row.fullRebuildRequired === true || row.fullRebuildRequired === 1 || requiresVersionRebuild,
            chunkerVersion: input.chunkerVersion,
            projectionSchemaVersion: input.projectionSchemaVersion,
            extractionPolicyVersion: input.extractionPolicyVersion,
            attemptCount: row.attemptCount + 1,
            leaseToken,
            recoveredLease: !!row.leaseToken,
          });
        }
      }
      return leases;
    });
  }

  async openRebuild(lease: ConversationRecallIndexLease) {
    const { conversationId, activeLexicalRevision: revision, dirtyFromSequence } = lease;
    const conversation = await this.knexClient("conversations").where({ id: conversationId, fresh: false }).first();
    if (!conversation) return null;
    let fromSequence = 1;
    let prefixLength = 0;
    if (!lease.fullRebuildRequired && revision !== undefined && dirtyFromSequence !== undefined) {
      // A corrected, inserted or newly excluded user message may join the preceding turn.
      // Back up beyond that turn and its overlap, never starting inside a split message.
      const before = (sequence: number) => this.knexClient("conversation_recall_revision_chunks as r")
        .join("conversation_recall_chunks as c", "c.id", "r.chunkId")
        .join("conversation_recall_chunk_sources as src", "src.chunkId", "c.id")
        .where({ "r.conversationId": conversationId, "r.revision": revision, "src.ordinal": 0,
          "src.role": "user", "src.startOffset": 0 })
        .where("c.endSequence", "<", sequence)
        .whereRaw('src."sequence" = c."startSequence"')
        .orderBy("r.ordinal", "desc")
        .first("r.ordinal", "c.startSequence", "c.title");
      const preceding = await before(dirtyFromSequence);
      const boundary = preceding && await before(Number(preceding.startSequence));
      if (boundary && boundary.title === sanitizeConversationRecallTitle(conversation.title)) {
        fromSequence = Number(boundary.startSequence);
        prefixLength = Number(boundary.ordinal);
      }
    }
    return { conversation, pages: this.canonicalPages(conversationId, fromSequence), prefixLength };
  }

  private async *canonicalPages(conversationId: string, fromSequence: number) {
    const pageSize = 128;
    let cursor = fromSequence;
    for (;;) {
      const rows = await this.knexClient("messages")
        .select("id", "sequence", "role", "content", "timestamp", "conversationId")
        .where({ conversationId }).where("sequence", ">=", cursor)
        .orderBy("sequence", "asc").limit(pageSize);
      if (!rows.length) return;
      yield rows.map(mapCanonicalMessage);
      if (rows.length < pageSize) return;
      const last = Number(rows.at(-1).sequence);
      if (!Number.isSafeInteger(last) || last < cursor) throw new Error("Invalid conversation sequence");
      cursor = last + 1;
      // SQLite can settle every query in the microtask queue. Give lease
      // renewals and incoming requests a turn between bounded reads.
      if (!this.isPostgres) await yieldToIo();
    }
  }

  async getCanonicalConversation(conversationId: string): Promise<ConversationRecallCanonicalConversation | null> {
    const conversation = await this.knexClient("conversations").where({ id: conversationId, fresh: false }).first();
    if (!conversation) return null;
    const rows = await this.knexClient("messages")
      .where({ conversationId })
      .orderBy("sequence", "asc")
      .orderBy("timestamp", "asc");
    return {
      conversation,
      messages: rows.map(mapCanonicalMessage),
    };
  }

  async getActiveChunks(conversationId: string): Promise<readonly ConversationRecallChunk[]> {
    const rows = await this.knexClient("conversation_recall_index_state as s")
      .join("conversation_recall_revision_chunks as r", function activeRevision() {
        this.on("r.conversationId", "=", "s.conversationId").andOn("r.revision", "=", "s.activeLexicalRevision");
      })
      .join("conversation_recall_chunks as c", "c.id", "r.chunkId")
      .where("s.conversationId", conversationId)
      .select("c.*")
      .orderBy("r.ordinal", "asc");
    return rows.map(row => this.mapChunk(row));
  }

  async renewConversationLease(input: Parameters<ConversationRecallIndexRepository["renewConversationLease"]>[0]): Promise<boolean> {
    const updated = await this.knexClient("conversation_recall_index_state")
      .where({
        conversationId: input.lease.conversationId,
        leaseToken: input.lease.leaseToken,
      })
      .andWhere("leaseExpiresAt", ">", input.now)
      .update({ leaseExpiresAt: input.leaseExpiresAt, updatedAt: input.now });
    return updated === 1;
  }

  private async storeBatch(
    transaction: Knex.Transaction, input: Publication, drafts: readonly ConversationRecallChunkDraft[], start: number,
    reused: readonly string[] = [],
  ) {
    const chunkIds = [...reused];
    for (const draft of drafts) {
      const identity = {
        conversationId: draft.conversationId,
        chunkerVersion: input.lease.chunkerVersion,
        projectionSchemaVersion: input.lease.projectionSchemaVersion,
        extractionPolicyVersion: input.lease.extractionPolicyVersion,
        startSequence: draft.startSequence,
        endSequence: draft.endSequence,
        contentHash: draft.contentHash,
      };
      let row = await transaction("conversation_recall_chunks").where(identity).first("id");
      if (!row) {
        await transaction("conversation_recall_chunks").insert({
          id: draft.id,
          ...identity,
          startedAt: draft.sources[0]?.timestamp ?? draft.timestamp,
          endedAt: draft.timestamp,
          title: draft.title,
          body: draft.body,
          embeddingText: draft.embeddingText,
          tokenCount: draft.tokenCount,
          sourceCount: draft.sources.length,
          createdAt: input.publishedAt,
        });
        row = { id: draft.id };
      } else {
        // The visible excerpt may be unchanged even though a later part of
        // this message changed. Refresh the canonical spans atomically.
        await transaction("conversation_recall_chunk_sources").where({ chunkId: row.id }).del();
        await transaction("conversation_recall_chunks").where({ id: row.id }).update({
          startedAt: draft.sources[0]?.timestamp ?? draft.timestamp,
          endedAt: draft.timestamp,
          sourceCount: draft.sources.length,
        });
      }
      const chunkId = row.id;
      await transaction("conversation_recall_chunk_sources").insert(draft.sources.map((source, ordinal) => ({
        chunkId,
        messageId: source.messageId,
        ordinal,
        sequence: source.sequence,
        role: source.role,
        messageTimestamp: source.timestamp,
        contentHash: source.contentHash,
        startOffset: source.startOffset,
        endOffset: source.endOffset,
      })));
      chunkIds.push(chunkId);
    }

    if (chunkIds.length > 0) {
      await transaction("conversation_recall_revision_chunks").insert(chunkIds.map((chunkId, ordinal) => ({
        conversationId: input.lease.conversationId,
        revision: input.lease.desiredRevision,
        ordinal: start + ordinal,
        chunkId,
      })));
    }
  }

  async publishLexicalRevision(input: Publication): Promise<boolean> {
    const { lease, rebuild } = input;
    const { conversationId, desiredRevision: revision } = lease;
    const current = async (trx: Knex.Transaction) => {
      rebuild?.signal.throwIfAborted();
      const query = trx("conversation_recall_index_state")
        .where({ conversationId, desiredRevision: revision, leaseToken: lease.leaseToken });
      if (this.isPostgres) query.forUpdate();
      const state = await query.first("activeLexicalRevision");
      return !!state && (state.activeLexicalRevision == null || Number(state.activeLexicalRevision) !== revision);
    };
    const clear = (trx: Knex.Transaction) => trx("conversation_recall_revision_chunks").where({ conversationId, revision }).del();

    // Only active revision joins are searchable. Commit small, fenced batches to the unpublished
    // revision so lease renewal and canonical writes can proceed between pages. A retry starts clean.
    if (rebuild) {
      let ordinal = rebuild.prefixLength;
      if (!await this.knexClient.transaction(async trx => {
        if (!await current(trx)) return false;
        await clear(trx);
        return true;
      })) return false;
      for await (const batch of rebuild.chunks) {
        for (let offset = 0; offset < batch.length; offset += 64) {
          const part = batch.slice(offset, offset + 64);
          if (!await this.knexClient.transaction(async trx => {
            if (!await current(trx)) return false;
            await this.storeBatch(trx, input, part, ordinal);
            return true;
          })) return false;
          ordinal += part.length;
          if (!this.isPostgres) await yieldToIo();
        }
      }
    }

    return this.knexClient.transaction(async transaction => {
      if (!await current(transaction)) return false;
      if (!rebuild) {
        await clear(transaction);
        await this.storeBatch(transaction, input, input.chunks, 0, input.reusedChunkIds);
      } else if (rebuild.prefixLength && lease.activeLexicalRevision !== undefined) {
        await transaction.raw(`INSERT INTO "conversation_recall_revision_chunks" ("conversationId", "revision", "ordinal", "chunkId")
          SELECT "conversationId", ?, "ordinal", "chunkId" FROM "conversation_recall_revision_chunks"
          WHERE "conversationId" = ? AND "revision" = ? AND "ordinal" < ?`,
          [revision, conversationId, lease.activeLexicalRevision, rebuild.prefixLength]);
      }
      const initialGenerationId = input.generationId ?? input.embeddingKey;
      if (initialGenerationId && input.embeddingSpaceKey && input.embeddingModel) {
        await transaction.raw(`INSERT INTO "conversation_recall_embeddings"
          ("chunkId", "conversationId", "generationId", "embeddingSpaceKey", "model", "contentHash",
           "status", "attemptCount", "nextAttemptAt", "createdAt", "updatedAt")
          SELECT c."id", c."conversationId", ?, ?, ?, c."contentHash", 'pending', 0, ?, ?, ?
          FROM "conversation_recall_revision_chunks" r JOIN "conversation_recall_chunks" c ON r."chunkId" = c."id"
          WHERE r."conversationId" = ? AND r."revision" = ?
          ON CONFLICT ("chunkId", "generationId") DO NOTHING`,
          [initialGenerationId, input.embeddingSpaceKey, input.embeddingModel, input.publishedAt, input.publishedAt,
            input.publishedAt, conversationId, revision]);
      }

      rebuild?.signal.throwIfAborted();
      const updated = await transaction("conversation_recall_index_state")
        .where({
          conversationId: input.lease.conversationId,
          desiredRevision: input.lease.desiredRevision,
          leaseToken: input.lease.leaseToken,
        })
        .update({
          activeLexicalRevision: input.lease.desiredRevision,
          dirtyFromSequence: null,
          fullRebuildRequired: false,
          leaseToken: null,
          leaseExpiresAt: null,
          attemptCount: 0,
          nextAttemptAt: input.publishedAt,
          lastErrorCode: null,
          updatedAt: input.publishedAt,
        });
      return updated === 1;
    });
  }

  async failConversation(input: Parameters<ConversationRecallIndexRepository["failConversation"]>[0]): Promise<boolean> {
    const updated = await this.knexClient("conversation_recall_index_state")
      .where({
        conversationId: input.lease.conversationId,
        desiredRevision: input.lease.desiredRevision,
        leaseToken: input.lease.leaseToken,
      })
      .update({
        leaseToken: null,
        leaseExpiresAt: null,
        nextAttemptAt: input.nextAttemptAt,
        lastErrorCode: input.errorCode,
        updatedAt: new Date(),
      });
    return updated === 1;
  }

  async reconcileEmbeddingProjections(input: Parameters<ConversationRecallIndexRepository["reconcileEmbeddingProjections"]>[0]): Promise<number> {
    const generationId = input.generationId ?? input.embeddingKey;
    if (!generationId || !input.embeddingSpaceKey) return 0;
    return this.knexClient.transaction(async transaction => {
      const rows = await transaction("conversation_recall_index_state as s")
        .join("conversation_recall_revision_chunks as r", function activeRevision() {
          this.on("r.conversationId", "=", "s.conversationId").andOn("r.revision", "=", "s.activeLexicalRevision");
        })
        .join("conversation_recall_chunks as c", "c.id", "r.chunkId")
        .leftJoin("conversation_recall_embeddings as e", function existingProjection() {
          this.on("e.chunkId", "=", "c.id").andOnVal("e.generationId", "=", generationId);
        })
        .select("c.id as chunkId", "c.conversationId", "c.contentHash")
        .whereNull("e.chunkId")
        .whereExists(this.enabledParticipantSubquery(transaction, "s.conversationId", input.defaultEnabled))
        .orderBy("s.updatedAt", "asc")
        .orderBy("r.ordinal", "asc")
        .limit(input.limit);
      if (rows.length === 0) return 0;
      const inserted = await transaction("conversation_recall_embeddings")
        .insert(rows.map(row => ({
          chunkId: row.chunkId,
          conversationId: row.conversationId,
          generationId,
          embeddingSpaceKey: input.embeddingSpaceKey,
          model: input.model,
          contentHash: row.contentHash,
          status: "pending",
          attemptCount: 0,
          nextAttemptAt: input.now,
          createdAt: input.now,
          updatedAt: input.now,
        })))
        .onConflict(["chunkId", "generationId"])
        .ignore();
      return Array.isArray(inserted) ? inserted.length : rows.length;
    });
  }

  async claimPendingEmbeddings(input: Parameters<ConversationRecallIndexRepository["claimPendingEmbeddings"]>[0]): Promise<readonly ConversationRecallEmbeddingLease[]> {
    const generationId = input.generationId ?? input.embeddingKey;
    if (!generationId) return [];
    return this.knexClient.transaction(async transaction => {
      const query = transaction("conversation_recall_embeddings as e")
        .join("conversation_recall_chunks as c", "c.id", "e.chunkId")
        .join("conversation_recall_index_state as s", "s.conversationId", "e.conversationId")
        .join("conversation_recall_revision_chunks as r", function activeChunk() {
          this.on("r.conversationId", "=", "s.conversationId")
            .andOn("r.revision", "=", "s.activeLexicalRevision")
            .andOn("r.chunkId", "=", "e.chunkId");
        })
        .join("conversations as origin", "origin.id", "e.conversationId").where("origin.fresh", false)
        .select("e.*", "c.embeddingText")
        .whereExists(this.enabledParticipantSubquery(transaction, "e.conversationId", input.defaultEnabled))
        .where("e.generationId", generationId)
        .where("e.model", input.model)
        .whereRaw('e."contentHash" = c."contentHash"')
        .andWhere(builder => builder
          .where(q => q.whereIn("e.status", ["pending", "failed"]).andWhere("e.nextAttemptAt", "<=", input.now))
          .orWhere(q => q.where("e.status", "processing").andWhere("e.leaseExpiresAt", "<=", input.now)))
        .orderBy("e.nextAttemptAt", "asc")
        .limit(input.limit);
      if (this.isPostgres) query.forUpdate("e").skipLocked();
      const candidates = await query;
      const leases: ConversationRecallEmbeddingLease[] = [];
      for (const candidate of candidates) {
        const leaseToken = randomUUID();
        const updated = await transaction("conversation_recall_embeddings")
          .where({
            chunkId: candidate.chunkId,
            generationId: candidate.generationId,
            embeddingSpaceKey: candidate.embeddingSpaceKey,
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
            chunkId: candidate.chunkId,
            conversationId: candidate.conversationId,
            generationId: candidate.generationId,
            embeddingSpaceKey: candidate.embeddingSpaceKey,
            model: candidate.model,
            contentHash: candidate.contentHash,
            embeddingText: candidate.embeddingText,
            attemptCount: Number(candidate.attemptCount) + 1,
            leaseToken,
            recoveredLease: candidate.status === "processing",
          });
        }
      }
      return leases;
    });
  }

  async canProcessEmbedding(lease: ConversationRecallEmbeddingLease, defaultEnabled: boolean) {
    // A lease may have waited behind multiple provider requests. Consent
    // and revision membership must still hold at the point of dispatch.
    const row = await this.knexClient("conversation_recall_embeddings as e")
      .join("conversation_recall_index_state as s", "s.conversationId", "e.conversationId")
      .join("conversation_recall_revision_chunks as r", function current() {
        this.on("r.conversationId", "=", "s.conversationId")
          .andOn("r.revision", "=", "s.activeLexicalRevision")
          .andOn("r.chunkId", "=", "e.chunkId");
      })
      .where({
        "e.chunkId": lease.chunkId,
        "e.generationId": lease.generationId,
        "e.leaseToken": lease.leaseToken,
        "e.status": "processing",
        "e.contentHash": lease.contentHash,
      })
      .whereExists(this.enabledParticipantSubquery(this.knexClient, "e.conversationId", defaultEnabled))
      .first("e.chunkId");
    return !!row;
  }

  async completeEmbedding(input: Parameters<ConversationRecallIndexRepository["completeEmbedding"]>[0]): Promise<boolean> {
    const embedding = this.isPostgres ? pgvector.toSql([...input.vector]) : JSON.stringify(input.vector);
    const updated = await this.knexClient("conversation_recall_embeddings")
      .where({
        chunkId: input.lease.chunkId,
        generationId: input.lease.generationId,
        contentHash: input.lease.contentHash,
        leaseToken: input.lease.leaseToken,
        status: "processing",
      })
      .whereExists(function currentChunkMatches() {
        this.select(1).from("conversation_recall_chunks as c")
          .whereRaw('c."id" = "conversation_recall_embeddings"."chunkId"')
          .where("c.contentHash", input.lease.contentHash);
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

  async renewEmbeddingLease(input: Parameters<ConversationRecallIndexRepository["renewEmbeddingLease"]>[0]): Promise<boolean> {
    const updated = await this.knexClient("conversation_recall_embeddings")
      .where({
        chunkId: input.lease.chunkId,
        generationId: input.lease.generationId,
        contentHash: input.lease.contentHash,
        leaseToken: input.lease.leaseToken,
        status: "processing",
      })
      .andWhere("leaseExpiresAt", ">", input.now)
      .update({ leaseExpiresAt: input.leaseExpiresAt, updatedAt: input.now });
    return updated === 1;
  }

  async failEmbedding(input: Parameters<ConversationRecallIndexRepository["failEmbedding"]>[0]): Promise<boolean> {
    const updated = await this.knexClient("conversation_recall_embeddings")
      .where({
        chunkId: input.lease.chunkId,
        generationId: input.lease.generationId,
        contentHash: input.lease.contentHash,
        leaseToken: input.lease.leaseToken,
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

  async publishReadySemanticRevisions(generationId: string, limit: number): Promise<number> {
    const generation = await this.knexClient("embedding_projection_generations").where({ id: generationId }).first();
    if (!generation) return 0;
    const states = await this.knexClient("conversation_recall_index_state")
      .whereNotNull("activeLexicalRevision")
      .andWhere(builder => builder.whereNull("activeSemanticRevision").orWhereRaw('"activeSemanticRevision" <> "activeLexicalRevision"').orWhereNot("activeSemanticGenerationId", generationId))
      .orderBy("updatedAt", "asc")
      .limit(limit);
    let published = 0;
    for (const state of states) {
      const countRow = await this.knexClient("conversation_recall_revision_chunks as r")
        .join("conversation_recall_chunks as c", "c.id", "r.chunkId")
        .leftJoin("conversation_recall_embeddings as e", function embedding() {
          this.on("e.chunkId", "=", "r.chunkId").andOnVal("e.generationId", "=", generationId);
        })
        .where({ "r.conversationId": state.conversationId, "r.revision": state.activeLexicalRevision })
        .count({ total: "r.chunkId" })
        .count({ ready: this.knexClient.raw('CASE WHEN e."status" = \'ready\' AND e."contentHash" = c."contentHash" THEN 1 END') })
        .first() as { total?: string | number; ready?: string | number } | undefined;
      if (Number(countRow?.total ?? 0) !== Number(countRow?.ready ?? -1)) continue;
      const updated = await this.knexClient("conversation_recall_index_state")
        .where({ conversationId: state.conversationId, activeLexicalRevision: state.activeLexicalRevision })
        .update({
          activeSemanticRevision: state.activeLexicalRevision,
          activeSemanticGenerationId: generationId,
          activeSemanticEmbeddingSpaceKey: generation.embeddingSpaceKey,
          updatedAt: new Date(),
        });
      published += updated;
    }
    return published;
  }

  async getStats(generationId?: string): Promise<ConversationRecallProjectionStats> {
    const stateRow = await this.knexClient("conversation_recall_index_state")
      .count({ dirty: "conversationId" })
      .min({ oldestDirtyAt: "updatedAt" })
      .where(q => q.whereNotNull("dirtyFromSequence").orWhere("fullRebuildRequired", true).orWhereRaw('"activeLexicalRevision" IS NULL OR "desiredRevision" <> "activeLexicalRevision"'))
      .first() as { dirty?: string | number; oldestDirtyAt?: string | Date | null } | undefined;
    const processingRow = await this.knexClient("conversation_recall_index_state").count({ count: "conversationId" }).whereNotNull("leaseToken").first() as { count?: string | number } | undefined;
    const embeddingRows = (generationId
      ? await this.knexClient("conversation_recall_embeddings as e")
          .join("conversation_recall_chunks as c", function joinCurrentChunk() {
            this.on("c.id", "=", "e.chunkId").andOn("c.contentHash", "=", "e.contentHash");
          })
          .join("conversation_recall_revision_chunks as rc", "rc.chunkId", "c.id")
          .join("conversation_recall_index_state as s", function joinActiveRevision() {
            this.on("s.conversationId", "=", "rc.conversationId").andOn("s.activeLexicalRevision", "=", "rc.revision");
          })
          .select("e.status as status").count({ count: "*" }).where({ "e.generationId": generationId }).groupBy("e.status")
      : []) as Array<{ status: string; count: string | number }>;
    const counts = new Map(embeddingRows.map(row => [row.status, Number(row.count)]));
    const requiredRow = generationId
      ? await this.knexClient("conversation_recall_revision_chunks as rc")
          .join("conversation_recall_index_state as s", function joinActiveRevision() {
            this.on("s.conversationId", "=", "rc.conversationId").andOn("s.activeLexicalRevision", "=", "rc.revision");
          })
          .count<{ count: string | number }[]>({ count: "rc.chunkId" })
          .first()
      : undefined;
    return {
      dirty: Number(stateRow?.dirty ?? 0),
      processing: Number(processingRow?.count ?? 0),
      embeddingPending: (counts.get("pending") ?? 0) + (counts.get("processing") ?? 0),
      embeddingReady: counts.get("ready") ?? 0,
      embeddingFailed: counts.get("failed") ?? 0,
      embeddingRequired: requiredRow ? Number(requiredRow.count) : undefined,
      oldestDirtyAt: stateRow?.oldestDirtyAt ? new Date(stateRow.oldestDirtyAt) : undefined,
    };
  }

  async validateSelfRetrieval(generationId: string): Promise<boolean> {
    const generation = await this.knexClient("embedding_projection_generations as g")
      .join("embedding_spaces as s", "s.key", "g.embeddingSpaceKey")
      .where("g.id", generationId)
      .select("s.metric")
      .first();
    if (!generation) return false;
    const metric = generation.metric as EmbeddingMetric;
    const sample = await this.knexClient("conversation_recall_embeddings")
      .where({ generationId, status: "ready" })
      .whereNotNull("embedding")
      .select("chunkId", "embedding", "dimension")
      .first();
    if (!sample) return false;
    const vector = this.isPostgres ? pgvector.fromSql(sample.embedding) : JSON.parse(String(sample.embedding)) as number[];
    if (!Array.isArray(vector) || vector.length !== Number(sample.dimension) || vector.every(value => value === 0)) return false;
    if (this.isPostgres) {
      const operator = metric === "cosine" ? "<=>" : metric === "dot_product" ? "<#>" : "<->";
      const nearest = await this.knexClient("conversation_recall_embeddings")
        .where({ generationId, status: "ready", dimension: vector.length })
        .orderByRaw(`"embedding" ${operator} ?::vector`, [pgvector.toSql(vector)])
        .select("chunkId")
        .first();
      return nearest?.chunkId === sample.chunkId;
    }
    const rows = await this.knexClient("conversation_recall_embeddings").where({ generationId, status: "ready", dimension: vector.length }).select("chunkId", "embedding");
    const nearest = rows.map(row => ({ chunkId: row.chunkId, score: embeddingSimilarity(vector, JSON.parse(String(row.embedding)) as number[], metric) }))
      .sort((left, right) => right.score - left.score)[0];
    return nearest?.chunkId === sample.chunkId && Number.isFinite(nearest.score);
  }

  async deleteUnneededProjections(defaultEnabled: boolean, limit: number): Promise<number> {
    await retireConversationRecallRevisions(this.knexClient);
    return this.knexClient.transaction(async transaction => {
      const rows = await transaction("conversation_recall_index_state as s")
        .select("s.conversationId")
        .whereNotExists(this.enabledParticipantSubquery(transaction, "s.conversationId", defaultEnabled))
        .orderBy("s.updatedAt", "asc")
        .limit(limit);
      const ids = rows.map(row => row.conversationId);
      if (ids.length === 0) return 0;
      if (!this.isPostgres) {
        const remaining = await this.removeSqliteProjectionBatch(transaction, ids);
        if (remaining) return 0;
      } else {
        await transaction("conversation_recall_chunks").whereIn("conversationId", ids).del();
      }
      await transaction("conversation_recall_index_state").whereIn("conversationId", ids).del();
      return ids.length;
    });
  }

  // SQLite has one writer. Retire visibility before the first partial
  // deletion, then recheck participant eligibility on every worker pass.
  // If recall is re-enabled mid-cleanup, rebuild instead of serving holes.
  private async removeSqliteProjectionBatch(transaction: Knex.Transaction, ids: string[]): Promise<boolean> {
    const size = 256;
    const chunks = await transaction("conversation_recall_chunks")
      .whereIn("conversationId", ids).select("id").limit(size + 1);
    const partial = chunks.length > size;
    if (partial) {
      await transaction("conversation_recall_index_state").whereIn("conversationId", ids).update({
        activeLexicalRevision: null,
        activeSemanticRevision: null,
        activeSemanticGenerationId: null,
        activeSemanticEmbeddingSpaceKey: null,
        leaseToken: null,
        leaseExpiresAt: null,
        fullRebuildRequired: true,
        dirtyFromSequence: 1,
        nextAttemptAt: new Date(),
      });
    }
    if (chunks.length) {
      await transaction("conversation_recall_chunks")
        .whereIn("id", chunks.slice(0, size).map(chunk => chunk.id)).del();
    }
    return partial;
  }

  private enabledParticipantSubquery(database: Knex, conversationColumn: string, defaultEnabled: boolean): Knex.QueryBuilder {
    return database("conversation_participants as cp")
      .join('conversations as eligible', 'eligible.id', 'cp.conversationId')
      .leftJoin("conversation_recall_preferences as p", "p.userId", "cp.userId")
      .select(database.raw("1"))
      .whereRaw("?? = ??", ["cp.conversationId", conversationColumn])
      .where("cp.participantType", "user")
      .where('eligible.purpose', 'chat').where('eligible.fresh', false)
      .whereRaw('COALESCE(p."enabled", ?) = ?', [defaultEnabled, true]);
  }

  private mapState(row: IndexStateRow): Omit<ConversationRecallIndexLease, "leaseToken" | "recoveredLease"> {
    return {
      conversationId: row.conversationId,
      desiredRevision: Number(row.desiredRevision),
      activeLexicalRevision: row.activeLexicalRevision === null || row.activeLexicalRevision === undefined ? undefined : Number(row.activeLexicalRevision),
      activeSemanticRevision: row.activeSemanticRevision === null || row.activeSemanticRevision === undefined ? undefined : Number(row.activeSemanticRevision),
      activeSemanticGenerationId: row.activeSemanticGenerationId ?? undefined,
      activeSemanticEmbeddingSpaceKey: row.activeSemanticEmbeddingSpaceKey ?? undefined,
      dirtyFromSequence: row.dirtyFromSequence === null || row.dirtyFromSequence === undefined ? undefined : Number(row.dirtyFromSequence),
      fullRebuildRequired: row.fullRebuildRequired === true || row.fullRebuildRequired === 1,
      chunkerVersion: row.chunkerVersion,
      projectionSchemaVersion: row.projectionSchemaVersion,
      extractionPolicyVersion: row.extractionPolicyVersion,
      attemptCount: row.attemptCount,
      updatedAt: new Date(row.updatedAt),
    };
  }

  private mapChunk(row: Record<string, unknown>): ConversationRecallChunk {
    return {
      id: String(row.id),
      conversationId: String(row.conversationId),
      title: String(row.title),
      body: String(row.body),
      embeddingText: String(row.embeddingText),
      startSequence: Number(row.startSequence),
      endSequence: Number(row.endSequence),
      timestamp: new Date(row.endedAt as string | Date),
      tokenCount: Number(row.tokenCount),
      contentHash: String(row.contentHash),
      sources: [],
      chunkerVersion: Number(row.chunkerVersion),
      projectionSchemaVersion: Number(row.projectionSchemaVersion),
      extractionPolicyVersion: Number(row.extractionPolicyVersion),
      createdAt: new Date(row.createdAt as string | Date),
    };
  }
}

function mapCanonicalMessage(row: Record<string, any>): ConversationRecallCanonicalConversation["messages"][number] {
  return {
    id: row.id,
    sequence: row.sequence === null ? undefined : Number(row.sequence),
    role: row.role,
    content: typeof row.content === "string" ? JSON.parse(row.content) : row.content,
    timestamp: new Date(row.timestamp),
    conversationId: row.conversationId,
  };
}

function embeddingSimilarity(left: readonly number[], right: readonly number[], metric: EmbeddingMetric): number {
  if (left.length !== right.length || left.length === 0) return Number.NEGATIVE_INFINITY;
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
  if (leftNorm === 0 || rightNorm === 0) return Number.NEGATIVE_INFINITY;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}
