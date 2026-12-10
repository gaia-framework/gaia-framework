import type { Knex } from 'knex';

// Store only identifiers until a complete caption can be checked at the end of the call.
const invalidations = [
  ['voice_memory_chat', 'conversations', 'UPDATE OF fresh, "projectId", "userId", purpose',
    'NEW.fresh OR OLD."projectId" CHANGE NEW."projectId" OR OLD."userId" <> NEW."userId" OR OLD.purpose <> NEW.purpose', '"conversationId" = NEW.id'],
  ['voice_memory_learning', 'memory_learning', 'UPDATE OF enabled', 'NOT NEW.enabled', '"userId" = NEW."userId"'],
  ['voice_memory_recall', 'conversation_recall_preferences', 'UPDATE OF enabled', 'NOT NEW.enabled', '"userId" = NEW."userId"'],
  ['voice_memory_recall_insert', 'conversation_recall_preferences', 'INSERT', 'NOT NEW.enabled', '"userId" = NEW."userId"'],
  ['voice_memory_participant', 'conversation_participants', 'INSERT', `NEW."participantType" = 'user'`, '"conversationId" = NEW."conversationId"'],
] as const;

export async function up(db: Knex): Promise<void> {
  // Server-mediated realtime providers seal individual turns. A generation change
  // invalidates every in-flight capture permit for this conversation.
  await db.schema.createTable('memory_voice_policies', t => {
    t.string('conversationId').primary().references('id').inTable('conversations').onDelete('CASCADE');
    t.string('userId').notNullable().references('userId').inTable('memory_learning').onDelete('CASCADE');
    t.bigInteger('revision').notNullable().defaultTo(1);
    t.index(['userId']);
  });
  // A permission belongs to this authenticated connection generation. Revocation also
  // discards delayed first captions, even if the account or chat is enabled again.
  await db.schema.createTable('memory_voice_sessions', t => {
    t.string('sessionId').primary().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    t.integer('epoch').notNullable();
    t.string('conversationId').notNullable().references('id').inTable('conversations').onDelete('CASCADE');
    t.string('userId').notNullable().references('userId').inTable('memory_learning').onDelete('CASCADE');
    t.index(['conversationId']);
    t.index(['userId']);
  });
  await db.schema.createTable('memory_voice_candidates', t => {
    t.string('entryId').primary().references('id').inTable('voice_entry_projections').onDelete('CASCADE');
    t.string('sessionId').notNullable().references('sessionId').inTable('memory_voice_sessions').onDelete('CASCADE');
    t.integer('epoch').notNullable();
    t.string('conversationId').notNullable().references('id').inTable('conversations').onDelete('CASCADE');
    t.string('userId').notNullable().references('userId').inTable('memory_learning').onDelete('CASCADE');
    t.string('projectId').nullable().references('id').inTable('projects').onDelete('CASCADE');
    t.bigInteger('observedAt').notNullable();
    t.index(['sessionId', 'epoch']);
    t.index(['userId']);
    t.index(['conversationId']);
  });
  const pg = db.client.config.client === 'pg';
  for (const [name, table, event, condition, filter] of invalidations) {
    const when = condition.replace('CHANGE', pg ? 'IS DISTINCT FROM' : 'IS NOT');
    const remove = 'DELETE FROM memory_voice_sessions WHERE ' + filter +
      '; UPDATE memory_voice_policies SET revision = revision + 1 WHERE ' + filter;
    if (pg) await db.raw(`CREATE FUNCTION ${name}_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${remove}; RETURN NEW; END $$`);
    await db.raw(`CREATE TRIGGER ${name} AFTER ${event} ON ${table} FOR EACH ROW WHEN (${when}) ` +
      (pg ? `EXECUTE FUNCTION ${name}_fn()` : `BEGIN ${remove}; END`));
  }
}

export async function down(db: Knex): Promise<void> {
  for (const [name, table] of invalidations) {
    if (db.client.config.client === 'pg') {
      await db.raw(`DROP TRIGGER ${name} ON ${table}`);
      await db.raw(`DROP FUNCTION ${name}_fn()`);
    } else await db.raw(`DROP TRIGGER ${name}`);
  }
  await db.schema.dropTable('memory_voice_candidates');
  await db.schema.dropTable('memory_voice_sessions');
  await db.schema.dropTable('memory_voice_policies');
}
