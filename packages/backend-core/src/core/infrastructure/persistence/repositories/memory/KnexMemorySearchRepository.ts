import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import { applyContextScope } from '../../dao/knex/ContextScopeQuery.js';
import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import pgvector from "pgvector";
import { Memory } from "../../../../domain/models/memories/Memory.js";
import {
  MemorySemanticSearchInput,
  RankedMemoryCandidate,
} from "../../../../domain/models/memories/MemorySearch.js";
import { MemorySearchRepository } from "../../../../domain/ports/repositories/knowledge/MemorySearchRepository.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";

interface ScoredMemoryRow extends Memory {
  score: number | string;
}

@injectable()
export class KnexMemorySearchRepository implements MemorySearchRepository {
  private readonly isPostgres: boolean;
  private sqliteFtsAvailable: boolean | undefined;
  private postgresIterativeScanSupported: Promise<boolean> | undefined;

  constructor(
    @inject(CoreTypes.KnexClient) private readonly knexClient: Knex,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) {
    this.isPostgres = knexClient.client.config.client === "pg";
  }

  async revalidate(userId: string, memories: readonly Memory[], contextScope: ContextScope): Promise<readonly Memory[]> {
    if (memories.length === 0) return [];

    const rows: Memory[] = await this.knexClient<Memory>('eligible_memories as m')
      .select('m.*')
      .where('m.userId', userId)
      .whereIn('m.id', memories.map(memory => memory.id))
      .modify(query => applyContextScope(query, 'm.projectId', userId, contextScope));
    const current = new Map(rows.map(row => [row.id, row]));

    // Embedding can yield while an owner moves, edits or deletes a candidate.
    return memories.filter(memory => current.get(memory.id)?.content === memory.content)
      .map(memory => this.toMemory(current.get(memory.id)!));
  }

  async searchLexical(userId: string, query: string, limit: number, contextScope?: ContextScope): Promise<RankedMemoryCandidate[]> {
    if (this.isPostgres) {
      const tokens = this.tokenize(query);
      if (tokens.length === 0) {
        return [];
      }
      const queryExpression = tokens.map(() => "plainto_tsquery('simple', ?)").join(" || ");
      const rows = await this.knexClient<ScoredMemoryRow>("eligible_memories as m")
        .select("m.*")
        .select(this.knexClient.raw(
          `ts_rank_cd(to_tsvector('simple', ??), (${queryExpression})) AS score`,
          ["m.content", ...tokens],
        ))
        .where("m.userId", userId)
        .modify(query => applyContextScope(query, "m.projectId", userId, contextScope))
        .whereRaw(`to_tsvector('simple', ??) @@ (${queryExpression})`, ["m.content", ...tokens])
        .orderBy("score", "desc")
        .orderBy("m.updatedAt", "desc")
        .orderBy("m.createdAt", "desc")
        .orderBy("m.id", "asc")
        .limit(limit);
      return rows.map((row: ScoredMemoryRow) => this.toCandidate(row));
    }

    if (await this.hasSqliteFts()) {
      try {
        const ftsQuery = this.toSqliteFtsQuery(query);
        if (ftsQuery) {
          const rows = await this.knexClient<ScoredMemoryRow>("memory_fts as f")
            .join("eligible_memories as m", "m.id", "f.memoryId")
            .select("m.*")
            .select(this.knexClient.raw("-bm25(memory_fts) AS score"))
            .where("f.userId", userId)
            .modify(query => applyContextScope(query, "m.projectId", userId, contextScope))
            .whereRaw('"memory_fts" MATCH ?', [ftsQuery])
            .where(b=>this.tokenize(query).forEach(w=>b.orWhereRaw('LOWER(??) LIKE ?',['m.content','%'+w.toLowerCase()+'%'])))
            .orderBy("score", "desc")
            .orderBy("m.updatedAt", "desc")
            .orderBy("m.createdAt", "desc")
            .orderBy("m.id", "asc")
            .limit(limit);
          return rows.map((row: ScoredMemoryRow) => this.toCandidate(row));
        }
      } catch (error) {
        this.loggerService.warn("SQLite memory FTS query failed; using bounded lexical fallback", {
          reason: error instanceof Error ? error.message : "Unknown SQLite FTS error",
        });
      }
    }

    return this.searchLexicalFallback(userId, query, limit, contextScope);
  }

  async searchSemantic(input: MemorySemanticSearchInput): Promise<RankedMemoryCandidate[]> {
    if (this.isPostgres) {
      return this.searchPostgresSemantic(input);
    }
    if ((input.metric ?? "cosine") !== "cosine") return this.searchSemanticFallback(input);

    try {
      const vector = JSON.stringify(input.embedding);
      const rows = await this.knexClient<ScoredMemoryRow>("memory_embeddings as e")
        .join("eligible_memories as m", function joinMemory() {
          this.on("m.id", "=", "e.memoryId").andOn("m.userId", "=", "e.userId");
        })
        .select("m.*")
        .select(this.knexClient.raw("1.0 - vec_distance_cosine(e.embedding, ?) AS score", [vector]))
        .where("e.userId", input.userId)
      .modify(query => applyContextScope(query, "m.projectId", input.userId, input.contextScope))
        .modify(query => input.generationId ? query.where("e.generationId", input.generationId) : query.where("e.model", input.model))
        .modify(query => { if (input.embeddingSpaceKey) query.where("e.embeddingSpaceKey", input.embeddingSpaceKey); })
        .where("e.dimension", input.dimension)
        .where("e.status", "ready")
        .whereRaw('e."contentHash" = m."contentHash"')
        .whereRaw("1.0 - vec_distance_cosine(e.embedding, ?) >= ?", [vector, input.minSimilarity])
        .orderBy("score", "desc")
        .orderBy("m.updatedAt", "desc")
        .limit(input.limit);
      return rows.map((row: ScoredMemoryRow) => this.toCandidate(row));
    } catch (error) {
      this.loggerService.warn("sqlite-vec memory search is unavailable; using exact application search", {
        reason: error instanceof Error ? error.message : "Unknown sqlite-vec error",
      });
      return this.searchSemanticFallback(input);
    }
  }

  private async searchPostgresSemantic(input: MemorySemanticSearchInput): Promise<RankedMemoryCandidate[]> {
    if (await this.supportsPostgresIterativeScan()) {
      try {
        return await this.knexClient.transaction(async transaction => {
          await transaction.raw("SET LOCAL hnsw.iterative_scan = strict_order");
          return this.queryPostgresSemantic(transaction, input);
        });
      } catch (error) {
        this.loggerService.warn("PostgreSQL iterative memory search is unavailable; using exact filtered search", {
          reason: error instanceof Error ? error.message : "Unknown pgvector iterative-search error",
        });
      }
    }

    return this.knexClient.transaction(async transaction => {
      await transaction.raw("SET LOCAL enable_indexscan = off");
      await transaction.raw("SET LOCAL enable_bitmapscan = off");
      return this.queryPostgresSemantic(transaction, input);
    });
  }

  private async queryPostgresSemantic(
    database: Knex,
    input: MemorySemanticSearchInput,
  ): Promise<RankedMemoryCandidate[]> {
    const vector = pgvector.toSql([...input.embedding]);
    const metric = input.metric ?? "cosine";
    const distanceExpression = this.postgresDistanceExpression(metric, input.dimension);
    const scoreExpression = this.postgresScoreExpression(distanceExpression, metric);
    const rows = await database<ScoredMemoryRow>("memory_embeddings as e")
      .join("eligible_memories as m", function joinMemory() {
        this.on("m.id", "=", "e.memoryId").andOn("m.userId", "=", "e.userId");
      })
      .select("m.*")
      .select(database.raw(`${scoreExpression} AS score`, [vector]))
      .where("e.userId", input.userId)
      .modify(query => applyContextScope(query, "m.projectId", input.userId, input.contextScope))
      .modify(query => input.generationId ? query.where("e.generationId", input.generationId) : query.where("e.model", input.model))
      .modify(query => { if (input.embeddingSpaceKey) query.where("e.embeddingSpaceKey", input.embeddingSpaceKey); })
      .where("e.dimension", input.dimension)
      .where("e.status", "ready")
      .whereRaw('e."contentHash" = m."contentHash"')
      .whereRaw(`${scoreExpression} >= ?`, [vector, input.minSimilarity])
      .orderByRaw(distanceExpression, [vector])
      .orderBy("m.updatedAt", "desc")
      .limit(input.limit);
    return rows.map((row: ScoredMemoryRow) => this.toCandidate(row));
  }

  private supportsPostgresIterativeScan(): Promise<boolean> {
    if (!this.isPostgres) {
      return Promise.resolve(false);
    }
    this.postgresIterativeScanSupported ??= this.knexClient
      .raw<{ rows: Array<{ extversion: string }> }>(
        "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
      )
      .then(result => this.isVersionAtLeast(result.rows[0]?.extversion, 0, 8))
      .catch(() => false);
    return this.postgresIterativeScanSupported;
  }

  private isVersionAtLeast(
    version: string | undefined,
    minimumMajor: number,
    minimumMinor: number,
  ): boolean {
    if (!version) {
      return false;
    }
    const [major = 0, minor = 0] = version.split(".").map(value => Number.parseInt(value, 10));
    return major > minimumMajor || (major === minimumMajor && minor >= minimumMinor);
  }

  private async searchSemanticFallback(input: MemorySemanticSearchInput): Promise<RankedMemoryCandidate[]> {
    const rows = await this.knexClient("memory_embeddings as e")
      .join("eligible_memories as m", function joinMemory() {
        this.on("m.id", "=", "e.memoryId").andOn("m.userId", "=", "e.userId");
      })
      .select("m.*", "e.embedding")
      .where("e.userId", input.userId)
      .modify(query => applyContextScope(query, "m.projectId", input.userId, input.contextScope))
      .modify(query => input.generationId ? query.where("e.generationId", input.generationId) : query.where("e.model", input.model))
      .modify(query => { if (input.embeddingSpaceKey) query.where("e.embeddingSpaceKey", input.embeddingSpaceKey); })
      .where("e.dimension", input.dimension)
      .where("e.status", "ready")
      .whereRaw('e."contentHash" = m."contentHash"');

    return rows
      .map((row: Memory & { embedding: unknown }) => ({
        memory: this.toMemory(row),
        score: this.similarity(input.embedding, this.parseVector(row.embedding), input.metric ?? "cosine"),
      }))
      .filter((candidate: RankedMemoryCandidate) => candidate.score >= input.minSimilarity)
      .sort((left: RankedMemoryCandidate, right: RankedMemoryCandidate) => right.score - left.score)
      .slice(0, input.limit);
  }

  private async searchLexicalFallback(
    userId: string,
    query: string,
    limit: number,
    contextScope?: ContextScope,
  ): Promise<RankedMemoryCandidate[]> {
    const tokens = this.tokenize(query);
    if (tokens.length === 0) {
      return [];
    }

    const rows = await this.knexClient<Memory>("eligible_memories as memories")
      .where({ userId })
      .modify(query => applyContextScope(query, "memories.projectId", userId, contextScope))
      .andWhere(builder => {
        tokens.forEach(token => {
          builder.orWhereRaw(String.raw`lower(??) LIKE ? ESCAPE '\\'`, ["content", `%${this.escapeLike(token)}%`]);
        });
      })
      .orderBy("updatedAt", "desc")
      .orderBy("createdAt", "desc")
      .limit(Math.max(limit * 4, limit));

    const normalizedQuery = query.toLocaleLowerCase();
    return rows
      .map((memory: Memory) => ({
        memory,
        score: this.lexicalScore(memory.content.toLocaleLowerCase(), normalizedQuery, tokens),
      }))
      .sort((left: RankedMemoryCandidate, right: RankedMemoryCandidate) => right.score - left.score)
      .slice(0, limit);
  }

  private async hasSqliteFts(): Promise<boolean> {
    if (this.sqliteFtsAvailable !== undefined) {
      return this.sqliteFtsAvailable;
    }
    const row = await this.knexClient("sqlite_master")
      .where({ type: "table", name: "memory_fts" })
      .first();
    this.sqliteFtsAvailable = !!row;
    return this.sqliteFtsAvailable;
  }

  private toSqliteFtsQuery(query: string): string | undefined {
    const tokens = this.tokenize(query);
    return tokens.length > 0
      ? tokens.map(token => `"${token.replaceAll('"', '""')}"`).join(" OR ")
      : undefined;
  }

  private tokenize(query: string): string[] {
    return [...new Set(query.toLocaleLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [])].slice(0, 32);
  }

  private lexicalScore(content: string, query: string, tokens: readonly string[]): number {
    const phraseScore = content.includes(query) ? 2 : 0;
    return phraseScore + tokens.filter(token => content.includes(token)).length / tokens.length;
  }

  private escapeLike(value: string): string {
    return value.replaceAll("\\", "\\\\").replaceAll("%", String.raw`\%`).replaceAll("_", String.raw`\_`);
  }

  private toCandidate(row: ScoredMemoryRow): RankedMemoryCandidate {
    return { memory: this.toMemory(row), score: Number(row.score) };
  }

  private toMemory(row: Memory): Memory {
    return {
      id: row.id,
      userId: row.userId,
      content: row.content,
      projectId: row.projectId,
      sourceConversationId: row.sourceConversationId,
      createdAt: row.createdAt ? new Date(row.createdAt) : undefined,
      updatedAt: row.updatedAt ? new Date(row.updatedAt) : undefined,
    };
  }

  private parseVector(value: unknown): number[] {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(parsed) || parsed.some(item => typeof item !== "number" || !Number.isFinite(item))) {
      throw new Error("Stored memory embedding is invalid");
    }
    return parsed;
  }

  private cosineSimilarity(left: readonly number[], right: readonly number[]): number {
    if (left.length !== right.length || left.length === 0) {
      return Number.NEGATIVE_INFINITY;
    }
    let dot = 0;
    let leftMagnitude = 0;
    let rightMagnitude = 0;
    left.forEach((value, index) => {
      dot += value * right[index];
      leftMagnitude += value * value;
      rightMagnitude += right[index] * right[index];
    });
    const denominator = Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude);
    return denominator > 0 ? dot / denominator : Number.NEGATIVE_INFINITY;
  }

  private similarity(left: readonly number[], right: readonly number[], metric: "cosine" | "dot_product" | "euclidean"): number {
    if (left.length !== right.length || left.length === 0) return Number.NEGATIVE_INFINITY;
    if (metric === "cosine") return this.cosineSimilarity(left, right);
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
