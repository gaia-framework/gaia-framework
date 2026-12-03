import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('voice_media_bindings', table => {
    table.string('sessionId', 36).notNullable().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.integer('generation').notNullable();
    table.integer('mediaGeneration').notNullable();
    table.string('transport', 16).notNullable();
    table.string('workerId', 128).notNullable();
    table.string('status', 24).notNullable();
    table.bigInteger('leaseExpiresAt').notNullable();
    table.json('binding').notNullable();
    table.primary(['sessionId', 'generation', 'mediaGeneration']);
  });
  await knex.schema.createTable('voice_audio_sources', table => {
    table.string('id', 64).primary();
    table.string('sessionId', 36).notNullable().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.integer('epoch').notNullable();
    table.string('segmentId', 36).notNullable().references('id').inTable('voice_recording_segments').onDelete('CASCADE');
    table.bigInteger('startSample').notNullable();
    table.bigInteger('endSample').notNullable();
    table.json('source').notNullable();
    table.index(['sessionId', 'epoch', 'startSample']);
  });
  await knex.schema.createTable('voice_message_clips', table => {
    table.string('id', 64).primary();
    table.string('sessionId', 36).notNullable().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.integer('epoch').notNullable();
    table.string('entryId', 36).notNullable().references('id').inTable('voice_entry_projections').onDelete('CASCADE');
    table.integer('revision').notNullable();
    table.string('status', 24).notNullable();
    table.string('mediaId', 36).nullable();
    table.json('clip').notNullable();
    table.bigInteger('updatedAt').notNullable();
    table.string('ownerId', 128).nullable();
    table.bigInteger('leaseExpiresAt').nullable();
    table.unique(['sessionId', 'epoch', 'entryId', 'revision']);
    table.index(['status', 'updatedAt']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex('media_references').where({ ownerType: 'voice_recording' }).whereIn('ownerId', knex('voice_message_clips').select('id')).del();
  await knex.schema.dropTableIfExists('voice_message_clips');
  await knex.schema.dropTableIfExists('voice_audio_sources');
  await knex.schema.dropTableIfExists('voice_media_bindings');
}
