import type { Knex } from 'knex';

function target(table: Knex.CreateTableBuilder) {
  table.uuid('itemId').notNullable().references('id').inTable('insight_items').onDelete('CASCADE');
  table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
}

// Source text and model prompts never enter the grant, preview binding or receipt.
export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('insight_action_bindings', (table) => {
    table.uuid('id').primary().references('id').inTable('insight_intents').onDelete('CASCADE');
    table.string('binding', 64).notNullable();
  });

  await db.schema.createTable('insight_checklists', (table) => {
    target(table);
    table.primary(['userId', 'itemId']);
    table.uuid('grantId').notNullable();
    table.string('digest', 64).notNullable();
    table.integer('epoch').notNullable();
    table.integer('revision').notNullable();
    table.string('version', 32).notNullable();
    table.bigInteger('expires').notNullable();
    table.integer('uses').notNullable();
    table.bigInteger('prepared');
    table.text('plan');
    table.index(['userId', 'digest']);
  });

  await db.schema.createTable('insight_initiative_receipts', (table) => {
    table.uuid('id').primary();
    target(table);
    table.string('action', 64).notNullable();
    table.string('status', 24).notNullable();
    table.bigInteger('at').notNullable();
    table.string('runId');
    table.string('conversationId');
    table.index(['userId', 'itemId', 'at']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTableIfExists('insight_initiative_receipts');
  await db.schema.dropTableIfExists('insight_checklists');
  await db.schema.dropTableIfExists('insight_action_bindings');
}
