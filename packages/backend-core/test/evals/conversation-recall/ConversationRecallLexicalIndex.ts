import Database from "better-sqlite3";
import type {
  ConversationRecallChunk,
  ConversationRecallSearchFilters,
  RankedConversationRecallChunk,
} from "./ConversationRecallEvalTypes.js";

export class ConversationRecallLexicalIndex {
  private readonly database = new Database(":memory:");
  private readonly chunks = new Map<string, ConversationRecallChunk>();

  constructor(chunks: readonly ConversationRecallChunk[]) {
    this.database.exec(`
      CREATE VIRTUAL TABLE conversation_chunks_fts USING fts5(
        chunk_id UNINDEXED,
        title,
        body,
        tokenize = 'unicode61'
      );
      CREATE TABLE chunk_access (
        chunk_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        timestamp_ms INTEGER NOT NULL,
        PRIMARY KEY (chunk_id, user_id)
      );
      CREATE INDEX chunk_access_scope_idx
        ON chunk_access (user_id, conversation_id, timestamp_ms DESC, chunk_id);
    `);

    const insertChunk = this.database.prepare(
      "INSERT INTO conversation_chunks_fts (chunk_id, title, body) VALUES (?, ?, ?)",
    );
    const insertAccess = this.database.prepare(`
      INSERT INTO chunk_access (chunk_id, user_id, conversation_id, timestamp_ms)
      VALUES (?, ?, ?, ?)
    `);
    this.database.transaction(() => {
      for (const chunk of chunks) {
        this.chunks.set(chunk.id, chunk);
        insertChunk.run(chunk.id, chunk.title, chunk.body);
        for (const userId of chunk.accessibleUserIds) {
          insertAccess.run(chunk.id, userId, chunk.conversationId, chunk.timestamp.getTime());
        }
      }
    })();
  }

  search(
    query: string,
    userId: string,
    limit: number,
    filters: ConversationRecallSearchFilters = {},
  ): readonly RankedConversationRecallChunk[] {
    const ftsQuery = buildFtsQuery(query);
    if (!ftsQuery || limit <= 0) {
      return [];
    }

    const clauses = ["access.user_id = @userId", "conversation_chunks_fts MATCH @query"];
    const parameters: Record<string, string | number> = { userId, query: ftsQuery, limit };
    if (filters.conversationId) {
      clauses.push("access.conversation_id = @conversationId");
      parameters.conversationId = filters.conversationId;
    }
    if (filters.excludeConversationId) {
      clauses.push("access.conversation_id <> @excludeConversationId");
      parameters.excludeConversationId = filters.excludeConversationId;
    }
    if (filters.dateFrom) {
      clauses.push("access.timestamp_ms >= @dateFrom");
      parameters.dateFrom = filters.dateFrom.getTime();
    }
    if (filters.dateTo) {
      clauses.push("access.timestamp_ms <= @dateTo");
      parameters.dateTo = filters.dateTo.getTime();
    }

    const rows = this.database.prepare(`
      SELECT conversation_chunks_fts.chunk_id AS chunkId,
             bm25(conversation_chunks_fts, 0.0, 3.0, 1.0) AS bm25Score,
             access.timestamp_ms AS timestampMs
      FROM conversation_chunks_fts
      INNER JOIN chunk_access AS access
        ON access.chunk_id = conversation_chunks_fts.chunk_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY bm25Score ASC, timestampMs DESC, chunkId ASC
      LIMIT @limit
    `).all(parameters) as Array<{ chunkId: string; bm25Score: number; timestampMs: number }>;

    return rows.map((row, index) => ({
      chunk: requireChunk(this.chunks, row.chunkId),
      rank: index + 1,
      score: -row.bm25Score,
      source: "lexical",
    }));
  }

  close(): void {
    this.database.close();
  }
}

export function buildFtsQuery(query: string): string | undefined {
  const tokens = query.normalize("NFC").match(/[\p{L}\p{N}_]+/gu) ?? [];
  const unique = [...new Set(tokens.map(token => token.toLowerCase()).filter(token => token.length > 1))];
  return unique.length > 0
    ? unique.map(token => `"${token.replaceAll('"', '""')}"`).join(" OR ")
    : undefined;
}

function requireChunk(chunks: ReadonlyMap<string, ConversationRecallChunk>, chunkId: string): ConversationRecallChunk {
  const chunk = chunks.get(chunkId);
  if (!chunk) {
    throw new Error(`FTS returned unknown chunk ${chunkId}`);
  }
  return chunk;
}
