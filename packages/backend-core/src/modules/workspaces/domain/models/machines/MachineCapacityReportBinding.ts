import { MachineCapacityPolicySchema, MachineCapacityReportSchema, capacityPolicyReference,
  machineCapacityPolicyDigest, type MachineCapacityReport } from '@gaia-framework/workspace-machine-protocol';
import { ClosedMachineCapacityReportUnavailableError } from '../../errors/ClosedMachineCapacityReportUnavailableError.js';
import type { ExecutionMachineIdentity } from './ExecutionMachineIdentity.js';

interface PolicyRow {
  id: string; revision: number; computerId: string; machineId: string; userId: string; assignmentGeneration: number;
  policy: unknown; digest: string; configDigest: string; approvedSpecDigest: string;
  profileId: string; profileRevision: string; cpuMillis: number; memoryBytes: string | number;
}
interface StateRow {
  computerId: string; machineId: string; userId: string; assignmentGeneration: number;
  policyId: string; policyRevision: number; phase: string; inventoryWatermark: string;
}

/** An observation matches an independently persisted closed tuple; it is not registration or admission. */
export function assertClosedCapacityReportBinding(machine: ExecutionMachineIdentity, input: MachineCapacityReport,
  row: PolicyRow | undefined, state: StateRow | undefined): void {
  if (!row || !state) throw unavailable();
  const report = MachineCapacityReportSchema.parse(input);
  const policy = closedPolicy(row.policy);
  assertOwner(machine, policy.assignment);
  assertOwner(machine, report.assignment);
  assertOwner(machine, row);
  assertOwner(machine, state);
  assertPolicyIdentity(row, state, policy);
  assertPolicyColumns(row, policy);
  assertReportTuple(report, policy, state);
}

function assertPolicyIdentity(row: PolicyRow, state: StateRow, policy: ReturnType<typeof MachineCapacityPolicySchema.parse>): void {
  if (row.id !== policy.id || Number(row.revision) !== policy.revision || row.digest !== machineCapacityPolicyDigest(policy)
    || state.policyId !== policy.id || Number(state.policyRevision) !== policy.revision) throw unavailable();
}

function assertReportTuple(report: MachineCapacityReport, policy: ReturnType<typeof MachineCapacityPolicySchema.parse>, state: StateRow): void {
  if (JSON.stringify(report.policy) !== JSON.stringify(capacityPolicyReference(policy))
    || JSON.stringify(report.total) !== JSON.stringify(policy.total) || report.inventoryWatermark !== state.inventoryWatermark) throw unavailable();
  if (state.phase !== 'pending' && state.phase !== 'active') throw unavailable();
  const phase = state.phase === 'pending' ? 'pending-reconciliation' : 'active';
  if (report.phase !== phase) throw unavailable();
}

function assertOwner(machine: ExecutionMachineIdentity, value: { machineId: string; computerId: string; userId: string; assignmentGeneration: number }): void {
  if (value.machineId !== machine.id || value.computerId !== machine.computerId || value.userId !== machine.userId
    || Number(value.assignmentGeneration) !== machine.assignmentGeneration) throw unavailable();
}

function assertPolicyColumns(row: PolicyRow, policy: ReturnType<typeof MachineCapacityPolicySchema.parse>): void {
  if (row.configDigest !== policy.configDigest || row.approvedSpecDigest !== policy.approvedSpecDigest
    || row.profileId !== policy.placement.profileId || row.profileRevision !== policy.placement.profileRevision
    || Number(row.cpuMillis) !== policy.total.cpuMillis || !sameMemory(row.memoryBytes, policy.total.memoryBytes)) throw unavailable();
}

function closedPolicy(value: unknown): ReturnType<typeof MachineCapacityPolicySchema.parse> {
  let decoded = value;
  if (typeof value === 'string') {
    try { decoded = JSON.parse(value) as unknown; } catch { throw unavailable(); }
  }
  const parsed = MachineCapacityPolicySchema.safeParse(decoded);
  if (!parsed.success) throw unavailable();

  return parsed.data;
}

function sameMemory(value: unknown, expected: number): boolean {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value === expected;
  return typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) && BigInt(value) === BigInt(expected);
}

function unavailable(): ClosedMachineCapacityReportUnavailableError { return new ClosedMachineCapacityReportUnavailableError(); }
