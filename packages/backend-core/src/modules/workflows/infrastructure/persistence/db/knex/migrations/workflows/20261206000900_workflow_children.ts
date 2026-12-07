import type { Knex } from 'knex';
export async function up(db: Knex) {
  await db.schema.alterTable('workflow_executions', (t) => {
    t.uuid('parentExecutionId').nullable().references('id').inTable('workflow_executions').onDelete('CASCADE');
    t.uuid('parentStepId').nullable();
    t.string('branchKey', 96).nullable();
    t.uuid('rootExecutionId').nullable();
    t.integer('depth').notNullable().defaultTo(0);
    t.integer('descendantsAdmitted').notNullable().defaultTo(0);
    t.unique(['parentStepId', 'branchKey']);
    t.index(['rootExecutionId', 'status']);
  });
  await db.schema.alterTable('workflow_steps', (t) => {
    t.string('winnerKey', 96).nullable();
  });
  await db.schema.createTable('workflow_worker_owners', (t) => {
    t.string('userId').primary().references('id').inTable('users').onDelete('CASCADE');
    t.string('lastClaimAt', 24).notNullable();
  });
  await db('workflow_executions').update({ rootExecutionId: db.ref('id') });
  const owners = await db('workflow_executions').distinct('userId');
  for (const owner of owners)
    await db('workflow_worker_owners').insert({ userId: owner.userId, lastClaimAt: '1970-01-01T00:00:00.000Z' });
}
export async function down(db: Knex) {
  await db.schema.dropTable('workflow_worker_owners');
  await db.schema.alterTable('workflow_steps', (t) => t.dropColumn('winnerKey'));
  await db.schema.alterTable('workflow_executions', (t) => {
    t.dropUnique(['parentStepId', 'branchKey']);
    t.dropIndex(['rootExecutionId', 'status']);
    t.dropColumns('parentExecutionId', 'parentStepId', 'branchKey', 'rootExecutionId', 'depth', 'descendantsAdmitted');
  });
}
