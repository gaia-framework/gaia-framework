import {
  PendingMachineCapacityHandoffSchema, type PendingMachineCapacityHandoff, activeCapacityValueDigest,
  type NativeInitialArmDisposition,
} from '@gaia-framework/workspace-machine-protocol';
import type { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { assertCompletedInitialArmRecovery } from '../maintenance/native-capacity/MachineInitialArmRecoveryRecords.js';
import { completeMachineForwardRecoveryFile } from '../maintenance/native-capacity/MachineInitialArmRecoveryFiles.js';
import { join } from 'node:path';

export interface ProtectedPendingMachineCapacityPolicy {
  version: 2; phase: 'pending-unreconciled'; handoff: PendingMachineCapacityHandoff;
}

export function pendingMachineCapacityRecord(handoff: PendingMachineCapacityHandoff): string {
  return JSON.stringify({ version: 2, phase: 'pending-unreconciled', handoff: PendingMachineCapacityHandoffSchema.parse(handoff) });
}

export function parsePendingMachineCapacityRecord(contents: string): ProtectedPendingMachineCapacityPolicy {
  const value: unknown = JSON.parse(contents);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Pending capacity record is invalid');
  const row = value as Record<string, unknown>;
  if (row.version !== 2 || row.phase !== 'pending-unreconciled' || Object.keys(row).length !== 3) throw new Error('Pending capacity record is invalid');
  const handoff = PendingMachineCapacityHandoffSchema.parse(row.handoff);
  if (contents !== pendingMachineCapacityRecord(handoff)) throw new Error('Pending capacity original bytes differ');

  return { version: 2, phase: 'pending-unreconciled', handoff };
}

/** Invoked only while the installation owns exclusive operations.lock. Never replaces or refunds state. */
export class PendingMachineCapacityPolicyStore {
  constructor(private readonly state: ProtectedStateDirectory) {}

  async install(handoff: PendingMachineCapacityHandoff, assertCurrent: () => void): Promise<void> {
    if (handoff.initialDisposition) return this.installDisposition(handoff, assertCurrent);
    const expected = pendingMachineCapacityRecord(handoff);
    const existing = await this.state.readExistingDirectory('machine-capacity', async (names, readRecord) => {
      if (names.length !== 1 || names[0] !== 'policy.json') throw new Error('Pending capacity namespace differs');
      return readRecord('policy.json');
    });
    assertCurrent();
    if (existing !== undefined && existing !== expected) throw new Error('Pending capacity immutable approval conflict');
    if (existing === undefined) await this.state.createNewNamespaceRecord('machine-capacity', 'policy.json', expected);
    assertCurrent();
    await this.state.syncExistingRecord('machine-capacity', 'policy.json', expected);
    assertCurrent();
  }

  private async installDisposition(handoff: PendingMachineCapacityHandoff, assertCurrent: () => void): Promise<void> {
    const disposition = handoff.initialDisposition!;
    await assertCompletedInitialArmRecovery(disposition);
    assertCurrent();
    const name = 'recovery-' + disposition.recoveryId + '.json', expected = pendingMachineCapacityRecord(handoff);
    const read = () => this.state.readExistingDirectory('machine-capacity', async (names, record) => {
      const rows = new Map<string, string>();
      for (const name of names) {
        rows.set(name, await record(name));
      }
      return rows;
    });
    const before = await read();
    assertCurrent();
    if (!before || before.size > 2 || !before.has('policy.json')) throw new Error('Original initial capacity policy is unavailable');
    const original = parsePendingMachineCapacityRecord(before.get('policy.json')!);
    if (original.handoff.initialDisposition || activeCapacityValueDigest(original.handoff.policy) !== activeCapacityValueDigest(disposition.priorPolicy)) {
      throw new Error('Initial capacity disposition original policy differs');
    }
    if (before.has(name) && !expected.startsWith(before.get(name)!) || before.size === 2 && !before.has(name)) throw new Error('Initial capacity disposition history differs');
    await completeMachineForwardRecoveryFile(join(this.state.root, 'machine-capacity', name), expected);
    assertCurrent();
    const after = await read();
    if (after?.size !== 2 || after.get('policy.json') !== before.get('policy.json') || after.get(name) !== expected) {
      throw new Error('Initial capacity disposition publication changed');
    }
    protectedCapacityPolicyChain(after);
    assertCurrent();
  }
}

/** Initial immutable policy only. Other histories require their independent, unshipped authority owners. */
export function protectedCapacityPolicyChain(rows: ReadonlyMap<string, string>) {
  if (rows.size < 1 || rows.size > 2 || !rows.has('policy.json')) throw new Error('Unsupported native pending policy history');
  const original = parsePendingMachineCapacityRecord(rows.get('policy.json')!);
  if (original.handoff.version !== 1 || original.handoff.initialDisposition) throw new Error('Unsupported native pending policy history');
  if (rows.size === 1) return { current: original, policies: [original.handoff.policy], dispositions: [] as NativeInitialArmDisposition[] };
  const name = [...rows.keys()].find(value => value !== 'policy.json')!;
  const current = parsePendingMachineCapacityRecord(rows.get(name)!), disposition = current.handoff.initialDisposition;
  if (!disposition || name !== 'recovery-' + disposition.recoveryId + '.json'
    || activeCapacityValueDigest(original.handoff.policy) !== activeCapacityValueDigest(disposition.priorPolicy)
    || activeCapacityValueDigest(current.handoff.policy) !== activeCapacityValueDigest(disposition.nextPolicy)) {
    throw new Error('Unsupported initial native disposition history');
  }

  return { current, policies: [original.handoff.policy, current.handoff.policy], dispositions: [disposition] };
}
