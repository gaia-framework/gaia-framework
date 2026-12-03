import type { MachineOperationGate } from '../../process/MachineOperationGate.js';
import { performance } from 'node:perf_hooks';
import { ActiveCapacityServerFrameSchema, ActiveCapacityOperationSchema, ActiveCapacityChallengePages,
  activeCapacityValueDigest, nativeCapacityReadyData,
  type ActiveCapacityHeldWriter, type ActiveCapacityOperation, type ActiveCapacityReference,
  type CapacityChallengeHeader, type CapacityChallengePage, type NativeCapacityPhaseRecord,
  type ActiveCapacityObservation } from '@gaia-framework/workspace-machine-protocol';
import type { ActiveCapacityPhysicalSession, ActiveCapacityResponse, MachineActiveCapacityTransport } from '../../transport/MachineConnection.js';
import { withOriginalLinuxMachineCapacityConfinement, NativeCapacitySoftwareTimings, OriginalMachineCapacityDomain, assertOriginalMachineCapacityDomain,
  assertOriginalNativeDomainDescriptor,
  closeOriginalMachineCapacityDomain,
  type OriginalLinuxMachineCapacityConfinement } from '../LinuxMachineCapacityConfinement.js';
import { NativeActivationSourceAudit } from './LinuxNativeMachineCapacityReconciliationSource.js';
import { OriginalNativeCapacityPhaseReceipt, writeOriginalNativeCapacityPhase,
  assertOriginalNativeCapacityPhaseReceiptInDomain } from '../ProtectedMachineCapacityActivationStore.js';
import type { MachineWorkspaceLifecycle } from '../MachineWorkspaceLifecycle.js';
import { assertOriginalActiveWorkspaceRetirement, type OriginalActiveWorkspaceRetirement } from '../../infrastructure/docker/DockerWorkspaceRuntime.js';
import { assertOriginalClosedActiveJournalResult } from '../../operations/OperationJournal.js';

type NativeArmStep = 'activation-barrier' | 'confinement' | 'protected-inventory' | 'write-header'
  | 'write-pages' | 'confirm-inventory' | 'write-arm' | 'release-confinement' | 'send-native-ready';

type ActivationTimingStep = NativeArmStep | 'audit-entry-verification' | 'audit-inventory' | 'audit-exit-verification'
  | 'write-active' | 'send-native-active' | 'verify-startup';
type ActivationTimingPhase = 'arm' | 'commit' | 'publish';
const activationTimings = new WeakMap<object, {
  phase: ActivationTimingPhase; start: number; software: NativeCapacitySoftwareTimings; steps: { step: ActivationTimingStep; atMs: number }[];
}>();
function startActivationTiming(attempt: OriginalActivationAttempt, phase: ActivationTimingPhase): void {
  if (attempt.pages.header.policy.revision <= 3)
    activationTimings.set(attempt, { phase, start: performance.now(), software: new NativeCapacitySoftwareTimings(),
      steps: [{ step: 'activation-barrier', atMs: 0 }] });
}

function markActivationTiming(attempt: object, step: ActivationTimingStep): void {
  const timing = activationTimings.get(attempt);
  if (timing && timing.steps.length < 32) timing.steps.push({ step, atMs: Math.floor(performance.now() - timing.start) });
}

/** Record fixed timing data only. No logging or callback can run inside the reduced source audit. */
export function markInitialCapacitySourceTiming(attempt: object, boundary: 'entry' | 'inventory' | 'exit'): void {
  if (boundary === 'entry') markActivationTiming(attempt, 'audit-entry-verification');
  if (boundary === 'inventory') markActivationTiming(attempt, 'audit-inventory');
  if (boundary === 'exit') markActivationTiming(attempt, 'audit-exit-verification');
}

function finishActivationTiming(attempt: OriginalActivationAttempt, outcome: 'returned' | 'threw'): void {
  const timing = activationTimings.get(attempt);
  if (!timing) return;
  activationTimings.delete(attempt);
  try {
    console.info(JSON.stringify({ event: 'machine-native-capacity-timing', phase: timing.phase, outcome,
      elapsedMs: Math.floor(performance.now() - timing.start), steps: timing.steps, software: timing.software.snapshot() }));
  } catch { /* Optional telemetry cannot change the original native result. */ }
}

interface OriginalActivationAttempt {
  readonly physical: ActiveCapacityPhysicalSession; readonly assertPhysical: () => void;
  readonly pages: ActiveCapacityChallengePages; readonly pageValues: CapacityChallengePage[];
  readonly deadline: number; expired: boolean; sealed: boolean; ingressFrozen?: boolean; sealing?: Promise<void>; unknown?: boolean;
  phaseWriteAttempted?: boolean;
  phase: 'collecting' | 'arming' | 'armed' | 'committing' | 'publishing' | 'active' | 'failed';
  publication?: { reference: ActiveCapacityReference; nativeActiveSha256: string };
  domain?: OriginalMachineCapacityDomain; held?: readonly ActiveCapacityHeldWriter[];
  sourceInvariant?: string; arm?: OriginalNativeCapacityPhaseReceipt; active?: OriginalNativeCapacityPhaseReceipt;
  generation?: OriginalActiveMachineCapacityGeneration; readonly reservations: Map<string, ActiveCapacityHeldWriter>;
}
interface OriginalGenerationOwner {
  readonly coordinator: NativeActiveMachineCapacityCoordinator; readonly attempt: OriginalActivationAttempt;
  readonly reference: ActiveCapacityReference; readonly assertPhysical: () => void;
}
const originalActiveGenerations = new WeakMap<OriginalActiveMachineCapacityGeneration, OriginalGenerationOwner>();
const originalMintableAttempts = new WeakSet<OriginalActivationAttempt>();
/** A current in-process generation is minted only after the original durable active write and positive response.
 * Neither a decoded phase family nor an externally supplied reference can construct it. */
export class OriginalActiveMachineCapacityGeneration {
  private constructor() {}

  static original(owner: OriginalGenerationOwner): OriginalActiveMachineCapacityGeneration {
    if (!originalMintableAttempts.delete(owner.attempt) || owner.attempt.phase !== 'active' || !owner.attempt.active || !owner.attempt.domain) throw activeUnavailable();
    const loan = new OriginalActiveMachineCapacityGeneration();
    originalActiveGenerations.set(loan, owner);
    Object.freeze(loan);
    return loan;
  }

  get reference(): ActiveCapacityReference { return structuredClone(originalGeneration(this).reference); }

  get policy() { return structuredClone(originalGeneration(this).attempt.pages.header.policy); }
}

function originalGeneration(loan: OriginalActiveMachineCapacityGeneration): OriginalGenerationOwner {
  const owner = originalActiveGenerations.get(loan);
  if (owner?.attempt.phase !== 'active' || owner.attempt.generation !== loan || owner.attempt.sealed) throw activeUnavailable();
  owner.assertPhysical();
  return owner;
}

export function assertOriginalActiveCapacityOperation(loan: OriginalActiveMachineCapacityGeneration, input: ActiveCapacityOperation): void {
  const owner = originalGeneration(loan), operation = ActiveCapacityOperationSchema.parse(input), header = owner.attempt.pages.header;
  if (activeCapacityValueDigest(operation.activation) !== activeCapacityValueDigest(owner.reference)
    || operation.policy.digest !== header.policyDigest || operation.policy.id !== header.policy.id
    || operation.policy.revision !== header.policy.revision || operation.policy.configDigest !== header.policy.configDigest
    || operation.kind === 'workspace.ensure' && operation.specDigest !== header.policy.approvedSpecDigest
    || operation.binding.machineId !== header.policy.assignment.machineId || operation.binding.computerId !== header.policy.assignment.computerId
    || operation.binding.userId !== header.policy.assignment.userId || operation.binding.assignmentGeneration !== header.policy.assignment.assignmentGeneration) throw activeUnavailable();
}

/** Local charging follows only authenticated actual SQL operation fields on a genuine private generation.
 * Unknown accepted work stays charged; no caller observation DTO can release this map. */
export function retainOriginalActiveCapacityReservation(loan: OriginalActiveMachineCapacityGeneration, operation: ActiveCapacityOperation): void {
  assertOriginalActiveCapacityOperation(loan, operation);
  const owner = originalGeneration(loan);
  if (operation.kind !== 'workspace.ensure') return;
  const expected: ActiveCapacityHeldWriter = { reservationId: operation.reservation.id, ensureOperationId: operation.reservation.ensureOperationId,
    binding: operation.binding, requestDigest: operation.requestDigest, specDigest: operation.specDigest,
    cpuMillis: String(operation.spec.cpuMillis), memoryBytes: String(operation.spec.memoryBytes), origin: 'accepted-active-v3', startPhase: 'pending' };
  if (operation.reservation.ensureOperationId !== operation.id) throw activeUnavailable();
  const prior = owner.attempt.reservations.get(expected.reservationId);
  if (prior) {
    if (prior.ensureOperationId !== expected.ensureOperationId || prior.requestDigest !== expected.requestDigest
      || prior.specDigest !== expected.specDigest || activeCapacityValueDigest(prior.binding) !== activeCapacityValueDigest(expected.binding)
      || prior.cpuMillis !== expected.cpuMillis || prior.memoryBytes !== expected.memoryBytes) throw activeUnavailable();
    return;
  }
  const rows = [...owner.attempt.reservations.values(), expected], total = owner.attempt.pages.header.policy.total;
  if (rows.length > 8192 || rows.reduce((sum, row) => sum + BigInt(row.cpuMillis), 0n) > BigInt(total.cpuMillis)
    || rows.reduce((sum, row) => sum + BigInt(row.memoryBytes), 0n) > BigInt(total.memoryBytes)) throw activeUnavailable();
  owner.attempt.reservations.set(expected.reservationId, structuredClone(expected));
}

export function originalActiveCapacitySourceContext(loan: OriginalActiveMachineCapacityGeneration): {
  header: CapacityChallengeHeader; rows: readonly ActiveCapacityHeldWriter[]; domain: OriginalMachineCapacityDomain;
  receipts: readonly OriginalNativeCapacityPhaseReceipt[];
} {
  const owner = originalGeneration(loan), domain = owner.attempt.domain;
  if (!domain) throw activeUnavailable();
  return { header: owner.attempt.pages.header, rows: structuredClone([...owner.attempt.reservations.values()]), domain,
    receipts: owner.coordinator.originalPhaseReceipts(loan) };
}

/** Every later mutation obtains a NEW bounded observation joined to the SAME original domain.
 * The old challenge clock is never extended or reused as a service-lifetime token. */
export async function withOriginalActiveCapacityOperation<T>(loan: OriginalActiveMachineCapacityGeneration, operation: ActiveCapacityOperation,
  use: (current: OriginalLinuxMachineCapacityConfinement) => Promise<T>): Promise<T> {
  assertOriginalActiveCapacityOperation(loan, operation);
  const owner = originalGeneration(loan), domain = owner.attempt.domain;
  if (!domain) throw activeUnavailable();
  return withOriginalLinuxMachineCapacityConfinement(async current => {
    assertOriginalActiveCapacityOperation(loan, operation);
    await assertOriginalMachineCapacityDomain(domain, current);
    assertOriginalActiveCapacityOperation(loan, operation);
    await NativeActivationSourceAudit.readOperation(current, loan, operation);
    const result = await use(current);
    await NativeActivationSourceAudit.readOperation(current, loan, operation);
    await assertOriginalMachineCapacityDomain(domain, current);
    assertOriginalActiveCapacityOperation(loan, operation);
    return result;
  });
}

/** Actual normal-entrypoint activation owner. All frame work is retained before it can dispatch.
 * Its response callback is the original physical-session send owner supplied by MachineConnection. */
export class NativeActiveMachineCapacityCoordinator implements MachineActiveCapacityTransport {
  private readonly attempts: OriginalActivationAttempt[] = [];
  private readonly receipts: OriginalNativeCapacityPhaseReceipt[] = [];
  private readonly accepted = new Map<string, { digest: string; physical: string; work?: Promise<void> }>();
  private readonly outstanding = new Set<Promise<void>>();
  private readonly endObligations = new Map<string, { physical: string; promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void }>();
  private serial: Promise<void> = Promise.resolve();
  private current?: OriginalActivationAttempt;
  private stopped = false;
  private cleanupFailure?: { actual: unknown };

  constructor(private readonly gate: Pick<MachineOperationGate, 'pendingCapacityPolicy' | 'capacity'>,
    private readonly lifecycle: Pick<MachineWorkspaceLifecycle, 'executeActive'>) {}

  accept(input: Parameters<MachineActiveCapacityTransport['accept']>[0], physical: ActiveCapacityPhysicalSession,
    assertCurrent: () => void, respond: (frame: ActiveCapacityResponse) => Promise<void>, assertAccepted = assertCurrent): Promise<void> {
    assertCurrent();
    const frame = ActiveCapacityServerFrameSchema.parse(input), digest = activeCapacityValueDigest(frame);
    if (this.stopped || frame.credentialEpoch !== physical.credentialEpoch) return Promise.reject(activeUnavailable());
    const physicalKey = activeCapacityValueDigest({ connection: physical.connection, assignment: physical.assignment, credentialEpoch: physical.credentialEpoch });
    const key = activeCapacityValueDigest({ physical: physicalKey, id: frame.id }), prior = this.accepted.get(key);
    if (prior) return prior.digest === digest && prior.work ? prior.work : Promise.reject(activeUnavailable());
    // These bound outstanding work and ONE live physical replay window, never service lifetime.
    if (this.outstanding.size >= 1024 || [...this.accepted.values()].filter(value => value.physical === physicalKey).length >= 1024) return Promise.reject(activeUnavailable());
    const row: { digest: string; physical: string; work?: Promise<void> } = { digest, physical: physicalKey };
    let activationId: string | undefined;
    switch (frame.kind) {
      case 'capacity.activate-end': activationId = frame.activationId; break;
      case 'capacity.activate-commit': activationId = frame.activation.reference.activationId; break;
      case 'capacity.activate-published': activationId = frame.reference.activationId; break;
    }
    const obligationKey = activationId === undefined ? undefined : activeCapacityValueDigest({ physical: physicalKey, activationId });
    let end: { physical: string; promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } | undefined;
    if (frame.kind === 'capacity.activate-end') {
      if (!obligationKey || this.endObligations.has(obligationKey)) return Promise.reject(activeUnavailable());
      let resolve!: () => void, reject!: (error: unknown) => void;
      const promise = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      void promise.catch(() => {});
      end = { physical: physicalKey, promise, resolve, reject };
      this.endObligations.set(obligationKey, end);
    }
    // Serial contains only actual native work, never the END obligation awaiting SQL publication.
    // Both COMMIT and its later PUBLISHED response must enter without waiting on that obligation.
    const original = this.serial.then(() => this.receive(frame, physical, assertCurrent, respond, assertAccepted));
    this.serial = original.catch(() => {});
    const work = original.then(async () => {
      if (frame.kind === 'capacity.activate-published' && obligationKey) this.endObligations.get(obligationKey)?.resolve();
      if (end) await end.promise;
    }, error => {
      if (obligationKey) {
      this.endObligations.get(obligationKey)?.reject(error);
    }
    throw error;
    });
    if (end && obligationKey) void work.then(() => this.endObligations.delete(obligationKey), () => this.endObligations.delete(obligationKey));
    row.work = work;
    this.accepted.set(key, row);
    this.outstanding.add(work);
    // Completed markers retain only bounded current-window digest DATA, no callback/credential/work closure.
    void work.then(() => {
      row.work = undefined;
      this.outstanding.delete(work);
    }, () => {
      row.work = undefined;
      this.outstanding.delete(work);
    });

    return work;
  }

  hasExpiredUnpublishedActivation(physical: Pick<ActiveCapacityPhysicalSession, 'connection' | 'assignment' | 'credentialEpoch'>, frozenAt?: number): boolean {
    const attempt = this.current;
    return !!attempt && !attempt.generation && samePhysical(attempt.physical, physical)
      && (attempt.expired || (frozenAt !== undefined && frozenAt >= attempt.deadline));
  }

  hasUnpublishedPhaseWrite(physical: Pick<ActiveCapacityPhysicalSession, 'connection' | 'assignment' | 'credentialEpoch'>): boolean {
    return this.attempts.some(attempt => !attempt.generation && attempt.phaseWriteAttempted === true
      && samePhysical(attempt.physical, physical));
  }

  freeze(physical: Pick<ActiveCapacityPhysicalSession, 'connection' | 'assignment' | 'credentialEpoch'>): void {
    for (const attempt of this.attempts) if (samePhysical(attempt.physical, physical)) attempt.ingressFrozen = true;
    const key = activeCapacityValueDigest({ connection: physical.connection, assignment: physical.assignment, credentialEpoch: physical.credentialEpoch });
    // Revocation settles only the future control wait. END still awaits its SAME original arm task,
    // including every native read/write/close, before this rejection can leave accepted ingress.
    for (const end of this.endObligations.values()) if (end.physical === key) end.reject(activeUnavailable());
  }

  seal(physical: Pick<ActiveCapacityPhysicalSession, 'connection' | 'assignment' | 'credentialEpoch'>): Promise<void> {
    this.freeze(physical);
    return this.retainCleanup(async () => {
      for (const attempt of [...this.attempts]) if (samePhysical(attempt.physical, physical)) {
        attempt.sealing ??= Promise.resolve().then(() => this.finalizeAttempt(attempt));
        await attempt.sealing;
      }
      const key = activeCapacityValueDigest({ connection: physical.connection, assignment: physical.assignment, credentialEpoch: physical.credentialEpoch });
      for (const [id, row] of this.accepted) if (row.physical === key && !row.work) this.accepted.delete(id);
    });
  }

  private async finalizeAttempt(attempt: OriginalActivationAttempt): Promise<void> {
    if (attempt.active) await this.persistSeal(attempt);
    attempt.sealed = true;
    if (!attempt.active && (attempt.phaseWriteAttempted
      || this.receipts.some(value => value.record.activationId === attempt.pages.header.activationId))) attempt.unknown = true;
    if (attempt.unknown) return;
    if (attempt.domain) await closeOriginalMachineCapacityDomain(attempt.domain);
    this.releaseSettledAttempt(attempt);
  }

  private releaseSettledAttempt(attempt: OriginalActivationAttempt): void {
    const at = this.attempts.indexOf(attempt);
    if (at >= 0) this.attempts.splice(at, 1);
    if (this.current === attempt) this.current = undefined;
    for (let i = this.receipts.length - 1; i >= 0; i--) if (this.receipts[i].record.activationId === attempt.pages.header.activationId) this.receipts.splice(i, 1);
    const physical = activeCapacityValueDigest({ connection: attempt.physical.connection, assignment: attempt.physical.assignment, credentialEpoch: attempt.physical.credentialEpoch });
    for (const [key, row] of this.accepted) if (row.physical === physical && !row.work) this.accepted.delete(key);
  }

  async settleOriginalRetiredAttempts(operation: import('@gaia-framework/workspace-machine-protocol').ActiveCapacityRetirementOperation,
    record: import('../../operations/OperationJournal.js').ActiveOperationRecord): Promise<void> {
    assertOriginalClosedActiveJournalResult(record, operation);
    for (const attempt of [...this.attempts]) {
      const covered: string[] = [];
      for (const target of operation.retirements) {
        const row = attempt.reservations.get(target.reservationId);
        if (row && row.ensureOperationId === target.ensureOperationId && row.specDigest === target.specDigest
          && row.binding.workspaceId === operation.binding.workspaceId && row.binding.workspaceGeneration === target.workspaceGeneration) {
          covered.push(target.reservationId);
        }
      }
      if (!covered.length) continue;
      const entire = attempt.sealed && attempt.active && attempt.reservations.size === covered.length;
      if (entire && attempt.domain) await closeOriginalMachineCapacityDomain(attempt.domain);
      for (const id of covered) attempt.reservations.delete(id);
      if (entire) {
        attempt.unknown = false;
        this.releaseSettledAttempt(attempt);
      }
    }
  }

  async drain(): Promise<void> {
    this.stopped = true;
    let first: { actual: unknown } | undefined;
    try {
      const physical = this.attempts.map(value => value.physical);
      for (const value of physical) this.freeze(value);
      while (this.outstanding.size) await Promise.allSettled(this.outstanding);
      for (const value of physical) await this.seal(value);
      if (this.cleanupFailure) throw this.cleanupFailure.actual;
    } catch (error_) { first = { actual: error_ }; }
    if (first) throw first.actual;
  }

  private retainCleanup(action: () => Promise<void>): Promise<void> {
    const work = this.serial.then(action);
    this.outstanding.add(work);
    this.serial = work.catch(() => {});
    void work.then(() => this.outstanding.delete(work), error => {
      this.cleanupFailure ??= { actual: error };
      this.outstanding.delete(work);
    });
    return work;
  }

  originalPhaseReceipts(loan: OriginalActiveMachineCapacityGeneration): readonly OriginalNativeCapacityPhaseReceipt[] {
    const owner = originalGeneration(loan);
    if (owner.coordinator !== this) throw activeUnavailable();
    return this.receipts.filter(receipt => receipt.record.activationId === owner.attempt.pages.header.activationId);
  }

  private async receive(frame: Parameters<MachineActiveCapacityTransport['accept']>[0], physical: ActiveCapacityPhysicalSession,
    assertCurrent: () => void, respond: (frame: ActiveCapacityResponse) => Promise<void>, assertAccepted: () => void): Promise<void> {
    assertAccepted();
    if (frame.kind === 'capacity.activate-begin') {
      assertCurrent();
      if (this.attempts.length >= 64 || this.current && !this.current.sealed) throw activeUnavailable();
      if (this.current && !this.current.active && (this.current.phaseWriteAttempted
        || this.receipts.some(value => value.record.activationId === this.current!.pages.header.activationId))) throw activeUnavailable();
      requireActivePhysicalHeader(frame.header, physical);
      const expiredOnReceipt = Date.parse(frame.header.current.deadlineUtc) <= physical.receipt.wall;
      const attempt: OriginalActivationAttempt = { physical: structuredClone(physical), assertPhysical: assertAccepted,
        pages: new ActiveCapacityChallengePages(frame.header), pageValues: [],
        deadline: expiredOnReceipt ? physical.receipt.monotonic : activeCapacityEligibilityDeadline(frame.header, physical.receipt),
        expired: expiredOnReceipt, sealed: false, phase: 'collecting', reservations: new Map() };
      this.attempts.push(attempt);
      this.current = attempt;
      this.eligible(attempt);
      return;
    }
    const attempt = this.current;
    if (!attempt || !samePhysical(attempt.physical, physical)) throw activeUnavailable();
    this.checkPhysical(attempt, assertAccepted);
    if (frame.kind === 'capacity.activate-page') {
      this.eligible(attempt);
      if (attempt.phase !== 'collecting') throw activeUnavailable();
      attempt.pages.add(frame.page);
      attempt.pageValues.push(structuredClone(frame.page));
      return;
    }
    if (frame.kind === 'capacity.activate-end') {
      this.eligible(attempt);
      if (attempt.phase !== 'collecting') throw activeUnavailable();
      attempt.held = attempt.pages.finish(frame.activationId, frame.heldSetRevision);
      requireActiveCapacityChargeBudget(attempt.pages.header, attempt.held);
      for (const row of attempt.held) {
        attempt.reservations.set(row.reservationId, row);
      }
      attempt.phase = 'arming';
      let step: NativeArmStep = 'activation-barrier';
      startActivationTiming(attempt, 'arm');
      try { await this.arm(attempt, assertAccepted, respond, current => {
        step = current;
        markActivationTiming(attempt, current);
      }); }
      catch (error) {
        attempt.phase = 'failed';
        attempt.sealed = true;
        if (attempt.pages.header.policy.revision <= 3) {
          try {
            console.error(JSON.stringify({ event: 'machine-native-capacity-arm-failed', step,
              deadline: attempt.expired || performance.now() >= attempt.deadline ? 'elapsed' : 'open' }));
          } catch { /* Diagnostic delivery cannot replace the original activation failure. */ }
        }
        finishActivationTiming(attempt, 'threw');
        throw error;
      }
      finishActivationTiming(attempt, 'returned');
      return;
    }
    if (frame.kind === 'capacity.activate-commit') {
      this.eligible(attempt);
      if (attempt.phase !== 'armed' || !attempt.arm) throw activeUnavailable();
      const header = attempt.pages.header, ready = nativeCapacityReadyData(header, attempt.arm.record, attempt.arm.reference.sha256), commit = frame.activation;
      if (commit.reference.activationId !== header.activationId || commit.reference.policyDigest !== header.policyDigest
        || commit.reference.nativeBoundaryDigest !== ready.nativeBoundaryDigest || commit.heldSetRevision !== header.heldSetRevision
        || commit.heldSetSha256 !== header.heldSetSha256 || commit.nativeReadySha256 !== activeCapacityValueDigest(ready)
        || activeCapacityValueDigest(commit.current) !== activeCapacityValueDigest(header.current)) throw activeUnavailable();
      attempt.phase = 'committing';
      startActivationTiming(attempt, 'commit');
      try {
        const originalArm = attempt.arm;
        if (!originalArm) throw activeUnavailable();
        await this.activationBarrier(attempt, 'commit', () => this.observe(attempt, assertAccepted, async current => {
          markActivationTiming(attempt, 'write-active');
          attempt.active = await this.write(attempt, current, { version: 1, profile: 'gaia-original-native-capacity-phase-v1',
            kind: 'active', activationId: header.activationId, armSha256: originalArm.reference.sha256, commit });
          markActivationTiming(attempt, 'release-confinement');
        }, step => markActivationTiming(attempt, step)));
        // The original observation's own descriptors positively close before the physical ACK.
        const active = attempt.active;
        if (!active) throw activeUnavailable();
        this.eligible(attempt);
        this.checkPhysical(attempt, assertAccepted);
        const body = { version: 1 as const, profile: 'gaia-original-native-capacity-active-v1' as const,
          reference: commit.reference, committedActivationSha256: activeCapacityValueDigest(commit),
          nativeBoundaryDigest: ready.nativeBoundaryDigest, originalDurableActiveSha256: active.reference.sha256 };
        attempt.publication = { reference: structuredClone(commit.reference), nativeActiveSha256: activeCapacityValueDigest(body) };
        attempt.phase = 'publishing';
        markActivationTiming(attempt, 'send-native-active');
        await respond({ kind: 'capacity.native-active', active: body });
        this.eligible(attempt);
        this.checkPhysical(attempt, assertAccepted);
      } catch (error) {
        attempt.phase = 'failed';
        attempt.sealed = true;
        finishActivationTiming(attempt, 'threw');
        throw error;
      }
      finishActivationTiming(attempt, 'returned');
      return;
    }
    if (frame.kind === 'capacity.activate-published') {
      this.eligible(attempt);
      this.checkPhysical(attempt, assertAccepted);
      const publication = attempt.publication;
      if (attempt.phase !== 'publishing' || !attempt.active || !publication
        || frame.nativeActiveSha256 !== publication.nativeActiveSha256
        || activeCapacityValueDigest(frame.reference) !== activeCapacityValueDigest(publication.reference)) throw activeUnavailable();
      startActivationTiming(attempt, 'publish');
      try {
        await this.activationBarrier(attempt, 'publish', async () => {
          this.eligible(attempt);
          this.checkPhysical(attempt, assertAccepted);
          // Fresh original native/FD observation is mandatory. The reply is SQL DATA, not a native loan.
          await this.observe(attempt, assertAccepted, () => {
            this.eligible(attempt);
            this.checkPhysical(attempt, assertAccepted);
            markActivationTiming(attempt, 'release-confinement');
          }, step => markActivationTiming(attempt, step));
        });
        this.eligible(attempt);
        this.checkPhysical(attempt, assertAccepted);
        markActivationTiming(attempt, 'verify-startup');
        // No await follows the final current checks before the private generation is minted.
        attempt.phase = 'active';
        originalMintableAttempts.add(attempt);
        attempt.generation = OriginalActiveMachineCapacityGeneration.original({ coordinator: this, attempt,
          reference: structuredClone(publication.reference), assertPhysical: () => this.checkPhysical(attempt, assertAccepted) });
      } catch (error) {
        finishActivationTiming(attempt, 'threw');
        throw error;
      }
      finishActivationTiming(attempt, 'returned');
      return;
    }
    if (attempt.phase !== 'active' || !attempt.generation) throw activeUnavailable();
    assertOriginalActiveCapacityOperation(attempt.generation, frame.operation);
    const generation = attempt.generation;
    const observation: ActiveCapacityObservation = await this.gate.capacity(() => this.lifecycle.executeActive(frame.operation, generation, frame.authority));
    this.checkPhysical(attempt, assertAccepted);
    if (observation.state === 'outcome_unknown') attempt.unknown = true;
    await respond({ kind: 'capacity.active-observed', observation });
    this.checkPhysical(attempt, assertAccepted);
  }

  private async activationBarrier<T>(attempt: OriginalActivationAttempt, phase: 'arm' | 'commit' | 'publish', work: () => Promise<T>): Promise<T> {
    this.eligible(attempt);
    return this.gate.pendingCapacityPolicy(work);
  }

  private async arm(attempt: OriginalActivationAttempt, assertCurrent: () => void,
    respond: (frame: ActiveCapacityResponse) => Promise<void>, atStep: (step: NativeArmStep) => void): Promise<void> {
    await this.activationBarrier(attempt, 'arm', () => this.observe(attempt, assertCurrent, async current => {
      const header = attempt.pages.header, base = { version: 1 as const, profile: 'gaia-original-native-capacity-phase-v1' as const, activationId: header.activationId };
      atStep('write-header');
      const head = await this.write(attempt, current, { ...base, kind: 'header', header });
      const pages: string[] = [];
      atStep('write-pages');
      for (const page of attempt.pageValues) pages.push((await this.write(attempt, current, { ...base, kind: 'page', page })).reference.sha256);
      atStep('confirm-inventory');
      if (!attempt.sourceInvariant || !attempt.held) throw activeUnavailable();
      const data = await this.source(attempt, current, assertCurrent);
      atStep('write-arm');
      attempt.arm = await this.write(attempt, current, { ...base, kind: 'arm', headerSha256: head.reference.sha256,
        pagesSha256: activeCapacityValueDigest(pages), heldSetSha256: header.heldSetSha256, nativeBirth: current.birth,
        completeWriterInventorySha256: data.completeWriterInventorySha256, protectedSourceSha256: data.protectedSourceSha256 });
      atStep('release-confinement');
    }, atStep));
    const arm = attempt.arm;
    if (!arm) throw activeUnavailable();
    this.eligible(attempt);
    this.checkPhysical(attempt, assertCurrent);
    atStep('send-native-ready');
    await respond({ kind: 'capacity.native-ready', ready: nativeCapacityReadyData(attempt.pages.header, arm.record, arm.reference.sha256) });
    this.eligible(attempt);
    this.checkPhysical(attempt, assertCurrent);
    attempt.phase = 'armed';
  }

  private async observe<T>(attempt: OriginalActivationAttempt, assertCurrent: () => void,
    use: (current: OriginalLinuxMachineCapacityConfinement) => T | Promise<T>, atStep?: (step: NativeArmStep) => void): Promise<T> {
    atStep?.('confinement');
    this.eligible(attempt);
    this.checkPhysical(attempt, assertCurrent);
    return withOriginalLinuxMachineCapacityConfinement(async current => {
      this.eligible(attempt);
      this.checkPhysical(attempt, assertCurrent);
      atStep?.('protected-inventory');
      const data = await this.source(attempt, current, assertCurrent);
      if (!attempt.domain) throw activeUnavailable();
      if (attempt.sourceInvariant === undefined) attempt.sourceInvariant = data.protectedInvariantSha256;
      if (attempt.sourceInvariant !== data.protectedInvariantSha256) throw activeUnavailable();
      const value = await use(current);
      await assertOriginalNativeDomainDescriptor(attempt.domain, current);
      this.eligible(attempt);
      this.checkPhysical(attempt, assertCurrent);
      return value;
    }, activationTimings.get(attempt)?.software);
  }

  private async source(attempt: OriginalActivationAttempt, current: OriginalLinuxMachineCapacityConfinement, assertCurrent: () => void) {
    const held = attempt.held;
    if (!held) throw activeUnavailable();
    const receipts = this.receipts.filter(receipt => receipt.record.activationId === attempt.pages.header.activationId);
    const data = await NativeActivationSourceAudit.read(current, attempt, attempt.pages.header, held, receipts, attempt.sourceInvariant,
      () => {
        this.eligible(attempt);
        this.checkPhysical(attempt, assertCurrent);
      });
    const currentReceipts = this.receipts.filter(receipt => receipt.record.activationId === attempt.pages.header.activationId);
    if (receipts.length !== currentReceipts.length || receipts.some((receipt, index) => receipt !== currentReceipts[index])
      || attempt.sourceInvariant !== undefined && data.protectedInvariantSha256 !== attempt.sourceInvariant) throw activeUnavailable();

    return data;
  }

  private async write(attempt: OriginalActivationAttempt, current: OriginalLinuxMachineCapacityConfinement, record: NativeCapacityPhaseRecord) {
    this.eligible(attempt);
    attempt.assertPhysical();
    const receipt = await writeOriginalNativeCapacityPhase(current, record, () => { attempt.phaseWriteAttempted = true; });
    this.receipts.push(receipt);
    this.eligible(attempt);
    attempt.assertPhysical();
    return receipt;
  }

  private async persistSeal(attempt: OriginalActivationAttempt): Promise<void> {
    if (!attempt.active || !attempt.domain || this.receipts.some(value => value.record.activationId === attempt.pages.header.activationId && value.record.kind === 'sealed')) return;
    // Ingress is already revoked. This fixed cleanup may settle; it never remints execution authority.
    await withOriginalLinuxMachineCapacityConfinement(async current => {
      await assertOriginalMachineCapacityDomain(attempt.domain!, current);
      await assertOriginalNativeCapacityPhaseReceiptInDomain(attempt.active!, current, attempt.domain!);
      const receipt = await writeOriginalNativeCapacityPhase(current, { version: 1, profile: 'gaia-original-native-capacity-phase-v1', kind: 'sealed',
        activationId: attempt.pages.header.activationId, activeSha256: attempt.active!.reference.sha256, reason: 'disconnected',
        physical: { connectionId: attempt.physical.connection.connectionId, generation: attempt.physical.connection.generation,
          credentialEpoch: attempt.physical.credentialEpoch } });
      this.receipts.push(receipt);
    });
  }

  private eligible(attempt: OriginalActivationAttempt): void {
    if (performance.now() >= attempt.deadline) attempt.expired = true;
    if (attempt.expired || attempt.sealed || this.stopped) throw activeUnavailable();
  }

  private checkPhysical(attempt: OriginalActivationAttempt, assertCurrent: () => void): void {
    if (this.stopped || attempt.sealed) {
      throw activeUnavailable();
    }
    attempt.assertPhysical();
    assertCurrent();
  }
}

export function activeCapacityEligibilityDeadline(header: CapacityChallengeHeader, receipt: { wall: number; monotonic: number }): number {
  const remaining = Date.parse(header.current.deadlineUtc) - receipt.wall;
  if (!Number.isFinite(receipt.wall) || !Number.isFinite(receipt.monotonic) || receipt.monotonic < 0
    || !Number.isFinite(remaining) || remaining <= 0) throw activeUnavailable();
  return receipt.monotonic + Math.min(remaining, 180_000);
}

export function requireActivePhysicalHeader(header: CapacityChallengeHeader, physical: ActiveCapacityPhysicalSession): void {
  if (activeCapacityValueDigest(header.current.assignment) !== activeCapacityValueDigest(physical.assignment)
    || physical.connection.machineId !== header.policy.assignment.machineId || header.current.connectionId !== physical.connection.connectionId
    || header.current.connectionGeneration !== physical.connection.generation || header.current.credentialEpoch !== physical.credentialEpoch) throw activeUnavailable();
}

function samePhysical(one: Pick<ActiveCapacityPhysicalSession, 'connection' | 'assignment' | 'credentialEpoch'>,
  two: Pick<ActiveCapacityPhysicalSession, 'connection' | 'assignment' | 'credentialEpoch'>): boolean {
  return activeCapacityValueDigest({ connection: one.connection, assignment: one.assignment, credentialEpoch: one.credentialEpoch })
    === activeCapacityValueDigest({ connection: two.connection, assignment: two.assignment, credentialEpoch: two.credentialEpoch });
}

function activeUnavailable(): Error { return new Error('Original active machine capacity is unavailable'); }

/** Release local charges only after the SAME original runtime retirement and durable journal terminal.
 * Serialized terminal observations alone cannot invoke this release. SQL accounting is independently atomic. */
export async function settleOriginalActiveCapacityRetirement(generation: OriginalActiveMachineCapacityGeneration,
  operation: import('@gaia-framework/workspace-machine-protocol').ActiveCapacityRetirementOperation,
  receipt: OriginalActiveWorkspaceRetirement, record: import('../../operations/OperationJournal.js').ActiveOperationRecord): Promise<void> {
  assertOriginalActiveWorkspaceRetirement(receipt, generation, operation);
  const owner = originalGeneration(generation);
  for (const target of operation.retirements) {
    const row = owner.attempt.reservations.get(target.reservationId);
    if (!row || row.ensureOperationId !== target.ensureOperationId || row.specDigest !== target.specDigest
      || row.binding.workspaceGeneration !== target.workspaceGeneration || row.binding.workspaceId !== operation.binding.workspaceId) throw activeUnavailable();
  }
  assertOriginalClosedActiveJournalResult(record, operation);
  await owner.coordinator.settleOriginalRetiredAttempts(operation, record);
}

/** Complete source charge DATA check before actual native READY; source rows are never reclassified as free. */
export function requireActiveCapacityChargeBudget(header: CapacityChallengeHeader, rows: readonly ActiveCapacityHeldWriter[]): void {
  if (rows.length !== header.rowCount || rows.reduce((sum, row) => sum + BigInt(row.cpuMillis), 0n) > BigInt(header.policy.total.cpuMillis)
    || rows.reduce((sum, row) => sum + BigInt(row.memoryBytes), 0n) > BigInt(header.policy.total.memoryBytes)) throw activeUnavailable();
}




/** Complete authenticated current charge coverage for one fenced workspace. DATA helper grants no dispatch. */
export function requireActiveCapacityRetirementRows(operation: import('@gaia-framework/workspace-machine-protocol').ActiveCapacityRetirementOperation,
  rows: readonly ActiveCapacityHeldWriter[]): readonly ActiveCapacityHeldWriter[] {
  const selected = rows.filter(row => row.binding.workspaceId === operation.binding.workspaceId
    && row.binding.workspaceGeneration <= operation.fenceThroughGeneration);
  if (selected.length !== operation.retirements.length) throw activeUnavailable();
  for (const row of selected) {
    if (row.binding.machineId !== operation.binding.machineId || row.binding.computerId !== operation.binding.computerId
      || row.binding.userId !== operation.binding.userId || row.binding.assignmentGeneration !== operation.binding.assignmentGeneration
      || !operation.retirements.some(target => target.reservationId === row.reservationId && target.ensureOperationId === row.ensureOperationId
        && target.specDigest === row.specDigest && target.workspaceGeneration === row.binding.workspaceGeneration)) throw activeUnavailable();
  }
  return structuredClone(selected);
}

export function originalActiveCapacityRetirementRows(generation: OriginalActiveMachineCapacityGeneration,
  operation: import('@gaia-framework/workspace-machine-protocol').ActiveCapacityRetirementOperation): readonly ActiveCapacityHeldWriter[] {
  assertOriginalActiveCapacityOperation(generation, operation);
  return requireActiveCapacityRetirementRows(operation, [...originalGeneration(generation).attempt.reservations.values()]);
}
