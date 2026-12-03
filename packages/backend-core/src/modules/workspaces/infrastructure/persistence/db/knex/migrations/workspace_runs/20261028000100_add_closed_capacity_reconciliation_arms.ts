import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';
const challenges = 'workspace_machine_closed_capacity_challenges', arms = 'workspace_machine_closed_capacity_arms';

/** Closed evidence only. Existing capacity state/operation/reservation guards are not relaxed. */
export async function up(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return;
  await knex.schema.createTable(challenges, table => {
    table.uuid('id').primary();
    table.uuid('computerId').notNullable().unique().references('id').inTable('workspace_computers');
    table.uuid('machineId').notNullable().references('id').inTable('workspace_execution_machines');
    table.string('userId').notNullable();
    table.integer('assignmentGeneration').notNullable();
    table.uuid('policyId').notNullable();
    table.integer('policyRevision').notNullable();
    table.foreign(['policyId', 'policyRevision']).references(['id', 'revision']).inTable('workspace_machine_capacity_policies');
    table.json('request').notNullable();
    table.string('admission', 32).notNullable();
    table.timestamp('createdAt').notNullable();
    table.check(`admission = 'closed-prerequisites' AND octet_length(request::text) <= 49152
      AND (request::jsonb ->> 'admission') IS NOT DISTINCT FROM 'closed-prerequisites'
      AND (request::jsonb ->> 'activationId') IS NOT DISTINCT FROM id::text AND "assignmentGeneration" > 0
      AND (request::jsonb #>> '{policy,id}') IS NOT DISTINCT FROM "policyId"::text
      AND (request::jsonb #>> '{policy,revision}') IS NOT DISTINCT FROM "policyRevision"::text
      AND (request::jsonb #>> '{policy,assignment,computerId}') IS NOT DISTINCT FROM "computerId"::text
      AND (request::jsonb #>> '{policy,assignment,machineId}') IS NOT DISTINCT FROM "machineId"::text
      AND (request::jsonb #>> '{policy,assignment,userId}') IS NOT DISTINCT FROM "userId"
      AND (request::jsonb #>> '{policy,assignment,assignmentGeneration}') IS NOT DISTINCT FROM "assignmentGeneration"::text
      AND jsonb_typeof(request::jsonb -> 'heldWriters') IS NOT DISTINCT FROM 'array'
      AND jsonb_array_length(request::jsonb -> 'heldWriters') <= 64`);
  });
  await knex.schema.createTable(arms, table => {
    table.uuid('id').primary().references('id').inTable(challenges);
    table.json('reconciliation').notNullable();
    table.string('digest', 64).notNullable();
    table.json('arm').notNullable();
    table.string('admission', 32).notNullable();
    table.timestamp('createdAt').notNullable();
    table.check(`admission = 'closed-prerequisites' AND digest ~ '^[a-f0-9]{64}$'
      AND octet_length(reconciliation::text) <= 49152 AND octet_length(arm::text) <= 8192
      AND (reconciliation::jsonb ->> 'admission') IS NOT DISTINCT FROM 'closed-prerequisites'
      AND (reconciliation::jsonb ->> 'writerBoundary') IS NOT DISTINCT FROM 'host-confinement-not-yet-established'
      AND (reconciliation::jsonb ->> 'activationId') IS NOT DISTINCT FROM id::text
      AND (arm::jsonb ->> 'admission') IS NOT DISTINCT FROM 'closed-prerequisites'
      AND (arm::jsonb ->> 'activationId') IS NOT DISTINCT FROM id::text
      AND (arm::jsonb ->> 'reconciliationDigest') IS NOT DISTINCT FROM digest
      AND jsonb_typeof(reconciliation::jsonb -> 'heldWriters') IS NOT DISTINCT FROM 'array'
      AND jsonb_array_length(reconciliation::jsonb -> 'heldWriters') <= 64`);
  });
  for (const name of [challenges, arms]) {
    await knex.raw('CREATE TRIGGER closed_capacity_preserve BEFORE UPDATE OR DELETE ON ?? FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()', [name]);
    await knex.raw('CREATE TRIGGER closed_capacity_preserve_truncate BEFORE TRUNCATE ON ?? FOR EACH STATEMENT EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()', [name]);
  }
}

export async function down(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return;
  await withWorkspaceRollbackLock(knex, [challenges, arms], async trx => {
    if (await trx(challenges).first() || await trx(arms).first()) throw new Error('Cannot remove retained closed capacity evidence');
    await trx.schema.dropTable(arms);
    await trx.schema.dropTable(challenges);
  });
}
