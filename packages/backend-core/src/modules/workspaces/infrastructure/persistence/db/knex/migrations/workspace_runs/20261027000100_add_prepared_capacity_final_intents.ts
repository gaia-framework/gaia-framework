import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

/** Atomic pending charges/final v2 intent only. No dispatch, state activation, retirement or release path. */
export async function up(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return;
  await knex.schema.alterTable('workspace_machine_operations', table => table.dropChecks('machine_capacity_operations_closed'));
  await knex.schema.alterTable('workspace_machine_operations', table => table.check(`("operationVersion" = 1 AND "capacityReservationId" IS NULL AND "capacityDispatchAuthority" IS NULL AND "capacityRetirementProof" IS NULL)
  OR ("operationVersion" = 2 AND "capacityReservationId" IS NOT NULL AND state = 'prepared' AND "protectedAuthority" IS NOT NULL
    AND "protectedAuthority" LIKE 'gcm2.%' AND "capacityDispatchAuthority" IS NULL AND "capacityRetirementProof" IS NULL)`, {}, 'machine_capacity_operations_prepared_only'));
  await knex.raw(PREPARED_CAPACITY_ASSERT_INTENT_SQL);
  await knex.raw(`CREATE OR REPLACE FUNCTION workspace_machine_capacity_closed_operation() RETURNS trigger LANGUAGE plpgsql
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
    END; $guard$`);
  await knex.raw(`CREATE FUNCTION workspace_machine_capacity_prepared_pair() RETURNS trigger LANGUAGE plpgsql
  SET search_path FROM CURRENT AS $guard$
  BEGIN
    IF NEW.origin = 'accepted-v2' AND NOT EXISTS (SELECT 1 FROM workspace_machine_operations
      WHERE id = NEW."ensureOperationId" AND "operationVersion" = 2 AND "capacityReservationId" = NEW.id
        AND "requestDigest" = NEW."requestDigest" AND state = 'prepared') THEN
      RAISE EXCEPTION 'Capacity hold requires its final immutable intent in the same transaction';
    END IF;
    RETURN NEW;
  END; $guard$`);
  await knex.raw('CREATE CONSTRAINT TRIGGER capacity_prepared_pair AFTER INSERT ON workspace_machine_capacity_reservations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_prepared_pair()');
}

export async function down(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return;
  await withWorkspaceRollbackLock(knex, [
    'workspace_computers', 'workspace_machine_operations', 'workspace_machine_capacity_reservations',
  ], async trx => {
    if (await trx('workspace_machine_operations').where({ operationVersion: 2 }).first()) throw new Error('Cannot remove persisted final capacity intent');
    if (await trx('workspace_machine_capacity_reservations').where({ origin: 'accepted-v2' }).first()) throw new Error('Cannot remove persisted capacity charge');
    await trx.raw(`CREATE OR REPLACE FUNCTION workspace_machine_capacity_closed_operation() RETURNS trigger LANGUAGE plpgsql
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
    await trx.raw('DROP TRIGGER capacity_prepared_pair ON workspace_machine_capacity_reservations');
    await trx.raw('DROP FUNCTION workspace_machine_capacity_prepared_pair()');
    await trx.raw('DROP FUNCTION workspace_machine_capacity_assert_prepared_intent(workspace_machine_operations)');
    await trx.schema.alterTable('workspace_machine_operations', table => table.dropChecks('machine_capacity_operations_prepared_only'));
    await trx.schema.alterTable('workspace_machine_operations', table => table.check('"operationVersion" = 1 AND "capacityReservationId" IS NULL AND "capacityDispatchAuthority" IS NULL AND "capacityRetirementProof" IS NULL', {}, 'machine_capacity_operations_closed'));
  });
}


/** Same fixed SQL used by fresh creation and the forward lease-comparison repair. */
export const PREPARED_CAPACITY_ASSERT_INTENT_SQL = `CREATE FUNCTION workspace_machine_capacity_assert_prepared_intent(op workspace_machine_operations) RETURNS void LANGUAGE plpgsql
  SET search_path FROM CURRENT AS $guard$
  DECLARE hold workspace_machine_capacity_reservations%ROWTYPE; policy workspace_machine_capacity_policies%ROWTYPE;
    session workspace_machine_connections%ROWTYPE; ws workspace_runs%ROWTYPE;
    cpu numeric; memory numeric;
  BEGIN
    IF op.operation::jsonb ->> 'version' IS DISTINCT FROM '2' OR op.operation::jsonb ->> 'kind' IS DISTINCT FROM 'workspace.ensure'
      OR op.state <> 'prepared' OR op."protectedAuthority" NOT LIKE 'gcm2.%'
      OR op."capacityDispatchAuthority" IS NOT NULL OR op."capacityRetirementProof" IS NOT NULL THEN
      RAISE EXCEPTION 'Capacity intent is prepared only';
    END IF;
    SELECT * INTO ws FROM workspace_runs WHERE id = op."workspaceId" AND "computerId" = op."computerId"
      AND "userId" = op."userId" AND durable = true FOR UPDATE;
    IF NOT FOUND OR ws.status <> 'starting' OR ws.generation <> op."workspaceGeneration"
      OR ws."lifecycleLeaseOwner" IS DISTINCT FROM op."lifecycleLeaseOwner"::text
      OR ws.generation IS DISTINCT FROM op."lifecycleLeaseGeneration" THEN RAISE EXCEPTION 'Capacity workspace lease differs'; END IF;
    SELECT * INTO hold FROM workspace_machine_capacity_reservations WHERE id = op."capacityReservationId" FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Capacity final intent requires same-transaction hold'; END IF;
    SELECT * INTO policy FROM workspace_machine_capacity_policies WHERE id = hold."policyId" AND revision = hold."policyRevision" FOR UPDATE;
    IF NOT FOUND OR ROW(policy."computerId",policy."machineId",policy."userId",policy."assignmentGeneration")
      IS DISTINCT FROM ROW(op."computerId",op."machineId",op."userId",op."assignmentGeneration")
      OR NOT EXISTS (SELECT 1 FROM workspace_machine_capacity_registrations WHERE id = policy.id AND phase = 'pending'
      AND "policyRevision" = policy.revision AND "computerId" = op."computerId")
      OR EXISTS (SELECT 1 FROM workspace_machine_capacity_state WHERE "computerId" = op."computerId") THEN
      RAISE EXCEPTION 'Capacity prepared intent requires pending owner policy and no activation';
    END IF;
    IF ROW(hold."computerId",hold."machineId",hold."userId",hold."assignmentGeneration",hold."workspaceId",hold."writerGeneration")
      IS DISTINCT FROM ROW(op."computerId",op."machineId",op."userId",op."assignmentGeneration",op."workspaceId",op."workspaceGeneration")
      OR hold."ensureOperationId" <> op.id OR hold."requestDigest" <> op."requestDigest"
      OR hold.origin <> 'accepted-v2' OR hold.accounting <> 'held' OR hold."startPhase" <> 'pending'
      OR hold."specDigest" <> policy."approvedSpecDigest"
      OR op.operation::jsonb #>> '{reservation,id}' IS DISTINCT FROM hold.id::text
      OR op.operation::jsonb #>> '{reservation,ensureOperationId}' IS DISTINCT FROM op.id::text
      OR op.operation::jsonb #>> '{policy,id}' IS DISTINCT FROM policy.id::text
      OR op.operation::jsonb #>> '{policy,revision}' IS DISTINCT FROM policy.revision::text
      OR op.operation::jsonb #>> '{policy,digest}' IS DISTINCT FROM policy.digest
      OR op.operation::jsonb #>> '{policy,configDigest}' IS DISTINCT FROM policy."configDigest"
      OR op.operation::jsonb ->> 'specDigest' IS DISTINCT FROM hold."specDigest"
      OR op.operation::jsonb #>> '{spec,cpuMillis}' IS DISTINCT FROM hold."cpuMillis"::text
      OR op.operation::jsonb #>> '{spec,memoryBytes}' IS DISTINCT FROM hold."memoryBytes"::text THEN
      RAISE EXCEPTION 'Capacity final intent and hold differ';
    END IF;
    SELECT connection.* INTO session FROM workspace_machine_connections connection
      JOIN workspace_machine_connection_heads head ON head."machineId" = connection."machineId"
        AND head."connectionId" = connection."connectionId" AND head.generation = connection.generation
      JOIN workspace_execution_machines machine ON machine.id = connection."machineId"
      WHERE machine.id = op."machineId" AND machine.status = 'enrolled'
        AND machine."credentialEpoch" = connection."credentialEpoch"
        AND connection."assignmentGeneration" = op."assignmentGeneration" AND connection."closedAt" IS NULL;
    IF NOT FOUND OR hold."acceptanceConnection"::jsonb IS DISTINCT FROM jsonb_build_object('machineId',session."machineId",
      'connectionId',session."connectionId",'generation',session.generation,'credentialEpoch',session."credentialEpoch")
      OR session."expiresAt" <= clock_timestamp() OR ws."lifecycleLeaseExpiresAt" IS NULL
      OR ws."lifecycleLeaseExpiresAt" <= clock_timestamp() THEN RAISE EXCEPTION 'Capacity final intent connection or lease expired'; END IF;
    SELECT COALESCE(SUM("cpuMillis"),0),COALESCE(SUM("memoryBytes"),0) INTO cpu,memory
      FROM workspace_machine_capacity_reservations WHERE "computerId" = op."computerId" AND accounting = 'held';
    IF cpu > policy."cpuMillis" OR memory > policy."memoryBytes" THEN RAISE EXCEPTION 'Capacity TOTAL already held'; END IF;
  END; $guard$`;
