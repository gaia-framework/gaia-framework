import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import knex, { type Knex } from 'knex';
import { DelegationService } from '../../../application/DelegationService.js';
import type { Evidence } from '../../../application/Ports.js';
import type { Assignment } from '../../../domain/Assignment.js';
import { KnexStore } from '../../persistence/KnexStore.js';
import * as assignments from '../../persistence/db/knex/migrations/delegations/20261215000001_delegations.js';
import * as routines from '../../persistence/db/knex/migrations/delegations/20261216000001_routine_revisions.js';
import * as spoken from '../../persistence/db/knex/migrations/delegations/20261215000008_voice.js';
import * as continuity from '../../persistence/db/knex/migrations/delegations/20261215000007_continuity.js';
import * as delivery from '../../persistence/db/knex/migrations/delegations/20261215000006_delivery.js';
import * as context from '../../persistence/db/knex/migrations/delegations/20261215000002_context.js';
import * as policy from '../../persistence/db/knex/migrations/delegations/20261215000003_policy.js';
import * as allowance from '../../persistence/db/knex/migrations/delegations/20261215000004_allowance.js';
import * as controls from '../../persistence/db/knex/migrations/delegations/20261215000005_owner_controls.js';

export const epoch = Date.UTC(2028, 1, 29, 23);
export const decision = (revision: number, command: string) => ({
  revision,
  command,
  requestId: randomUUID(),
});
export type Location = { schema: string; directory: string };

export function connection({ schema, directory }: Location) {
  const postgres = process.env.GAIA_ACTIVITY_TEST_POSTGRES;
  if (postgres) return knex({ client: 'pg', connection: postgres, searchPath: [schema] });
  return knex({
    client: 'better-sqlite3',
    connection: { filename: join(directory, 'activity.sqlite') },
    useNullAsDefault: true,
  });
}

export async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-worker-'));
  const schema = 'worker_test_' + randomUUID().replaceAll('-', '');
  const location = { schema, directory };
  const db = connection(location);
  const other = connection(location);
  const migrations = [
    assignments,
    context,
    policy,
    allowance,
    controls,
    delivery,
    continuity,
    spoken,
    routines,
  ];
  if (process.env.GAIA_ACTIVITY_TEST_POSTGRES) await db.schema.createSchema(schema);
  await db.schema.createTable('users', (t) => t.string('id').primary());
  const owner = randomUUID();
  await db('users').insert({ id: owner });
  for (const migration of migrations) await migration.up(db);
  // Independent fixture ledger. Preserve it across restores of the GAIA tables.
  // No unique key on the assignment, so duplicate dispatches will be observable.
  await db.schema.createTable('receipts', (t) => {
    t.uuid('id').primary();
    t.string('owner').notNullable();
    t.uuid('assignment').notNullable();
  });
  async function close() {
    await other.destroy();
    try {
      for (const migration of migrations.slice().reverse()) await migration.down(db);
      await db.schema.dropTable('receipts');
      await db.schema.dropTable('users');
      if (process.env.GAIA_ACTIVITY_TEST_POSTGRES) await db.schema.dropSchema(schema);
    } finally {
      await db.destroy();
      await rm(directory, { recursive: true, force: true });
    }
  }
  return { db, other, owner, location, close };
}

export type Fault = 'before-dispatch' | 'accepted' | 'checkpoint' | 'verifying';

export function worker(
  db: Knex,
  clock: () => number,
  frozen = false,
  interrupt: (fault: Fault) => Promise<void> = async () => {},
) {
  const proof: Evidence = {
    valid: async () => true,
    goal: async () => [],
    workflow: async () => ({ name: 'Rehearsal', version: 1 }),
    preview: async (_owner, _scope, _kind, label) => label,
    observe: async () => new Map(),
    async dispatch(owner, a) {
      const id = randomUUID();
      await db('receipts').insert({ id, owner, assignment: a.id });
      await interrupt('accepted');
      return id;
    },
    async receipt(owner, a) {
      return (await db('receipts').where({ owner, assignment: a.id }).first())?.id;
    },
    async inspect(owner, id, _step, a) {
      const row = await db('receipts').where({ id, owner, assignment: a.id }).first();
      await interrupt('verifying');
      return row ? 'completed' : 'unknown';
    },
    async cancel() {
      throw new Error('Unexpected cancellation');
    },
  };
  const changed = async (_owner: string, a: Assignment) => {
    if (a.status === 'running') await interrupt(a.steps[0].executionId ? 'checkpoint' : 'before-dispatch');
  };
  return new DelegationService(
    new KnexStore(db),
    proof,
    {
      enabled: true,
      mode: 'execute',
      context: true,
      workflows: true,
      reminders: true,
      selectedReminders: true,
      maxSteps: 16,
    },
    clock,
    changed,
    { frozen: () => frozen, dailyLimit: 20 },
  );
}
