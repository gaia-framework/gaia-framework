import type { Knex } from 'knex';
export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('workflows', (t) => {
    t.uuid('id').primary();
    t.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.string('projectId').nullable();
    t.string('name', 160).notNullable();
    t.string('status', 24).notNullable();
    t.text('draft').notNullable();
    t.integer('revision').notNullable();
    t.integer('publishedVersion').nullable();
    t.string('createdAt', 24).notNullable();
    t.string('updatedAt', 24).notNullable();
    t.index(['userId', 'updatedAt', 'id']);
  });
  await db.schema.createTable('workflow_versions', (t) => {
    t.uuid('id').primary();
    t.uuid('workflowId').notNullable().references('id').inTable('workflows').onDelete('CASCADE');
    t.integer('version').notNullable();
    t.integer('draftRevision').notNullable();
    t.string('publishKey', 200).notNullable();
    t.text('definition').notNullable();
    t.string('semanticHash', 64).notNullable();
    t.string('createdAt', 24).notNullable();
    t.unique(['workflowId', 'version']);
    t.unique(['workflowId', 'publishKey']);
  });
  await db.schema.createTable('workflow_executions', (t) => {
    t.uuid('id').primary();
    t.uuid('workflowId').notNullable();
    t.integer('version').notNullable();
    t.foreign(['workflowId', 'version'])
      .references(['workflowId', 'version'])
      .inTable('workflow_versions')
      .onDelete('CASCADE');
    t.string('userId').notNullable();
    t.string('projectId').nullable();
    t.string('conversationId').nullable();
    t.text('contextScope').notNullable();
    t.string('runtimeProfile', 128).notNullable();
    t.string('runtimeKind', 20).notNullable();
    t.string('runtimeDeploymentId', 128).nullable();
    t.integer('interpreterVersion').notNullable();
    t.text('binding').nullable();
    t.string('admissionKey', 200).notNullable();
    t.string('requestHash', 64).notNullable();
    t.text('input').notNullable();
    t.text('output').nullable();
    t.string('status', 24).notNullable();
    t.string('reason', 240).nullable();
    t.string('currentNodeId').nullable();
    t.boolean('cancelRequested').notNullable().defaultTo(false);
    t.string('createdAt', 24).notNullable();
    t.string('updatedAt', 24).notNullable();
    t.string('deadline', 24).notNullable();
    t.integer('sequence').notNullable();
    t.string('readyAt', 24).nullable();
    t.string('leaseUntil', 24).nullable();
    t.uuid('leaseToken').nullable();
    t.unique(['userId', 'workflowId', 'admissionKey']);
    t.index(['userId', 'createdAt', 'id']);
    t.index(['runtimeKind', 'readyAt', 'leaseUntil']);
    t.index(['workflowId', 'createdAt']);
  });
  await db.schema.createTable('workflow_steps', (t) => {
    t.uuid('id').primary();
    t.uuid('executionId').notNullable().references('id').inTable('workflow_executions').onDelete('CASCADE');
    t.string('nodeId').notNullable();
    t.string('kind', 20).notNullable();
    t.string('status', 24).notNullable();
    t.text('output').nullable();
    t.uuid('operationId').notNullable().unique();
    t.string('effectPhase', 24).notNullable();
    t.text('effectInput').nullable();
    t.integer('attempts').notNullable().defaultTo(0);
    t.string('reference').nullable();
    t.string('outcome', 32).nullable();
    t.string('dueAt', 24).nullable();
    t.string('createdAt', 24).notNullable();
    t.string('updatedAt', 24).notNullable();
    t.unique(['executionId', 'nodeId']);
    t.index(['executionId', 'createdAt']);
    t.index(['reference']);
  });
  await db.schema.createTable('workflow_step_attempts', (t) => {
    t.uuid('stepId').notNullable().references('id').inTable('workflow_steps').onDelete('CASCADE');
    t.integer('attempt').notNullable();
    t.string('startedAt', 24).notNullable();
    t.string('completedAt', 24).nullable();
    t.string('result', 50).nullable();
    t.primary(['stepId', 'attempt']);
  });
  await db.schema.createTable('workflow_commands', (t) => {
    t.uuid('id').primary();
    t.uuid('executionId').notNullable().references('id').inTable('workflow_executions').onDelete('CASCADE');
    t.string('key', 200).notNullable();
    t.string('hash', 64).notNullable();
    t.string('kind', 32).notNullable();
    t.text('payload').notNullable();
    t.string('createdAt', 24).notNullable();
    t.string('handledAt', 24).nullable();
    t.unique(['executionId', 'key']);
    t.index(['executionId', 'handledAt', 'createdAt']);
  });
  await db.schema.createTable('workflow_events', (t) => {
    t.uuid('executionId').notNullable().references('id').inTable('workflow_executions').onDelete('CASCADE');
    t.integer('sequence').notNullable();
    t.string('type', 80).notNullable();
    t.uuid('stepId').nullable();
    t.text('payload').notNullable();
    t.string('createdAt', 24).notNullable();
    t.primary(['executionId', 'sequence']);
  });
}
export async function down(db: Knex): Promise<void> {
  for (const table of [
    'workflow_events',
    'workflow_commands',
    'workflow_step_attempts',
    'workflow_steps',
    'workflow_executions',
    'workflow_versions',
    'workflows',
  ])
    await db.schema.dropTableIfExists(table);
}
