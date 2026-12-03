import type { Knex } from 'knex';

/** Positive deletion evidence lets local spool cleanup distinguish deleted data from another deployment. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('voice_session_deletions', table => {
    table.string('sessionId').primary();
    table.timestamp('deletedAt').notNullable().defaultTo(knex.fn.now());
  });

  if (knex.client.config.client === 'pg') {
    await knex.raw(`CREATE FUNCTION gaia_record_voice_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO voice_session_deletions ("sessionId") VALUES (OLD."sessionId") ON CONFLICT DO NOTHING;
      RETURN OLD; END $$`);
    await knex.raw('CREATE TRIGGER gaia_voice_deleted AFTER DELETE ON voice_sessions FOR EACH ROW EXECUTE FUNCTION gaia_record_voice_deletion()');
  } else {
    await knex.raw(`CREATE TRIGGER gaia_voice_deleted AFTER DELETE ON voice_sessions
      BEGIN INSERT OR IGNORE INTO voice_session_deletions ("sessionId") VALUES (OLD."sessionId"); END`);
  }
}

export async function down(knex: Knex): Promise<void> {
  if (knex.client.config.client === 'pg') {
    await knex.raw('DROP TRIGGER IF EXISTS gaia_voice_deleted ON voice_sessions');
    await knex.raw('DROP FUNCTION IF EXISTS gaia_record_voice_deletion()');
  } else
    await knex.raw('DROP TRIGGER IF EXISTS gaia_voice_deleted');

  await knex.schema.dropTableIfExists('voice_session_deletions');
}
