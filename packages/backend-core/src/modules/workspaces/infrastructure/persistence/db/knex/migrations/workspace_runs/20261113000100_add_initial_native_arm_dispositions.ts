import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

const dispositions = 'workspace_machine_native_initial_dispositions', completions = 'workspace_machine_native_initial_completions';
/** A distinct explicit disposition. Old challenge/policy/arm authority is never erased or reclassified. */
export async function up(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return;
  await knex.schema.createTable(dispositions, table => {
    table.uuid('id').primary();
    table.uuid('computerId').notNullable().unique().references('id').inTable('workspace_computers');
    table.uuid('machineId').notNullable().references('id').inTable('workspace_execution_machines');
    table.string('userId').notNullable();
    table.integer('assignmentGeneration').notNullable();
    table.integer('computerRevision').notNullable();
    table.uuid('activationId').notNullable().unique().references('id').inTable('workspace_machine_capacity_active_challenges');
    table.string('requestSha256', 64).notNullable();
    table.string('dispositionSha256', 64).notNullable();
    table.json('disposition').notNullable();
    table.json('priorRegistration').notNullable();
    table.timestamp('createdAt').notNullable();
    table.check(`"assignmentGeneration" > 0 AND "computerRevision" >= 0 AND "requestSha256" ~ '^[a-f0-9]{64}$'
      AND "dispositionSha256" ~ '^[a-f0-9]{64}$' AND octet_length(disposition::text) <= 49152`);
  });
  await knex.schema.createTable(completions, table => {
    table.uuid('recoveryId').primary().references('id').inTable(dispositions);
    table.string('dispositionSha256', 64).notNullable();
    table.json('completion').notNullable();
    table.json('connection').notNullable();
    table.timestamp('createdAt').notNullable();
    table.check(`"dispositionSha256" ~ '^[a-f0-9]{64}$' AND octet_length(completion::text) <= 2048`);
  });
  for (const table of [dispositions, completions]) {
    await knex.raw('CREATE TRIGGER native_initial_preserve BEFORE UPDATE OR DELETE ON ?? FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()', [table]);
    await knex.raw('CREATE TRIGGER native_initial_preserve_truncate BEFORE TRUNCATE ON ?? FOR EACH STATEMENT EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()', [table]);
  }
  await knex.raw(INITIAL_DISPOSITION_SQL);
  await knex.raw('CREATE TRIGGER native_initial_validate BEFORE INSERT ON ?? FOR EACH ROW EXECUTE FUNCTION workspace_machine_native_initial_validate()', [dispositions]);
  await knex.raw('CREATE TRIGGER native_initial_complete_validate BEFORE INSERT ON ?? FOR EACH ROW EXECUTE FUNCTION workspace_machine_native_initial_complete_validate()', [completions]);
  await knex.raw('CREATE CONSTRAINT TRIGGER native_initial_complete_pair AFTER INSERT ON ?? DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workspace_machine_native_initial_complete_pair()', [completions]);
  await knex.raw('CREATE CONSTRAINT TRIGGER native_initial_closed_pair AFTER INSERT ON ?? DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workspace_machine_native_initial_closed_pair()', [dispositions]);
  await knex.raw('DROP TRIGGER capacity_preserve_pending ON workspace_machine_capacity_registrations');
  await knex.raw('CREATE TRIGGER capacity_preserve_pending BEFORE UPDATE OR DELETE ON workspace_machine_capacity_registrations FOR EACH ROW EXECUTE FUNCTION workspace_machine_native_initial_registration_transition()');
  await knex.raw('DROP TRIGGER capacity_validate_pending ON workspace_machine_capacity_registrations');
  await knex.raw('CREATE TRIGGER capacity_validate_pending BEFORE INSERT OR UPDATE ON workspace_machine_capacity_registrations FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_pending_registration()');
  // Every SQL capacity owner holds the Computer lock. A delayed old READY cannot cross this exclusion.
  for (const table of ['workspace_machine_capacity_active_challenges', 'workspace_machine_capacity_active_generations',
    'workspace_machine_capacity_reservations', 'workspace_machine_capacity_state']) {
    await knex.raw('CREATE TRIGGER native_initial_exclusion BEFORE INSERT OR UPDATE ON ?? FOR EACH ROW EXECUTE FUNCTION workspace_machine_native_initial_exclusion()', [table]);
  }
}

export async function down(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return;
  await withWorkspaceRollbackLock(knex, [
    dispositions, completions, 'workspace_machine_capacity_active_challenges', 'workspace_machine_capacity_active_generations',
    'workspace_machine_capacity_registrations', 'workspace_machine_capacity_reservations', 'workspace_machine_capacity_state',
  ], async trx => {
    if (await trx(dispositions).first() || await trx(completions).first()) throw new Error('Initial native disposition history is retained');
    for (const table of ['workspace_machine_capacity_active_challenges', 'workspace_machine_capacity_active_generations',
      'workspace_machine_capacity_reservations', 'workspace_machine_capacity_state']) await trx.raw('DROP TRIGGER native_initial_exclusion ON ??', [table]);
    await trx.raw('DROP TRIGGER capacity_preserve_pending ON workspace_machine_capacity_registrations');
    await trx.raw('CREATE TRIGGER capacity_preserve_pending BEFORE UPDATE OR DELETE ON workspace_machine_capacity_registrations FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_preserve_authority()');
    await trx.raw('DROP TRIGGER capacity_validate_pending ON workspace_machine_capacity_registrations');
    await trx.raw('CREATE TRIGGER capacity_validate_pending BEFORE INSERT ON workspace_machine_capacity_registrations FOR EACH ROW EXECUTE FUNCTION workspace_machine_capacity_pending_registration()');
    await trx.schema.dropTable(completions);
    await trx.schema.dropTable(dispositions);
    for (const name of ['workspace_machine_native_initial_validate', 'workspace_machine_native_initial_complete_validate',
      'workspace_machine_native_initial_registration_transition', 'workspace_machine_native_initial_exclusion',
      'workspace_machine_native_initial_complete_pair', 'workspace_machine_native_initial_closed_pair']) await trx.raw('DROP FUNCTION ??()', [name]);
    await trx.raw('DROP FUNCTION workspace_machine_native_initial_empty(uuid)');
  });
}

export const INITIAL_DISPOSITION_SQL = `
CREATE FUNCTION workspace_machine_native_initial_empty(subject uuid) RETURNS void LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM workspace_machine_capacity_active_generations WHERE "computerId"=subject)
    OR EXISTS (SELECT 1 FROM workspace_machine_capacity_state WHERE "computerId"=subject)
    OR EXISTS (SELECT 1 FROM workspace_machine_capacity_reservations WHERE "computerId"=subject)
    OR EXISTS (SELECT 1 FROM workspace_machine_operations WHERE "computerId"=subject)
    OR EXISTS (SELECT 1 FROM workspace_machine_closed_capacity_challenges WHERE "computerId"=subject)
    OR EXISTS (SELECT 1 FROM workspace_runs WHERE "computerId"=subject AND status NOT IN ('stopped','deleted'))
    OR EXISTS (SELECT 1 FROM workspace_computer_operations WHERE "computerId"=subject AND status='pending') THEN
    RAISE EXCEPTION 'Initial disposition cannot adopt SQL writer or activation history';
  END IF;
END $$;
CREATE FUNCTION workspace_machine_native_initial_validate() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE computer workspace_computers%ROWTYPE; machine workspace_execution_machines%ROWTYPE;
  challenge workspace_machine_capacity_active_challenges%ROWTYPE; prior workspace_machine_capacity_registrations%ROWTYPE;
  doc jsonb;
BEGIN
  SELECT * INTO computer FROM workspace_computers WHERE id=NEW."computerId" AND "userId"=NEW."userId" FOR UPDATE;
  IF NOT FOUND OR computer.status<>'stopped' OR computer.revision IS DISTINCT FROM NEW."computerRevision"
    OR computer."assignmentGeneration" IS DISTINCT FROM NEW."assignmentGeneration" THEN RAISE EXCEPTION 'Disposition Computer changed'; END IF;
  SELECT * INTO machine FROM workspace_execution_machines WHERE id=NEW."machineId" AND "computerId"=computer.id
    AND "userId"=computer."userId" AND "assignmentGeneration"=computer."assignmentGeneration" AND status='enrolled' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Disposition assignment changed'; END IF;
  SELECT * INTO prior FROM workspace_machine_capacity_registrations WHERE "computerId"=computer.id FOR UPDATE;
  IF NOT FOUND OR to_jsonb(prior) IS DISTINCT FROM NEW."priorRegistration"::jsonb THEN RAISE EXCEPTION 'Original registration differs'; END IF;
  SELECT * INTO challenge FROM workspace_machine_capacity_active_challenges WHERE id=NEW."activationId" AND "computerId"=computer.id FOR UPDATE;
  IF NOT FOUND OR (SELECT count(*) FROM workspace_machine_capacity_active_challenges WHERE "computerId"=computer.id) <> 1
    OR challenge."heldWriters"::jsonb IS DISTINCT FROM '[]'::jsonb
    OR (challenge.header::jsonb #>> '{current,deadlineUtc}')::timestamptz > clock_timestamp()
    THEN RAISE EXCEPTION 'Original expired empty challenge differs'; END IF;
  doc := NEW.disposition::jsonb;
  IF doc->>'profile' IS DISTINCT FROM 'gaia-initial-native-arm-disposition-v1'
    OR doc->>'state' IS DISTINCT FROM 'closed-before-sql-commit' OR doc->>'recoveryId' IS DISTINCT FROM NEW.id::text
    OR doc->>'requestSha256' IS DISTINCT FROM NEW."requestSha256"
    OR doc #> '{original,header}' IS DISTINCT FROM challenge.header::jsonb
    OR doc->'priorPolicy' IS DISTINCT FROM prior.approval::jsonb->'policy'
    OR doc #>> '{nextPolicy,id}' = prior.id::text OR doc #>> '{nextPolicy,revision}' IS DISTINCT FROM '1'
    OR ((doc->'nextPolicy') - ARRAY['id','configDigest']) IS DISTINCT FROM ((doc->'priorPolicy') - ARRAY['id','configDigest'])
    OR doc #>> '{nextPolicy,configDigest}' IS DISTINCT FROM doc #>> '{next,configDigest}'
    OR doc #>> '{priorPolicy,configDigest}' IS DISTINCT FROM doc #>> '{previous,configDigest}'
    OR doc #>> '{machineIdentity,credentialEpoch}' IS DISTINCT FROM machine."credentialEpoch"::text
    THEN RAISE EXCEPTION 'Initial disposition document differs'; END IF;
  PERFORM workspace_machine_native_initial_empty(computer.id); RETURN NEW;
END $$;
CREATE FUNCTION workspace_machine_native_initial_complete_validate() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE d workspace_machine_native_initial_dispositions%ROWTYPE; computer workspace_computers%ROWTYPE;
BEGIN
  SELECT * INTO d FROM workspace_machine_native_initial_dispositions WHERE id=NEW."recoveryId";
  IF NOT FOUND OR NEW."dispositionSha256" IS DISTINCT FROM d."dispositionSha256" THEN RAISE EXCEPTION 'Original disposition differs'; END IF;
  SELECT * INTO computer FROM workspace_computers WHERE id=d."computerId" AND "userId"=d."userId" FOR UPDATE;
  IF NOT FOUND OR computer.status<>'stopped' OR computer.revision IS DISTINCT FROM d."computerRevision" OR computer."assignmentGeneration" IS DISTINCT FROM d."assignmentGeneration"
    THEN RAISE EXCEPTION 'Disposition Computer changed'; END IF;
  PERFORM workspace_machine_native_initial_empty(d."computerId"); RETURN NEW;
END $$;
CREATE FUNCTION workspace_machine_native_initial_complete_pair() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE d workspace_machine_native_initial_dispositions%ROWTYPE; r workspace_machine_capacity_registrations%ROWTYPE;
BEGIN
  SELECT * INTO d FROM workspace_machine_native_initial_dispositions WHERE id=NEW."recoveryId";
  SELECT * INTO r FROM workspace_machine_capacity_registrations WHERE "computerId"=d."computerId";
  IF NOT FOUND OR r.id::text IS DISTINCT FROM d.disposition::jsonb #>> '{nextPolicy,id}'
    OR r.approval::jsonb->'policy' IS DISTINCT FROM d.disposition::jsonb->'nextPolicy'
    OR NEW.completion::jsonb->>'selectionSha256' !~ '^[a-f0-9]{64}$'
    OR NEW.completion::jsonb->>'serviceSha256' !~ '^[a-f0-9]{64}$'
    OR NEW.completion::jsonb->>'localCompletionSha256' !~ '^[a-f0-9]{64}$'
    THEN RAISE EXCEPTION 'Initial completion requires exact atomic replacement registration'; END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION workspace_machine_native_initial_closed_pair() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE subject jsonb;
BEGIN
  subject:=NEW.disposition::jsonb #> '{original,header,current}';
  IF EXISTS (SELECT 1 FROM workspace_machine_connections WHERE "machineId"=NEW."machineId"
    AND "connectionId"::text=subject->>'connectionId' AND generation::text=subject->>'connectionGeneration' AND "closedAt" IS NULL)
    THEN RAISE EXCEPTION 'Original native route must close with disposition'; END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION workspace_machine_native_initial_registration_transition() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE d workspace_machine_native_initial_dispositions%ROWTYPE; p workspace_machine_capacity_policies%ROWTYPE; expected jsonb;
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Original registration is retained'; END IF;
  PERFORM 1 FROM workspace_computers WHERE id=OLD."computerId" AND "userId"=OLD."userId" FOR UPDATE;
  SELECT * INTO d FROM workspace_machine_native_initial_dispositions WHERE "computerId"=OLD."computerId";
  IF NOT FOUND OR d."priorRegistration"::jsonb IS DISTINCT FROM to_jsonb(OLD)
    OR NOT EXISTS (SELECT 1 FROM workspace_machine_native_initial_completions WHERE "recoveryId"=d.id AND "dispositionSha256"=d."dispositionSha256")
    OR (to_jsonb(NEW)-ARRAY['id','policyId','approval','createdAt']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['id','policyId','approval','createdAt'])
    OR NEW.id::text IS DISTINCT FROM d.disposition::jsonb #>> '{nextPolicy,id}' OR NEW."policyId" IS DISTINCT FROM NEW.id
    THEN RAISE EXCEPTION 'Initial registration CAS refused'; END IF;
  SELECT * INTO p FROM workspace_machine_capacity_policies WHERE id=NEW.id AND revision=1;
  IF NOT FOUND OR p.policy::jsonb IS DISTINCT FROM d.disposition::jsonb->'nextPolicy' THEN RAISE EXCEPTION 'Replacement policy differs'; END IF;
  expected:=jsonb_build_object('version',1,'kind','owner-approved-pending-capacity-policy','approvedBy',NEW."userId",
    'computerRevision',d."computerRevision",'provider','docker','policy',p.policy::jsonb,'policyDigest',p.digest);
  IF NEW.approval::jsonb IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Replacement approval differs'; END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION workspace_machine_native_initial_exclusion() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE d workspace_machine_native_initial_dispositions%ROWTYPE;
BEGIN
  PERFORM 1 FROM workspace_computers WHERE id=NEW."computerId" FOR UPDATE;
  SELECT * INTO d FROM workspace_machine_native_initial_dispositions WHERE "computerId"=NEW."computerId";
  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM workspace_machine_native_initial_completions WHERE "recoveryId"=d.id)
      THEN RAISE EXCEPTION 'Native initial recovery remains closed'; END IF;
    IF TG_TABLE_NAME='workspace_machine_capacity_active_generations' THEN
      IF NEW."activationId"=d."activationId" THEN RAISE EXCEPTION 'Disposed initial activation cannot commit'; END IF;
    END IF;
    IF TG_TABLE_NAME='workspace_machine_capacity_active_challenges' THEN
      IF NEW.header::jsonb->'policy' IS DISTINCT FROM d.disposition::jsonb->'nextPolicy'
        THEN RAISE EXCEPTION 'Disposed policy cannot create another challenge'; END IF;
    ELSE
      IF NEW."policyId"::text IS DISTINCT FROM d.disposition::jsonb #>> '{nextPolicy,id}' OR NEW."policyRevision"<>1
        THEN RAISE EXCEPTION 'Disposed policy cannot acquire native state or writer accounting'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
`;
