import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

const policies = 'workspace_machine_capacity_policies';
const state = 'workspace_machine_capacity_state';
const reservations = 'workspace_machine_capacity_reservations';

function owner(table: Knex.CreateTableBuilder): void {
  table.uuid('computerId').notNullable().references('id').inTable('workspace_computers');
  table.uuid('machineId').notNullable().references('id').inTable('workspace_execution_machines');
  table.string('userId').notNullable();
  table.integer('assignmentGeneration').notNullable();
  table.check('"assignmentGeneration" > 0');
}

function policyReference(table: Knex.CreateTableBuilder): void {
  table.uuid('policyId').notNullable();
  table.integer('policyRevision').notNullable();
  table.foreign(['policyId', 'policyRevision']).references(['id', 'revision']).inTable(policies);
}

function demand(table: Knex.CreateTableBuilder): void {
  table.integer('cpuMillis').notNullable();
  table.bigInteger('memoryBytes').notNullable();
  table.check('"cpuMillis" > 0 AND "memoryBytes" > 0');
}

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(policies, table => {
    table.uuid('id').notNullable();
    table.integer('revision').notNullable();
    table.primary(['id', 'revision']);
    owner(table);
    demand(table);
    table.json('policy').notNullable();
    table.string('digest', 64).notNullable();
    table.string('configDigest', 64).notNullable();
    table.string('approvedSpecDigest', 64).notNullable();
    table.string('profileId', 80).notNullable();
    table.string('profileRevision', 200).notNullable();
    table.json('registrationReference').notNullable();
    table.json('inventoryReference').notNullable();
    table.timestamp('createdAt').notNullable();
    table.check('"revision" > 0');
    table.index(['computerId']);
  });
  await knex.schema.createTable(state, table => {
    owner(table);
    table.primary(['computerId']);
    policyReference(table);
    table.bigInteger('activationGeneration').notNullable();
    table.string('phase', 16).notNullable();
    table.string('inventoryWatermark', 64).notNullable();
    table.json('activationReference').nullable();
    table.timestamp('createdAt').notNullable();
    table.check('"activationGeneration" > 0');
    table.check("phase IN ('pending', 'armed', 'active', 'closed')");
  });
  await knex.schema.createTable(reservations, table => {
    table.uuid('id').primary();
    owner(table);
    policyReference(table);
    demand(table);
    table.uuid('workspaceId').notNullable().references('id').inTable('workspace_runs');
    table.integer('writerGeneration').notNullable();
    table.uuid('ensureOperationId').notNullable();
    table.string('requestDigest', 64).notNullable();
    table.string('specDigest', 64).notNullable();
    table.string('origin', 32).notNullable();
    table.string('accounting', 16).notNullable();
    table.string('startPhase', 16).notNullable();
    table.json('acceptanceConnection').notNullable();
    table.json('latestDispatchConnection').nullable();
    table.uuid('retirementOperationId').nullable();
    table.string('retirementRequestDigest', 64).nullable();
    table.json('retirementProof').nullable();
    table.json('retirementConnection').nullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('releasedAt').nullable();
    table.unique(['machineId', 'assignmentGeneration', 'workspaceId', 'writerGeneration'], 'machine_capacity_writer_identity');
    table.index(['computerId', 'accounting']);
    table.check('"writerGeneration" > 0');
    table.check("origin IN ('accepted-v2', 'reconciled-legacy')");
    table.check(`"startPhase" IN ('pending', 'provisioning', 'running', 'unknown')`);
    table.check(`(accounting = 'held' AND "retirementOperationId" IS NULL AND "retirementRequestDigest" IS NULL
      AND "retirementProof" IS NULL AND "retirementConnection" IS NULL AND "releasedAt" IS NULL)
      OR (accounting = 'released' AND "retirementOperationId" IS NOT NULL AND "retirementRequestDigest" IS NOT NULL
      AND "retirementProof" IS NOT NULL AND "retirementConnection" IS NOT NULL AND "releasedAt" IS NOT NULL)`);
  });
  await knex.schema.alterTable('workspace_machine_operations', table => {
    table.integer('operationVersion').notNullable().defaultTo(1);
    table.uuid('capacityReservationId').nullable().references('id').inTable(reservations);
    table.json('capacityDispatchAuthority').nullable();
    table.json('capacityRetirementProof').nullable();
    // This prerequisite intentionally cannot persist a v2 operation or pretend a v1 row had capacity authority.
    if (knex.client.config.client === 'pg') table.check('"operationVersion" = 1 AND "capacityReservationId" IS NULL AND "capacityDispatchAuthority" IS NULL AND "capacityRetirementProof" IS NULL',
      {}, 'machine_capacity_operations_closed');
  });
  if (knex.client.config.client === 'pg') await postgresGuards(knex);
}

async function postgresGuards(knex: Knex): Promise<void> {
  await knex.raw(`CREATE FUNCTION workspace_machine_capacity_lock_owner() RETURNS trigger LANGUAGE plpgsql
    SET search_path FROM CURRENT AS $guard$
    BEGIN
      PERFORM 1 FROM workspace_computers WHERE id = NEW."computerId" AND "userId" = NEW."userId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Machine capacity Computer owner unavailable'; END IF;
      PERFORM 1 FROM workspace_execution_machines WHERE id = NEW."machineId" AND "computerId" = NEW."computerId"
        AND "userId" = NEW."userId" AND "assignmentGeneration" = NEW."assignmentGeneration" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Machine capacity machine owner unavailable'; END IF;
      RETURN NEW;
    END; $guard$`);
  await knex.raw(`CREATE FUNCTION workspace_machine_capacity_preserve_authority() RETURNS trigger LANGUAGE plpgsql
    AS $guard$ BEGIN RAISE EXCEPTION 'Persisted machine capacity authority is immutable in closed prerequisite'; END; $guard$`);
  for (const name of [policies, state, reservations]) {
    await knex.raw('CREATE TRIGGER capacity_lock_owner BEFORE INSERT ON ?? FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_lock_owner()', [name]);
    await knex.raw('CREATE TRIGGER capacity_preserve_authority BEFORE UPDATE OR DELETE ON ?? FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()', [name]);
    await knex.raw('CREATE TRIGGER capacity_preserve_truncate BEFORE TRUNCATE ON ?? FOR EACH STATEMENT EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()', [name]);
  }
  await knex.raw(`CREATE FUNCTION workspace_machine_capacity_closed_operation() RETURNS trigger LANGUAGE plpgsql
    SET search_path FROM CURRENT AS $guard$
    BEGIN
      PERFORM 1 FROM workspace_computers WHERE id = NEW."computerId" AND "userId" = NEW."userId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Machine operation SQL Computer owner unavailable'; END IF;
      PERFORM 1 FROM workspace_execution_machines WHERE id = NEW."machineId" AND "computerId" = NEW."computerId"
        AND "userId" = NEW."userId" AND "assignmentGeneration" = NEW."assignmentGeneration" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Machine operation SQL machine owner unavailable'; END IF;
      IF NEW.operation::jsonb ->> 'id' IS DISTINCT FROM NEW.id::text
        OR NEW.operation::jsonb ->> 'requestDigest' IS DISTINCT FROM NEW."requestDigest"
        OR NEW.operation::jsonb #>> '{binding,computerId}' IS DISTINCT FROM NEW."computerId"::text
        OR NEW.operation::jsonb #>> '{binding,machineId}' IS DISTINCT FROM NEW."machineId"::text
        OR NEW.operation::jsonb #>> '{binding,workspaceId}' IS DISTINCT FROM NEW."workspaceId"::text
        OR NEW.operation::jsonb #>> '{binding,userId}' IS DISTINCT FROM NEW."userId"
        OR NEW.operation::jsonb #>> '{binding,assignmentGeneration}' IS DISTINCT FROM NEW."assignmentGeneration"::text
        OR NEW.operation::jsonb #>> '{binding,workspaceGeneration}' IS DISTINCT FROM NEW."workspaceGeneration"::text THEN
        RAISE EXCEPTION 'Machine operation SQL binding differs from persisted tuple';
      END IF;
      IF NEW.operation::jsonb ->> 'version' IS DISTINCT FROM '1' OR NEW."operationVersion" <> 1 THEN
        RAISE EXCEPTION 'Machine capacity v2 SQL authority is unavailable';
      END IF;
      IF NEW.operation::jsonb ->> 'kind' IS DISTINCT FROM 'workspace.ensure' THEN RETURN NEW; END IF;
      -- Old accepted intent may still receive authentic historical observations. No executable tuple can change.
      IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - ARRAY['state','code','updatedAt']) =
        (to_jsonb(OLD) - ARRAY['state','code','updatedAt']) THEN RETURN NEW; END IF;
      IF EXISTS (SELECT 1 FROM workspace_machine_capacity_state WHERE "computerId" = NEW."computerId")
        OR EXISTS (SELECT 1 FROM workspace_machine_capacity_policies WHERE "computerId" = NEW."computerId")
        OR EXISTS (SELECT 1 FROM workspace_machine_capacity_reservations WHERE "computerId" = NEW."computerId" AND accounting = 'held') THEN
        RAISE EXCEPTION 'Machine capacity prerequisites are closed';
      END IF;
      RETURN NEW;
    END; $guard$`);
  await knex.raw(`CREATE TRIGGER capacity_closed_operation BEFORE INSERT OR UPDATE ON workspace_machine_operations
    FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_closed_operation()`);
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, [policies, state, reservations, 'workspace_machine_operations'], removeClosedAuthority);
}

async function removeClosedAuthority(knex: Knex): Promise<void> {
  for (const name of [policies, state, reservations]) {
    if (await knex(name).first()) throw new Error('Cannot remove persisted machine capacity authority or history');
  }
  const linked = await knex('workspace_machine_operations').whereNot('operationVersion', 1).orWhereNotNull('capacityReservationId')
    .orWhereNotNull('capacityDispatchAuthority').orWhereNotNull('capacityRetirementProof').first('id');
  if (linked) throw new Error('Cannot remove persisted machine capacity operation provenance');
  if (knex.client.config.client === 'pg') {
    await knex.raw('DROP TRIGGER capacity_closed_operation ON workspace_machine_operations');
    await knex.raw('DROP FUNCTION workspace_machine_capacity_closed_operation()');
    for (const name of [policies, state, reservations]) {
      await knex.raw('DROP TRIGGER capacity_lock_owner ON ??', [name]);
      await knex.raw('DROP TRIGGER capacity_preserve_authority ON ??', [name]);
      await knex.raw('DROP TRIGGER capacity_preserve_truncate ON ??', [name]);
    }
    await knex.raw('DROP FUNCTION workspace_machine_capacity_lock_owner()');
    await knex.raw('DROP FUNCTION workspace_machine_capacity_preserve_authority()');
  }
  if (knex.client.config.client === 'pg') {
    await knex.schema.alterTable('workspace_machine_operations', table => table.dropChecks('machine_capacity_operations_closed'));
  }
  await knex.schema.alterTable('workspace_machine_operations', table => {
    table.dropColumn('capacityRetirementProof');
    table.dropColumn('capacityDispatchAuthority');
    table.dropColumn('capacityReservationId');
    table.dropColumn('operationVersion');
  });
  await knex.schema.dropTable(reservations);
  await knex.schema.dropTable(state);
  await knex.schema.dropTable(policies);
}
