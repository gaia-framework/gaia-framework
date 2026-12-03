import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('subagent_roots', table => {
    table.uuid('rootRunId').primary();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.integer('totalCount').notNullable().defaultTo(0);
    table.integer('activeCount').notNullable().defaultTo(0);
    table.integer('revision').notNullable().defaultTo(0);
    table.integer('maxConcurrent').notNullable().defaultTo(2);
    table.integer('modelRequestCount').notNullable().defaultTo(0);
    table.integer('admissionCount').notNullable().defaultTo(0);
    table.integer('maxAdmissions').notNullable().defaultTo(64);
    table.bigInteger('deadlineAt').nullable();
    table.bigInteger('reservedOutputTokens').notNullable().defaultTo(0);
    table.bigInteger('reservedInputTokens').notNullable().defaultTo(0);
    table.bigInteger('maxReservedInputTokens').nullable();
    table.bigInteger('reservedCostMicroUnits').notNullable().defaultTo(0);
    table.bigInteger('maxReservedCostMicroUnits').nullable();
    table.timestamp('admissionClosedAt', { useTz: true }).nullable();
  });
  await knex.schema.createTable('subagent_model_requests', table => {
    table.uuid('runId').primary().references('id').inTable('runs').onDelete('CASCADE');
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.integer('requestCount').notNullable().defaultTo(0);
  });
  await knex.schema.createTable('subagents', table => {
    table.string('id').primary();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.uuid('parentRunId').notNullable();
    table.uuid('rootRunId').notNullable().references('rootRunId').inTable('subagent_roots').onDelete('CASCADE');
    table.string('conversationId').notNullable().unique().references('id').inTable('conversations').onDelete('CASCADE');
    table.string('assistantId').nullable();
    table.json('configuration').notNullable();
    table.string('spawnIdempotencyKey', 255).notNullable();
    table.enu('lifecycle', ['open', 'closing', 'closed']).notNullable();
    table.integer('revision').notNullable();
    table.integer('nextSequence').notNullable().defaultTo(1);
    table.uuid('currentRunId').nullable();
    table.uuid('latestRunId').nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable();
    table.timestamp('updatedAt', { useTz: true }).notNullable();
    table.timestamp('closedAt', { useTz: true }).nullable();
    table.index(['userId', 'id']);
    table.index(['rootRunId', 'lifecycle']);
    table.index(['userId', 'parentRunId', 'id']);
    table.unique(['rootRunId', 'spawnIdempotencyKey']);
  });
  await knex.schema.createTable('subagent_admissions', table => {
    table.uuid('runId').primary();
    table.string('subagentId').notNullable().references('id').inTable('subagents').onDelete('CASCADE');
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.integer('sequence').notNullable();
    table.json('content').notNullable();
    table.string('idempotencyKey', 255).notNullable();
    table.string('requestHash', 64).notNullable();
    table.enu('state', ['queued', 'dispatching', 'running', 'settled']).notNullable();
    table.string('leaseToken').nullable();
    table.bigInteger('leaseExpiresAt').notNullable().defaultTo(0);
    table.bigInteger('nextAttemptAt').notNullable().defaultTo(0);
    table.timestamp('createdAt', { useTz: true }).notNullable();
    table.timestamp('updatedAt', { useTz: true }).notNullable();
    table.timestamp('settledAt', { useTz: true }).nullable();
    table.unique(['subagentId', 'sequence']);
    table.unique(['subagentId', 'idempotencyKey']);
    table.index(['state', 'nextAttemptAt', 'leaseExpiresAt']);
  });
  await knex.schema.createTable('subagent_waits', table => {
    table.uuid('parentRunId').primary();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.json('childRunIds').notNullable();
    table.timestamp('createdAt', { useTz: true }).notNullable();
    table.bigInteger('timeoutAt').nullable();
  });
  await knex.schema.createTable('subagent_wait_runs', table => {
    table.uuid('parentRunId').notNullable().references('parentRunId').inTable('subagent_waits').onDelete('CASCADE');
    table.uuid('childRunId').notNullable();
    table.primary(['parentRunId', 'childRunId']);
  });
  await knex.schema.createTable('subagent_observations', table => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.uuid('parentRunId').notNullable();
    table.uuid('childRunId').notNullable().references('runId').inTable('subagent_admissions').onDelete('CASCADE');
    table.primary(['userId', 'parentRunId', 'childRunId']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('subagent_model_requests');
  await knex.schema.dropTableIfExists('subagent_observations');
  await knex.schema.dropTableIfExists('subagent_wait_runs');
  await knex.schema.dropTableIfExists('subagent_waits');
  await knex.schema.dropTableIfExists('subagent_admissions');
  await knex.schema.dropTableIfExists('subagents');
  await knex.schema.dropTableIfExists('subagent_roots');
}
