import { OperationJournal, type OperationRecord } from '../operations/OperationJournal.js';
import type { MachineCapacityAdmission } from './capacity/MachineCapacityAdmission.js';
import { WorkspaceLifecycleError, type EnsureWorkspaceOperation, type ManagedWorkspace, type ManagedWorkspaceStore,
  type MachineWorkspaceCapacity, type WorkspaceMachineRuntime } from './WorkspaceLifecycleContracts.js';
import {
  type MachineAssignment, type MachineCapacityReport, type MachineOperation,
  type PendingMachineCapacityHandoff, type WorkspaceConnectionAuthority,
  ActiveCapacityOperationSchema, ActiveCapacityObservationSchema, type ActiveCapacityOperation,
  type ActiveCapacityObservation,
} from '@gaia-framework/workspace-machine-protocol';
import { assertOriginalActiveCapacityOperation, retainOriginalActiveCapacityReservation, settleOriginalActiveCapacityRetirement,
  type OriginalActiveMachineCapacityGeneration } from './native-capacity/NativeClosedMachineCapacityReconciliation.js';
import { assertOriginalActiveWorkspaceRetirement, type OriginalActiveWorkspaceRetirement } from '../infrastructure/docker/DockerWorkspaceRuntime.js';

/** One installed process holds the machine flock. Serialize admission with stop/delete and reserve before I/O. */
export class MachineWorkspaceLifecycle {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly journal: OperationJournal, private readonly store: ManagedWorkspaceStore,
    private readonly runtime: WorkspaceMachineRuntime, private readonly capacity: MachineWorkspaceCapacity,
    private readonly admission?: MachineCapacityAdmission) {
    if (!Number.isSafeInteger(capacity.cpuMillis) || capacity.cpuMillis < 100
      || !Number.isSafeInteger(capacity.memoryBytes) || capacity.memoryBytes < 134_217_728) throw new Error('Invalid machine capacity');
  }

  async execute(operation: MachineOperation, assignment: MachineAssignment, authority?: WorkspaceConnectionAuthority) {
    const action = this.tail.catch(() => {}).then(() => this.run(operation, assignment, authority));
    this.tail = action;
    return action;
  }

  executeActive(input: ActiveCapacityOperation, generation: OriginalActiveMachineCapacityGeneration,
    authority?: WorkspaceConnectionAuthority): Promise<ActiveCapacityObservation> {
    const operation = ActiveCapacityOperationSchema.parse(input);
    assertOriginalActiveCapacityOperation(generation, operation);
    retainOriginalActiveCapacityReservation(generation, operation);
    // Same lifecycle queue as legacy work, retaining the original returned task before dispatch.
    const action = this.tail.catch(() => {}).then(() => this.runActive(operation, generation, authority));
    this.tail = action;
    return action;
  }

  private async runActive(operation: ActiveCapacityOperation, generation: OriginalActiveMachineCapacityGeneration,
    authority?: WorkspaceConnectionAuthority): Promise<ActiveCapacityObservation> {
    assertOriginalActiveCapacityOperation(generation, operation);
    let retirement: OriginalActiveWorkspaceRetirement | undefined;
    const identity = { operationId: operation.id, requestDigest: operation.requestDigest };
    try {
      const record = await this.journal.runActive(operation, generation.policy.assignment, {
        start: async () => {
          assertOriginalActiveCapacityOperation(generation, operation);
          const existing = await this.store.find(operation.binding.workspaceId);
          assertOriginalActiveCapacityOperation(generation, operation);
          requireActiveWorkspaceBinding(operation, existing);
          if (operation.kind === 'workspace.ensure') {
            const ensureActive = this.runtime.ensureActive?.bind(this.runtime);
            if (!ensureActive || !authority || authority.workspaceId !== operation.binding.workspaceId
              || authority.generation !== operation.binding.workspaceGeneration) throw new WorkspaceLifecycleError('capacity_unavailable');
            await this.store.assertAdmission(operation.binding);
            assertOriginalActiveCapacityOperation(generation, operation);
            if (existing && existing.state !== 'stopped') throw new WorkspaceLifecycleError('operation_conflict');
            const workspace: ManagedWorkspace = { binding: operation.binding, spec: operation.spec, operationId: operation.id,
              state: 'provisioning', updatedAt: new Date().toISOString() };
            await this.store.save(workspace);
            assertOriginalActiveCapacityOperation(generation, operation);
            // No legacy available/netFree or v2 assertion can approve this separate v3 path.
            // The active native source performs the complete streaming protected scan; never materialize lifetime legacy history here.
            await ensureActive(workspace, operation, generation, authority);
            assertOriginalActiveCapacityOperation(generation, operation);
            await this.save(workspace, 'running');
            assertOriginalActiveCapacityOperation(generation, operation);
            return { ...identity, state: 'running', code: 'ok' };
          }
          const retire = this.runtime.retireActive?.bind(this.runtime);
          if (!retire) throw new WorkspaceLifecycleError('capacity_unavailable');
          await this.store.fenceAdmission({ ...operation.binding, workspaceGeneration: operation.fenceThroughGeneration },
            operation.kind === 'workspace.delete' ? 'delete' : 'stop');
          assertOriginalActiveCapacityOperation(generation, operation);
          retirement = await retire(existing, operation, generation);
          assertOriginalActiveWorkspaceRetirement(retirement, generation, operation);
          const state = operation.kind === 'workspace.delete' ? 'deleted' as const : 'stopped' as const;
          if (existing) {
            await this.save(existing, state);
          }
          assertOriginalActiveCapacityOperation(generation, operation);
          return { ...identity, state, code: 'ok', retirement: retirement.proof };
        },
        reconcile: async () => {
          // An old accepted record never re-enters ensure/create/start. Only SAME in-process actual births can be observed.
          assertOriginalActiveCapacityOperation(generation, operation);
          const workspace = await this.store.find(operation.binding.workspaceId);
          assertOriginalActiveCapacityOperation(generation, operation);
          if (operation.kind !== 'workspace.ensure' || !workspace || workspace.operationId !== operation.id || !this.runtime.observeActive) {
            return { ...identity, state: 'outcome_unknown', code: 'operation_conflict' };
          }
          requireActiveWorkspaceBinding(operation, workspace);
          const state = await this.runtime.observeActive(workspace, operation, generation);
          assertOriginalActiveCapacityOperation(generation, operation);
          if (state === 'running') {
            await this.save(workspace, state);
            assertOriginalActiveCapacityOperation(generation, operation);
          }
          return { ...identity, state, code: state === 'running' ? 'ok' : 'operation_conflict' };
        },
      });
      assertOriginalActiveCapacityOperation(generation, operation);
      // The actual original journal write/readback/fsync/positive sole close has completed before freeing local charge.
      if (retirement && operation.kind !== 'workspace.ensure' && (record.state === 'stopped' || record.state === 'deleted')) {
        const settle = this.runtime.settleActiveRetirement?.bind(this.runtime);
        if (!settle) throw new WorkspaceLifecycleError('capacity_unavailable');
        await settle(retirement, generation, operation, record);
        assertOriginalActiveCapacityOperation(generation, operation);
        await settleOriginalActiveCapacityRetirement(generation, operation, retirement, record);
      }
      return ActiveCapacityObservationSchema.parse({ ...identity, state: record.state,
        ...(record.code === undefined ? {} : { code: record.code }), ...(record.retirement === undefined ? {} : { retirement: record.retirement }) });
    } catch {
      // Any post-acceptance uncertainty remains charged and cannot manufacture terminal retirement.
      return { ...identity, state: 'outcome_unknown', code: 'internal_error' };
    }
  }

  async available(): Promise<MachineWorkspaceCapacity> {
    await this.admission?.assertLegacyCapacity();
    return this.netFree();
  }

  async installPendingCapacity(handoff: PendingMachineCapacityHandoff,
    assignment: MachineAssignment, assertCurrent: () => void) {
    if (!this.admission) throw new WorkspaceLifecycleError('capacity_unavailable');
    const receipt = await this.admission.installPending(handoff, assignment, assertCurrent);
    await this.admission.verifyPendingPrerequisites(handoff, assignment, assertCurrent,
      () => this.pendingReservationPrerequisites(assignment, assertCurrent));
    assertCurrent();
    return receipt; // The same immutable pending fence receipt; never a reconciled inventory claim.
  }

  private async pendingReservationPrerequisites(assignment: MachineAssignment, assertCurrent: () => void): Promise<void> {
    if (!this.store.readForReconciliation || !this.runtime.observeReservationInventory) {
      throw new WorkspaceLifecycleError('capacity_unavailable');
    }
    const observe = this.runtime.observeReservationInventory.bind(this.runtime);
    assertCurrent();
    await this.store.readForReconciliation(async records => {
      assertCurrent();
      const observation = await observe(records);
      assertCurrent();
      if (observation.kind !== 'machine-labelled-docker-containers' || observation.machineId !== assignment.machineId
        || observation.completeHostInventory !== false) throw new WorkspaceLifecycleError('capacity_unavailable');
    });
    assertCurrent();
  }

  async closedCapacityReport(assignment: MachineAssignment): Promise<MachineCapacityReport | undefined> {
    return this.admission?.report(assignment, async () => this.netFreeFrom(await this.store.listExisting()));
  }

  private async netFree(): Promise<MachineWorkspaceCapacity> {
    return this.netFreeFrom(await this.store.list());
  }

  private async netFreeFrom(records: ManagedWorkspace[]): Promise<MachineWorkspaceCapacity> {
    await this.runtime.verifyReservations(records);
    const reserved = records.filter(record => !['stopped', 'deleted'].includes(record.state));
    return { cpuMillis: Math.max(0, this.capacity.cpuMillis - reserved.reduce((sum, item) => sum + item.spec.cpuMillis, 0)),
      memoryBytes: Math.max(0, this.capacity.memoryBytes - reserved.reduce((sum, item) => sum + item.spec.memoryBytes, 0)) };
  }

  private async run(operation: MachineOperation, assignment: MachineAssignment, authority?: WorkspaceConnectionAuthority) {
    try { await this.admission?.assertLegacyEnsure(operation, assignment); }
    catch { return { state: 'rejected' as const, code: 'capacity_unavailable' as const }; }
    try {
      const record = await this.journal.run(operation, assignment, {
        start: async () => {
          try { return await this.apply(operation, authority); }
          catch (error) {
            if (!(error instanceof WorkspaceLifecycleError)) throw error;
            return { state: 'rejected', code: error.code };
          }
        },
        reconcile: () => this.reconcile(operation),
      });
      // Older journals recorded the state alone. Preserve their existing fallback on redelivery.
      const fallback = record.state === 'rejected' ? 'operation_conflict' : 'ok';
      return { state: record.state, code: record.code ?? fallback };
    } catch { return { state: 'outcome_unknown' as const, code: 'internal_error' as const }; }
  }

  private async apply(operation: MachineOperation, authority?: WorkspaceConnectionAuthority): Promise<OperationRecord['state']> {
    const existing = await this.store.find(operation.binding.workspaceId);
    this.assertBinding(operation, existing);
    if (operation.kind === 'workspace.ensure') return this.ensure(operation, existing, authority);
    if (operation.kind === 'workspace.stop') await this.store.fenceAdmission(operation.binding, 'stop');
    if (operation.kind === 'workspace.delete') await this.store.fenceAdmission(operation.binding, 'delete');
    if (!existing) return this.unallocated(operation);
    if (existing.state === 'deleted') {
      await this.runtime.stopUnallocated(operation.binding);
      return 'deleted';
    }
    if (operation.kind === 'workspace.observe') return this.observe(existing);
    if (operation.kind === 'workspace.delete') {
      await this.runtime.stop(existing);
      await this.runtime.delete(existing);
      await this.save(existing, 'deleted');
      return 'deleted';
    }
    await this.runtime.stop(existing);
    await this.save(existing, 'stopped');
    return 'stopped';
  }

  private async ensure(operation: EnsureWorkspaceOperation, existing: ManagedWorkspace | undefined,
    authority?: WorkspaceConnectionAuthority): Promise<OperationRecord['state']> {
    this.assertAuthority(operation, authority);
    await this.store.assertAdmission(operation.binding);
    const observed = await this.existingEnsureResult(operation, existing);
    if (observed) return observed;
    await this.runtime.preflight(operation);
    const available = await this.available();
    if (operation.spec.cpuMillis > available.cpuMillis || operation.spec.memoryBytes > available.memoryBytes) {
      throw new WorkspaceLifecycleError('capacity_unavailable');
    }
    const record: ManagedWorkspace = { binding: operation.binding, spec: operation.spec, operationId: operation.id,
      state: 'provisioning', updatedAt: new Date().toISOString() };
    await this.admission?.assertLegacyEnsure(operation, operation.binding);
    await this.store.save(record); // A lost create response retains this reservation and requires observation.
    try {
      await this.admission?.assertLegacyEnsure(operation, operation.binding);
      await this.runtime.ensure(record, authority);
    }
    catch { throw new Error('Workspace provisioning outcome is unknown'); }
    await this.save(record, 'running');
    return 'running';
  }

  private async unallocated(operation: Exclude<MachineOperation, EnsureWorkspaceOperation>): Promise<OperationRecord['state']> {
    if (operation.kind === 'workspace.stop') {
      await this.runtime.stopUnallocated(operation.binding);
      return 'stopped';
    }
    if (operation.kind === 'workspace.delete') {
      await this.runtime.deleteUnallocated(operation.binding);
      return 'deleted';
    }
    return 'outcome_unknown';
  }

  private assertAuthority(operation: EnsureWorkspaceOperation, authority: WorkspaceConnectionAuthority | undefined): asserts authority is WorkspaceConnectionAuthority {
    if (!authority || authority.workspaceId !== operation.binding.workspaceId
      || authority.generation !== operation.binding.workspaceGeneration) throw new WorkspaceLifecycleError('binding_conflict');
  }

  private async existingEnsureResult(operation: EnsureWorkspaceOperation, existing?: ManagedWorkspace): Promise<OperationRecord['state'] | undefined> {
    if (!existing) return undefined;
    if (existing.state === 'deleted') throw new WorkspaceLifecycleError('operation_conflict');
    if (existing.binding.workspaceGeneration === operation.binding.workspaceGeneration) {
      if (existing.state === 'running' && sameSpec(existing.spec, operation.spec)) return this.observe(existing);
      throw new WorkspaceLifecycleError('stale_generation');
    }
    if (existing.state !== 'stopped' || await this.runtime.observe(existing) !== 'stopped') throw new WorkspaceLifecycleError('operation_conflict');

    return undefined;
  }

  private assertBinding(operation: MachineOperation, existing?: ManagedWorkspace): void {
    if (!existing) return;
    const one = operation.binding, two = existing.binding;
    if (one.machineId !== two.machineId || one.computerId !== two.computerId || one.userId !== two.userId
      || one.assignmentGeneration !== two.assignmentGeneration) throw new WorkspaceLifecycleError('binding_conflict');
    // A newer stop/delete fences delayed starts through that generation while stopping the older physical writer.
    if (one.workspaceGeneration < two.workspaceGeneration
      || (operation.kind === 'workspace.observe' && one.workspaceGeneration !== two.workspaceGeneration)) {
      throw new WorkspaceLifecycleError('stale_generation');
    }
  }

  private async reconcile(operation: MachineOperation): Promise<OperationRecord['state']> {
    const workspace = await this.store.find(operation.binding.workspaceId);
    if (!workspace || workspace.operationId !== operation.id) return 'outcome_unknown';
    this.assertBinding(operation, workspace);
    return this.observe(workspace);
  }

  private async observe(workspace: ManagedWorkspace): Promise<'running' | 'stopped' | 'outcome_unknown'> {
    const state = await this.runtime.observe(workspace);
    // A stopped-looking partial provisioning is still uncertain until explicit stop fences every writer.
    const observed = workspace.state === 'provisioning' && state !== 'running' ? 'outcome_unknown' : state;
    if (observed !== 'stopped' || workspace.state === 'stopped') await this.save(workspace, observed);
    return observed;
  }

  private async save(record: ManagedWorkspace, state: ManagedWorkspace['state']): Promise<void> {
    await this.store.save({ ...record, state, updatedAt: new Date().toISOString() });
  }
}

function sameSpec(one: EnsureWorkspaceOperation['spec'], two: EnsureWorkspaceOperation['spec']): boolean {
  return one.supervisorImage === two.supervisorImage && one.workloadImage === two.workloadImage && one.gui === two.gui
    && one.cpuMillis === two.cpuMillis && one.memoryBytes === two.memoryBytes;
}

/** Binding DATA check shared by the real active path and owning refusal controls; grants no mutation authority. */
export function requireActiveWorkspaceBinding(operation: ActiveCapacityOperation, existing: ManagedWorkspace | undefined): void {
  if (!existing) return;
  const one = operation.binding, two = existing.binding;
  if (one.machineId !== two.machineId || one.userId !== two.userId || one.computerId !== two.computerId
    || one.assignmentGeneration !== two.assignmentGeneration || one.workspaceId !== two.workspaceId) throw new WorkspaceLifecycleError('binding_conflict');
  if (operation.kind === 'workspace.ensure' ? one.workspaceGeneration < two.workspaceGeneration
    || one.workspaceGeneration === two.workspaceGeneration && operation.id !== existing.operationId
    : operation.fenceThroughGeneration < two.workspaceGeneration) throw new WorkspaceLifecycleError('stale_generation');
}
