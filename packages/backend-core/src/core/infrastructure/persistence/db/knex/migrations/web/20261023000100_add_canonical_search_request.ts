import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  if (!await knex.schema.hasColumn('web_retrieval_operations', 'canonicalSearchRequest')) {
    await knex.schema.alterTable('web_retrieval_operations', table => table.text('canonicalSearchRequest').nullable());
  }
}

export async function down(_knex: Knex): Promise<void> {
  // Preserve immutable search lineage across reader rollback; old operations remain nullable.
}
