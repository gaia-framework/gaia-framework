import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('subagent_roots', table => {
    // Additive policy column avoids SQLite table rebuilds, which can cascade-delete
    // retained children while foreign keys are enabled inside a migration transaction.
    table.bigInteger('maxAdmissionsPolicy').nullable();
    table.bigInteger('maxRequests').nullable();
    table.bigInteger('maxReservedOutputTokens').nullable();
    table.boolean('usagePolicyCaptured').notNullable().defaultTo(false);
    table.boolean('legacyUsagePolicyUnknown').notNullable().defaultTo(false);
    table.integer('budgetRevision').notNullable().defaultTo(0);
    table.integer('unknownInputRequests').notNullable().defaultTo(0);
    table.integer('unknownCostRequests').notNullable().defaultTo(0);
    table.integer('unresolvedCostRequests').notNullable().defaultTo(0);
    table.bigInteger('estimatedCostMicroUnits').notNullable().defaultTo(0);
    table.integer('estimatedCostRequests').notNullable().defaultTo(0);
  });
  // The old runtime did not store request/output policy. Preserve charged usage and
  // every stored cap; an audited extension must resolve this compatibility gap.
  await knex('subagent_roots').update({
    legacyUsagePolicyUnknown: true,
    usagePolicyCaptured: true,
    unresolvedCostRequests: knex.ref('modelRequestCount'),
    maxAdmissionsPolicy: knex.ref('maxAdmissions')
  });
  await knex.schema.createTable('subagent_usage_reservations', table => {
    table.string('id', 255).primary();
    table.uuid('runId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.uuid('rootRunId').notNullable().references('rootRunId').inTable('subagent_roots').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.string('requestId', 255).notNullable();
    table.bigInteger('reservedInputTokens').nullable();
    table.bigInteger('reservedOutputTokens').notNullable();
    table.bigInteger('reservedCostMicroUnits').nullable();
    table.json('actualUsage').nullable();
    table.json('pricing').nullable();
    table.bigInteger('estimatedCostMicroUnits').nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable();
    table.timestamp('settledAt', { useTz: true }).nullable();
    table.unique(['runId', 'requestId']);
    table.index(['rootRunId', 'createdAt', 'id']);
  });
  await knex.schema.createTable('subagent_budget_extensions', table => {
    table.uuid('rootRunId').notNullable().references('rootRunId').inTable('subagent_roots').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.string('idempotencyKey', 255).notNullable();
    table.json('request').notNullable();
    table.json('result').notNullable();
    table.timestamp('createdAt', { useTz: true }).notNullable();
    table.primary(['rootRunId', 'idempotencyKey']);
  });
}

export async function down(knex: Knex): Promise<void> {
  // The old schema cannot represent captured unlimited policies, usage settlement
  // or extension receipts. Refuse before dropping anything, including on SQLite.
  if (await knex('subagent_roots').first('rootRunId')) {
    throw new Error('Cannot roll back subagent usage ledger while retained subagent roots exist. '
      + 'Keep the compatible schema or restore a verified pre-upgrade backup.');
  }

  await knex.schema.dropTableIfExists('subagent_budget_extensions');
  await knex.schema.dropTableIfExists('subagent_usage_reservations');
  // Native drops avoid Knex rebuilding a referenced SQLite table and make an
  // empty-schema rollback genuinely reversible instead of breaking the next up.
  for (const column of ['maxAdmissionsPolicy', 'maxRequests', 'maxReservedOutputTokens',
    'usagePolicyCaptured', 'legacyUsagePolicyUnknown', 'budgetRevision', 'unknownInputRequests',
    'unknownCostRequests', 'unresolvedCostRequests', 'estimatedCostMicroUnits', 'estimatedCostRequests']) {
    await knex.raw('ALTER TABLE ?? DROP COLUMN ??', ['subagent_roots', column]);
  }
}
