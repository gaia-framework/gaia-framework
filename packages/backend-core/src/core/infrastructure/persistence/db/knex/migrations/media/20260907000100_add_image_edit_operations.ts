import type { Knex } from 'knex';

const owners = [
  'message',
  'run_snapshot',
  'run_event',
  'run_approval',
  'tool_invocation',
  'connected_device_event',
  'workspace_run'
];

export async function up(knex: Knex): Promise<void> {
  if (knex.client.config.client === 'pg') {
    await knex.raw('ALTER TABLE media_references DROP CONSTRAINT IF EXISTS "media_references_ownerType_check"');
    await knex.raw(`ALTER TABLE media_references ADD CONSTRAINT "media_references_ownerType_check" CHECK ("ownerType" IN (${[...owners, 'image_edit'].map(owner => `'${owner}'`).join(',')}))`);
  } else {
    await replaceSqliteOwnerConstraint(knex, [...owners, 'image_edit']);
  }

  await knex.schema.createTable('image_edit_operations', table => {
    table.string('id', 64).primary();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('fingerprint', 64).notNullable();
    table.string('status', 16).notNullable();
    table.json('result').nullable();
    table.bigInteger('expiresAt').notNullable();
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.index(['status', 'expiresAt']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex('media_references').where({ ownerType: 'image_edit' }).del();
  await knex.schema.dropTableIfExists('image_edit_operations');

  if (knex.client.config.client === 'pg') {
    await knex.raw('ALTER TABLE media_references DROP CONSTRAINT IF EXISTS "media_references_ownerType_check"');
    await knex.raw(`ALTER TABLE media_references ADD CONSTRAINT "media_references_ownerType_check" CHECK ("ownerType" IN (${owners.map(owner => `'${owner}'`).join(',')}))`);
  } else {
    await replaceSqliteOwnerConstraint(knex, owners);
  }
}

// Knex's SQLite enum .alter() retains the old CHECK. Rebuild this leaf reference
// table transactionally, preserving every row, constraint and index name.
export async function replaceSqliteOwnerConstraint(knex: Knex, allowedOwners: string[]) {
  await knex.transaction(async trx => {
    await trx.schema.createTable('media_references_edit_migration', table => {
      table.uuid('mediaId').notNullable().references('id').inTable('media').onDelete('CASCADE');
      table.enu('ownerType', allowedOwners).notNullable();
      table.string('ownerId').notNullable();
      table.text('contentPath').notNullable();
      table.string('contentPathHash', 64).notNullable();
      table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(trx.fn.now());
    });

    const columns = ['mediaId', 'ownerType', 'ownerId', 'contentPath', 'contentPathHash', 'createdAt'];

    await trx('media_references_edit_migration').insert(trx('media_references').select(columns));
    await trx.schema.dropTable('media_references');
    await trx.schema.renameTable('media_references_edit_migration', 'media_references');
    await trx.schema.alterTable('media_references', table => {
      table.unique(['mediaId', 'ownerType', 'ownerId', 'contentPathHash'], { indexName: 'media_references_identity_unique' });
      table.index(['mediaId'], 'idx_media_references_media');
      table.index(['ownerType', 'ownerId'], 'idx_media_references_owner');
    });
  });
}
