import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('voice_delegations', table => {
    table.string('requestState').nullable();
    table.boolean('requestReviewPending').nullable();
    table.index(['requestReviewPending', 'sessionId']);
    table.index(['sessionId', 'requestState']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.alterTable('voice_delegations', table => {
    table.dropIndex(['requestReviewPending', 'sessionId']);
    table.dropIndex(['sessionId', 'requestState']);
    table.dropColumn('requestReviewPending');
    table.dropColumn('requestState');
  });
}
