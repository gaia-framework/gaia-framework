import { readMachineDomainRows } from '../readMachineDomainRows.js';
import type { Knex } from 'knex';
import { locked } from '../connections/MachineConnectionAuthority.js';

interface GuiLocalBinding {
  computerId: string;
  userId: string;
  workspaceId: string;
  parentRunId: string | null | undefined;
}

/** Caller owns Computer/machine/workspace locks. No private GUI fallback into a native or interrupted domain. */
export async function assertGuestLocalGuiWorkspace(transaction: Knex.Transaction, binding: GuiLocalBinding): Promise<void> {
  if (!binding.parentRunId) throw new Error('Guest-local GUI authority is unavailable');
  const { computerId, parentRunId, userId, workspaceId } = binding;
  // Every held reservation excludes guest-local admission, irrespective of its size.
  // The caller holds the Computer lock. Keep the state row lock and inspect the
  // required capacity tables together, including older assignments and epochs.
  const row = await transaction.select(
    transaction.raw('exists ? as ??', [transaction('workspace_machine_capacity_registrations').select('computerId').where({ computerId }), 'registered']),
    transaction.raw('exists ? as ??', [locked(transaction('workspace_machine_capacity_state').select('computerId').where({ computerId })), 'hasState']),
    transaction.raw('exists ? as ??', [transaction('workspace_machine_capacity_policies').select('id').where({ computerId }), 'hasPolicy']),
    transaction.raw('exists ? as ??', [transaction('workspace_machine_capacity_reservations').select('cpuMillis', 'memoryBytes').where({ computerId, accounting: 'held' }), 'hasHeld']),
  ).first();
  if (!row || row.registered) throw new Error('Guest-local GUI authority is unavailable');
  if (row.hasState || row.hasPolicy || row.hasHeld) throw new Error('Machine capacity prerequisites are closed');
  const found = await readMachineDomainRows(transaction, {
    workspace_interrupted_start_fences: transaction('workspace_interrupted_start_fences').where({ parentRunId, userId, workspaceId }),
    workspace_machine_capacity_active_generations: transaction('workspace_machine_capacity_active_generations').where({ computerId }),
    workspace_machine_software_preactivations: transaction('workspace_machine_software_preactivations')
      .where({ computerId }).whereNotIn('phase', ['consumed', 'superseded']),
  });
  if (found.size) throw new Error('Guest-local GUI authority is unavailable');
}
