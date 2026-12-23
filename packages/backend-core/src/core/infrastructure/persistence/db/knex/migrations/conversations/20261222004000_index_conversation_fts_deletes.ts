import type { Knex } from "knex";

async function hasSearch(db: Knex) {
  return db.client.dialect === "sqlite3" && db.schema.hasTable("conversation_recall_fts");
}

async function dropTriggers(db: Knex) {
  await db.raw("DROP TRIGGER IF EXISTS conversation_recall_fts_insert");
  await db.raw("DROP TRIGGER IF EXISTS conversation_recall_fts_delete");
}

const insertSearchRow = `
  INSERT INTO conversation_recall_fts(chunkId, conversationId, title, body)
  VALUES (new.id, new.conversationId, new.title, new.body);`;

export async function up(db: Knex): Promise<void> {
  if (!await hasSearch(db)) return;
  // FTS5 stores chunkId as UNINDEXED. A per-row scan on cascade delete
  // otherwise holds the only SQLite writer for quadratic time. Record the
  // FTS rowid itself, independent of the chunks table rowids and VACUUM.
  await db.raw(`CREATE TABLE conversation_recall_fts_keys (
    chunkId TEXT PRIMARY KEY NOT NULL, searchRow INTEGER NOT NULL
  ) WITHOUT ROWID`);
  await db.raw(`INSERT INTO conversation_recall_fts_keys(chunkId, searchRow)
    SELECT chunkId, rowid FROM conversation_recall_fts`);
  await dropTriggers(db);
  await db.raw(`CREATE TRIGGER conversation_recall_fts_insert AFTER INSERT ON conversation_recall_chunks
    BEGIN
      ${insertSearchRow}
      INSERT INTO conversation_recall_fts_keys(chunkId, searchRow) VALUES(new.id, last_insert_rowid());
    END`);
  await db.raw(`CREATE TRIGGER conversation_recall_fts_delete AFTER DELETE ON conversation_recall_chunks
    BEGIN
      DELETE FROM conversation_recall_fts
        WHERE rowid = (SELECT searchRow FROM conversation_recall_fts_keys WHERE chunkId = old.id);
      DELETE FROM conversation_recall_fts_keys WHERE chunkId = old.id;
    END`);
}

export async function down(db: Knex): Promise<void> {
  if (!await hasSearch(db)) return;
  await dropTriggers(db);
  await db.raw("DROP TABLE conversation_recall_fts_keys");
  await db.raw(`CREATE TRIGGER conversation_recall_fts_insert AFTER INSERT ON conversation_recall_chunks
    BEGIN ${insertSearchRow} END`);
  await db.raw(`CREATE TRIGGER conversation_recall_fts_delete AFTER DELETE ON conversation_recall_chunks
    BEGIN DELETE FROM conversation_recall_fts WHERE chunkId = old.id; END`);
}
