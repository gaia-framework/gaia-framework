import { rejects } from "node:assert/strict";
import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { up as createEmbeddings } from "../../db/knex/migrations/embeddings/20250623011256_create_embeddings_table.js";
import { up as createRecall } from "../../db/knex/migrations/conversations/20260715000100_create_conversation_recall_tables.js";
import { up as indexSearchDeletes } from "../../db/knex/migrations/conversations/20261222004000_index_conversation_fts_deletes.js";
import { retireConversationRecallRevisions } from "./retireConversationRecallRevisions.js";

describe("conversation recall revision retirement", () => {
  let db: Knex;
  const conversationId = "release";
  const members = () => db("conversation_recall_revision_chunks").where({ conversationId });
  const chunks = () => db("conversation_recall_chunks").where({ conversationId });

  beforeEach(async () => {
    db = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await db.raw("PRAGMA foreign_keys = ON");
    for (const name of ["conversations", "users", "messages"]) {
      await db.schema.createTable(name, table => table.string("id").primary());
    }
    await createEmbeddings(db);
    await createRecall(db);
    await indexSearchDeletes(db);
    await db("conversations").insert({ id: conversationId });
    await db("conversation_recall_index_state").insert({
      conversationId, activeSemanticRevision: 2, activeLexicalRevision: 4, desiredRevision: 6,
    });
  });

  afterEach(async () => db.destroy());

  async function seed(count: number): Promise<void> {
    const rows = Array.from({ length: count }, (_, index) => ({
      id: String(index), conversationId, chunkerVersion: 2, projectionSchemaVersion: 2,
      extractionPolicyVersion: 1, startSequence: index + 1, endSequence: index + 1,
      startedAt: new Date(), endedAt: new Date(), title: "Release", body: "Example",
      embeddingText: "Example", tokenCount: 1, contentHash: "a".repeat(64), sourceCount: 1,
    }));
    await db.batchInsert("conversation_recall_chunks", rows, 32);
    await db.batchInsert("conversation_recall_revision_chunks", rows.map((row, ordinal) => ({
      conversationId, revision: 1, ordinal, chunkId: row.id,
    })), 128);
  }

  it("keeps shared prefixes and current semantic, lexical and staging revisions across retries", async () => {
    await seed(6);
    await members().insert([2, 3, 4, 5, 6].map(revision => ({
      conversationId, revision, ordinal: 0, chunkId: String(revision - 1),
    })));
    for (let round = 0; round < 4; round++) await retireConversationRecallRevisions(db);
    expect(await members().orderBy("revision").pluck("revision")).to.deep.equal([2, 4, 6]);
    expect(await chunks().orderBy("id").pluck("id")).to.deep.equal(["1", "3", "5"]);
    if (await db.schema.hasTable("conversation_recall_fts_keys")) {
      expect(await db("conversation_recall_fts").orderBy("chunkId").pluck("chunkId")).to.deep.equal(["1", "3", "5"]);
    }
  });

  it("bounds each deletion and rechecks protection after interruption", async () => {
    await seed(260);
    await retireConversationRecallRevisions(db);
    expect(await members()).to.have.length(4);
    await db("conversation_recall_index_state").update({ activeSemanticRevision: 1 });
    await retireConversationRecallRevisions(db);
    expect(await chunks()).to.have.length(4);
    await db("conversation_recall_index_state").update({ activeSemanticRevision: null });
    await retireConversationRecallRevisions(db);
    expect(await chunks()).to.have.length(0);
  });

  it("rolls back membership deletion if orphan removal fails and resumes on retry", async () => {
    await seed(2);
    await db.raw(`CREATE TRIGGER interrupt_retirement BEFORE DELETE ON conversation_recall_chunks
      BEGIN SELECT RAISE(ABORT, 'simulated interruption'); END`);
    await rejects(retireConversationRecallRevisions(db), /simulated interruption/);
    expect(await members()).to.have.length(2);
    await db.raw("DROP TRIGGER interrupt_retirement");
    await retireConversationRecallRevisions(db);
    expect(await chunks()).to.have.length(0);
  });

  it("advances past a full page of clean conversations and wraps around", async () => {
    const earlier = Array.from({ length: 32 }, (_, index) => `clean-${index}`);
    await db("conversations").insert(earlier.map(id => ({ id })));
    await db("conversation_recall_index_state").insert(earlier.map(id => ({ conversationId: id })));
    for (let sweep = 0; sweep < 2; sweep++) {
      await seed(1);
      await retireConversationRecallRevisions(db);
      expect(await chunks()).to.have.length(1);
      await retireConversationRecallRevisions(db);
      expect(await chunks()).to.have.length(0);
    }
  });
});
