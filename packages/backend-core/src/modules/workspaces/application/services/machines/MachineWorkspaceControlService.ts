import { randomUUID } from 'node:crypto';
import { MachineOperationSchema, operationDigest, type MachineOperation, type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceExecutionPlacement, WorkspaceExecutionProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceRunRepository } from '../../../domain/ports/repositories/WorkspaceRunRepository.js';
import type { ComputerRepository } from '../../../domain/ports/repositories/ComputerRepository.js';
import type { WorkspaceMachineOperationDelivery } from '../../../domain/ports/providers/machines/WorkspaceMachineOperationDelivery.js';
import type { WorkspaceLifecycleContext, WorkspaceStorageBinding } from '../../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import type { MachineComputerConnectionResolver } from './MachineComputerConnectionResolver.js';
import type { WorkspaceMachineOperationService } from './WorkspaceMachineOperationService.js';
import type { WorkspaceRun } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { machineWorkspaceSpec } from '../../../domain/models/machines/MachineCapacityRegistration.js';

/** Workspace policy and accepted intent, independent of Docker and socket implementations. */
export class MachineWorkspaceControlService {
  constructor(private readonly runs: WorkspaceRunRepository, private readonly computers: ComputerRepository,
    private readonly targets: MachineComputerConnectionResolver, private readonly operations: WorkspaceMachineOperationService,
    private readonly delivery: WorkspaceMachineOperationDelivery) {}

  /** Running GUI access keeps its original ensure and today's enrolled guest-local assignment. */
  async requireGuiAccess(run: WorkspaceRun, profile: WorkspaceExecutionProfile): Promise<void> {
    if (run.gui !== true) throw new Error('Private GUI workspace is unavailable');
    return this.requireRunningAccess(run, profile);
  }

  async requireRunningAccess(run: WorkspaceRun, profile: WorkspaceExecutionProfile): Promise<void> {
    const { spec,computer } = await this.runningComputer(run,profile);
    // Admission lookup excludes native capacity policies/state and held reservations; draining still serves existing work.
    if (!await this.targets.hasRunningEnsure(computer, run, spec, this.operations)) throw new Error('Original private GUI ensure is unavailable');
  }

  async readGuiWaitIdentity(run: WorkspaceRun,profile: WorkspaceExecutionProfile) {
    if (run.gui !== true) throw new Error('Private GUI workspace is unavailable');
    const { spec,computer } = await this.runningComputer(run,profile);
    const identity = await this.operations.readGuiWaitIdentity(run,computer,profile.machine!.architecture,spec);
    if (!identity) throw new Error('Original private GUI allocation is unavailable');
    return identity;
  }

  private async runningComputer(run: WorkspaceRun,profile: WorkspaceExecutionProfile) {
    const spec = machineWorkspaceSpec(profile, Boolean(run.gui));
    if (!profile.enabled || spec.gui !== run.gui || run.status !== 'running' || run.vncHostPort != null
      || !Number.isSafeInteger(run.generation)) throw new Error('Private GUI workspace is unavailable');
    assertRunPlacement(run, profile, Number(run.generation));
    const computer = await this.computers.findOwned(run.computerId, run.userId);
    if (!computer || !matchesPlacement(computer.placement, profile)) throw new Error('Machine Computer placement conflicts');

    return { spec,computer };
  }

  async validateStorage(profile: WorkspaceExecutionProfile, storage: WorkspaceStorageBinding, lifecycle: WorkspaceLifecycleContext | undefined) {
    const resolved = await this.resolve(profile, lifecycle);
    assertStorageBinding(storage, resolved.run);
    return resolved;
  }

  async validateManagementStorage(profile: WorkspaceExecutionProfile, storage: WorkspaceStorageBinding, lifecycle: WorkspaceLifecycleContext | undefined) {
    const resolved = await this.resolve(profile, lifecycle, 'workspace.delete');
    assertStorageBinding(storage, resolved.run);
    return resolved;
  }

  async execute(profile: WorkspaceExecutionProfile, lifecycle: WorkspaceLifecycleContext | undefined,
    kind: MachineOperation['kind'], generation: number, authority?: WorkspaceConnectionAuthority) {
    const { run, machine, pendingCapacityPreparation } = await this.resolve(profile, lifecycle, kind);
    if (!Number.isSafeInteger(generation) || generation < 1) throw new Error('Invalid machine runner generation');
    if (pendingCapacityPreparation && kind === 'workspace.ensure') {
      if (!lifecycle || !authority) throw new Error('Active capacity ensure requires original lifecycle and supervisor authority');
      lifecycle.abortSignal?.throwIfAborted();
      const accepted = await this.operations.prepareActiveCapacityEnsure({ operationId: randomUUID(), computerId: run.computerId,
        workspaceId: run.id, userId: run.userId, workspaceGeneration: generation, profileId: profile.id, profileRevision: profile.revision,
        spec: machineWorkspaceSpec(profile, Boolean(run.gui)), lease: lifecycle.lease, authority });
      return this.delivery.invoke(accepted.operation, lifecycle.abortSignal);
    }
    if (pendingCapacityPreparation && (kind === 'workspace.stop' || kind === 'workspace.delete')) {
      if (!lifecycle) throw new Error('Active capacity retirement requires its original lifecycle');
      lifecycle.abortSignal?.throwIfAborted();
      const retirementGeneration = kind === 'workspace.stop' ? stopLeaseGeneration(run, lifecycle, generation) : generation;
      const accepted = await this.operations.prepareActiveCapacityRetirement({ operationId: randomUUID(), computerId: run.computerId,
        workspaceId: run.id, userId: run.userId, workspaceGeneration: retirementGeneration, fenceThroughGeneration: retirementGeneration, kind, lease: lifecycle.lease });
      return this.delivery.invoke(accepted.operation, lifecycle.abortSignal);
    }
    const request = { version: 1 as const, id: randomUUID(), kind, binding: { machineId: machine.id, userId: run.userId,
      computerId: machine.computerId, assignmentGeneration: machine.assignmentGeneration, workspaceId: run.id, workspaceGeneration: generation },
    };
    const unsigned = kind === 'workspace.ensure'
      ? { ...request, kind, spec: machineWorkspaceSpec(profile, Boolean(run.gui)) }
      : request;
    const command = MachineOperationSchema.parse({ ...unsigned, requestDigest: operationDigest(unsigned) });
    lifecycle?.abortSignal?.throwIfAborted();
    await this.operations.prepare(command, lifecycle!.lease, authority);

    return this.delivery.invoke(command, lifecycle?.abortSignal);
  }

  private async resolve(profile: WorkspaceExecutionProfile, lifecycle: WorkspaceLifecycleContext | undefined, kind: MachineOperation['kind'] = 'workspace.ensure') {
    lifecycle?.abortSignal?.throwIfAborted();
    if (!profile.machine || !lifecycle) throw new Error('Machine execution requires a durable workspace lifecycle lease');
    const run = await this.runs.findById(lifecycle.lease.workspaceId);
    assertRunPlacement(run, profile, lifecycle.lease.generation);
    const gui = machineWorkspaceSpec(profile, Boolean(run.gui)).gui;
    if (Boolean(run.gui) !== gui || (gui && kind === 'workspace.ensure' && !profile.enabled)) throw new Error('Machine workspace GUI policy conflicts');
    const computer = await this.computers.findOwned(run.computerId, run.userId);
    if (!computer || !matchesPlacement(computer.placement, profile)) throw new Error('Machine Computer placement conflicts');
    const pendingCapacityPreparation = !gui && await this.operations.requiresCapacityPreparation(computer.id);
    const target = gui || (kind === 'workspace.ensure' && !pendingCapacityPreparation)
      ? await this.targets.resolve(computer) : await this.targets.resolveManagement(computer);

    return { run, ...target, pendingCapacityPreparation };
  }
}

function stopLeaseGeneration(run: WorkspaceRun, lifecycle: WorkspaceLifecycleContext, generation: number): number {
  const current = lifecycle.lease.generation;
  if (!Number.isSafeInteger(current) || current < 1) throw new Error('Original native stop generations differ');
  // A retained workspace may hold the previous runner until its stop is confirmed under the next lease.
  if (generation !== current && (current !== generation + 1 || run.status !== 'retained'
    || run.generation !== current || run.runnerId !== `gaia-workspace-${run.id}-${generation}`)) {
    throw new Error('Original retained runner and current native stop lease differ');
  }
  return current;
}

function assertStorageBinding(storage: WorkspaceStorageBinding, run: WorkspaceRun): void {
  const id = run.id;
  if (storage.workspace !== `gaia-workspace-${id}` || storage.state !== `gaia-workspace-state-${id}`
    || storage.workspace !== run.storageId || storage.state !== run.stateStorageId) throw new Error('Machine workspace storage binding conflicts');
}

function assertRunPlacement(run: WorkspaceRun | null, profile: WorkspaceExecutionProfile, generation: number): asserts run is WorkspaceRun & { computerId: string } {
  if (!run?.durable || !run.computerId || run.generation !== generation || run.runnerProvider !== profile.provider
    || !matchesPlacement(run.placement, profile)) throw new Error('Machine workspace placement is unavailable');
}

function matchesPlacement(placement: WorkspaceExecutionPlacement | undefined, profile: WorkspaceExecutionProfile): boolean {
  return Boolean(placement?.profileId === profile.id && placement.profileRevision === profile.revision && placement.provider === profile.provider);
}
