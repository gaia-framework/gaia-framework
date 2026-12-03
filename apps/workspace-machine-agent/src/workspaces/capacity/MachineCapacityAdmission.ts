import {
  CapacityEnsureOperationSchema, MachineAssignmentSchema, MachineCapacityPolicySchema,
  MachineCapacityReportSchema, capacityPolicyReference, machineCapacityPolicyDigest,
  type CapacityEnsureOperation, type MachineAssignment, type MachineCapacityPolicy,
  type MachineCapacityReport, type MachineOperation, PendingMachineCapacityHandoffSchema,
  pendingMachineCapacityReceipt, type PendingMachineCapacityHandoff,
} from '@gaia-framework/workspace-machine-protocol';
import type { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { PendingMachineCapacityPolicyStore, parsePendingMachineCapacityRecord, protectedCapacityPolicyChain, type ProtectedPendingMachineCapacityPolicy } from '../PendingMachineCapacityPolicyStore.js';
import { WorkspaceLifecycleError } from '../WorkspaceLifecycleContracts.js';

interface CapacityContext {
  machineId: string;
  configDigest: string;
  nativeCapacityPolicySha256?: string;
  total: { cpuMillis: number; memoryBytes: number };
}
interface ProtectedPolicy {
  version: 1;
  phase: 'pending-reconciliation' | 'active';
  policy: MachineCapacityPolicy;
  policyDigest: string;
  inventoryWatermark: string;
}

/** Protected policy admission under the existing installation locks.
 * A certified V3 connection owns reconciliation, activation and active workspace operations.
 */
export class MachineCapacityAdmission {
  private installationUncertain = false;

  constructor(private readonly state: ProtectedStateDirectory, private readonly context: CapacityContext) {}

  async installPending(input: PendingMachineCapacityHandoff, assignment: MachineAssignment, assertCurrent: () => void) {
    const handoff = PendingMachineCapacityHandoffSchema.parse(input);
    if (this.installationUncertain) throw unavailable();
    try {
      this.assertContext(handoff.policy, assignment);
      assertCurrent();
      await new PendingMachineCapacityPolicyStore(this.state).install(handoff, assertCurrent);
      return pendingMachineCapacityReceipt(handoff);
    } catch (error) {
      this.installationUncertain = true;
      throw error;
    }
  }

  /** Observe prerequisites under the original pending namespace, without minting a watermark or activation. */
  async verifyPendingPrerequisites(input: PendingMachineCapacityHandoff, assignment: MachineAssignment,
    assertCurrent: () => void, observe: () => Promise<void>): Promise<void> {
    const handoff = PendingMachineCapacityHandoffSchema.parse(input);
    this.assertContext(handoff.policy, assignment);
    assertCurrent();
    if (this.installationUncertain) throw unavailable();
    const observed = await this.state.readExistingDirectory('machine-capacity', async (names, readRecord) => {
      const original = new Map<string, string>();
      for (const name of names) original.set(name, await readRecord(name));
      const record = names.length === 1 && names[0] === 'policy.json'
        ? this.parseRecord(original.get('policy.json')!, assignment) : protectedCapacityPolicyChain(original).current;
      if (record.version !== 2 || JSON.stringify(record.handoff) !== JSON.stringify(handoff)) throw unavailable();
      this.assertContext(record.handoff.policy, assignment);
      assertCurrent();
      await observe();
      assertCurrent();
      for (const [name, raw] of original) if (await readRecord(name) !== raw) throw unavailable();
      assertCurrent();
      return true;
    });
    assertCurrent();
    if (observed !== true) throw unavailable();
  }

  async assertLegacyEnsure(operation: MachineOperation, assignment: MachineAssignment): Promise<void> {
    if (operation.kind !== 'workspace.ensure') return; // Reconciliation must remain available, even for malformed policy state.
    if (this.context.nativeCapacityPolicySha256 !== undefined) throw unavailable();
    const policy = await this.read(assignment);
    if (policy) throw unavailable();
  }

  async assertLegacyCapacity(): Promise<void> {
    if (this.context.nativeCapacityPolicySha256 !== undefined || await this.read()) throw unavailable();
  }

  /** Even a well-formed v2 request cannot turn registration labels into admission authority. */
  async assertCapacityEnsure(input: CapacityEnsureOperation, assignment: MachineAssignment): Promise<never> {
    CapacityEnsureOperationSchema.parse(input);
    await this.read(assignment);
    throw unavailable(); // The certified V3 route admits active operations against their original SQL reservations.
  }

  async report(assignment: MachineAssignment, netFree: { cpuMillis: number; memoryBytes: number }
    | (() => Promise<{ cpuMillis: number; memoryBytes: number }>)): Promise<MachineCapacityReport | undefined> {
    const record = await this.read(assignment);
    if (!record) return undefined;
    if (record.version === 2) throw unavailable(); // Pending closure is not a reconciled report or watermark.
    const observed = typeof netFree === 'function' ? await netFree() : netFree;
    if (JSON.stringify(await this.read(assignment)) !== JSON.stringify(record)) throw unavailable();

    return MachineCapacityReportSchema.parse({ version: 1, assignment, policy: capacityPolicyReference(record.policy),
      total: record.policy.total, netFree: observed, phase: record.phase, inventoryWatermark: record.inventoryWatermark,
      admission: 'closed-prerequisites' });
  }

  private async read(assignment?: MachineAssignment): Promise<ProtectedPolicy | ProtectedPendingMachineCapacityPolicy | undefined> {
    if (this.installationUncertain) throw unavailable();
    return this.state.readExistingDirectory('machine-capacity', async (names, readRecord) => {
      if (names.length === 1 && names[0] === 'policy.json') return this.parseRecord(await readRecord('policy.json'), assignment);
      const rows = new Map<string, string>();
      for (const name of names) rows.set(name, await readRecord(name));
      const record = protectedCapacityPolicyChain(rows).current;
      this.assertContext(record.handoff.policy, assignment);
      return record;
    });
  }

  private parseRecord(contents: string, assignment?: MachineAssignment): ProtectedPolicy | ProtectedPendingMachineCapacityPolicy {
    try {
      if ((JSON.parse(contents) as { version?: unknown }).version === 2) {
        const pending = parsePendingMachineCapacityRecord(contents);
        this.assertContext(pending.handoff.policy, assignment);
        return pending;
      }
      const fields = exactObject(JSON.parse(contents) as unknown, ['version', 'phase', 'policy', 'policyDigest', 'inventoryWatermark']);
      if (fields.version !== 1 || !['pending-reconciliation', 'active'].includes(String(fields.phase))) throw unavailable();
      const policy = MachineCapacityPolicySchema.parse(fields.policy);
      this.assertContext(policy, assignment);
      if (!digest(fields.policyDigest) || fields.policyDigest !== machineCapacityPolicyDigest(policy)
        || !digest(fields.inventoryWatermark)) throw unavailable();
      return { version: 1, phase: fields.phase as ProtectedPolicy['phase'], policy,
        policyDigest: fields.policyDigest, inventoryWatermark: fields.inventoryWatermark };
    } catch { throw unavailable(); }
  }

  private assertContext(policy: MachineCapacityPolicy, assignment?: MachineAssignment): void {
    if (policy.assignment.machineId !== this.context.machineId || policy.configDigest !== this.context.configDigest
      || policy.total.cpuMillis !== this.context.total.cpuMillis || policy.total.memoryBytes !== this.context.total.memoryBytes) throw unavailable();
    if (assignment && JSON.stringify(MachineAssignmentSchema.parse(assignment)) !== JSON.stringify(policy.assignment)) throw unavailable();
  }
}

function unavailable(): WorkspaceLifecycleError { return new WorkspaceLifecycleError('capacity_unavailable'); }

function digest(value: unknown): value is string { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value); }

function exactObject(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable();
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || keys.some(key => !Object.hasOwn(result, key))) throw unavailable();
  return result;
}
