import type { Knex } from 'knex';

interface StoredVector {
  messageId: string;
  embedding: unknown;
  space: string;
  dimension: number;
  metric: string;
}

// Reuse active, hash-matched recall projections only. No embedding request or transcript leaves this query.
// The caller supplies its owner/scope/access-filtered source relation before we rank or limit anything.
export async function storedEvidenceNeighbors(
  sources: Knex.QueryBuilder,
  currentId: string,
): Promise<string[]> {
  const vectors = sources
    .clone()
    .join('conversation_recall_chunk_sources as cs', 'cs.messageId', 's.messageId')
    .join('conversation_recall_chunks as chunk', function () {
      this.on('chunk.id', '=', 'cs.chunkId').andOn('chunk.conversationId', '=', 's.conversationId');
    })
    .join('conversation_recall_index_state as state', 'state.conversationId', 's.conversationId')
    .join('conversation_recall_revision_chunks as rc', function () {
      this.on('rc.chunkId', '=', 'chunk.id')
        .andOn('rc.conversationId', '=', 's.conversationId')
        .andOn('rc.revision', '=', 'state.activeSemanticRevision');
    })
    .join('conversation_recall_embeddings as v', function () {
      this.on('v.chunkId', '=', 'chunk.id')
        .andOn('v.conversationId', '=', 's.conversationId')
        .andOn('v.contentHash', '=', 'chunk.contentHash')
        .andOn('v.generationId', '=', 'state.activeSemanticGenerationId')
        .andOn('v.embeddingSpaceKey', '=', 'state.activeSemanticEmbeddingSpaceKey');
    })
    .join('embedding_spaces as space', 'space.key', 'v.embeddingSpaceKey')
    .where('v.status', 'ready')
    .whereNotNull('v.embedding')
    .whereBetween('v.dimension', [1, 8192])
    .select('s.messageId', 'v.embedding', 'v.embeddingSpaceKey as space', 'v.dimension', 'space.metric');
  const anchor: StoredVector | undefined = await vectors
    .clone()
    .where('s.messageId', currentId)
    .orderBy('cs.ordinal')
    .orderBy('chunk.id')
    .first();
  if (!anchor) return [];
  const query = decode(anchor);
  if (!query) return [];
  const rows: StoredVector[] = await vectors
    .whereNot('s.messageId', currentId)
    .whereNull('s.availableAt')
    .where({ 'v.embeddingSpaceKey': anchor.space, 'v.dimension': anchor.dimension })
    .orderBy('s.observedAt', 'desc')
    .orderBy('s.messageId')
    .orderBy('cs.ordinal')
    .limit(96);
  const ranked = new Map<string, number>();
  for (const row of rows) {
    const vector = decode(row);
    if (!vector) continue;
    let dot = 0,
      l = 0,
      r = 0,
      distance = 0;
    for (let i = 0; i < query.length; i++) {
      const a = query[i],
        b = vector[i];
      dot += a * b;
      l += a * a;
      r += b * b;
      distance += (a - b) ** 2;
    }
    const score =
      anchor.metric === 'dot_product'
        ? dot
        : anchor.metric === 'euclidean'
          ? -Math.sqrt(distance)
          : dot / Math.sqrt(l * r);
    // These are candidates for the model to compare, never proof of equivalence.
    if (Number.isFinite(score) && (anchor.metric !== 'cosine' || score >= 0.7))
      ranked.set(row.messageId, Math.max(score, ranked.get(row.messageId) ?? -Infinity));
  }
  return [...ranked]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 2)
    .map(([id]) => id);
}

function decode(row: StoredVector): number[] | undefined {
  try {
    const raw = typeof row.embedding === 'string' ? JSON.parse(row.embedding) : row.embedding;
    return Array.isArray(raw) &&
      raw.length === row.dimension &&
      raw.every((n) => typeof n === 'number' && Number.isFinite(n))
      ? raw
      : undefined;
  } catch {
    return undefined;
  }
}
