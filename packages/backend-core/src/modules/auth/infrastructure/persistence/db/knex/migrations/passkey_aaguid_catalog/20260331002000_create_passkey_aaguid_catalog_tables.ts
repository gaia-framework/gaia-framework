import type { Knex } from 'knex';

const ENTRY_TABLE = 'passkey_aaguid_catalog';
const SYNC_STATE_TABLE = 'passkey_aaguid_catalog_sync_state';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(ENTRY_TABLE, (table) => {
    table.string('aaguid').primary();
    table.string('vendorName').nullable();
    table.string('authenticatorName').nullable();
    table.text('providerIcon').nullable();
    table.text('providerLogoLight').nullable();
    table.text('providerLogoDark').nullable();
    table.text('description').nullable();
    table.text('rawMetadataStatement').nullable();
    table.text('rawConvenienceDetails').nullable();
    table.timestamp('lastSeenInMdsAt', { useTz: true }).nullable();
    table.timestamp('lastSeenInConvenienceAt', { useTz: true }).nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable(SYNC_STATE_TABLE, (table) => {
    table.string('sourceKey').primary();
    table.string('etag').nullable();
    table.integer('blobNumber').nullable();
    table.timestamp('nextUpdateAt', { useTz: true }).nullable();
    table.timestamp('lastAttemptedAt', { useTz: true }).nullable();
    table.timestamp('lastSuccessfulSyncAt', { useTz: true }).nullable();
    table.text('lastError').nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(SYNC_STATE_TABLE);
  await knex.schema.dropTableIfExists(ENTRY_TABLE);
}