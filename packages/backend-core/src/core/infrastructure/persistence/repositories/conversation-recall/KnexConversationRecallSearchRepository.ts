import { restrictToJournal } from '../identity/IdentityRecallCandidates.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../domain/models/projects/ContextScope.js';
import { applyContextScope } from '../../dao/knex/ContextScopeQuery.js';
import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import pgvector from "pgvector";
import type { ConversationRecallChunk, RankedConversationRecallChunk } from "../../../../domain/models/conversation-recall/ConversationRecall.js";
import type {
  ConversationRecallCandidateSearchInput,
  ConversationRecallSearchRepository,
} from "../../../../domain/ports/repositories/conversations/ConversationRecallSearchRepository.js";
import CoreTypes from "../../../di/types.js";

interface ConversationRecallChunkRow extends Record<string, unknown> {
  id: string;
  conversationId: string;
  title: string;
  body: string;
  embeddingText: string;
  startSequence: number;
  endSequence: number;
  endedAt: string | Date;
  tokenCount: number;
  contentHash: string;
  chunkerVersion: number;
  projectionSchemaVersion: number;
  extractionPolicyVersion: number;
  createdAt: string | Date;
}

interface ConversationRecallEmbeddingRow extends ConversationRecallChunkRow {
  embedding: unknown;
}

export function tokenizeConversationRecallLexicalQuery(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [])].slice(0, 32);
}

export function buildPostgresConversationRecallWebsearchQuery(query: string): string | undefined {
  const tokens = tokenizeConversationRecallLexicalQuery(query);
  return tokens.length ? tokens.map(token => `"${token.replaceAll('"', '""')}"`).join(" OR ") : undefined;
}

@injectable()
export class KnexConversationRecallSearchRepository implements ConversationRecallSearchRepository {
  private readonly isPostgres: boolean;
  private sqliteFtsAvailable?: boolean;

  constructor(@inject(CoreTypes.KnexClient) private readonly knexClient: Knex) {
    this.isPostgres = knexClient.client.config.client === "pg";
  }

  async searchLexical(input: ConversationRecallCandidateSearchInput & { query: string }): Promise<readonly RankedConversationRecallChunk[]> {
    if (this.isPostgres) {
      const ftsQuery = buildPostgresConversationRecallWebsearchQuery(input.query);
      if (!ftsQuery) return [];
      const vector = `setweight(to_tsvector('simple', c."title"), 'A') || setweight(to_tsvector('simple', c."body"), 'B')`;
      const rows = await this.baseActiveQuery(input, "activeLexicalRevision")
        .select(this.knexClient.raw(`ts_rank_cd(${vector}, websearch_to_tsquery('simple', ?)) AS score`, [ftsQuery]))
        .whereRaw(`${vector} @@ websearch_to_tsquery('simple', ?)`, [ftsQuery])
        .orderBy("score", "desc")
        .orderBy("c.endedAt", "desc")
        .limit(input.limit);
      return this.rankRows(rows, "lexical");
    }

    if (await this.hasSqliteFts()) {
      const ftsQuery = this.toSqliteFtsQuery(input.query);
      if (ftsQuery) {
        try {
          let query = this.baseActiveQuery(input, "activeLexicalRevision")
            .join("conversation_recall_fts as f", "f.chunkId", "c.id")
            .select(this.knexClient.raw("-bm25(conversation_recall_fts, 3.0, 1.0) AS score"))
            .whereRaw('"conversation_recall_fts" MATCH ?', [ftsQuery])
            .orderBy("score", "desc")
            .orderBy("c.endedAt", "desc")
            .limit(input.limit);
          return this.rankRows(await query, "lexical");
        } catch {
          // The bounded LIKE fallback preserves lexical recall when FTS5 is unavailable at runtime.
        }
      }
    }
    return this.searchLexicalFallback(input);
  }

  async searchSemantic(input: ConversationRecallCandidateSearchInput & {
    generationId?: string;
    embeddingSpaceKey?: string;
    metric?: "cosine" | "dot_product" | "euclidean";
    embeddingKey?: string;
    embedding: readonly number[];
    dimension: number;
    minSimilarity: number;
  }): Promise<readonly RankedConversationRecallChunk[]> {
    const generationId = input.generationId ?? input.embeddingKey;
    if (!generationId) return [];
    if (this.isPostgres) return this.searchPostgresSemantic(input);
    if ((input.metric ?? "cosine") !== "cosine") return this.searchSemanticFallback(input);
    try {
      const vector = JSON.stringify(input.embedding);
      const rows = await this.baseActiveQuery(input, "activeSemanticRevision")
        .join("conversation_recall_embeddings as e", function embeddingJoin() {
          this.on("e.chunkId", "=", "c.id").andOnVal("e.generationId", "=", generationId);
        })
        .select(this.knexClient.raw("1.0 - vec_distance_cosine(e.embedding, ?) AS score", [vector]))
        .where("e.status", "ready")
        .modify(query => { if (input.embeddingSpaceKey) query.where("e.embeddingSpaceKey", input.embeddingSpaceKey); })
        .where("e.dimension", input.dimension)
        .whereRaw('e."contentHash" = c."contentHash"')
        .whereRaw("1.0 - vec_distance_cosine(e.embedding, ?) >= ?", [vector, input.minSimilarity])
        .orderBy("score", "desc")
        .orderBy("c.endedAt", "desc")
        .limit(input.limit);
      return this.rankRows(rows, "semantic");
    } catch {
      return this.searchSemanticFallback(input);
    }
  }

  private async searchPostgresSemantic(input: ConversationRecallCandidateSearchInput & {
    generationId?: string;
    embeddingSpaceKey?: string;
    metric?: "cosine" | "dot_product" | "euclidean";
    embeddingKey?: string;
    embedding: readonly number[];
    dimension: number;
    minSimilarity: number;
  }): Promise<readonly RankedConversationRecallChunk[]> {
    const generationId = input.generationId ?? input.embeddingKey;
    if (!generationId) return [];
    const vector = pgvector.toSql([...input.embedding]);
    const metric = input.metric ?? "cosine";
    const distance = this.postgresDistanceExpression(metric, input.dimension);
    const score = this.postgresScoreExpression(distance, metric);
    const rows = await this.baseActiveQuery(input, "activeSemanticRevision")
      .join("conversation_recall_embeddings as e", function embeddingJoin() {
        this.on("e.chunkId", "=", "c.id").andOnVal("e.generationId", "=", generationId);
      })
      .select(this.knexClient.raw(`${score} AS score`, [vector]))
      .where("e.status", "ready")
      .modify(query => { if (input.embeddingSpaceKey) query.where("e.embeddingSpaceKey", input.embeddingSpaceKey); })
      .where("e.dimension", input.dimension)
      .whereRaw('e."contentHash" = c."contentHash"')
      .whereRaw(`${score} >= ?`, [vector, input.minSimilarity])
      .orderByRaw(distance, [vector])
      .orderBy("c.endedAt", "desc")
      .limit(input.limit);
    return this.rankRows(rows, "semantic");
  }

  private baseActiveQuery(input: ConversationRecallCandidateSearchInput, revisionColumn: "activeLexicalRevision" | "activeSemanticRevision"): Knex.QueryBuilder {
    const query = this.knexClient("conversation_recall_index_state as s")
      .join("conversation_recall_revision_chunks as r", function activeRevision() {
        this.on("r.conversationId", "=", "s.conversationId").andOn("r.revision", "=", `s.${revisionColumn}`);
      })
      .join("conversation_recall_chunks as c", "c.id", "r.chunkId")
      .join('conversations as eligible', 'eligible.id', 'c.conversationId')
      .join("conversation_participants as cp", function participant() {
        this.on("cp.conversationId", "=", "s.conversationId").andOnVal("cp.userId", "=", input.userId);
      })
      .leftJoin("conversation_recall_preferences as p", "p.userId", "cp.userId")
      .select("c.*")
      .where("cp.participantType", "user")
      .where('eligible.purpose', 'chat').where('eligible.fresh', false)
      .modify(query => applyContextScope(query, 'eligible.projectId', input.userId, input.contextScope ?? PERSONAL_CONTEXT_SCOPE))
      .whereRaw('COALESCE(p."enabled", ?) = ?', [input.defaultEnabled, true]);
    if (revisionColumn === "activeSemanticRevision") {
      const semanticInput = input as { generationId?: string; embeddingKey?: string };
      query.where("s.activeSemanticGenerationId", semanticInput.generationId ?? semanticInput.embeddingKey);
    }
    if (input.conversationAssistantId !== undefined) {
      query.where({ 'eligible.assistantId': input.conversationAssistantId, 'eligible.userId': input.userId });
    }
    restrictToJournal(query, this.knexClient, input);
    if (input.conversationId) query.where("c.conversationId", input.conversationId);
    this.applyActiveContextFilter(query, input);
    if (input.dateFrom) query.where("c.endedAt", ">=", input.dateFrom);
    if (input.dateTo) query.where("c.startedAt", "<=", input.dateTo);
    return query;
  }

  private applyActiveContextFilter(
    query: Knex.QueryBuilder,
    input: ConversationRecallCandidateSearchInput,
  ): void {
    const activeContext = input.activeContext;
    if (!activeContext) return;

    const representedMessageIds = activeContext.workingContextMessageIds;
    if (representedMessageIds === undefined) {
      query.whereNot("c.conversationId", activeContext.conversationId);
      return;
    }
    if (representedMessageIds.length === 0) return;

    const sourceQuery = this.knexClient("conversation_recall_chunk_sources as active_source")
      .select(this.knexClient.raw("1"))
      .whereRaw('"active_source"."chunkId" = "c"."id"');
    if (this.isPostgres) {
      sourceQuery.whereRaw('CAST("active_source"."messageId" AS text) = ANY(?::text[])', [[...representedMessageIds]]);
    } else {
      sourceQuery.whereRaw('"active_source"."messageId" IN (SELECT value FROM json_each(?))', [JSON.stringify(representedMessageIds)]);
    }

    query.where((builder) => {
      builder
        .whereNot("c.conversationId", activeContext.conversationId)
        .orWhereNotExists(sourceQuery);
    });
  }

  private async searchLexicalFallback(input: ConversationRecallCandidateSearchInput & { query: string }): Promise<readonly RankedConversationRecallChunk[]> {
    const tokens = tokenizeConversationRecallLexicalQuery(input.query);
    if (tokens.length === 0) return [];
    const rows = await this.baseActiveQuery(input, "activeLexicalRevision")
      .andWhere(builder => tokens.forEach(token => builder.orWhereRaw(String.raw`lower(c.title) LIKE ? ESCAPE '\\' OR lower(c.body) LIKE ? ESCAPE '\\'`, [`%${this.escapeLike(token)}%`, `%${this.escapeLike(token)}%`])))
      .limit(Math.max(input.limit * 4, input.limit)) as ConversationRecallChunkRow[];
    const normalizedQuery = input.query.toLowerCase();
    return rows
      .map(row => ({ row, score: this.lexicalScore(`${row.title}\n${row.body}`.toLowerCase(), normalizedQuery, tokens) }))
      .sort((left, right) => right.score - left.score || new Date(right.row.endedAt).getTime() - new Date(left.row.endedAt).getTime())
      .slice(0, input.limit)
      .map((candidate, index) => ({ chunk: this.mapChunk(candidate.row), rank: index + 1, score: candidate.score, source: "lexical" as const }));
  }

  private async searchSemanticFallback(input: ConversationRecallCandidateSearchInput & {
    generationId?: string;
    embeddingSpaceKey?: string;
    metric?: "cosine" | "dot_product" | "euclidean";
    embeddingKey?: string;
    embedding: readonly number[];
    dimension: number;
    minSimilarity: number;
  }): Promise<readonly RankedConversationRecallChunk[]> {
    const generationId = input.generationId ?? input.embeddingKey;
    if (!generationId) return [];
    const rows = await this.baseActiveQuery(input, "activeSemanticRevision")
      .join("conversation_recall_embeddings as e", function embeddingJoin() {
        this.on("e.chunkId", "=", "c.id").andOnVal("e.generationId", "=", generationId);
      })
      .select("e.embedding")
      .where("e.status", "ready")
      .modify(query => { if (input.embeddingSpaceKey) query.where("e.embeddingSpaceKey", input.embeddingSpaceKey); })
      .where("e.dimension", input.dimension)
      .whereRaw('e."contentHash" = c."contentHash"') as ConversationRecallEmbeddingRow[];
    return rows
      .map(row => ({ row, score: this.similarity(input.embedding, this.parseVector(row.embedding), input.metric ?? "cosine") }))
      .filter(candidate => candidate.score >= input.minSimilarity)
      .sort((left, right) => right.score - left.score || new Date(right.row.endedAt).getTime() - new Date(left.row.endedAt).getTime())
      .slice(0, input.limit)
      .map((candidate, index) => ({ chunk: this.mapChunk(candidate.row), rank: index + 1, score: candidate.score, source: "semantic" as const }));
  }

  private rankRows(rows: readonly Record<string, unknown>[], source: "lexical" | "semantic"): readonly RankedConversationRecallChunk[] {
    return rows.map((row, index) => ({ chunk: this.mapChunk(row), rank: index + 1, score: Number(row.score), source }));
  }

  private mapChunk(row: Record<string, unknown>): ConversationRecallChunk {
    return {
      id: String(row.id), conversationId: String(row.conversationId), title: String(row.title), body: String(row.body),
      embeddingText: String(row.embeddingText), startSequence: Number(row.startSequence), endSequence: Number(row.endSequence),
      timestamp: new Date(row.endedAt as string | Date), tokenCount: Number(row.tokenCount), contentHash: String(row.contentHash),
      sources: [], chunkerVersion: Number(row.chunkerVersion), projectionSchemaVersion: Number(row.projectionSchemaVersion),
      extractionPolicyVersion: Number(row.extractionPolicyVersion),
      createdAt: new Date(row.createdAt as string | Date),
    };
  }

  private async hasSqliteFts(): Promise<boolean> {
    if (this.sqliteFtsAvailable !== undefined) return this.sqliteFtsAvailable;
    this.sqliteFtsAvailable = !!(await this.knexClient("sqlite_master").where({ type: "table", name: "conversation_recall_fts" }).first());
    return this.sqliteFtsAvailable;
  }

  private toSqliteFtsQuery(query: string): string | undefined {
    const tokens = tokenizeConversationRecallLexicalQuery(query);
    return tokens.length ? tokens.map(token => `"${token.replaceAll('"', '""')}"`).join(" OR ") : undefined;
  }

  private lexicalScore(content: string, query: string, tokens: readonly string[]): number {
    return (content.includes(query) ? 2 : 0) + tokens.filter(token => content.includes(token)).length / tokens.length;
  }

  private escapeLike(value: string): string {
    return value.replaceAll("\\", "\\\\").replaceAll("%", String.raw`\%`).replaceAll("_", String.raw`\_`);
  }

  private parseVector(value: unknown): readonly number[] {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(parsed) || parsed.some(item => typeof item !== "number" || !Number.isFinite(item))) throw new Error("Invalid conversation recall embedding");
    return parsed;
  }

  private cosine(left: readonly number[], right: readonly number[]): number {
    if (left.length !== right.length || left.length === 0) return Number.NEGATIVE_INFINITY;
    let dot = 0; let leftMagnitude = 0; let rightMagnitude = 0;
    left.forEach((value, index) => { dot += value * right[index]; leftMagnitude += value * value; rightMagnitude += right[index] * right[index]; });
    const denominator = Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude);
    return denominator > 0 ? dot / denominator : Number.NEGATIVE_INFINITY;
  }

  private similarity(left: readonly number[], right: readonly number[], metric: "cosine" | "dot_product" | "euclidean"): number {
    if (left.length !== right.length || left.length === 0) return Number.NEGATIVE_INFINITY;
    if (metric === "cosine") return this.cosine(left, right);
    if (metric === "dot_product") return left.reduce((sum, value, index) => sum + value * right[index]!, 0);
    const squaredDistance = left.reduce((sum, value, index) => sum + (value - right[index]!) ** 2, 0);
    return 1 / (1 + Math.sqrt(squaredDistance));
  }

  private postgresDistanceExpression(metric: "cosine" | "dot_product" | "euclidean", dimension: number): string {
    if (!Number.isSafeInteger(dimension) || dimension <= 0 || dimension > 16_000) throw new Error("Invalid embedding dimension.");
    const operator = metric === "cosine" ? "<=>" : metric === "dot_product" ? "<#>" : "<->";
    return `(e."embedding"::vector(${dimension})) ${operator} ?::vector(${dimension})`;
  }

  private postgresScoreExpression(distanceExpression: string, metric: "cosine" | "dot_product" | "euclidean"): string {
    if (metric === "cosine") return `1.0 - (${distanceExpression})`;
    if (metric === "dot_product") return `-(${distanceExpression})`;
    return `1.0 / (1.0 + (${distanceExpression}))`;
  }
}
