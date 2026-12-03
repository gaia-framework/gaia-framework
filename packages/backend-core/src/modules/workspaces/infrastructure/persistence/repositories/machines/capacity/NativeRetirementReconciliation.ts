import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import type { Knex } from 'knex';
import { ActiveCapacityRetirementOperationSchema, activeCapacityOperationDigest,
  type ActiveCapacityRetirementOperation } from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceLifecycleLease } from '../../../../../domain/models/WorkspaceLifecycleLease.js';
import { pendingCapacityUnavailable } from '../../../../../domain/models/machines/MachineCapacityRegistration.js';
import { WorkspaceNativeRetirementPendingError } from '../../../../../domain/errors/WorkspaceNativeRetirementPendingError.js';

type Row = Record<string, unknown>;
/** Caller holds Computer, current machine/route, workspace lease and complete current hold locks.
 * A new lifecycle fence or genuinely distinct target scope still requires all original admission checks. */
export async function assertNoCoveredUnresolvedNativeRetirement(trx: Knex.Transaction,
  requested: ActiveCapacityRetirementOperation, lease: WorkspaceLifecycleLease): Promise<void> {
  const binding = requested.binding;
  const rows: Row[] = await trx('workspace_machine_operations').where({ operationVersion: 3,
    computerId: binding.computerId, machineId: binding.machineId, userId: binding.userId,
    assignmentGeneration: binding.assignmentGeneration, workspaceId: binding.workspaceId })
    .whereIn('state', ['prepared', 'accepted', 'outcome_unknown'])
    .whereRaw("operation::jsonb ->> 'kind' IN ('workspace.stop','workspace.delete')")
    .orderBy('createdAt').orderBy('id').limit(65).forUpdate()
    .select('id', 'computerId', 'machineId', 'userId', 'assignmentGeneration', 'workspaceId', 'workspaceGeneration',
      'requestDigest', 'operationVersion', 'operation', 'state', 'lifecycleLeaseOwner', 'lifecycleLeaseGeneration');
  if (rows.length > 64) throw pendingCapacityUnavailable('Unresolved native retirement history requires explicit recovery');
  for (const row of rows) {
    const original = originalRetirement(row);
    if (!covers(original, requested)) continue;
    // Preserve an original in-flight caller's exact ID/lease idempotency. Never lend a new owner that lease.
    if (row.id === requested.id && row.state !== 'outcome_unknown' && row.lifecycleLeaseOwner === lease.owner
      && Number(row.lifecycleLeaseGeneration) === lease.generation && same(original, requested)) continue;
    throw new WorkspaceNativeRetirementPendingError(original.id, original.requestDigest,
      row.state as 'prepared' | 'accepted' | 'outcome_unknown');
  }
}

function originalRetirement(row: Row): ActiveCapacityRetirementOperation {
  const operation = ActiveCapacityRetirementOperationSchema.parse(typeof row.operation === 'string' ? JSON.parse(row.operation) : row.operation);
  const { requestDigest, ...request } = operation, binding = operation.binding;
  if (activeCapacityOperationDigest(request) !== requestDigest || !same([row.id, row.requestDigest, row.computerId, row.machineId,
    row.userId, Number(row.assignmentGeneration), row.workspaceId, Number(row.workspaceGeneration), Number(row.lifecycleLeaseGeneration)],
  [operation.id, requestDigest, binding.computerId, binding.machineId, binding.userId, binding.assignmentGeneration,
    binding.workspaceId, binding.workspaceGeneration, binding.workspaceGeneration])) throw pendingCapacityUnavailable('Original retirement SQL/JSON binding differs');
  return operation;
}

function covers(original: ActiveCapacityRetirementOperation, requested: ActiveCapacityRetirementOperation): boolean {
  if (original.fenceThroughGeneration < requested.fenceThroughGeneration
    || original.kind === 'workspace.stop' && requested.kind === 'workspace.delete') return false;
  // Every requested writer identity must already be in that original unresolved operation.
  // Empty scope is covered only by an original empty scope; released writers are not inferred from zero alone.
  if (requested.retirements.length === 0) return original.retirements.length === 0;
  return requested.retirements.every(target => original.retirements.some(prior => same(prior, target)));
}

function same(one: unknown, two: unknown): boolean {
  const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => compareOrdinalStrings(a, b))) : item);
  return canonical(one) === canonical(two);
}
