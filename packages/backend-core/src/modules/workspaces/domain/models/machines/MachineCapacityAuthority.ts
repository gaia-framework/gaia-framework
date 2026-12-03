/** Closed SQL prerequisite only. No function here reserves, activates or releases capacity. */
export interface MachineCapacityAccounting {
  heldGenerations: bigint;
  cpuMillis: bigint;
  memoryBytes: bigint;
}

export interface MachineCapacityBoundary {
  policyPresent: boolean;
  statePresent: boolean;
  accounting: MachineCapacityAccounting;
}

/** PostgreSQL COUNT/SUM decimal values never pass through lossy Number conversion. */
export function capacityInteger(value: unknown): bigint {
  if (typeof value === 'bigint' && value >= 0n) return value;
  if (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)) return BigInt(value);
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  throw new Error('Invalid exact machine capacity aggregate');
}

export function capacityAccounting(row: { heldGenerations: unknown; cpuMillis: unknown; memoryBytes: unknown }): MachineCapacityAccounting {
  const result = { heldGenerations: capacityInteger(row.heldGenerations), cpuMillis: capacityInteger(row.cpuMillis),
    memoryBytes: capacityInteger(row.memoryBytes) };
  const empty = result.heldGenerations === 0n;
  if (empty !== (result.cpuMillis === 0n) || empty !== (result.memoryBytes === 0n)) {
    throw new Error('Inconsistent machine capacity aggregate');
  }
  return result;
}

/** Any persisted closure/history belongs to the Computer, across machine/policy/epoch changes. */
export function assertLegacyCapacityEnsureAllowed(kind: string, boundary: MachineCapacityBoundary): void {
  if (kind !== 'workspace.ensure') return;
  if (boundary.policyPresent || boundary.statePresent || boundary.accounting.heldGenerations > 0n) {
    throw new Error('Machine capacity prerequisites are closed');
  }
}
