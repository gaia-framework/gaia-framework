import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('subagent_boards', table => {
    table.uuid('knowledgeProject').nullable();
    table.string('knowledgePreset').nullable();
    table.bigInteger('knowledgeAt').nullable();
    table.bigInteger('dispatchAfter').nullable();
    table.index(['userId', 'knowledgeProject', 'knowledgePreset', 'knowledgeAt'], 'team_history');
  });
  await db.schema.createTable('subagent_resource_leases', table => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('resource', 48).notNullable();
    table.uuid('childRunId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.uuid('rootRunId').notNullable().references('rootRunId').inTable('subagent_boards').onDelete('CASCADE');
    table.boolean('exclusive').notNullable();
    table.bigInteger('expiresAt').notNullable().index();
    table.primary(['userId', 'resource', 'childRunId']);
    table.index(['childRunId']);
    table.index(['rootRunId']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('subagent_resource_leases');
  await db.schema.alterTable('subagent_boards', table => {
    table.dropIndex([], 'team_history');
    table.dropColumns('knowledgeProject', 'knowledgePreset', 'knowledgeAt', 'dispatchAfter');
  });
}
