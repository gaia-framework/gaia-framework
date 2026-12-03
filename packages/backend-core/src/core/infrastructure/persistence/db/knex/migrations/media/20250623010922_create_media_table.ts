import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('media', (table) => {
    table.uuid('id').primary();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.enu('type', ['image', 'audio', 'video', 'document', 'file']).notNullable();
    table.string('mimeType', 255).notNullable();
    table.string('fileName', 255).notNullable();
    table.string('bucket').notNullable();
    table.text('key').notNullable();
    table.string('contentHash', 64).notNullable();
    table.bigInteger('fileSize').notNullable();
    table.enu('origin', [
      'uploaded',
      'generated',
      'conversation_attachment',
      'connected_device',
      'tool_output',
      'realtime_audio',
      'workspace_artifact',
    ]).notNullable();
    table.jsonb('metadata').nullable();
    table.float('duration').nullable();
    table.jsonb('resolution').nullable();
    table.string('generationModel').nullable();
    table.text('prompt').nullable();
    table.timestamp('listedAt', { useTz: true }).nullable();
    table.enu('status', ['upload_pending', 'ready', 'deletion_pending'])
      .notNullable()
      .defaultTo('upload_pending');
    table.enu('referenceState', ['independent', 'pending_reference', 'referenced'])
      .notNullable()
      .defaultTo('independent');
    table.string('uploadLeaseToken', 128).nullable();
    table.timestamp('uploadLeaseExpiresAt', { useTz: true }).nullable();
    table.integer('uploadAttempts').notNullable().defaultTo(0);
    table.string('lastUploadError', 120).nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.unique(['bucket', 'key'], { indexName: 'media_bucket_key_unique' });
    table.index(['userId', 'listedAt', 'createdAt'], 'idx_media_user_library_created');
    table.index(['userId', 'origin', 'createdAt'], 'idx_media_user_origin_created');
    table.index(['userId', 'contentHash'], 'idx_media_user_content_hash');
    table.index(['status', 'updatedAt'], 'idx_media_status_updated');
    table.index(['referenceState', 'status', 'updatedAt'], 'idx_media_reference_state_updated');
    table.index(
      ['status', 'uploadLeaseExpiresAt', 'updatedAt'],
      'idx_media_upload_status_lease_updated',
    );
    table.check(
      '(("uploadLeaseToken" is null and "uploadLeaseExpiresAt" is null) or '
        + '("uploadLeaseToken" is not null and "uploadLeaseExpiresAt" is not null))',
      [],
      'media_upload_lease_pair_check',
    );
    table.check('"uploadAttempts" >= 0', [], 'media_upload_attempts_nonnegative_check');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('media');
}
