import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('run_approval_checkpoints', table => {
    table.string('kind').nullable();
    table.string('approvalRequestId').nullable().alter();
  });
  await db.schema.createTable('voice_task_controls', table => {
    table.string('sessionId').notNullable().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.string('taskId').notNullable();
    table.integer('revision').notNullable().defaultTo(0);
    table.text('state').notNullable();
    table.primary(['sessionId', 'taskId']);
  });
  await db.schema.createTable('voice_review_leases', table => {
    table.string('sessionId').primary().references('sessionId').inTable('voice_sessions').onDelete('CASCADE');
    table.integer('generation').notNullable();
    table.string('owner').notNullable();
    table.bigInteger('expiresAt').notNullable();
  });
}

export async function down(db: Knex): Promise<void> {
  if (await db('voice_task_controls').first('taskId'))
    throw new Error('Drain voice task controls before rollback migration');
  if (await db('run_approval_checkpoints').whereNull('approvalRequestId').first('id'))
    throw new Error('Voice context checkpoints require a compatible reader');

  await db.schema.dropTable('voice_task_controls');
  await db.schema.dropTable('voice_review_leases');
  await db.schema.alterTable('run_approval_checkpoints', table => {
    table.dropColumn('kind');
    table.string('approvalRequestId').notNullable().alter();
  });
}
