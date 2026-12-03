import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';
const challenges = 'workspace_machine_capacity_active_challenges', generations = 'workspace_machine_capacity_active_generations';
/** Separate active protocol tables preserve every historical closed-v1 and prepared-v2 byte. */
export async function up(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return;
  await knex.schema.createTable(challenges, table => {
    table.uuid('id').primary();
    table.uuid('computerId').notNullable().references('id').inTable('workspace_computers');
    table.uuid('machineId').notNullable().references('id').inTable('workspace_execution_machines');
    table.string('userId').notNullable();
    table.integer('assignmentGeneration').notNullable();
    table.bigInteger('activationGeneration').notNullable();
    table.uuid('connectionId').notNullable();
    table.bigInteger('connectionGeneration').notNullable();
    table.bigInteger('credentialEpoch').notNullable();
    table.json('header').notNullable();
    table.json('heldWriters').notNullable();
    table.timestamp('createdAt').notNullable();
    table.unique(['computerId', 'activationGeneration']);
    table.unique(['computerId', 'machineId', 'assignmentGeneration', 'connectionId', 'connectionGeneration', 'credentialEpoch'], 'active_capacity_original_route');
    table.check(`"assignmentGeneration" > 0 AND "activationGeneration" > 0 AND "activationGeneration" <= 9007199254740991
      AND octet_length(header::text) <= 16384 AND octet_length("heldWriters"::text) <= 8388608
      AND (header::jsonb ->> 'activationId') IS NOT DISTINCT FROM id::text
      AND (header::jsonb ->> 'heldSetRevision') IS NOT DISTINCT FROM "activationGeneration"::text
      AND jsonb_typeof("heldWriters"::jsonb) IS NOT DISTINCT FROM 'array'
      AND jsonb_array_length("heldWriters"::jsonb) <= 8192`);
  });
  await knex.schema.createTable(generations, table => {
    table.uuid('activationId').primary().references('id').inTable(challenges);
    table.uuid('computerId').notNullable().references('id').inTable('workspace_computers');
    table.uuid('machineId').notNullable();
    table.string('userId').notNullable();
    table.integer('assignmentGeneration').notNullable();
    table.bigInteger('activationGeneration').notNullable();
    table.uuid('policyId').notNullable();
    table.integer('policyRevision').notNullable();
    table.string('policyDigest', 64).notNullable();
    table.string('nativeBoundaryDigest', 64).notNullable();
    table.string('state', 16).notNullable();
    table.json('nativeReady').notNullable();
    table.json('committedActivation').notNullable();
    table.json('nativeActiveReceipt').nullable();
    table.string('nativeActiveSha256', 64).nullable();
    table.uuid('publicationId').nullable();
    table.json('currentRoute').nullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('updatedAt').notNullable();
    table.unique(['computerId', 'activationGeneration']);
    table.foreign(['policyId', 'policyRevision']).references(['id', 'revision']).inTable('workspace_machine_capacity_policies');
    table.check(`state IN ('committed','active','sealed','retired') AND "activationGeneration" > 0
      AND "activationGeneration" <= 9007199254740991 AND "assignmentGeneration" > 0
      AND "policyDigest" ~ '^[a-f0-9]{64}$' AND "nativeBoundaryDigest" ~ '^[a-f0-9]{64}$'
      AND octet_length("nativeReady"::text) <= 16384 AND octet_length("committedActivation"::text) <= 16384
      AND ("nativeActiveReceipt" IS NULL OR octet_length("nativeActiveReceipt"::text) <= 16384)
      AND (state <> 'active' OR ("nativeActiveReceipt" IS NOT NULL AND "nativeActiveSha256" ~ '^[a-f0-9]{64}$'
        AND "publicationId" IS NOT NULL AND "currentRoute" IS NOT NULL))`);
  });
  await installActiveOperationGuards(knex);
  await knex.raw('CREATE TRIGGER active_capacity_challenge_preserve BEFORE UPDATE OR DELETE ON ?? FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()', [challenges]);
  await knex.raw('CREATE TRIGGER active_capacity_challenge_preserve_truncate BEFORE TRUNCATE ON ?? FOR EACH STATEMENT EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()', [challenges]);
  await knex.raw(`CREATE FUNCTION workspace_machine_active_capacity_transition() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'active capacity history is retained'; END IF;
      IF (to_jsonb(NEW) - ARRAY['state','nativeActiveReceipt','nativeActiveSha256','publicationId','currentRoute','updatedAt'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['state','nativeActiveReceipt','nativeActiveSha256','publicationId','currentRoute','updatedAt'])
        THEN RAISE EXCEPTION 'active capacity identity is immutable'; END IF;
      IF OLD.state = 'committed' AND NEW.state = 'active' AND OLD."nativeActiveReceipt" IS NULL THEN RETURN NEW; END IF;
      IF OLD.state IN ('committed','active') AND NEW.state = 'sealed'
        AND (to_jsonb(NEW) - ARRAY['state','updatedAt']) IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['state','updatedAt']) THEN RETURN NEW; END IF;
      IF OLD.state = 'sealed' AND NEW.state = 'retired'
        AND (to_jsonb(NEW) - ARRAY['state','updatedAt']) IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['state','updatedAt']) THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'active capacity transition refused';
    END $$`);
  await knex.raw('CREATE TRIGGER active_capacity_generation_transition BEFORE UPDATE OR DELETE ON ?? FOR EACH ROW EXECUTE FUNCTION workspace_machine_active_capacity_transition()', [generations]);
  await knex.raw('CREATE TRIGGER active_capacity_generation_preserve_truncate BEFORE TRUNCATE ON ?? FOR EACH STATEMENT EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()', [generations]);
}

export async function down(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return;
  await withWorkspaceRollbackLock(knex, [
    challenges, generations, 'workspace_machine_operations', 'workspace_machine_capacity_reservations',
  ], async trx => {
    if (await trx(challenges).first() || await trx(generations).first()) throw new Error('Cannot remove active capacity history');
    if (await trx('workspace_machine_operations').where({ operationVersion: 3 }).first()) throw new Error('Cannot remove accepted active operations');
    await restorePreparedGuards(trx);
    await trx.schema.dropTable(generations);
    await trx.schema.dropTable(challenges);
    await trx.raw('DROP FUNCTION workspace_machine_active_capacity_transition()');
  });
}

async function installActiveOperationGuards(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_machine_operations', table => {
    table.uuid('reconciledFromOperationId').nullable().references('id').inTable('workspace_machine_operations');
  });
  await knex.schema.alterTable('workspace_machine_operations', table => table.dropChecks('machine_capacity_operations_prepared_only'));
  await knex.schema.alterTable('workspace_machine_operations', table => table.check(`
    ("operationVersion" = 1 AND "capacityReservationId" IS NULL AND "capacityDispatchAuthority" IS NULL AND "capacityRetirementProof" IS NULL AND "reconciledFromOperationId" IS NULL)
    OR ("operationVersion" = 2 AND "capacityReservationId" IS NOT NULL AND state = 'prepared' AND "protectedAuthority" LIKE 'gcm2.%'
      AND "capacityDispatchAuthority" IS NULL AND "capacityRetirementProof" IS NULL AND "reconciledFromOperationId" IS NULL)
    OR ("operationVersion" = 3 AND "capacityDispatchAuthority" IS NOT NULL
      AND ((operation::jsonb ->> 'kind' = 'workspace.ensure' AND "capacityReservationId" IS NOT NULL AND "protectedAuthority" LIKE 'gcm3.%' AND "capacityRetirementProof" IS NULL)
        OR (operation::jsonb ->> 'kind' IN ('workspace.stop','workspace.delete') AND "capacityReservationId" IS NULL AND "protectedAuthority" IS NULL)))`, {}, 'machine_capacity_operations_active_v3'));
  const constraints = await knex.raw(`SELECT constraint_row.conname FROM pg_catalog.pg_constraint constraint_row
    WHERE constraint_row.conrelid = 'workspace_machine_capacity_reservations'::regclass AND constraint_row.contype = 'c'
      AND constraint_row.conkey = ARRAY[(SELECT attnum FROM pg_catalog.pg_attribute
        WHERE attrelid = constraint_row.conrelid AND attname = 'origin' AND NOT attisdropped)]::smallint[]`);
  if (constraints.rows.length !== 1) throw new Error('Original capacity origin constraint is ambiguous');
  await knex.raw('ALTER TABLE workspace_machine_capacity_reservations DROP CONSTRAINT ??', [constraints.rows[0].conname]);
  await knex.raw(`ALTER TABLE workspace_machine_capacity_reservations ADD CONSTRAINT machine_capacity_active_origin
    CHECK (origin IN ('accepted-v2','reconciled-legacy','accepted-active-v3'))`);
  await knex.raw(ACTIVE_CAPACITY_ASSERT_OPERATION_SQL);
  await knex.raw(ACTIVE_OPERATION_GUARD);
  await knex.raw(`CREATE FUNCTION workspace_machine_active_capacity_reservation_transition() RETURNS trigger LANGUAGE plpgsql
    SET search_path FROM CURRENT AS $$
    DECLARE op workspace_machine_operations%ROWTYPE;
    BEGIN
      IF TG_OP <> 'UPDATE' OR OLD.accounting <> 'held' THEN RAISE EXCEPTION 'Original reservation is retained'; END IF;
      PERFORM 1 FROM workspace_computers WHERE id = OLD."computerId" AND "userId" = OLD."userId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Reservation Computer owner differs'; END IF;
      IF (to_jsonb(NEW) - ARRAY['startPhase','latestDispatchConnection','accounting','retirementOperationId','retirementRequestDigest','retirementProof','retirementConnection','releasedAt'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['startPhase','latestDispatchConnection','accounting','retirementOperationId','retirementRequestDigest','retirementProof','retirementConnection','releasedAt'])
        THEN RAISE EXCEPTION 'Original reservation binding/resources are immutable'; END IF;
      IF NEW.accounting = 'held' THEN
        IF (to_jsonb(NEW) - ARRAY['startPhase','latestDispatchConnection']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['startPhase','latestDispatchConnection'])
          THEN RAISE EXCEPTION 'Held reservation cannot acquire retirement fields'; END IF;
        RETURN NEW;
      END IF;
      SELECT * INTO op FROM workspace_machine_operations WHERE id = NEW."retirementOperationId" AND "operationVersion" = 3 FOR UPDATE;
      IF NOT FOUND OR op.state NOT IN ('stopped','deleted') OR op."requestDigest" <> NEW."retirementRequestDigest"
        OR op."capacityRetirementProof"::jsonb IS DISTINCT FROM NEW."retirementProof"::jsonb
        OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(op.operation::jsonb -> 'retirements') target
          WHERE target ->> 'reservationId' = OLD.id::text AND target ->> 'ensureOperationId' = OLD."ensureOperationId"::text
            AND target ->> 'workspaceGeneration' = OLD."writerGeneration"::text)
        THEN RAISE EXCEPTION 'Release requires exact original accepted retirement'; END IF;
      RETURN NEW;
    END $$`);
  await knex.raw('DROP TRIGGER capacity_preserve_authority ON workspace_machine_capacity_reservations');
  await knex.raw('CREATE TRIGGER capacity_active_reservation_transition BEFORE UPDATE OR DELETE ON workspace_machine_capacity_reservations FOR EACH ROW EXECUTE FUNCTION workspace_machine_active_capacity_reservation_transition()');
  await knex.raw(`CREATE OR REPLACE FUNCTION workspace_machine_capacity_prepared_pair() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NEW.origin = 'accepted-v2' AND NOT EXISTS (SELECT 1 FROM workspace_machine_operations WHERE id = NEW."ensureOperationId"
        AND "operationVersion" = 2 AND "capacityReservationId" = NEW.id AND "requestDigest" = NEW."requestDigest" AND state = 'prepared')
        THEN RAISE EXCEPTION 'Original prepared pair is required'; END IF;
      IF NEW.origin = 'accepted-active-v3' AND NOT EXISTS (SELECT 1 FROM workspace_machine_operations WHERE id = NEW."ensureOperationId"
        AND "operationVersion" = 3 AND "capacityReservationId" = NEW.id AND "requestDigest" = NEW."requestDigest")
        THEN RAISE EXCEPTION 'Same-transaction active pair is required'; END IF;
      RETURN NEW;
    END $$`);
}

async function restorePreparedGuards(knex: Knex): Promise<void> {
  // Refuse rollback with any new origin/history. Old immutable prepared-v2 rows remain valid and untouched.
  if (await knex('workspace_machine_capacity_reservations').where({ origin: 'accepted-active-v3' }).first()
    || await knex('workspace_machine_capacity_reservations').where({ accounting: 'released' }).first()) throw new Error('Cannot remove active reservation history');
  await knex.raw(PRIOR_OPERATION_GUARD);
  await knex.raw('DROP TRIGGER capacity_active_reservation_transition ON workspace_machine_capacity_reservations');
  await knex.raw('DROP FUNCTION workspace_machine_active_capacity_reservation_transition()');
  await knex.raw('DROP FUNCTION workspace_machine_active_capacity_assert_operation(workspace_machine_operations,jsonb)');
  await knex.raw('CREATE TRIGGER capacity_preserve_authority BEFORE UPDATE OR DELETE ON workspace_machine_capacity_reservations FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()');
  await knex.raw('ALTER TABLE workspace_machine_capacity_reservations DROP CONSTRAINT machine_capacity_active_origin');
  await knex.raw(`ALTER TABLE workspace_machine_capacity_reservations ADD CONSTRAINT machine_capacity_origin_restored CHECK (origin IN ('accepted-v2','reconciled-legacy'))`);
  await knex.schema.alterTable('workspace_machine_operations', table => table.dropChecks('machine_capacity_operations_active_v3'));
  await knex.schema.alterTable('workspace_machine_operations', table => table.check(`("operationVersion" = 1 AND "capacityReservationId" IS NULL AND "capacityDispatchAuthority" IS NULL AND "capacityRetirementProof" IS NULL)
    OR ("operationVersion" = 2 AND "capacityReservationId" IS NOT NULL AND state = 'prepared' AND "protectedAuthority" IS NOT NULL AND "protectedAuthority" LIKE 'gcm2.%'
      AND "capacityDispatchAuthority" IS NULL AND "capacityRetirementProof" IS NULL)`, {}, 'machine_capacity_operations_prepared_only'));
  await knex.schema.alterTable('workspace_machine_operations', table => table.dropColumn('reconciledFromOperationId'));
}

const PRIOR_OPERATION_GUARD = `CREATE OR REPLACE FUNCTION workspace_machine_capacity_closed_operation() RETURNS trigger LANGUAGE plpgsql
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
      IF TG_OP = 'UPDATE' AND OLD."operationVersion" = 2 THEN
        RAISE EXCEPTION 'Prepared capacity intent is immutable and not dispatchable';
      END IF;
      IF NEW."operationVersion" = 2 THEN
        PERFORM workspace_machine_capacity_assert_prepared_intent(NEW);
        RETURN NEW;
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
    END; $guard$`;
const ACTIVE_OPERATION_GUARD = `CREATE OR REPLACE FUNCTION workspace_machine_capacity_closed_operation() RETURNS trigger LANGUAGE plpgsql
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
      IF TG_OP = 'UPDATE' AND OLD."operationVersion" <> NEW."operationVersion" THEN RAISE EXCEPTION 'Operation version is immutable'; END IF;
      IF NEW."operationVersion" = 3 THEN
        PERFORM workspace_machine_active_capacity_assert_operation(NEW, CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE NULL END);
        RETURN NEW;
      END IF;
      IF TG_OP = 'UPDATE' AND OLD."operationVersion" = 2 THEN
        RAISE EXCEPTION 'Prepared capacity intent is immutable and not dispatchable';
      END IF;
      IF NEW."operationVersion" = 2 THEN
        PERFORM workspace_machine_capacity_assert_prepared_intent(NEW);
        RETURN NEW;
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
    END; $guard$`;


/** Same fixed SQL used by fresh creation and the forward lease-comparison repair. */
export const ACTIVE_CAPACITY_ASSERT_OPERATION_SQL = `CREATE FUNCTION workspace_machine_active_capacity_assert_operation(op workspace_machine_operations, previous jsonb) RETURNS void LANGUAGE plpgsql
    SET search_path FROM CURRENT AS $$
    DECLARE active workspace_machine_capacity_active_generations%ROWTYPE; hold workspace_machine_capacity_reservations%ROWTYPE;
      policy workspace_machine_capacity_policies%ROWTYPE; session workspace_machine_connections%ROWTYPE; ws workspace_runs%ROWTYPE;
      original workspace_machine_operations%ROWTYPE; cpu numeric; memory numeric; terminal boolean;
    BEGIN
      IF op.operation::jsonb ->> 'version' IS DISTINCT FROM '3'
        OR op.operation::jsonb ->> 'kind' NOT IN ('workspace.ensure','workspace.stop','workspace.delete')
        THEN RAISE EXCEPTION 'Active operation version/kind differs'; END IF;
      IF previous IS NOT NULL AND (to_jsonb(op) - ARRAY['state','code','updatedAt','capacityRetirementProof'])
        IS DISTINCT FROM (previous - ARRAY['state','code','updatedAt','capacityRetirementProof'])
        THEN RAISE EXCEPTION 'Accepted active operation tuple is immutable'; END IF;
      SELECT * INTO active FROM workspace_machine_capacity_active_generations
        WHERE "activationId"::text = op.operation::jsonb #>> '{activation,activationId}' AND "computerId" = op."computerId" FOR UPDATE;
      IF NOT FOUND OR active."machineId" <> op."machineId" OR active."userId" <> op."userId"
        OR active."assignmentGeneration" <> op."assignmentGeneration" OR active.state <> 'active'
        OR active."publicationId" IS NULL OR active."nativeActiveReceipt" IS NULL OR active."currentRoute" IS NULL
        OR op.operation::jsonb #>> '{activation,activationGeneration}' IS DISTINCT FROM active."activationGeneration"::text
        OR op.operation::jsonb #>> '{activation,policyDigest}' IS DISTINCT FROM active."policyDigest"
        OR op.operation::jsonb #>> '{activation,nativeBoundaryDigest}' IS DISTINCT FROM active."nativeBoundaryDigest"
        THEN RAISE EXCEPTION 'Original current active publication is unavailable'; END IF;
      SELECT * INTO policy FROM workspace_machine_capacity_policies WHERE id = active."policyId" AND revision = active."policyRevision" FOR UPDATE;
      IF NOT FOUND OR op.operation::jsonb #>> '{policy,id}' IS DISTINCT FROM policy.id::text
        OR op.operation::jsonb #>> '{policy,revision}' IS DISTINCT FROM policy.revision::text
        OR op.operation::jsonb #>> '{policy,digest}' IS DISTINCT FROM policy.digest
        OR op.operation::jsonb #>> '{policy,configDigest}' IS DISTINCT FROM policy."configDigest"
        THEN RAISE EXCEPTION 'Active policy differs'; END IF;
      SELECT connection.* INTO session FROM workspace_machine_connections connection
        JOIN workspace_machine_connection_heads head ON head."machineId" = connection."machineId" AND head."connectionId" = connection."connectionId" AND head.generation = connection.generation
        JOIN workspace_execution_machines machine ON machine.id = connection."machineId" AND machine."credentialEpoch" = connection."credentialEpoch"
        WHERE machine.id = op."machineId" AND machine.status = 'enrolled' AND connection."closedAt" IS NULL AND connection."assignmentGeneration" = op."assignmentGeneration";
      IF NOT FOUND OR session."expiresAt" <= clock_timestamp()
        OR active."currentRoute"::jsonb ->> 'connectionId' IS DISTINCT FROM session."connectionId"::text
        OR active."currentRoute"::jsonb ->> 'connectionGeneration' IS DISTINCT FROM session.generation::text
        OR active."currentRoute"::jsonb ->> 'credentialEpoch' IS DISTINCT FROM session."credentialEpoch"::text
        OR active."currentRoute"::jsonb ->> 'routeOwnerInstanceId' IS DISTINCT FROM session."routeOwnerInstanceId"
        OR active."currentRoute"::jsonb ->> 'routeRegistrationId' IS DISTINCT FROM session."routeRegistrationId"::text
        THEN RAISE EXCEPTION 'Active physical route/credential expired or changed'; END IF;
      SELECT * INTO ws FROM workspace_runs WHERE id = op."workspaceId" AND "computerId" = op."computerId" AND "userId" = op."userId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Active workspace owner differs'; END IF;
      terminal := op.state IN ('stopped','deleted');
      IF previous IS NULL AND (ws."lifecycleLeaseOwner" IS DISTINCT FROM op."lifecycleLeaseOwner"::text
        OR ws.generation IS DISTINCT FROM op."lifecycleLeaseGeneration" OR ws."lifecycleLeaseExpiresAt" IS NULL
        OR ws."lifecycleLeaseExpiresAt" <= clock_timestamp()) THEN RAISE EXCEPTION 'Original active workspace lease expired'; END IF;
      IF op.operation::jsonb ->> 'kind' = 'workspace.ensure' THEN
        SELECT * INTO hold FROM workspace_machine_capacity_reservations WHERE id = op."capacityReservationId" FOR UPDATE;
        IF NOT FOUND OR hold.accounting <> 'held'
          OR ROW(hold."computerId",hold."machineId",hold."userId",hold."assignmentGeneration",hold."workspaceId",hold."writerGeneration")
            IS DISTINCT FROM ROW(op."computerId",op."machineId",op."userId",op."assignmentGeneration",op."workspaceId",op."workspaceGeneration")
          OR op.operation::jsonb #>> '{reservation,id}' IS DISTINCT FROM hold.id::text
          OR op.operation::jsonb #>> '{reservation,ensureOperationId}' IS DISTINCT FROM hold."ensureOperationId"::text
          OR op.operation::jsonb ->> 'specDigest' IS DISTINCT FROM hold."specDigest"
          OR op.operation::jsonb #>> '{spec,cpuMillis}' IS DISTINCT FROM hold."cpuMillis"::text
          OR op.operation::jsonb #>> '{spec,memoryBytes}' IS DISTINCT FROM hold."memoryBytes"::text
          OR hold."specDigest" <> policy."approvedSpecDigest" THEN RAISE EXCEPTION 'Active ensure hold differs'; END IF;
        IF op."reconciledFromOperationId" IS NULL THEN
          IF hold.origin <> 'accepted-active-v3' OR hold."ensureOperationId" <> op.id OR hold."requestDigest" <> op."requestDigest"
            THEN RAISE EXCEPTION 'Active direct hold and operation differ'; END IF;
        ELSE
          SELECT * INTO original FROM workspace_machine_operations WHERE id = op."reconciledFromOperationId" FOR UPDATE;
          IF NOT FOUND OR original."operationVersion" <> 2 OR original.state <> 'prepared' OR original."capacityReservationId" <> hold.id
            OR hold."ensureOperationId" <> original.id OR hold."requestDigest" <> original."requestDigest"
            OR original.operation::jsonb -> 'spec' IS DISTINCT FROM op.operation::jsonb -> 'spec'
            THEN RAISE EXCEPTION 'Original prepared intent reconciliation differs'; END IF;
        END IF;
        SELECT COALESCE(SUM("cpuMillis"),0),COALESCE(SUM("memoryBytes"),0) INTO cpu,memory
          FROM workspace_machine_capacity_reservations WHERE "computerId" = op."computerId" AND accounting = 'held';
        IF cpu > policy."cpuMillis" OR memory > policy."memoryBytes" THEN RAISE EXCEPTION 'Active TOTAL already held'; END IF;
      ELSIF terminal THEN
        IF op."capacityRetirementProof" IS NULL
          OR op."capacityRetirementProof"::jsonb ->> 'operationId' IS DISTINCT FROM op.id::text
          OR op."capacityRetirementProof"::jsonb ->> 'requestDigest' IS DISTINCT FROM op."requestDigest"
          OR op."capacityRetirementProof"::jsonb -> 'reference' IS DISTINCT FROM op.operation::jsonb -> 'activation'
          OR op."capacityRetirementProof"::jsonb -> 'targets' IS DISTINCT FROM op.operation::jsonb -> 'retirements'
          THEN RAISE EXCEPTION 'Original active retirement proof differs'; END IF;
      ELSIF op."capacityRetirementProof" IS NOT NULL THEN RAISE EXCEPTION 'Nonterminal active operation cannot retire';
      END IF;
    END $$`;
