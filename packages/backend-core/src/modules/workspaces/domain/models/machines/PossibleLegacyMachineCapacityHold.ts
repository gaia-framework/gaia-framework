import { z } from 'zod';
import { pendingCapacityUnavailable } from './MachineCapacityRegistration.js';
import { MachineOperationSchema, machineCapacitySpecDigest, operationDigest, type MachineOperation } from '@gaia-framework/workspace-machine-protocol';

/** SQL accepted intent is a possible writer, never physical inventory or a retirement observation. */
export interface PossibleLegacyMachineCapacityWriter {
  binding: MachineOperation['binding']; ensureOperationId: string; requestDigest: string; specDigest: string;
  cpuMillis: number; memoryBytes: number;
}
export interface PendingLegacyMachineCapacityCapture {
  registrationId: string; phase: 'pending'; admission: 'closed-prerequisites'; inventoryVerified: false;
  possibleSqlWriters: string; insertedHolds: string;
  heldGenerations: string; heldCpuMillis: string; heldMemoryBytes: string;
}

export function possibleLegacyMachineCapacityWriter(row: Readonly<Record<string, unknown>>,
  computerId: string): PossibleLegacyMachineCapacityWriter | null {
  if (row.operationVersion !== 1 || row.capacityReservationId !== null
    || row.capacityDispatchAuthority !== null || row.capacityRetirementProof !== null) throw pendingCapacityUnavailable('Legacy capacity source is unavailable');
  const operation = parseLegacyOperation(row.operation);
  const { requestDigest, ...unsigned } = operation;
  const b = operation.binding;
  const actual = [row.id, row.requestDigest, row.computerId, row.machineId, row.userId,
    row.assignmentGeneration, row.workspaceId, row.workspaceGeneration];
  const expected = [operation.id, requestDigest, b.computerId, b.machineId, b.userId,
    b.assignmentGeneration, b.workspaceId, b.workspaceGeneration];
  if (b.computerId !== computerId || JSON.stringify(actual) !== JSON.stringify(expected)
    || operationDigest(unsigned) !== requestDigest) throw pendingCapacityUnavailable('Legacy capacity source binding differs');
  if (operation.kind !== 'workspace.ensure') return null;
  assertPossibleLegacyMachineDemand(operation.spec.cpuMillis, operation.spec.memoryBytes);

  return { binding: b, ensureOperationId: operation.id, requestDigest, specDigest: machineCapacitySpecDigest(operation.spec),
    cpuMillis: operation.spec.cpuMillis, memoryBytes: operation.spec.memoryBytes };
}

function parseLegacyOperation(value: unknown): MachineOperation {
  try { return MachineOperationSchema.parse(typeof value === 'string' ? JSON.parse(value) : value); }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) throw pendingCapacityUnavailable('Legacy capacity source is unavailable');
    throw error;
  }
}

/** Original individual demands must be exactly representable before conversion; SUM remains arbitrary precision. */
export function assertPossibleLegacyMachineDemand(cpuMillis: number, memoryBytes: number): void {
  if (!Number.isSafeInteger(cpuMillis) || cpuMillis <= 0 || !Number.isSafeInteger(memoryBytes) || memoryBytes <= 0) {
    throw pendingCapacityUnavailable('Legacy capacity original demand is not an exact positive integer');
  }
  if (BigInt(cpuMillis) > 2147483647n || BigInt(memoryBytes) > 9223372036854775807n) {
    throw pendingCapacityUnavailable('Legacy capacity original demand exceeds its SQL column');
  }
}
