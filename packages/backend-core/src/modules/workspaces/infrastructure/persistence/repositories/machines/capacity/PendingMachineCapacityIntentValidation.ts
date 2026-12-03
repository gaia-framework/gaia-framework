import { CapacityEnsureOperationSchema, type CapacityEnsureOperation } from '@gaia-framework/workspace-machine-protocol';
import type { Knex } from 'knex';
import { capacityInteger } from '../../../../../domain/models/machines/MachineCapacityAuthority.js';
import { pendingCapacityUnavailable } from '../../../../../domain/models/machines/MachineCapacityRegistration.js';

export function jsonValue(value: unknown): unknown { return typeof value === 'string' ? JSON.parse(value) : value; }

export async function assertPreparedCapacityLink(trx: Knex.Transaction, row: Record<string, unknown>): Promise<CapacityEnsureOperation> {
  const operation = CapacityEnsureOperationSchema.parse(jsonValue(row.operation)), binding = operation.binding;
  const actual = [row.id, row.computerId, row.machineId, row.userId, row.assignmentGeneration, row.workspaceId,
    row.workspaceGeneration, row.requestDigest, row.capacityReservationId, row.state, row.capacityDispatchAuthority, row.capacityRetirementProof];
  const expected = [operation.id, binding.computerId, binding.machineId, binding.userId, binding.assignmentGeneration,
    binding.workspaceId, binding.workspaceGeneration, operation.requestDigest, operation.reservation.id, 'prepared', null, null];
  if (JSON.stringify(actual) !== JSON.stringify(expected) || typeof row.protectedAuthority !== 'string'
    || !row.protectedAuthority.startsWith('gcm2.')) throw pendingCapacityUnavailable('Prepared capacity intent differs');
  const hold = await trx('workspace_machine_capacity_reservations').where({ id: operation.reservation.id }).forUpdate().first();
  assertHold(operation, hold);

  return operation;
}

function assertHold(operation: CapacityEnsureOperation, hold: Record<string, unknown> | undefined): void {
  const b = operation.binding;
  if (!hold) throw pendingCapacityUnavailable('Capacity intent hold is missing');
  const actual = [hold.computerId, hold.machineId, hold.userId, hold.assignmentGeneration, hold.workspaceId, hold.writerGeneration,
    hold.policyId, hold.policyRevision, hold.ensureOperationId, hold.requestDigest, hold.specDigest, hold.origin, hold.accounting, hold.startPhase];
  const expected = [b.computerId, b.machineId, b.userId, b.assignmentGeneration, b.workspaceId, b.workspaceGeneration,
    operation.policy.id, operation.policy.revision, operation.reservation.ensureOperationId, operation.requestDigest,
    operation.specDigest, 'accepted-v2', 'held', 'pending'];
  if (JSON.stringify(actual) !== JSON.stringify(expected) || capacityInteger(hold.cpuMillis) !== BigInt(operation.spec.cpuMillis)
    || capacityInteger(hold.memoryBytes) !== BigInt(operation.spec.memoryBytes)) throw pendingCapacityUnavailable('Capacity intent hold differs');
}
