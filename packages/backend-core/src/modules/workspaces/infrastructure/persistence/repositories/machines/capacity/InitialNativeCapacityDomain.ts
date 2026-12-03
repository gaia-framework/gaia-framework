import type { Knex } from 'knex';

/** Initial native admission does not adopt power, recovery, transition or handover authority.
 * Mutations hold the Computer lock; projections use one repeatable-read snapshot. Absence is never cached. */
export async function assertInitialNativeCapacityDomain(transaction: Knex.Transaction, computerId: string,
  machineId?: string): Promise<void> {
  await assertInitialNativeCapacityHistory(transaction, computerId, machineId);
  if (await transaction.schema.hasTable('workspace_machine_native_initial_dispositions')
    && await transaction('workspace_machine_native_initial_dispositions as d').leftJoin('workspace_machine_native_initial_completions as c', 'c.recoveryId', 'd.id')
      .where('d.computerId', computerId).whereNull('c.recoveryId').first('d.id')) {
    throw new Error('Initial native capacity is excluded by an unfinished owner disposition');
  }
}

/** Recovery observes the same unsupported-history refusal while holding its exact separate exclusion. */
export async function assertInitialNativeCapacityHistory(transaction: Knex.Transaction, computerId: string,
  machineId?: string): Promise<void> {
  for (const table of ['workspace_machine_native_policy_transitions', 'workspace_machine_native_policy_heads',
    'workspace_machine_cold_native_policy_recoveries', 'workspace_hosted_allocations',
    'workspace_machine_host_exclusions', 'workspace_machine_host_retirements',
    'workspace_machine_host_connection_permits', 'workspace_machine_host_workload_releases']) {
    if (await transaction.schema.hasTable(table) && await transaction(table).where({ computerId }).first()) {
      throw new Error('Initial native capacity cannot adopt another authority domain');
    }
  }
  if (machineId && await transaction.schema.hasTable('workspace_machine_connection_handovers')
    && await transaction('workspace_machine_connection_handovers').where({ machineId }).first()) {
    throw new Error('Initial native capacity cannot adopt handover history');
  }
}

export interface NativeComputerStartReadiness {
  purpose: 'computer-start-readiness';
  operationId: string;
  expectedRevision: number;
}
