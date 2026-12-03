import type { Knex } from 'knex';
import { MachineOperationSchema, operationDigest, type MachineOperation } from '@gaia-framework/workspace-machine-protocol';

export interface GuiOperationEvidence {
  id: string; operation: MachineOperation | string; requestDigest: string; state: string;
  machineId: string; computerId: string; workspaceId: string; userId: string;
  assignmentGeneration: number; workspaceGeneration: number;
  lifecycleLeaseOwner: string | null; lifecycleLeaseGeneration: number | null;
  operationVersion?: number; hasCapacityReservation?: boolean | number;
  hasCapacityDispatchAuthority?: boolean | number; hasCapacityRetirementProof?: boolean | number;
}

/** Public v1 rows need no newer capacity columns; hybrid authority is observed only as presence bits. */
export async function readGuiOperationEvidence(transaction: Knex.Transaction,
  binding: MachineOperation['binding']): Promise<GuiOperationEvidence[]> {
  const optional = ['operationVersion', 'capacityReservationId', 'capacityDispatchAuthority', 'capacityRetirementProof'];
  // Inspect the live schema, including partial migrations. PostgreSQL's columnInfo()
  // computes defaults, types and privileges for every column on every native input.
  const columns = transaction.client.config.client === 'pg'
    ? await transaction('pg_catalog.pg_attribute').whereRaw(
      "attrelid = to_regclass(format('%I.%I', current_schema(), ?::text))", ['workspace_machine_operations'])
      .where('attnum', '>', 0).where('attisdropped', false).whereIn('attname', optional).pluck<string[]>('attname')
    : Object.keys(await transaction('workspace_machine_operations').columnInfo());
  const count = optional.filter(column => columns.includes(column)).length;
  if (count !== 0 && count !== optional.length) throw new Error('Public GUI operation schema is unavailable');
  const query = transaction('workspace_machine_operations').where({ ...binding }).select('id', 'operation', 'requestDigest', 'state',
    'machineId', 'computerId', 'workspaceId', 'userId', 'assignmentGeneration', 'workspaceGeneration',
    'lifecycleLeaseOwner', 'lifecycleLeaseGeneration');
  if (count) query.select('operationVersion',
    transaction.raw('?? IS NOT NULL AS ??', ['capacityReservationId', 'hasCapacityReservation']),
    transaction.raw('?? IS NOT NULL AS ??', ['capacityDispatchAuthority', 'hasCapacityDispatchAuthority']),
    transaction.raw('?? IS NOT NULL AS ??', ['capacityRetirementProof', 'hasCapacityRetirementProof']));

  return query;
}

export function isPublicGuiOperation(row: GuiOperationEvidence): boolean {
  return (row.operationVersion === undefined || Number(row.operationVersion) === 1)
    && !row.hasCapacityReservation && !row.hasCapacityDispatchAuthority && !row.hasCapacityRetirementProof;
}

/** Validate every candidate before filtering kind/state so a substituted non-ensure cannot hide a conflict. */
export function parseGuiOperationEvidence(row: GuiOperationEvidence): MachineOperation {
  const operation = MachineOperationSchema.parse(typeof row.operation === 'string' ? JSON.parse(row.operation) : row.operation);
  const { requestDigest, ...request } = operation, binding = operation.binding;
  const stored = [row.id, row.requestDigest, row.machineId, row.computerId, row.userId,
    row.workspaceId, Number(row.assignmentGeneration), Number(row.workspaceGeneration)];
  const parsed = [operation.id, requestDigest, binding.machineId, binding.computerId, binding.userId,
    binding.workspaceId, binding.assignmentGeneration, binding.workspaceGeneration];
  if (!isPublicGuiOperation(row) || operationDigest(request) !== requestDigest || JSON.stringify(stored) !== JSON.stringify(parsed)) {
    throw new Error('Public GUI operation evidence is unavailable');
  }

  return operation;
}
