import type { Knex } from 'knex';
import { PREPARED_CAPACITY_ASSERT_INTENT_SQL } from './20261027000100_add_prepared_capacity_final_intents.js';
import { ACTIVE_CAPACITY_ASSERT_OPERATION_SQL } from './20261101000100_add_active_machine_capacity_generations.js';

/** Keep both UUID machine owners and generic varchar workspace owners; repair only their comparison. */
export async function up(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return;
  const prepared = 'CREATE FUNCTION workspace_machine_capacity_assert_prepared_intent(';
  const active = 'CREATE FUNCTION workspace_machine_active_capacity_assert_operation(';
  if (!PREPARED_CAPACITY_ASSERT_INTENT_SQL.startsWith(prepared) || !ACTIVE_CAPACITY_ASSERT_OPERATION_SQL.startsWith(active)) {
    throw new Error('Original machine lease assertion signatures differ');
  }
  // Replacing the same signatures retains function OIDs/ownership/permissions and dependent triggers.
  // Each constant keeps the original complete predicates and SET search_path FROM CURRENT.
  await knex.transaction(async trx => {
    await trx.raw(PREPARED_CAPACITY_ASSERT_INTENT_SQL.replace(prepared,
      'CREATE OR REPLACE FUNCTION workspace_machine_capacity_assert_prepared_intent('));
    await trx.raw(ACTIVE_CAPACITY_ASSERT_OPERATION_SQL.replace(active,
      'CREATE OR REPLACE FUNCTION workspace_machine_active_capacity_assert_operation('));
  });
}

export function down(knex: Knex): Promise<void> {
  if (knex.client.config.client !== 'pg') return Promise.resolve();
  return Promise.reject(new Error('Cannot restore incomparable machine lifecycle lease guards'));
}
