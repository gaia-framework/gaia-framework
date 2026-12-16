import type { Knex } from 'knex';
export async function up(db: Knex) {
  await db.schema.createTable('delegations', (t) => {
    t.uuid('id').primary();
    t.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE').index();
    t.integer('revision').notNullable();
    t.bigInteger('due');
    t.uuid('lease');
    t.bigInteger('leaseUntil');
    t.text('body', 'longtext').notNullable();
    t.index(['due', 'leaseUntil']);
  });
  await db.schema.createTable('delegation_handoffs', (t) => {
    t.string('digest', 64).primary();
    t.uuid('assignmentId').notNullable().references('id').inTable('delegations').onDelete('CASCADE');
    t.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.bigInteger('expires').notNullable().index();
    t.unique(['userId', 'assignmentId']);
  });
}
export async function down(db: Knex) {
  await db.schema.dropTableIfExists('delegation_handoffs');
  await db.schema.dropTableIfExists('delegations');
}
