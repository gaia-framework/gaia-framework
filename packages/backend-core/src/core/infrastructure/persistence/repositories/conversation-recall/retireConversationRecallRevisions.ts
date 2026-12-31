import type { Knex } from "knex";

const statePageSize = 32;
const membershipBudget = 256;
// A restart only repeats a page. Membership removal and orphan cleanup are atomic.
const cursors = new WeakMap<Knex, string>();

type Revision = string | number;

interface Candidate {
  conversationId: string;
  activeLexicalRevision: Revision | null;
  activeSemanticRevision: Revision | null;
  oldest: Revision | null;
  afterLexical: Revision | null;
  afterSemantic: Revision | null;
}

function obsoleteRevision(state: Candidate): Revision | undefined {
  return [state.oldest, state.afterLexical, state.afterSemantic].find((revision): revision is Revision =>
    revision !== null && revision !== state.activeLexicalRevision && revision !== state.activeSemanticRevision);
}

// Seek past each protected revision using (conversationId, revision, ordinal).
// Filtering individual membership rows would scan the entire active history on every idle tick.
function candidates(db: Knex, cursor?: string): PromiseLike<Candidate[]> {
  const next = (after?: string) => {
    const revision = db("conversation_recall_revision_chunks as r")
      .select("r.revision")
      .where("r.conversationId", db.ref("s.conversationId"))
      .where("r.revision", "<", db.ref("s.desiredRevision"))
      .orderBy("r.revision").limit(1);
    if (after) revision.where("r.revision", ">", db.ref(after));
    return revision;
  };
  const page = db("conversation_recall_index_state as s")
    .select("s.conversationId", "s.activeLexicalRevision", "s.activeSemanticRevision",
      next().as("oldest"), next("s.activeLexicalRevision").as("afterLexical"),
      next("s.activeSemanticRevision").as("afterSemantic"))
    .orderBy("s.conversationId").limit(statePageSize);
  if (cursor) page.where("s.conversationId", ">", cursor);
  return page;
}

async function retireBatch(db: Knex, conversationId: string, revision: Revision, limit: number): Promise<number> {
  return await db.transaction(async tx => {
    // Publication takes this same row lock. Recheck all three pointers after discovery.
    const query = tx("conversation_recall_index_state").where({ conversationId })
      .where("desiredRevision", ">", revision)
      .whereRaw('COALESCE("activeLexicalRevision", -1) <> ?', [revision])
      .whereRaw('COALESCE("activeSemanticRevision", -1) <> ?', [revision]);
    if (db.client.config.client === "pg") query.forUpdate().skipLocked();
    if (!await query.first("conversationId")) return 0;

    const membership = () => tx("conversation_recall_revision_chunks").where({ conversationId, revision });
    const rows = await membership().select("chunkId", "ordinal").orderBy("ordinal").limit(limit);
    if (!rows.length) return 0;
    await membership().where("ordinal", "<=", rows.at(-1).ordinal).del();
    await tx("conversation_recall_chunks")
      .whereIn("id", rows.map(row => row.chunkId))
      .whereNotExists(tx("conversation_recall_revision_chunks")
        .select(tx.raw("1")).where("chunkId", tx.ref("conversation_recall_chunks.id")))
      .del();
    return rows.length;
  });
}

export async function retireConversationRecallRevisions(db: Knex): Promise<void> {
  const page = await candidates(db, cursors.get(db));
  let remaining = membershipBudget;
  for (const state of page) {
    const revision = obsoleteRevision(state);
    if (revision !== undefined) remaining -= await retireBatch(db, state.conversationId, revision, remaining);
    cursors.set(db, state.conversationId);
    if (!remaining && state !== page.at(-1)) return;
  }
  if (page.length < statePageSize) cursors.delete(db);
}
