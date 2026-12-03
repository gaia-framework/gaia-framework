import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { assertDisposedInitialNativeArm, initialArmDispositionForActivation } from './InitialNativeArmDisposition.js';
import { NativeReadOnlySoftwareObservation } from './NativeReadOnlySoftwareObservation.js';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  MachineAssignmentSchema, MachineOperationSchema, WorkspaceBindingSchema, machineCapacitySpecDigest,
  type MachineAssignment, CapacityChallengeHeaderSchema,
  ActiveCapacityHeldWriterSchema, activeCapacityHeldSetDigest, assertActiveCapacityHeldSet,
  activeCapacityValueDigest, type CapacityChallengeHeader, type ActiveCapacityHeldWriter,
  type ActiveCapacityOperation, nativeCapacityPhaseName, nativeCapacityPhaseBytes,
  MachineCapacityReconciliationSchema, MachineCapacityArmSchema,
  assertActiveCapacityRetirement, machineCapacityPolicyDigest, type MachineCapacityPolicy,
} from '@gaia-framework/workspace-machine-protocol';
import { machineAgentConfigDigest } from '../../config/MachineAgentConfig.js';
import { MachineIdentity } from '../../identity/MachineIdentity.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import type { VerifiedDataDisk } from '../../storage/RetainedDataDisk.js';
import { protectedCapacityPolicyChain } from '../PendingMachineCapacityPolicyStore.js';
import { ProtectedMachineCapacitySnapshot, type ProtectedCapacityHistoryCut } from '../ProtectedMachineCapacitySnapshot.js';
import { parseStoredManagedWorkspace } from '../ProtectedWorkspaceStore.js';
import { assertMaintenanceAdmissionFence } from '../../maintenance/activation/MachineMaintenanceIdle.js';
import type { ManagedWorkspace } from '../WorkspaceLifecycleContracts.js';
import { assertOriginalNativeCapacityPhaseMember, readOriginalNativeCapacityPhaseFamily } from '../ProtectedMachineCapacityActivationStore.js';
import { parseAnyStoredMachineOperationRecord, type OperationRecord, type ActiveOperationRecord } from '../../operations/OperationJournal.js';
import {
  assertActiveLinuxMachineCapacityConfinement, assertOriginalLinuxMachineCapacityConfinement, assertOriginalMachineCapacityDomain,
  assertOriginalNativeContainerInventory, assertOriginalNativeWorkloadScopes,
  type OriginalLinuxMachineCapacityConfinement, type OriginalNativeContainerInventory,
  type OriginalNativeWorkloadScopes, assertOriginalOwnedCapacityActors,
  withOriginalNativeContainerInventory,
  withOriginalNativeWorkloadScopes, OriginalMachineCapacityDomain,
} from '../LinuxMachineCapacityConfinement.js';
import { originalActiveCapacitySourceContext, assertOriginalActiveCapacityOperation, markInitialCapacitySourceTiming,
  type OriginalActiveMachineCapacityGeneration } from './NativeClosedMachineCapacityReconciliation.js';
import { assertOriginalNativeCapacityPhaseReceiptInDomain, type OriginalNativeCapacityPhaseReceipt } from '../ProtectedMachineCapacityActivationStore.js';
function validateReceipt(name: string, bytes: string, assignment: MachineAssignment): void {
  const row = JSON.parse(bytes) as Record<string, unknown>, binding = WorkspaceBindingSchema.parse(row.binding);
  assertSameAssignment(binding, assignment);
  if (name !== `${binding.workspaceId}-${binding.workspaceGeneration}.json` || !Array.isArray(row.stopped)
    || typeof row.observedAt !== 'string' || !Number.isFinite(Date.parse(row.observedAt))) throw unavailable();
  for (const item of row.stopped as Array<Record<string, unknown>>) validateStoppedResource(item);
}

function validateStoppedResource(item: Record<string, unknown>): void {
  if (!/^[a-f0-9]{64}$/.test(String(item.id)) || !['supervisor', 'workload'].includes(String(item.role))
    || item.pid !== 0 || !Number.isInteger(item.exitCode) || Number(item.exitCode) < 0 || Number(item.exitCode) > 255) throw unavailable();
}

function validateFence(name: string, bytes: string, assignment: MachineAssignment): void {
  const value = JSON.parse(bytes) as Record<string, unknown>, binding = WorkspaceBindingSchema.parse(value.binding);
  if (Object.keys(value).length !== 2 || typeof value.deleted !== 'boolean' || workspaceName(name) !== binding.workspaceId) throw unavailable();
  assertSameAssignment(binding, assignment);
}

function validateWorkspace(name: string, bytes: string, operations: ReadonlyMap<string, string>, fences: ReadonlyMap<string, string>,
  receipts: ReadonlyMap<string, string>, assignment: MachineAssignment): void {
  const workspace = parseStoredManagedWorkspace(bytes, workspaceName(name)), operation = operations.get(workspace.operationId + '.json');
  if (!operation) throw unavailable();
  const original = MachineOperationSchema.parse((JSON.parse(operation) as { operation: unknown }).operation);
  if (original.kind !== 'workspace.ensure' || machineCapacitySpecDigest(original.spec) !== machineCapacitySpecDigest(workspace.spec)) throw unavailable();
  assertSame(original.binding, workspace.binding);
  if (!['stopped', 'deleted'].includes(workspace.state)) return;
  if (!fences.has(name) || !receipts.has(`${workspace.binding.workspaceId}-${workspace.binding.workspaceGeneration}.json`)) throw unavailable();
  assertMaintenanceAdmissionFence(workspace, JSON.parse(fences.get(name)!) as Record<string, unknown>, assignment);
}

function workspaceName(name: string): string {
  if (!/^[a-f0-9-]{36}\.json$/i.test(name)) {
  throw unavailable();
}
return name.slice(0, -5);
}

function mountIdentity(value: VerifiedDataDisk): unknown {
  return { mountpoint: value.mountpoint, filesystemUuid: value.filesystemUuid, mountId: value.mountId, device: value.device };
}

function assertSameAssignment(actual: MachineAssignment, expected: MachineAssignment): void {
  if (!Object.entries(expected).every(([key, value]) => actual[key as keyof MachineAssignment] === value)) throw unavailable();
}

function assertSame(left: unknown, right: unknown): void {
  if (canonical(left) !== canonical(right)) throw unavailable();
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => compareOrdinalStrings(left, right))) : item);
}

function hash(value: unknown): string { return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex'); }

function unavailable(): Error { return new Error('Native protected capacity reconciliation source differs'); }


export interface ActiveProtectedCapacitySourceData {
  readonly assignment: MachineAssignment; readonly workspaces: readonly ManagedWorkspace[];
  readonly operations: readonly (OperationRecord | ActiveOperationRecord)[];
  readonly protectedSourceSha256: string; readonly protectedInvariantSha256: string; readonly completeWriterInventorySha256: string;
  /** Only the bounded SAME current-family receipts; all historical members are streamed and committed below. */
  readonly phaseRows: readonly Readonly<{ name: string; bytes: string }>[];
  readonly history: Readonly<{ files: string; bytes: string; phaseFamilies: string; sourceCutSha256: string }>;
}
const activationSourceAudits = new WeakMap<NativeActivationSourceAudit, {
  current: OriginalLinuxMachineCapacityConfinement; assertCurrent: () => void; observation?: NativeReadOnlySoftwareObservation;
}>();

/** One read-only source observation. Only this fixed collector can issue its private audit. */
export class NativeActivationSourceAudit {
  private constructor() {}

  static async #observe<T>(current: OriginalLinuxMachineCapacityConfinement, assertCurrent: () => void,
    collect: (audit?: NativeActivationSourceAudit) => Promise<T>, timingAttempt?: object): Promise<T> {
    assertCurrent();
    if (current.installation.version === 1) {
      // Each activation/operation observation owns only this native loan and async chain.
      // Independent admitted operations retain their original shared locks and effects.
      // No effect/authority or release-tree code/template read can consume intermediate DATA.
      // Host-side writes are not excluded: the full post-boundary MUST succeed before data escapes.
      let entry = true;
      return NativeReadOnlySoftwareObservation.collect(current, async () => {
        if (timingAttempt) markInitialCapacitySourceTiming(timingAttempt, entry ? 'entry' : 'exit');
        await assertOriginalLinuxMachineCapacityConfinement(current);
        assertCurrent();
        entry = false;
      }, async observation => {
        const audit = new NativeActivationSourceAudit();
        activationSourceAudits.set(audit, { current, assertCurrent, observation });
        try {
          const result = await collect(audit);
          assertCurrent();
          return result;
        }
        finally { activationSourceAudits.delete(audit); }
      });
    }
    if (timingAttempt) markInitialCapacitySourceTiming(timingAttempt, 'entry');
    await assertOriginalLinuxMachineCapacityConfinement(current);
    assertCurrent();
    const audit = new NativeActivationSourceAudit();
    activationSourceAudits.set(audit, { current, assertCurrent });
    let result: T;
    try {
      result = await collect(audit);
    } finally {
      activationSourceAudits.delete(audit);
    }
    if (timingAttempt) markInitialCapacitySourceTiming(timingAttempt, 'exit');
    await assertOriginalLinuxMachineCapacityConfinement(current);
    assertCurrent();

    return result;
  }

  /** Each side of a workspace mutation gets its own complete observation. The effect never holds an audit. */
  static async readOperation(current: OriginalLinuxMachineCapacityConfinement, generation: OriginalActiveMachineCapacityGeneration,
    operation: ActiveCapacityOperation): Promise<void> {
    const assertCurrent = () => assertOriginalActiveCapacityOperation(generation, operation);
    await this.#observe(current, assertCurrent, audit => withOriginalNativeContainerInventory(current, inventory =>
      withOriginalNativeWorkloadScopes(current, inventory, async scopes => {
        await OriginalActiveProtectedCapacitySource.captureForOperation(current, generation, operation, inventory, scopes, assertCurrent, audit);
      }, audit), audit));
  }

  static async read(current: OriginalLinuxMachineCapacityConfinement, attempt: { domain?: OriginalMachineCapacityDomain }, header: CapacityChallengeHeader,
    held: readonly ActiveCapacityHeldWriter[], receipts: readonly OriginalNativeCapacityPhaseReceipt[],
    expectedInvariant: string | undefined, assertCurrent: () => void): Promise<ActiveProtectedCapacitySourceData> {
    return this.#observe(current, assertCurrent, async audit => {
      markInitialCapacitySourceTiming(attempt, 'inventory');
      if (!attempt.domain) attempt.domain = await OriginalMachineCapacityDomain.retain(current, audit);
      const domain = attempt.domain;
      await assertOriginalMachineCapacityDomain(domain, current, audit);
      assertCurrent();
      return withOriginalNativeContainerInventory(current, inventory => withOriginalNativeWorkloadScopes(current, inventory, async scopes => {
        const source = await OriginalActiveProtectedCapacitySource.capture(current, domain, header, held, inventory, scopes, assertCurrent, receipts, audit);
        const observed = source.data;
        const expected = receipts.map(receipt => ({ name: nativeCapacityPhaseName(receipt.record), bytes: nativeCapacityPhaseBytes(receipt.record).toString('utf8') }));
        const sort = (rows: readonly { name: string; bytes: string }[]) => [...rows].sort((a, b) => compareOrdinalStrings(a.name, b.name));
        if (activeCapacityValueDigest(sort(observed.phaseRows)) !== activeCapacityValueDigest(sort(expected))
          || expectedInvariant !== undefined && expectedInvariant !== observed.protectedInvariantSha256) throw unavailable();
        for (const receipt of receipts) await assertOriginalNativeCapacityPhaseReceiptInDomain(receipt, current, domain, audit);
        assertCurrent();
        return observed;
      }, audit), audit);
    }, attempt);
  }
}

export function assertCurrentNativeActivationSourceAudit(audit: NativeActivationSourceAudit, current: OriginalLinuxMachineCapacityConfinement): void {
  const owner = activationSourceAudits.get(audit);
  if (!owner || owner.current !== current) throw unavailable();
  owner.observation?.assert(current);
  assertActiveLinuxMachineCapacityConfinement(current); // Genuine live native loan and original deadline.
  owner.assertCurrent(); // Original physical session and its challenge deadline.
}
interface ActiveProtectedSourceOwner {
  readonly current: OriginalLinuxMachineCapacityConfinement; readonly domain: OriginalMachineCapacityDomain;
  readonly snapshot: ProtectedMachineCapacitySnapshot; readonly containers: OriginalNativeContainerInventory;
  readonly scopes: OriginalNativeWorkloadScopes; readonly audit?: NativeActivationSourceAudit; data?: ActiveProtectedCapacitySourceData;
  close?: Promise<void>; closeReturned: boolean; first?: { actual: unknown };
}
const activeProtectedSources = new WeakMap<OriginalActiveProtectedCapacitySource, ActiveProtectedSourceOwner>();
const retainedActiveProtectedSources = new Set<ActiveProtectedSourceOwner>();
/** A private actual bounded observation with positive original FD closure, never a serialized execution grant. */
export class OriginalActiveProtectedCapacitySource {
  private constructor() {}

  static async capture(current: OriginalLinuxMachineCapacityConfinement, domain: OriginalMachineCapacityDomain,
    input: CapacityChallengeHeader, rows: readonly ActiveCapacityHeldWriter[], containers: OriginalNativeContainerInventory,
    scopes: OriginalNativeWorkloadScopes, assertCurrent: () => void,
    receipts: readonly OriginalNativeCapacityPhaseReceipt[] = [], audit?: NativeActivationSourceAudit): Promise<OriginalActiveProtectedCapacitySource> {
    await assertOriginalMachineCapacityDomain(domain, current, audit);
    assertCurrent();
    await assertOriginalNativeWorkloadScopes(scopes, current, containers, audit);
    assertCurrent();
    const header = CapacityChallengeHeaderSchema.parse(input), held = rows.map(row => ActiveCapacityHeldWriterSchema.parse(row)),
      config = current.configuration, service = current.installation;
    assertActiveCapacityHeldSet(header.policy, held);
    if (held.length !== header.rowCount || activeCapacityHeldSetDigest(held) !== header.heldSetSha256
      || Buffer.byteLength(JSON.stringify(held)) !== header.aggregateBytes || header.policy.configDigest !== machineAgentConfigDigest(config)
      || canonical(header.policy.total) !== canonical(config.capacity) || canonical(header.policy.assignment) !== canonical(service.assignment)) throw unavailable();

    return this.observeSnapshot(current, domain, header, held, containers, scopes, assertCurrent, receipts, audit);
  }

  static async captureForOperation(current: OriginalLinuxMachineCapacityConfinement,
    generation: OriginalActiveMachineCapacityGeneration, operation: ActiveCapacityOperation, containers: OriginalNativeContainerInventory,
    scopes: OriginalNativeWorkloadScopes, assertCurrent: () => void, audit?: NativeActivationSourceAudit): Promise<OriginalActiveProtectedCapacitySource> {
    assertOriginalActiveCapacityOperation(generation, operation);
    const context = originalActiveCapacitySourceContext(generation);
    await assertOriginalMachineCapacityDomain(context.domain, current, audit);
    assertCurrent();
    assertOriginalActiveCapacityOperation(generation, operation);
    const loan = await this.observeSnapshot(current, context.domain, context.header, context.rows, containers, scopes, assertCurrent, context.receipts, audit);
    const expected = context.receipts.map(receipt => ({ name: nativeCapacityPhaseName(receipt.record), bytes: nativeCapacityPhaseBytes(receipt.record).toString('utf8') }));
    const sort = (rows: readonly { name: string; bytes: string }[]) => [...rows].sort((a, b) => compareOrdinalStrings(a.name, b.name));
    if (activeCapacityValueDigest(sort(loan.data.phaseRows)) !== activeCapacityValueDigest(sort(expected))) throw unavailable();
    for (const receipt of context.receipts) {
      await assertOriginalNativeCapacityPhaseReceiptInDomain(receipt, current, context.domain, audit);
      assertOriginalActiveCapacityOperation(generation, operation);
      assertCurrent();
    }

    return loan;
  }

  private static async observeSnapshot(current: OriginalLinuxMachineCapacityConfinement, domain: OriginalMachineCapacityDomain,
    header: CapacityChallengeHeader, held: readonly ActiveCapacityHeldWriter[], containers: OriginalNativeContainerInventory,
    scopes: OriginalNativeWorkloadScopes, assertCurrent: () => void,
    receipts: readonly OriginalNativeCapacityPhaseReceipt[], audit?: NativeActivationSourceAudit): Promise<OriginalActiveProtectedCapacitySource> {
    const owner: ActiveProtectedSourceOwner = { current, domain, snapshot: new ProtectedMachineCapacitySnapshot(), containers, scopes, audit, closeReturned: false };
    retainedActiveProtectedSources.add(owner);
    try {
      owner.data = await captureActiveProtectedSource(owner, header, held, assertCurrent, receipts);
      assertCurrent();
      await owner.snapshot.verify();
      assertCurrent();
      await assertOriginalNativeWorkloadScopes(scopes, current, containers, audit);
      assertCurrent();
    } catch (error) { owner.first ??= { actual: error }; }
    owner.close ??= owner.snapshot.close();
    try {
      await owner.close;
      owner.closeReturned = true;
    }
    catch (error) { owner.first ??= { actual: error }; }
    if (!owner.closeReturned) {
      // A rejected original close is not a receipt. Keep this original scope/work held, never open a replacement.
      await new Promise<never>(() => {});
    }
    retainedActiveProtectedSources.delete(owner);
    if (owner.first) throw owner.first.actual;
    await assertOriginalMachineCapacityDomain(domain, current, audit);
    assertCurrent();
    await assertOriginalNativeContainerInventory(containers, current, audit);
    assertCurrent();
    const loan = new OriginalActiveProtectedCapacitySource();
    activeProtectedSources.set(loan, owner);
    Object.freeze(loan);
    return loan;
  }

  get data(): ActiveProtectedCapacitySourceData {
    const owner = activeProtectedSources.get(this);
    if (!owner || owner.first || !owner.closeReturned || !owner.data) throw unavailable();
    assertActiveLinuxMachineCapacityConfinement(owner.current); // SAME private live native observation and unchanged original eligibility clock.
    return structuredClone(owner.data);
  }
}

export async function assertOriginalActiveProtectedCapacitySource(loan: OriginalActiveProtectedCapacitySource,
  current: OriginalLinuxMachineCapacityConfinement, domain: OriginalMachineCapacityDomain): Promise<void> {
  const owner = activeProtectedSources.get(loan);
  if (!owner?.closeReturned || owner.current !== current || owner.domain !== domain || owner.first || !owner.data) throw unavailable();
  await assertOriginalMachineCapacityDomain(domain, current);
  await assertOriginalNativeWorkloadScopes(owner.scopes, current, owner.containers);
}

async function captureActiveProtectedSource(owner: ActiveProtectedSourceOwner, header: CapacityChallengeHeader,
  held: readonly ActiveCapacityHeldWriter[], assertCurrent: () => void,
  receipts: readonly OriginalNativeCapacityPhaseReceipt[]): Promise<ActiveProtectedCapacitySourceData> {
  const snapshot = owner.snapshot, current = owner.current, root = current.protectedStateRoot, assignment = header.policy.assignment;
  const names = await snapshot.entries(root);
  assertCurrent();
  const allowed = new Set(['identity', 'workspaces', 'operations', 'workspace-admission-fences', 'fences', 'machine-capacity',
    'machine-capacity-reconciled', 'machine-capacity-armed', 'machine-capacity-active']);
  if (names.some(name => !allowed.has(name))) throw unavailable();
  const identityRows = await snapshot.identityNamespace(join(root, 'identity'));
  assertCurrent();
  if (JSON.stringify([...identityRows.keys()]) !== JSON.stringify(['assignment.json', 'machine.json'])) throw unavailable();
  assertSame(MachineAssignmentSchema.parse(JSON.parse(identityRows.get('assignment.json')!)), assignment);
  const identity = await MachineIdentity.loadExisting(new ProtectedStateDirectory(root));
  assertCurrent();
  if (identity.machineId !== assignment.machineId || identity.publicKey !== current.installation.publicKey) throw unavailable();
  const pending = await snapshot.namespace(join(root, 'machine-capacity'));
  assertCurrent();
  const policyChain = protectedCapacityPolicyChain(pending);
  assertSame(policyChain.current.handoff.policy, header.policy);
  const workspaces: ManagedWorkspace[] = [], operations: (OperationRecord | ActiveOperationRecord)[] = [];
  const cuts: Array<[string, ReturnType<typeof historyCutValue>]> = [];
  let files = 0n, bytes = 0n, families = 0n;
  const remember = (name: string, cut: ProtectedCapacityHistoryCut) => {
    cuts.push([name, historyCutValue(cut)]);
    files += cut.entries;
    bytes += cut.bytes;
  };
  remember('workspaces', await snapshot.history(join(root, 'workspaces'), async entry => {
    assertCurrent();
    const workspace = parseStoredManagedWorkspace(entry.text, workspaceName(entry.name));
    assertSameAssignment(workspace.binding, assignment);
    const originalEntry = await snapshot.historyPoint(join(root, 'operations'), workspace.operationId + '.json');
    const originalRecord = parseAnyStoredMachineOperationRecord(originalEntry.text, workspace.operationId), original = originalRecord.operation;
    if (original.kind !== 'workspace.ensure' || machineCapacitySpecDigest(original.spec) !== machineCapacitySpecDigest(workspace.spec)) throw unavailable();
    assertSame(original.binding, workspace.binding);
    if (!['stopped', 'deleted'].includes(workspace.state)) {
      const writer = held.find(row => row.ensureOperationId === original.id && canonical(row.binding) === canonical(workspace.binding));
      if (!writer || writer.requestDigest !== original.requestDigest || writer.specDigest !== machineCapacitySpecDigest(workspace.spec)
        || BigInt(writer.cpuMillis) !== BigInt(workspace.spec.cpuMillis) || BigInt(writer.memoryBytes) !== BigInt(workspace.spec.memoryBytes)
        || original.version === 3 && (original.reservation.id !== writer.reservationId || original.reservation.ensureOperationId !== original.id)) throw unavailable();
      workspaces.push(workspace);
      operations.push(originalRecord);
      if (workspaces.length > 8192) throw unavailable();
    } else {
      const fence = await snapshot.historyPoint(join(root, 'workspace-admission-fences'), workspace.binding.workspaceId + '.json');
      const receipt = await snapshot.historyPoint(join(root, 'fences'), workspace.binding.workspaceId + '-' + workspace.binding.workspaceGeneration + '.json');
      validateReceipt(receipt.name, receipt.text, assignment);
      assertMaintenanceAdmissionFence(workspace, JSON.parse(fence.text), assignment);
    }
  }, true));
  remember('operations', await snapshot.history(join(root, 'operations'), async entry => {
    assertCurrent();
    const record = parseAnyStoredMachineOperationRecord(entry.text, workspaceName(entry.name));
    assertSameAssignment(record.operation.binding, assignment);
    if ('version' in record && record.version === 3 && record.retirement) {
      if (record.operation.kind === 'workspace.ensure') throw unavailable();
      assertActiveCapacityRetirement(record.operation, record.retirement);
    }
  }, true));
  for (const name of ['workspace-admission-fences', 'fences', 'machine-capacity-reconciled', 'machine-capacity-armed']) {
    remember(name, await snapshot.history(join(root, name), async entry => {
      assertCurrent();
      if (name === 'workspace-admission-fences') validateFence(entry.name, entry.text, assignment);
      else if (name === 'fences') validateReceipt(entry.name, entry.text, assignment);
      else {
        if (entry.name !== 'record.json') throw unavailable();
        const value = name === 'machine-capacity-reconciled' ? MachineCapacityReconciliationSchema.parse(JSON.parse(entry.text))
          : MachineCapacityArmSchema.parse(JSON.parse(entry.text));
        if (!policyChain.policies.some(policy => machineCapacityPolicyDigest(policy) === value.policyDigest)) throw unavailable();
      }
    }, true));
  }
  const currentRows = new Map<string, string>();
  for (const receipt of receipts) {
    await assertOriginalNativeCapacityPhaseReceiptInDomain(receipt, current, owner.domain, owner.audit);
    assertCurrent();
    if (receipt.record.activationId !== header.activationId) throw unavailable();
    const name = nativeCapacityPhaseName(receipt.record);
    if (currentRows.has(name)) {
      throw unavailable();
    }
    currentRows.set(name, nativeCapacityPhaseBytes(receipt.record).toString('utf8'));
  }
  if (currentRows.size > header.pageCount + 4) throw unavailable();
  const seenCurrent = new Set<string>();
  const seenDisposed = new Map<string, Set<string>>();
  const phaseCut = await snapshot.history(join(root, 'machine-capacity-active'), async entry => {
    assertCurrent();
    const record = await assertOriginalNativeCapacityPhaseMember(snapshot, join(root, 'machine-capacity-active'), entry);
    const disposition = initialArmDispositionForActivation(policyChain.dispositions, record.activationId);
    if (disposition) {
      if (record.activationId === header.activationId || !['header', 'arm'].includes(record.kind)) throw unavailable();
      const path = join(root, 'machine-capacity-active'), id = record.activationId;
      const oldHeader = await snapshot.historyPoint(path, id + '.header.json');
      const oldArm = await snapshot.historyPoint(path, id + '.arm.json');
      const previous = assertDisposedInitialNativeArm(new Map([[oldHeader.name, oldHeader.text], [oldArm.name, oldArm.text]]), disposition);
      assertRetainedNativePolicy(policyChain.policies, previous.policy);
      const seen = seenDisposed.get(id) ?? new Set<string>();
      if (seen.has(entry.name)) {
        throw unavailable();
      }
      seen.add(entry.name);
      seenDisposed.set(id, seen);
      if (record.kind === 'header') families++;
    } else if (record.activationId === header.activationId) {
      if (currentRows.get(entry.name) !== entry.text || seenCurrent.has(entry.name)) {
        throw unavailable();
      }
      seenCurrent.add(entry.name);
    } else if (record.kind === 'header') {
      const family = await readOriginalNativeCapacityPhaseFamily(snapshot, join(root, 'machine-capacity-active'), record.activationId);
      if (!family.sealed) throw unavailable();
      assertRetainedNativePolicy(policyChain.policies, family.header.policy);
      families++;
    }
  }, true);
  if (seenCurrent.size !== currentRows.size) throw unavailable();
  for (const disposition of policyChain.dispositions) {
    const id = disposition.original.activationId, seen = seenDisposed.get(id);
    if (seen?.size !== 2 || !seen.has(id + '.header.json') || !seen.has(id + '.arm.json')) throw unavailable();
  }
  remember('machine-capacity-active', phaseCut);
  const storageCut = await snapshot.historyStorageOwners(join(current.configuration.disk.mountpoint, 'managed-workspaces'), async (name, entry) => {
    assertCurrent();
    const row = await snapshot.historyPoint(join(root, 'workspaces'), name + '.json');
    const workspace = parseStoredManagedWorkspace(row.text, name);
    if (workspace.state === 'deleted') throw unavailable();
    assertSame(JSON.parse(entry.text), { ...assignment, workspaceId: name });
  }, true);
  remember('managed-workspaces', storageCut);
  await assertOriginalOwnedCapacityActors(current, owner.containers, owner.scopes, workspaces, owner.audit);
  assertCurrent();
  const invariant = { names: names.filter(name => name !== 'machine-capacity-active'), identitySha256: hash([...identityRows]), pending: [...pending],
    namespaces: cuts.filter(([name]) => name !== 'machine-capacity-active') };
  const source = { ...invariant, names, namespaces: cuts };

  return { assignment, workspaces, operations, protectedSourceSha256: activeCapacityValueDigest(source),
    protectedInvariantSha256: activeCapacityValueDigest(invariant),
    completeWriterInventorySha256: activeCapacityValueDigest({ containers: owner.containers.rows, scopes: owner.scopes.facts }),
    phaseRows: [...currentRows].map(([name, raw]) => ({ name, bytes: raw })),
    history: { files: String(files), bytes: String(bytes), phaseFamilies: String(families), sourceCutSha256: activeCapacityValueDigest(cuts) } };
}

function historyCutValue(cut: ProtectedCapacityHistoryCut) {
  return { kind: cut.kind, present: cut.present, entries: String(cut.entries), bytes: String(cut.bytes), sha256: cut.sha256 };
}



function assertRetainedNativePolicy(policies: readonly MachineCapacityPolicy[], input: MachineCapacityPolicy): void {
  const original = policies.find(policy => policy.id === input.id && policy.revision === input.revision);
  if (!original || machineCapacityPolicyDigest(original) !== machineCapacityPolicyDigest(input)
    || canonical(original) !== canonical(input)) throw unavailable();
}
