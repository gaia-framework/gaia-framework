import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  // The nullable FK is the transactional remote teardown outbox: cascades detach the
  // execution but retain its minimal, credential-free remote identity until termination.
  await db.schema.createTable('workflow_remote_lifecycles', (t) => {
    t.uuid('id').primary();
    t.uuid('executionId').nullable().references('id').inTable('workflow_executions').onDelete('SET NULL');
    t.string('profile').notNullable();
    t.string('deploymentId').notNullable();
    t.uuid('admissionNonce').nullable();
    t.uuid('runId').nullable();
    t.boolean('firstRunKnown').notNullable().defaultTo(false);
    t.string('attemptedAt', 24).notNullable();
    t.string('inspectAfter', 24).nullable();
    t.index(['deploymentId', 'executionId', 'inspectAfter']);
  });
  const columns = ['id', 'executionId', 'profile', 'deploymentId', 'admissionNonce', 'runId', 'attemptedAt'];
  const existing = db('workflow_temporal_starts as s')
    .join('workflow_executions as e', 'e.id', 's.executionId')
    .whereNotNull('e.runtimeDeploymentId')
    .select(
      'e.id',
      's.executionId',
      'e.runtimeProfile',
      'e.runtimeDeploymentId',
      's.admissionNonce',
      's.runId',
      's.attemptedAt',
    );
  await db.raw('insert into ?? (' + columns.map(() => '??').join(',') + ') ' + existing.toQuery(), [
    'workflow_remote_lifecycles',
    ...columns,
  ]);
  if (!(await db.schema.hasTable('projects'))) return;
  if (db.client.config.client === 'pg') {
    await db.raw(`create function gaia_delete_project_workflows() returns trigger language plpgsql as $$
      begin delete from workflows where "projectId" = OLD.id and "userId" = OLD."userId"; return OLD; end $$`);
    await db.raw(
      'create trigger gaia_delete_project_workflows before delete on projects for each row execute function gaia_delete_project_workflows()',
    );
  } else {
    await db.raw(`create trigger gaia_delete_project_workflows before delete on projects for each row begin
      delete from workflows where "projectId" = OLD.id and "userId" = OLD."userId"; end`);
  }
}

export async function down(db: Knex): Promise<void> {
  if (db.client.config.client === 'pg') {
    if (await db.schema.hasTable('projects'))
      await db.raw('drop trigger if exists gaia_delete_project_workflows on projects');
    await db.raw('drop function if exists gaia_delete_project_workflows()');
  } else {
    await db.raw('drop trigger if exists gaia_delete_project_workflows');
  }
  await db.schema.dropTable('workflow_remote_lifecycles');
}
