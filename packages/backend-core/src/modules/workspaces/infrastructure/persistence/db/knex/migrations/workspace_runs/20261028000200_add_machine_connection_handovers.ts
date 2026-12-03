import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

/** Staged renewal is PostgreSQL-only; legacy rows retain their original classification. */
export async function up(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return; // Ordinary legacy SQLite migration chains remain valid; staged adapters still refuse it.
  await knex.schema.alterTable('workspace_machine_connection_heads', table => {
    table.string('dispatchState', 16).notNullable().defaultTo('active');
    table.uuid('handoverId').nullable();
  });
  await knex.schema.alterTable('workspace_machine_connections', table => {
    table.integer('protocolVersion').notNullable().defaultTo(1);
    table.uuid('credentialId').nullable().references('id').inTable('workspace_machine_credentials');
    table.string('routeOwnerInstanceId', 200).nullable();
    table.uuid('routeRegistrationId').nullable();
    table.uuid('handoverCommitId').nullable();
  });
  await knex.schema.createTable('workspace_machine_connection_handovers', table => {
    table.uuid('id').primary();
    table.uuid('machineId').notNullable().references('id').inTable('workspace_execution_machines');
    table.uuid('predecessorConnectionId').notNullable();
    table.uuid('candidateConnectionId').notNullable().unique();
    table.string('phase', 16).notNullable();
    table.string('challengeNonce', 64).notNullable().unique();
    table.string('requestDigest', 64).notNullable();
    table.uuid('resumePreparationId').nullable();
    table.jsonb('record').notNullable();
  });
  await knex.raw(`ALTER TABLE workspace_machine_connection_heads ADD CONSTRAINT machine_head_dispatch
    CHECK (("dispatchState" = 'active' AND "handoverId" IS NULL)
      OR ("dispatchState" = 'quiescing' AND "handoverId" IS NOT NULL))`);
  await knex.raw(`ALTER TABLE workspace_machine_connections ADD CONSTRAINT machine_session_protocol
    CHECK ("protocolVersion" = 1 OR ("protocolVersion" = 3 AND "credentialId" IS NOT NULL
      AND "routeOwnerInstanceId" IS NOT NULL AND "routeRegistrationId" IS NOT NULL))`);
  await knex.raw(`ALTER TABLE workspace_machine_connection_handovers ADD CONSTRAINT machine_handover_phase
    CHECK (phase IN ('prepared','quiescing','drained','armed','promoted','aborted'))`);
  await knex.raw(`CREATE UNIQUE INDEX machine_one_precommit_handover
    ON workspace_machine_connection_handovers ("machineId")
    WHERE phase IN ('prepared','quiescing','drained','armed')`);
}

export async function down(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return;
  await withWorkspaceRollbackLock(knex, [
    'workspace_machine_connection_handovers',
    'workspace_machine_connection_heads',
    'workspace_machine_connections',
  ], async transaction => {
    if (await transaction('workspace_machine_connection_handovers').first('id')
      || await transaction('workspace_machine_connections').where({ protocolVersion: 3 }).first('connectionId')) {
      throw new Error('Cannot remove retained machine handover authority');
    }
    await transaction.schema.dropTable('workspace_machine_connection_handovers');
    await transaction.raw('ALTER TABLE workspace_machine_connections DROP CONSTRAINT machine_session_protocol');
    await transaction.schema.alterTable('workspace_machine_connections', table => {
      table.dropColumns('protocolVersion', 'credentialId', 'routeOwnerInstanceId', 'routeRegistrationId', 'handoverCommitId');
    });
    await transaction.raw('ALTER TABLE workspace_machine_connection_heads DROP CONSTRAINT machine_head_dispatch');
    await transaction.schema.alterTable('workspace_machine_connection_heads', table => { table.dropColumns('dispatchState', 'handoverId'); });
  });
}
