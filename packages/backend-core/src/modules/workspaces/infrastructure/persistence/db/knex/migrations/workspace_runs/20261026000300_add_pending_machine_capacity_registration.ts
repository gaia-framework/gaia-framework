import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

const registrations = 'workspace_machine_capacity_registrations';
const policies = 'workspace_machine_capacity_policies';

/** Approval closes legacy SQL admission; this migration never supplies inventory, active state or holds. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(registrations, table => {
    table.uuid('id').primary();
    table.uuid('computerId').notNullable().unique().references('id').inTable('workspace_computers');
    table.uuid('machineId').notNullable().references('id').inTable('workspace_execution_machines');
    table.string('userId').notNullable();
    table.integer('assignmentGeneration').notNullable();
    table.uuid('policyId').notNullable();
    table.integer('policyRevision').notNullable();
    table.foreign(['policyId', 'policyRevision']).references(['id', 'revision']).inTable(policies);
    table.string('phase', 16).notNullable();
    table.json('approval').notNullable();
    table.timestamp('createdAt').notNullable();
    table.check('id = "policyId" AND "policyRevision" = 1 AND "assignmentGeneration" > 0');
    table.check("phase = 'pending'");
  });
  if (knex.client.config.client === 'pg') await postgresGuards(knex);
}

async function postgresGuards(knex: Knex): Promise<void> {
  await knex.raw(`CREATE FUNCTION workspace_machine_capacity_pending_registration() RETURNS trigger LANGUAGE plpgsql
    SET search_path FROM CURRENT AS $guard$
    DECLARE computer workspace_computers%ROWTYPE; machine workspace_execution_machines%ROWTYPE;
      policy workspace_machine_capacity_policies%ROWTYPE;
    BEGIN
      SELECT * INTO computer FROM workspace_computers WHERE id = NEW."computerId" AND "userId" = NEW."userId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Pending machine capacity Computer unavailable'; END IF;
      SELECT * INTO machine FROM workspace_execution_machines WHERE id = NEW."machineId" AND "computerId" = computer.id
        AND "userId" = computer."userId" AND "assignmentGeneration" = computer."assignmentGeneration" AND status = 'enrolled' FOR UPDATE;
      IF NOT FOUND OR NEW."assignmentGeneration" IS DISTINCT FROM computer."assignmentGeneration" THEN
        RAISE EXCEPTION 'Pending machine capacity assignment unavailable';
      END IF;
      SELECT * INTO policy FROM workspace_machine_capacity_policies WHERE id = NEW."policyId" AND revision = NEW."policyRevision";
      IF NOT FOUND THEN RAISE EXCEPTION 'Pending machine capacity policy unavailable'; END IF;
      IF computer.status NOT IN ('ready', 'stopped', 'draining', 'recovery_required')
        OR policy."computerId" IS DISTINCT FROM NEW."computerId" OR policy."machineId" IS DISTINCT FROM NEW."machineId"
        OR policy."userId" IS DISTINCT FROM NEW."userId" OR policy."assignmentGeneration" IS DISTINCT FROM NEW."assignmentGeneration"
        OR policy."profileId" IS DISTINCT FROM computer.placement::jsonb ->> 'profileId'
        OR policy."profileRevision" IS DISTINCT FROM computer.placement::jsonb ->> 'profileRevision'
        OR computer.placement::jsonb ->> 'provider' IS DISTINCT FROM 'docker' THEN
        RAISE EXCEPTION 'Pending machine capacity saved placement differs';
      END IF;
      IF policy.policy::jsonb IS DISTINCT FROM jsonb_build_object('version', 1, 'id', policy.id, 'revision', policy.revision,
        'assignment', jsonb_build_object('computerId', policy."computerId", 'machineId', policy."machineId",
          'userId', policy."userId", 'assignmentGeneration', policy."assignmentGeneration"),
        'configDigest', policy."configDigest", 'total', jsonb_build_object('cpuMillis', policy."cpuMillis", 'memoryBytes', policy."memoryBytes"),
        'placement', jsonb_build_object('profileId', policy."profileId", 'profileRevision', policy."profileRevision"),
        'approvedSpecDigest', policy."approvedSpecDigest")
        OR policy."cpuMillis" NOT BETWEEN 100 AND 64000 OR policy."memoryBytes" NOT BETWEEN 134217728 AND 274877906944
        OR policy.digest !~ '^[a-f0-9]{64}$' OR policy."configDigest" !~ '^[a-f0-9]{64}$'
        OR policy."approvedSpecDigest" !~ '^[a-f0-9]{64}$' THEN
        RAISE EXCEPTION 'Pending machine capacity policy tuple differs';
      END IF;
      IF NEW.approval::jsonb IS DISTINCT FROM jsonb_build_object('version', 1, 'kind', 'owner-approved-pending-capacity-policy',
        'approvedBy', NEW."userId", 'computerRevision', computer.revision, 'provider', 'docker', 'policy', policy.policy::jsonb, 'policyDigest', policy.digest)
        OR policy."registrationReference"::jsonb IS DISTINCT FROM jsonb_build_object('version', 1, 'kind', 'pending-owner-approval',
          'registrationId', NEW.id, 'policyDigest', policy.digest)
        OR policy."inventoryReference"::jsonb IS DISTINCT FROM '{"version":1,"status":"awaiting-protected-reconciliation"}'::jsonb THEN
        RAISE EXCEPTION 'Pending machine capacity approval document differs';
      END IF;
      RETURN NEW;
    END; $guard$`);
  await knex.raw(`CREATE FUNCTION workspace_machine_capacity_pending_pair() RETURNS trigger LANGUAGE plpgsql
    SET search_path FROM CURRENT AS $guard$
    BEGIN
      IF NEW."registrationReference"::jsonb ->> 'kind' = 'pending-owner-approval' AND NOT EXISTS (
        SELECT 1 FROM workspace_machine_capacity_registrations WHERE id = NEW.id AND "policyId" = NEW.id
          AND "policyRevision" = NEW.revision AND "computerId" = NEW."computerId" AND phase = 'pending') THEN
        RAISE EXCEPTION 'Pending machine capacity policy requires its atomic registration';
      END IF;
      RETURN NEW;
    END; $guard$`);
  await knex.raw(`CREATE TRIGGER capacity_validate_pending BEFORE INSERT ON ?? FOR EACH ROW
    EXECUTE FUNCTION workspace_machine_capacity_pending_registration()`, [registrations]);
  await knex.raw(`CREATE TRIGGER capacity_preserve_pending BEFORE UPDATE OR DELETE ON ?? FOR EACH ROW
    EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()`, [registrations]);
  await knex.raw(`CREATE TRIGGER capacity_preserve_pending_truncate BEFORE TRUNCATE ON ?? FOR EACH STATEMENT
    EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()`, [registrations]);
  await knex.raw(`CREATE CONSTRAINT TRIGGER capacity_pending_pair AFTER INSERT ON ?? DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_pending_pair()`, [policies]);
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, [registrations, policies], async transaction => {
    if (await transaction(registrations).first()) throw new Error('Cannot remove persisted pending machine capacity registration');
    if (knex.client.config.client === 'pg') await removePostgresGuards(transaction);
    await transaction.schema.dropTable(registrations);
  });
}

async function removePostgresGuards(transaction: Knex.Transaction): Promise<void> {
  await transaction.raw('DROP TRIGGER capacity_pending_pair ON ??', [policies]);
  await transaction.raw('DROP TRIGGER capacity_validate_pending ON ??', [registrations]);
  await transaction.raw('DROP TRIGGER capacity_preserve_pending ON ??', [registrations]);
  await transaction.raw('DROP TRIGGER capacity_preserve_pending_truncate ON ??', [registrations]);
  await transaction.raw('DROP FUNCTION workspace_machine_capacity_pending_pair()');
  await transaction.raw('DROP FUNCTION workspace_machine_capacity_pending_registration()');
}
