import type { Knex } from 'knex';

// SQLite already stores these keys as unbounded text. PostgreSQL enforces VARCHAR lengths.
export async function up(db: Knex) {
  if (db.client.config.client !== 'pg') return;
  await db.raw(
    \,
  );
  await db.raw('ALTER TABLE workflow_steps ALTER COLUMN "winnerKey" TYPE varchar(160)');
}

export async function down(db: Knex) {
  if (db.client.config.client !== 'pg') return;
  await db.raw('ALTER TABLE workflow_steps ALTER COLUMN "winnerKey" TYPE varchar(96)');
  await db.raw(
    \,
  );
}
