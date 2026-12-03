import { readMachineDomainRows } from '../readMachineDomainRows.js';
import type { Knex } from 'knex';

/** Initial active admission cannot consume renewal, hosted power, repair or cold history. */
export async function assertInitialMachineConnectionDomains(trx: Knex.Transaction, machineId: string, computerId: string, legacy = false): Promise<void> {
  const found = await readMachineDomainRows(trx, {
    workspace_machine_connection_handovers: trx('workspace_machine_connection_handovers').where({ machineId }),
    workspace_hosted_allocations: trx('workspace_hosted_allocations').where({ computerId }),
    workspace_machine_native_policy_heads: trx('workspace_machine_native_policy_heads').where({ computerId }),
  });
  if (legacy && found.delete('workspace_hosted_allocations')) await assertHostedLegacyMachine(trx, machineId, computerId);
  if (found.size) throw new Error('Initial machine authority does not support retained transition history');
}

/** Only the guest that consumed the enrollment for this verified Azure assignment can reconnect. */
async function assertHostedLegacyMachine(trx: Knex.Transaction, machineId: string, computerId: string) {
  const row = await trx('workspace_hosted_allocations as a')
    .join('workspace_computers as c', 'c.id', 'a.computerId')
    .join('workspace_machine_enrollments as e', 'e.hostedAssignmentId', 'a.assignmentId')
    .join('workspace_execution_machines as m', 'm.id', 'e.machineId')
    .where({ 'a.computerId': computerId, 'e.computerId': computerId, 'm.computerId': computerId, 'm.id': machineId, 'm.status': 'enrolled' })
    .whereIn('a.state', ['preparing', 'ready']).whereIn('c.status', ['starting', 'ready', 'draining', 'stopping'])
    .whereRaw('c."userId" = a."userId" AND e."userId" = a."userId" AND m."userId" = a."userId"')
    .whereRaw(`c."assignmentGeneration" = m."assignmentGeneration" AND c.placement->>'profileRevision' = a."profileRevision"`)
    .whereNotNull('e.usedAt').whereNotNull('a.initializeGrantedAt').whereNotNull('a.principalId')
    .whereNotNull('a.vmIdentity').whereNotNull('a.diskIdentity').whereNotNull('a.nicIdentity').first('m.id');
  if (!row) throw new Error('Hosted machine connection requires the original enrolled allocation');
}

export function requireInitialMachinePostgres(database: Knex): void {
  if (database.client.config.client !== 'pg') throw new Error('Native machine connection authority requires PostgreSQL');
}

export async function initialMachineDatabaseClock(trx: Knex.Transaction): Promise<Date> {
  const result = await trx.raw('SELECT clock_timestamp() AS now');
  const now = new Date(result.rows[0].now);
  if (!Number.isFinite(now.getTime())) throw new Error('Machine database clock is unavailable');
  return now;
}
