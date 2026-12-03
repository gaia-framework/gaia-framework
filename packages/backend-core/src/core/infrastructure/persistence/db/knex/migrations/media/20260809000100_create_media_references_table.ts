import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('media_references', table => {
    table.uuid('mediaId').notNullable().references('id').inTable('media').onDelete('CASCADE');
    table.enu('ownerType', [
      'message',
      'run_snapshot',
      'run_event',
      'run_approval',
      'tool_invocation',
      'connected_device_event',
      'workspace_run',
    ]).notNullable();
    table.string('ownerId').notNullable();
    table.text('contentPath').notNullable();
    table.string('contentPathHash', 64).notNullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.unique(['mediaId', 'ownerType', 'ownerId', 'contentPathHash'], {
      indexName: 'media_references_identity_unique',
    });
    table.index(['mediaId'], 'idx_media_references_media');
    table.index(['ownerType', 'ownerId'], 'idx_media_references_owner');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('media_references');
}
