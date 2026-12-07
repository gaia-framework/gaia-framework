import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.alterTable('workflow_executions', (t) => {
    t.uuid('rerunOfExecutionId').nullable().index();
    t.string('traceParent', 55).nullable();
  });
  await db.schema.alterTable('workflow_steps', (t) => {
    t.dropUnique(['executionId', 'nodeId']);
    t.integer('occurrence').notNullable().defaultTo(1);
    t.uuid('supersedesOccurrenceId').nullable();
    t.uuid('supersededByOccurrenceId').nullable();
    t.unique(['executionId', 'nodeId', 'occurrence']);
  });
}

export async function down(db: Knex) {
  if (await db('workflow_steps').where('occurrence', '>', 1).first('id'))
    throw new Error('Workflow occurrence history requires the recovery schema');
  await db.schema.alterTable('workflow_steps', (t) => {
    t.dropUnique(['executionId', 'nodeId', 'occurrence']);
    t.unique(['executionId', 'nodeId']);
    t.dropColumns('occurrence', 'supersedesOccurrenceId', 'supersededByOccurrenceId');
  });
  await db.schema.alterTable('workflow_executions', (t) => t.dropColumns('rerunOfExecutionId', 'traceParent'));
}
