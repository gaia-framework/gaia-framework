import type { Knex } from 'knex';
import type { Assignment } from '../../../../../../domain/Assignment.js';
import { reservation } from '../../../../../../domain/EffectReservation.js';

function owner(table: Knex.CreateTableBuilder) {
  table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
}

export async function up(db: Knex) {
  await db.schema.alterTable('delegations', (t) => {
    t.string('status', 24);
    t.index(['userId', 'status']);
    t.index(['userId', 'id']);
    t.bigInteger('noticeSince');
    t.bigInteger('noticeDue').index();
    t.uuid('noticeLease');
    t.integer('noticeAttempts').notNullable().defaultTo(0);
    t.bigInteger('noticeRetries').notNullable().defaultTo(0);
    t.index(['userId', 'noticeSince']);
  });
  await db.schema.createTable('delegation_effects', (t) => {
    owner(t);
    t.string('key', 64).notNullable();
    t.string('payload', 64).notNullable();
    t.uuid('assignmentId').notNullable();
    t.primary(['userId', 'key']);
  });
  await db.schema.createTable('delegation_counters', (t) => {
    owner(t);
    t.primary(['userId']);
    t.bigInteger('duplicateChangesBlocked').notNullable().defaultTo(0);
  });
  await backfill(db);
}

// Read the original binding from an admitted step even when a subsequent audit
// marked an earlier receipt blocked. This temporary view is never written back.
function admittedSteps(a: Assignment) {
  return a.steps.map((s) =>
    s.authorizedAt && s.executionId && (s.kind === 'merge' || s.kind === 'draft-release')
      ? { ...s, status: 'verified' as const }
      : s,
  );
}

// Previously admitted writes remain reserved. Upgrades must not replay past
// notifications or reauthorize a previous operation with an unknown outcome.
async function backfill(db: Knex) {
  let cursor: string | undefined;
  for (;;) {
    const query = db('delegations').select('id', 'userId', 'body').orderBy('id').limit(100);
    if (cursor) query.where('id', '>', cursor);
    const rows = await query;
    if (!rows.length) break;
    for (const { id, userId, body } of rows) {
      const a: Assignment = JSON.parse(body);
      await db('delegations').where({ id, userId }).update({ status: a.status });
      const historical = { ...a, steps: admittedSteps(a) };
      for (const step of historical.steps) {
        if (!step.authorizedAt) continue;
        const record = { userId, assignmentId: id, ...reservation(historical, step) };
        const insert = db('delegation_effects').insert(record).onConflict(['userId', 'key']);
        // Never allow a previously completed workflow to eclipse an uncertain attempt.
        if (step.kind === 'workflow' && a.status !== 'completed') await insert.merge(record);
        else await insert.ignore();
      }
    }
    cursor = rows.at(-1).id;
  }
}

export async function down(db: Knex) {
  await db.schema.dropTableIfExists('delegation_counters');
  await db.schema.dropTableIfExists('delegation_effects');
  await db.schema.alterTable('delegations', (t) => {
    t.dropIndex(['userId', 'status']);
    t.dropIndex(['userId', 'id']);
    t.dropIndex(['userId', 'noticeSince']);
    t.dropIndex(['noticeDue']);
    t.dropColumns('status', 'noticeSince', 'noticeDue', 'noticeLease', 'noticeAttempts', 'noticeRetries');
  });
}
