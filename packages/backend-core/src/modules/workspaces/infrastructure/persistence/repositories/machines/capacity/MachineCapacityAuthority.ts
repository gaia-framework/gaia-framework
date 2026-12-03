import type { Knex } from 'knex';
import { capacityAccounting, assertLegacyCapacityEnsureAllowed } from '../../../../../domain/models/machines/MachineCapacityAuthority.js';
import { locked } from '../connections/MachineConnectionAuthority.js';

/** Caller owns Computer -> machine -> workspace locks. Never treats NET-free or a heartbeat as a hold. */
export async function assertLegacyMachineCapacity(transaction: Knex.Transaction, computerId: string, kind: string): Promise<void> {
  if (kind !== 'workspace.ensure') return;
  const state = await locked(transaction('workspace_machine_capacity_state').where({ computerId })).first('computerId');
  const policy = await transaction('workspace_machine_capacity_policies').where({ computerId }).first('id');
  // Deliberately no assignment, machine, credential epoch or policy revision filter.
  const row = await transaction('workspace_machine_capacity_reservations').where({ computerId, accounting: 'held' })
    .count({ heldGenerations: '*' }).sum({ cpuMillis: 'cpuMillis', memoryBytes: 'memoryBytes' }).first();
  if (!row) throw new Error('Machine capacity accounting is unavailable');
  const accounting = capacityAccounting({ heldGenerations: row.heldGenerations,
    cpuMillis: row.cpuMillis ?? '0', memoryBytes: row.memoryBytes ?? '0' });
  assertLegacyCapacityEnsureAllowed(kind, { statePresent: Boolean(state), policyPresent: Boolean(policy), accounting });
}
