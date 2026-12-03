import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('voice_tool_operations', table => {
    table.string('id').primary();
    table.string('sessionId').notNullable().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.string('runId').notNullable();
    table.string('taskId').notNullable();
    table.integer('taskRevision').notNullable();
    table.string('providerCallId').notNullable();
    table.string('functionName').notNullable();
    table.string('state').notNullable();
    table.timestamp('createdAt').notNullable().defaultTo(db.fn.now());
    table.timestamp('updatedAt').notNullable().defaultTo(db.fn.now());
    table.unique(['runId', 'providerCallId']);
    table.index(['sessionId', 'taskId']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTableIfExists('voice_tool_operations');
}
