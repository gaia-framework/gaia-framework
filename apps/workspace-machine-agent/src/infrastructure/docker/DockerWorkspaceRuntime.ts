import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { assertOriginalClosedActiveJournalResult, type ActiveOperationRecord } from '../../operations/OperationJournal.js';
import { createHash } from 'node:crypto';
import { GUI_SECCOMP_PROFILE_SHA256, guiWorkloadSecurityOptions } from './GuiSeccompProfile.js';
import { assertGuiContainerResources, GUI_CONTAINER_RESOURCE_PROFILE, workspaceContainerResources, workloadReadinessTimeoutMs } from './DockerWorkspaceResourceProfile.js';
import { assertGuiImages, parseGuiRuntimePolicy, type GuiRuntimePolicy } from '../../config/GuiRuntimePolicy.js';

import type Docker from 'dockerode';
import { WorkspaceLifecycleError, type EnsureWorkspaceOperation, type ManagedWorkspace,
  type WorkspaceMachineRuntime, type MachineReservationContainerObservation, type MachineReservationInventoryObservation } from '../../workspaces/WorkspaceLifecycleContracts.js';
import { ManagedWorkspaceStorage, type ManagedWorkspacePaths } from '../../storage/ManagedWorkspaceStorage.js';
import { DockerMachinePreflight } from './DockerMachinePreflight.js';
import type { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { join } from 'node:path';
import {
  type WorkspaceBinding, type WorkspaceConnectionAuthority, activeCapacityValueDigest,
  assertActiveCapacityRetirement, type ActiveCapacityEnsureOperation,
  type ActiveCapacityRetirementOperation, type ActiveCapacityOperation,
  type OriginalNativeCapacityRetirement,
} from '@gaia-framework/workspace-machine-protocol';
import { assertOriginalActiveCapacityOperation, withOriginalActiveCapacityOperation,
  type OriginalActiveMachineCapacityGeneration } from '../../workspaces/native-capacity/NativeClosedMachineCapacityReconciliation.js';
import { OriginalNativeWorkspaceActor, withOriginalNativeContainerInventory, withOriginalNativeWorkloadScopes,
  assertOriginalOwnedCapacityActors, type OriginalLinuxMachineCapacityConfinement } from '../../workspaces/LinuxMachineCapacityConfinement.js';
import { ProtectedMachineCapacitySnapshot } from '../../workspaces/ProtectedMachineCapacitySnapshot.js';
import { originalActiveCapacityRetirementRows } from '../../workspaces/native-capacity/NativeClosedMachineCapacityReconciliation.js';

type Role = 'supervisor' | 'workload';
export interface DockerWorkspacePolicy { machineId: string; supervisorExtraHosts?: readonly string[]; guiDelivery?: GuiRuntimePolicy }

/** Narrow management operations; workload containers never receive the Docker socket or agent state. */
export class DockerWorkspaceRuntime implements WorkspaceMachineRuntime {
  private readonly guiPolicy?: GuiRuntimePolicy;
  private readonly originalActiveWorkspaces = new Map<string, { operation: ActiveCapacityEnsureOperation; actors: OriginalNativeWorkspaceActor[];
    work?: Promise<void>; settled: boolean; storage: 'not-entered' | 'entered' | 'ready' }>();

  constructor(private readonly docker: Docker, private readonly preflightCheck: DockerMachinePreflight,
    private readonly storage: ManagedWorkspaceStorage, private readonly state: ProtectedStateDirectory,
    private readonly policy: DockerWorkspacePolicy) {
    if (policy.guiDelivery) this.guiPolicy = parseGuiRuntimePolicy(policy.guiDelivery);
  }

  async performanceCounters(workspace: ManagedWorkspace) {
    if (workspace.state !== 'running' || !workspace.spec.gui) return;
    const roles = await Promise.all((['supervisor', 'workload'] as const).map(async role => {
      const info = await this.inspect(workspace, role);
      if (!info?.State.Running || info.State.Restarting || info.State.Paused) return;
      // Read by the immutable container ID verified against the protected workspace journal.
      const stats = await this.docker.getContainer(info.Id).stats({ stream: false, 'one-shot': true });
      return { id: info.Id, cpuNs: stats.cpu_stats.cpu_usage.total_usage, memoryBytes: stats.memory_stats.usage,
        hoverGesture: info.Config.Labels?.['org.gaia.desktop.hover-gesture'] === '1',
        orderedPointer: info.Config.Labels?.['org.gaia.desktop.ordered-pointer'] === '1',
        interactiveDrag: info.Config.Labels?.['org.gaia.desktop.interactive-drag'] === '1',
        supports60: info.Config.Labels?.['org.gaia.desktop.max-fps'] === '60' };
    }));
    const [supervisor, workload] = roles;
    if (!supervisor || !workload) return;

    return { identity: supervisor.id + ':' + workload.id, cpuNs: supervisor.cpuNs + workload.cpuNs,
      memoryBytes: supervisor.memoryBytes + workload.memoryBytes, interactiveDrag: supervisor.interactiveDrag && workload.interactiveDrag,
      hoverGesture: supervisor.hoverGesture && workload.hoverGesture,
      orderedPointer: supervisor.orderedPointer && workload.orderedPointer,
      supports60: supervisor.supports60 && workload.supports60 };
  }

  async verifyReservations(workspaces: ManagedWorkspace[]): Promise<void> {
    const known = new Map(workspaces.map(workspace => [workspace.binding.workspaceId, workspace]));
    if (workspaces.some(workspace => workspace.binding.machineId !== this.policy.machineId)) throw new Error('Machine state belongs to another identity');
    const resources = await this.docker.listContainers({ all: true, filters: { label: [`gaia.machine.id=${this.policy.machineId}`] } });
    for (const resource of resources) {
      const workspace = known.get(resource.Labels['gaia.workspace.id']), role = resourceRole(resource.Labels['gaia.workspace.role']);
      if (!workspace || ['stopped', 'deleted'].includes(workspace.state)
        || String(workspace.binding.workspaceGeneration) !== resource.Labels['gaia.workspace.generation']) throw new Error('Unaccounted workspace resource requires recovery');
      const inspected = await this.inspect(workspace, role);
      if (inspected?.Id !== resource.Id) throw new Error('Workspace resource identity changed');
    }
  }

  async observeReservationInventory(workspaces: readonly ManagedWorkspace[]): Promise<MachineReservationInventoryObservation> {
    await this.storage.verify();
    const first = await this.reservationInventory(workspaces), second = await this.reservationInventory(workspaces);
    if (JSON.stringify(first) !== JSON.stringify(second)) throw new Error('Reservation container inventory changed during observation');
    return Object.freeze({ kind: 'machine-labelled-docker-containers', machineId: this.policy.machineId,
      completeHostInventory: false, containers: Object.freeze(second) });
  }

  private async reservationInventory(workspaces: readonly ManagedWorkspace[]): Promise<MachineReservationContainerObservation[]> {
    const known = new Map(workspaces.map(workspace => [workspace.binding.workspaceId, workspace]));
    if (known.size !== workspaces.length || workspaces.some(workspace => workspace.binding.machineId !== this.policy.machineId)) {
      throw new Error('Reservation inventory identity differs');
    }
    const resources = await this.docker.listContainers({ all: true, filters: { label: [`gaia.machine.id=${this.policy.machineId}`] } });
    const result: MachineReservationContainerObservation[] = [], seen = new Set<string>();
    for (const resource of resources) {
      const workspace = known.get(resource.Labels['gaia.workspace.id']), role = resourceRole(resource.Labels['gaia.workspace.role']);
      if (!workspace || ['stopped', 'deleted'].includes(workspace.state)
        || String(workspace.binding.workspaceGeneration) !== resource.Labels['gaia.workspace.generation']) throw new Error('Unaccounted reservation resource requires recovery');
      const key = `${workspace.binding.workspaceId}:${role}`;
      if (seen.has(key)) throw new Error('Duplicate reservation resource role');
      seen.add(key); const info = await this.inspect(workspace, role);
      if (!info || info.Id !== resource.Id) throw new Error('Reservation resource identity changed');
      result.push(reservationObservation(workspace, role, info));
    }

    return result.sort((a, b) => compareOrdinalStrings(a.id, b.id));
  }

  async preflight(operation: EnsureWorkspaceOperation): Promise<void> { return this.preflightSpec(operation.spec); }

  private async preflightSpec(spec: EnsureWorkspaceOperation['spec']): Promise<void> {
    if (spec.gui) { try { assertGuiImages(this.guiPolicy, { supervisor: spec.supervisorImage, workload: spec.workloadImage }); }
      catch { throw new WorkspaceLifecycleError('image_rejected'); } }
    workspaceContainerResources(spec, 'workload');
    try { await this.storage.verify(); } catch { throw new WorkspaceLifecycleError('storage_unavailable'); }
    try {
      const machine = await this.preflightCheck.inspect({ supervisor: spec.supervisorImage, workload: spec.workloadImage }, Boolean(spec.gui));
      if (spec.cpuMillis > machine.physicalCapacity.cpuMillis || spec.memoryBytes > machine.physicalCapacity.memoryBytes) {
        throw new WorkspaceLifecycleError('capacity_unavailable');
      }
    }
    catch (error) {
      if (error instanceof WorkspaceLifecycleError) throw error;
      const code = (error as { code?: string }).code;
      if (code === 'storage_unavailable') throw new WorkspaceLifecycleError('storage_unavailable');
      throw new WorkspaceLifecycleError('image_rejected');
    }
  }

  async observe(workspace: ManagedWorkspace): Promise<'running' | 'stopped' | 'outcome_unknown'> {
    await this.storage.paths(workspace.binding);
    const containers = await Promise.all((['supervisor', 'workload'] as const).map(role => this.inspect(workspace, role)));
    if (containers.every(container => !container || (!container.State.Running && container.State.Pid === 0))) return 'stopped';
    if (containers.every(container => container?.State.Running && !container.State.Restarting && !container.State.Paused)) return 'running';
    return 'outcome_unknown';
  }

  async ensure(workspace: ManagedWorkspace, authority: WorkspaceConnectionAuthority): Promise<void> {
    const gui = workspace.spec.gui ? assertGuiImages(this.guiPolicy, { supervisor: workspace.spec.supervisorImage, workload: workspace.spec.workloadImage }) : undefined;
    workspaceContainerResources(workspace.spec, 'workload');
    if (gui) await this.preflightCheck.inspect({ supervisor: workspace.spec.supervisorImage, workload: workspace.spec.workloadImage }, true);
    await this.assertNoWorkspaceResources(workspace.binding.workspaceId);
    // Never adopt an existing container after an uncertain create. Reconciliation is observation only.
    for (const role of ['supervisor', 'workload'] as const) if (await this.inspect(workspace, role)) throw new Error('Workspace generation already has resources');
    const paths = await this.storage.prepare(workspace.binding, authority, gui);
    await this.create(workspace, 'workload', paths, Boolean(authority.caPem));
    await this.waitForSocket(workspace);
    await this.create(workspace, 'supervisor', paths, Boolean(authority.caPem));
    if (await this.observe(workspace) !== 'running') throw new Error('Workspace startup was not observed');
  }

  async stop(workspace: ManagedWorkspace): Promise<void> {
    await this.storage.verify();
    const stopped: Array<{ id: string; role: Role; pid: number; exitCode: number }> = [];
    for (const role of ['supervisor', 'workload'] as const) {
      let info = await this.inspect(workspace, role);
      if (!info) continue;
      const container = this.docker.getContainer(info.Id), wasRunning = info.State.Running;
      if (wasRunning) await container.stop({ t: 15 });
      info = await this.inspect(workspace, role);
      if (!info || info.State.Running || info.State.Pid !== 0) throw new Error('Workspace writer fencing is unconfirmed');
      if (wasRunning && info.State.ExitCode !== 0) throw new Error('Workspace did not stop normally');
      stopped.push({ id: info.Id, role, pid: info.State.Pid, exitCode: info.State.ExitCode });
    }
    // A stopped container must not be restartable after its private connection authority is replaced.
    for (const item of stopped) await this.docker.getContainer(item.id).remove();
    await this.assertNoWorkspaceResources(workspace.binding.workspaceId);
    await this.state.replace('fences', `${workspace.binding.workspaceId}-${workspace.binding.workspaceGeneration}.json`,
      JSON.stringify({ binding: workspace.binding, stopped, observedAt: new Date().toISOString() }));
  }

  async delete(workspace: ManagedWorkspace): Promise<void> {
    for (const role of ['supervisor', 'workload'] as const) if (await this.inspect(workspace, role)) throw new Error('Workspace resources must be fenced before storage deletion');
    await this.assertNoWorkspaceResources(workspace.binding.workspaceId);
    await this.storage.delete(workspace.binding);
  }

  async stopUnallocated(binding: WorkspaceBinding): Promise<void> {
    await this.storage.verify();
    await this.assertNoWorkspaceResources(binding.workspaceId);
    await this.state.replace('fences', `${binding.workspaceId}-${binding.workspaceGeneration}.json`,
      JSON.stringify({ binding, stopped: [], absent: true, observedAt: new Date().toISOString() }));
  }

  async deleteUnallocated(binding: WorkspaceBinding): Promise<void> {
    await this.stopUnallocated(binding);
    await this.storage.delete(binding);
  }

  private async assertNoWorkspaceResources(workspaceId: string): Promise<void> {
    const resources = await this.docker.listContainers({ all: true, filters: { label: [`gaia.workspace.id=${workspaceId}`] } });
    if (resources.length) throw new Error('Existing workspace resources require confirmed writer fencing');
  }

  private async inspect(workspace: ManagedWorkspace, role: Role): Promise<Docker.ContainerInspectInfo | undefined> {
    let info: Docker.ContainerInspectInfo;
    try { info = await this.docker.getContainer(resourceName(workspace, role)).inspect(); }
    catch (error) { if ((error as { statusCode?: number }).statusCode === 404) {
      return undefined;
    }
    throw error; }
    const labels = resourceLabels(workspace, role);
    const reference = role === 'supervisor' ? workspace.spec.supervisorImage : workspace.spec.workloadImage;
    const image = await this.docker.getImage(reference).inspect();
    if (!Object.entries(labels).every(([key, value]) => info.Config.Labels?.[key] === value)
      || info.Image !== image.Id || info.Config.Image !== reference) {
      throw new Error('Workspace resource ownership conflict');
    }
    assertGuiContainerResources(workspace.spec, role, info.HostConfig);

    return info;
  }

  async ensureActive(workspace: ManagedWorkspace, operation: ActiveCapacityEnsureOperation,
    generation: OriginalActiveMachineCapacityGeneration, authority: WorkspaceConnectionAuthority): Promise<void> {
    assertOriginalActiveCapacityOperation(generation, operation);
    const key = activeWorkspaceKey(workspace.binding);
    if (this.originalActiveWorkspaces.has(key) || workspace.operationId !== operation.id
      || JSON.stringify(workspace.binding) !== JSON.stringify(operation.binding)) throw new Error('Active workspace original identity differs');
    await this.preflightSpec(operation.spec);
    assertOriginalActiveCapacityOperation(generation, operation);
    const owner: { operation: ActiveCapacityEnsureOperation; actors: OriginalNativeWorkspaceActor[]; work?: Promise<void>;
      settled: boolean; storage: 'not-entered' | 'entered' | 'ready' } = {
      operation: structuredClone(operation), actors: [], settled: false, storage: 'not-entered' };
    // Keep this owner before the first storage/create await, including every partial original actor.
    this.originalActiveWorkspaces.set(key, owner);
    originalActiveRuntimeWork.add(owner);
    owner.work = Promise.resolve().then(() => withOriginalActiveCapacityOperation(generation, operation, async current => {
      await this.assertNativeInventory(current, this.originalActiveBindings()); assertOriginalActiveCapacityOperation(generation, operation);
      const gui = workspace.spec.gui ? assertGuiImages(this.guiPolicy, { supervisor: workspace.spec.supervisorImage, workload: workspace.spec.workloadImage }) : undefined;
      owner.storage = 'entered';
      const paths = await this.storage.prepare(workspace.binding, authority, gui); owner.storage = 'ready'; assertOriginalActiveCapacityOperation(generation, operation);
      for (const role of ['workload', 'supervisor'] as const) {
        const recipe = this.creationOptions(workspace, role, paths, Boolean(authority.caPem));
        const body = { ...recipe, HostConfig: { ...recipe.HostConfig, CgroupParent: 'gaiaworkloads.slice',
          CgroupnsMode: 'private', Privileged: false, PidMode: '' } };
        const actor = await OriginalNativeWorkspaceActor.create(current, generation, operation, role, resourceName(workspace, role), body,
          original => { owner.actors.push(original); });
        assertOriginalActiveCapacityOperation(generation, operation);
        await actor.start(current, generation); assertOriginalActiveCapacityOperation(generation, operation);
        if (role === 'workload') await actor.waitForReadiness(current, generation);
      }
      if (owner.actors.length !== 2) throw new Error('Both original active actors are required');
      for (const actor of owner.actors) if (await actor.observe(current) !== 'running') throw new Error('Original active actor is not running');
      await this.assertNativeInventory(current, this.originalActiveBindings()); assertOriginalActiveCapacityOperation(generation, operation);
    }));
    void owner.work.catch(() => undefined);
    try { await owner.work; } finally { owner.settled = true; }
  }

  async observeActive(workspace: ManagedWorkspace, operation: ActiveCapacityOperation,
    generation: OriginalActiveMachineCapacityGeneration): Promise<'running' | 'outcome_unknown'> {
    assertOriginalActiveCapacityOperation(generation, operation);
    const owner = this.originalActiveWorkspaces.get(activeWorkspaceKey(workspace.binding));
    if (owner?.actors.length !== 2 || owner.operation.id !== workspace.operationId) return 'outcome_unknown';
    return withOriginalActiveCapacityOperation(generation, operation, async current => {
      for (const actor of owner.actors) if (await actor.observe(current) !== 'running') return 'outcome_unknown';
      return 'running';
    });
  }

  async retireActive(workspace: ManagedWorkspace | undefined, operation: ActiveCapacityRetirementOperation,
    generation: OriginalActiveMachineCapacityGeneration): Promise<OriginalActiveWorkspaceRetirement> {
    assertOriginalActiveCapacityOperation(generation, operation);
    const coverage = originalActiveCapacityRetirementRows(generation, operation);
    return withOriginalActiveCapacityOperation(generation, operation, async current => {
      const allOwned = [...this.originalActiveWorkspaces.values()].filter(owner => owner.operation.binding.workspaceId === operation.binding.workspaceId
        && owner.operation.binding.workspaceGeneration <= operation.fenceThroughGeneration);
      for (const owner of allOwned) {
        const expected = coverage.filter(row => row.ensureOperationId === owner.operation.id && row.reservationId === owner.operation.reservation.id
          && row.specDigest === owner.operation.specDigest && row.binding.workspaceGeneration === owner.operation.binding.workspaceGeneration);
        // Previously completed actors can corroborate a later fence, but no second stop/remove is entered.
        requireActiveRuntimeRetirementCoverage(owner, expected.length);
        // Work may reject, but the actual owner and actor dispositions still decide whether it is known settled.
        const originalWork = owner.work;
        if (!originalWork) throw new Error('Original actor retirement coverage differs');
        await originalWork.catch(() => undefined);
      }
      const owned = allOwned.filter(owner => coverage.some(row => row.ensureOperationId === owner.operation.id));
      for (const owner of owned) for (const actor of [...owner.actors].reverse()) if (!actor.retired) await actor.stop(current, generation, operation);
      for (const owner of owned) for (const actor of [...owner.actors].reverse()) if (!actor.retired) await actor.remove(current, generation, operation);
      assertOriginalActiveCapacityOperation(generation, operation);
      const scopes = owned.flatMap(owner => owner.actors.flatMap(actor => actor.retirementScopes));
      // Any target without an original local actor is retired only by the SAME complete native writer/namespace
      // observation enclosing this callback. Pending/unknown local create owners make that observation refuse.
      const resources: Array<{ generation: number; sha256: string }> = [];
      const generations = new Set([...coverage.map(row => row.binding.workspaceGeneration), ...(workspace ? [workspace.binding.workspaceGeneration] : [])]);
      if (!generations.size) generations.add(operation.binding.workspaceGeneration);
      for (const workspaceGeneration of [...generations].sort((one, two) => one - two)) {
        const actors = owned.filter(owner => owner.operation.binding.workspaceGeneration === workspaceGeneration).flatMap(owner => owner.actors)
          .filter(actor => !actor.knownNoSend);
        const binding = { ...operation.binding, workspaceGeneration };
        if (!actors.length && workspace && workspace.binding.workspaceGeneration === workspaceGeneration
          && ['stopped', 'deleted'].includes(workspace.state) && !coverage.some(row => row.binding.workspaceGeneration === workspaceGeneration)) {
          // Retain the original historical terminal receipt; do not overwrite it with an invented empty stop.
          resources.push({ generation: workspaceGeneration, sha256: await this.originalActiveReceipt('fences', `${binding.workspaceId}-${workspaceGeneration}.json`) });
          continue;
        }
        const bytes = JSON.stringify({ binding, stopped: actors.map(actor => { const row = actor.terminal;
          return { id: row.containerId, role: row.role, pid: row.pid, exitCode: row.exitCode }; }), observedAt: new Date().toISOString() });
        const name = `${binding.workspaceId}-${workspaceGeneration}.json`;
        await this.state.replace('fences', name, bytes); assertOriginalActiveCapacityOperation(generation, operation);
        resources.push({ generation: workspaceGeneration, sha256: await this.originalActiveReceipt('fences', name, bytes) });
        assertOriginalActiveCapacityOperation(generation, operation);
      }
      const admission = await this.originalActiveReceipt('workspace-admission-fences', operation.binding.workspaceId + '.json');
      if (operation.kind === 'workspace.delete') { await this.storage.delete(operation.binding); assertOriginalActiveCapacityOperation(generation, operation); }
      const proof: OriginalNativeCapacityRetirement = { version: 1, profile: 'gaia-original-active-capacity-retirement-v1',
        operationId: operation.id, requestDigest: operation.requestDigest, reference: operation.activation, binding: operation.binding,
        fenceThroughGeneration: operation.fenceThroughGeneration, targets: operation.retirements,
        admissionReceiptSha256: admission, resourceReceiptSha256: activeCapacityValueDigest(resources), cgroupEmptyScopes: scopes,
        acceptedLifetimesSettledSha256: activeCapacityValueDigest({ actualBoundary: current.boundaryDigest, coverage,
          lifetimes: owned.flatMap(owner => owner.actors.map(actor => actor.lifetimesSha256)), resources }) };
      assertActiveCapacityRetirement(operation, proof); assertOriginalActiveCapacityOperation(generation, operation);
      return OriginalActiveWorkspaceRetirement.mint(originalRetirementMintKey, generation, operation, proof);
    });
  }

  async settleActiveRetirement(retirement: OriginalActiveWorkspaceRetirement, generation: OriginalActiveMachineCapacityGeneration,
    operation: ActiveCapacityRetirementOperation, record: ActiveOperationRecord): Promise<void> {
    assertOriginalActiveWorkspaceRetirement(retirement, generation, operation);
    assertOriginalClosedActiveJournalResult(record, operation);
    if (!['stopped', 'deleted'].includes(record.state) || activeCapacityValueDigest(record.retirement) !== activeCapacityValueDigest(retirement.proof)) throw new Error('Original retirement journal differs');
    for (const [key, owner] of this.originalActiveWorkspaces) {
      if (!operation.retirements.some(row => row.ensureOperationId === owner.operation.id && row.reservationId === owner.operation.reservation.id
        && row.workspaceGeneration === owner.operation.binding.workspaceGeneration && row.specDigest === owner.operation.specDigest)) continue;
      if (!owner.work || !owner.settled || owner.storage === 'entered' || !owner.actors.every(actor => actor.retired)) throw new Error('Original retired work is not settled');
      await owner.work.catch(() => undefined);
      this.originalActiveWorkspaces.delete(key); originalActiveRuntimeWork.delete(owner);
    }
  }

  private originalActiveBindings(): Array<Pick<ManagedWorkspace, 'binding' | 'state'>> {
    return [...this.originalActiveWorkspaces.values()].filter(owner => owner.actors.some(actor => !actor.retired && !actor.knownNoSend))
      .map(owner => ({ binding: owner.operation.binding, state: 'provisioning' }));
  }

  private async assertNativeInventory(current: OriginalLinuxMachineCapacityConfinement, workspaces: readonly Pick<ManagedWorkspace, 'binding' | 'state'>[]): Promise<void> {
    await withOriginalNativeContainerInventory(current, inventory => withOriginalNativeWorkloadScopes(current, inventory,
      scopes => assertOriginalOwnedCapacityActors(current, inventory, scopes, workspaces)));
  }

  private async originalActiveReceipt(namespace: string, name: string, expected?: string): Promise<string> {
    const snapshot = new ProtectedMachineCapacitySnapshot();
    let bytes: string | undefined;
    const errors: unknown[] = [];
    try { bytes = await snapshot.file(join(this.state.root, namespace, name));
      if (expected !== undefined && bytes !== expected) throw new Error('Original active receipt readback differs');
      await snapshot.verify(); } catch (error_) { errors.push(error_); }
    try { await snapshot.close(); } catch (error_) { errors.push(error_); }
    if (errors.length) throw new AggregateError(errors, 'Original active receipt is unavailable');
    if (bytes === undefined) throw new Error('Original active receipt is unavailable');

    return createHash('sha256').update(bytes).digest('hex');
  }

  private creationOptions(workspace: ManagedWorkspace, role: Role, paths: ManagedWorkspacePaths, ca: boolean): Docker.ContainerCreateOptions {
    const supervisor = role === 'supervisor';
    const resources = workspaceContainerResources(workspace.spec, role);
    return { name: resourceName(workspace, role), Labels: resourceLabels(workspace, role),
      Image: supervisor ? workspace.spec.supervisorImage : workspace.spec.workloadImage, User: '1000:1000', WorkingDir: '/workspace',
      Cmd: ['node', `/app/apps/workspace-executor/dist/isolated/${role}/main.js`],
      Env: supervisor ? ['GAIA_ISOLATED_SUPERVISOR=true', ...(ca ? ['NODE_EXTRA_CA_CERTS=/run/gaia-ca.pem'] : [])]
        : ['GAIA_ISOLATED_WORKLOAD=true', `GAIA_WORKSPACE_ID=${workspace.binding.workspaceId}`, `GAIA_WORKSPACE_GENERATION=${workspace.binding.workspaceGeneration}`,
          ...(workspace.spec.gui ? ['GAIA_WORKLOAD_GUI=true', 'GAIA_WORKLOAD_BROWSER=true'] : []),
          'HOME=/workspace-home', 'XDG_CONFIG_HOME=/workspace-home/.config', 'XDG_CACHE_HOME=/workspace-home/.cache', 'XDG_DATA_HOME=/workspace-home/.local/share'],
      HostConfig: { ReadonlyRootfs: true, CapDrop: ['ALL'], SecurityOpt: guiWorkloadSecurityOptions(!supervisor && Boolean(workspace.spec.gui)), PidsLimit: resources.pidsLimit,
        ...(resources.init ? { Init: true } : {}),
        RestartPolicy: { Name: 'no' }, NetworkMode: supervisor ? 'bridge' : 'none',
        NanoCpus: resources.nanoCpus, Memory: resources.memoryBytes,
        Tmpfs: { '/tmp': 'rw,nosuid,nodev,noexec,size=64m',
          ...(!supervisor && workspace.spec.gui ? { '/run/gaia-display': 'rw,nosuid,nodev,noexec,size=1m,mode=0700,uid=1000,gid=1000' } : {}) },
        ...(supervisor && this.policy.supervisorExtraHosts ? { ExtraHosts: [...this.policy.supervisorExtraHosts] } : {}),
        Mounts: workspaceMounts(supervisor, paths, ca, Boolean(workspace.spec.gui)) } };
  }

  private async create(workspace: ManagedWorkspace, role: Role, paths: ManagedWorkspacePaths, ca: boolean): Promise<void> {
    const container = await this.docker.createContainer(this.creationOptions(workspace, role, paths, ca));
    await container.start();
  }

  private async waitForSocket(workspace: ManagedWorkspace): Promise<void> {
    const deadline = performance.now() + workloadReadinessTimeoutMs(workspace.spec);
    while (performance.now() < deadline) {
      const info = await this.inspect(workspace, 'workload');
      if (!info?.State.Running) throw new Error('Workload exited before readiness');
      const logs = await this.docker.getContainer(info.Id).logs({ stdout: true, stderr: false, tail: 10 });
      if (performance.now() >= deadline) break;
      if (logs.toString().includes('Isolated workload action service ready')) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Workload readiness timed out');
  }
}

function workspaceMounts(supervisor: boolean, paths: ManagedWorkspacePaths, ca: boolean, gui: boolean): Docker.MountSettings[] {
  const mounts: Docker.MountSettings[] = [
    { Type: 'bind', Source: paths.files, Target: '/workspace', ReadOnly: supervisor },
    { Type: 'bind', Source: paths.socket, Target: '/run/gaia-action', ReadOnly: supervisor },
  ];
  if (gui) {
    if (!paths.egress) throw new Error('Protected GUI egress path is absent');
    mounts.push({ Type: 'bind', Source: paths.egress, Target: '/run/gaia-egress', ReadOnly: !supervisor });
  }
  if (!supervisor) return [...mounts, { Type: 'bind', Source: paths.home, Target: '/workspace-home' }];
  mounts.push({ Type: 'bind', Source: paths.state, Target: '/workspace-state' });
  if (ca) mounts.push({ Type: 'bind', Source: paths.ca, Target: '/run/gaia-ca.pem', ReadOnly: true });

  return mounts;
}

function resourceName(workspace: ManagedWorkspace, role: Role): string {
  return `gaia-machine-${workspace.binding.machineId.slice(0, 8)}-${workspace.binding.workspaceId}-${workspace.binding.workspaceGeneration}-${role}`;
}

function resourceRole(value: string): Role {
  if (value === 'supervisor' || value === 'workload') return value;
  throw new Error('Unaccounted workspace resource role');
}

function resourceLabels(workspace: ManagedWorkspace, role: Role): Record<string, string> {
  const binding = workspace.binding;
  return { 'gaia.machine.id': binding.machineId, 'gaia.computer.id': binding.computerId,
    'gaia.workspace.id': binding.workspaceId, 'gaia.workspace.generation': String(binding.workspaceGeneration),
    'gaia.machine.assignment': String(binding.assignmentGeneration), 'gaia.workspace.role': role,
    ...(workspace.spec.gui ? { 'gaia.workspace.gui.resources': GUI_CONTAINER_RESOURCE_PROFILE } : {}),
    ...(role === 'workload' && workspace.spec.gui ? { 'gaia.workspace.gui.seccomp.sha256': GUI_SECCOMP_PROFILE_SHA256 } : {}),
    'gaia.owner.hash': createHash('sha256').update(binding.userId).digest('hex') };
}

function reservationObservation(workspace: ManagedWorkspace, role: Role, info: Docker.ContainerInspectInfo): MachineReservationContainerObservation {
  const { nanoCpus, memoryBytes } = workspaceContainerResources(workspace.spec, role);
  if (info.HostConfig.NanoCpus !== nanoCpus || info.HostConfig.Memory !== memoryBytes
    || !Number.isSafeInteger(info.State.Pid) || info.State.Pid < 0
    || typeof info.State.Running !== 'boolean' || typeof info.State.Restarting !== 'boolean' || typeof info.State.Paused !== 'boolean') {
    throw new Error('Reservation container limits or state differs');
  }
  return Object.freeze({ id: info.Id, workspaceId: workspace.binding.workspaceId,
    workspaceGeneration: workspace.binding.workspaceGeneration, role, imageId: info.Image,
    running: info.State.Running, restarting: info.State.Restarting, paused: info.State.Paused, pid: info.State.Pid,
    nanoCpus, memoryBytes });
}

function activeWorkspaceKey(binding: WorkspaceBinding): string { return activeCapacityValueDigest(binding); }
const originalRetirementMintKey = Object.freeze({});
const originalWorkspaceRetirements = new WeakMap<OriginalActiveWorkspaceRetirement, {
  generation: OriginalActiveMachineCapacityGeneration; operation: ActiveCapacityRetirementOperation; proof: OriginalNativeCapacityRetirement;
}>();
/** Positive original runtime/fence/journal input ownership, separate from its serializable protocol projection. */
export class OriginalActiveWorkspaceRetirement {
  private constructor() {}

  static mint(key: object, generation: OriginalActiveMachineCapacityGeneration, operation: ActiveCapacityRetirementOperation,
    proof: OriginalNativeCapacityRetirement): OriginalActiveWorkspaceRetirement {
    if (key !== originalRetirementMintKey) throw new Error('Same original runtime retirement required');
    assertOriginalActiveCapacityOperation(generation, operation);
    assertActiveCapacityRetirement(operation, proof);
    const loan = new OriginalActiveWorkspaceRetirement();
    originalWorkspaceRetirements.set(loan,
      { generation, operation: structuredClone(operation), proof: structuredClone(proof) });
    Object.freeze(loan);
    return loan;
  }

  get proof(): OriginalNativeCapacityRetirement {
    const owner = originalWorkspaceRetirements.get(this);
    if (!owner) {
      throw new Error('Same original runtime retirement required');
    }
    return structuredClone(owner.proof);
  }
}

export function assertOriginalActiveWorkspaceRetirement(loan: OriginalActiveWorkspaceRetirement,
  generation: OriginalActiveMachineCapacityGeneration, operation: ActiveCapacityRetirementOperation): void {
  const owner = originalWorkspaceRetirements.get(loan);
  if (!owner || owner.generation !== generation || activeCapacityValueDigest(owner.operation) !== activeCapacityValueDigest(operation)) throw new Error('Same original runtime retirement required');
  assertOriginalActiveCapacityOperation(generation, operation);
  assertActiveCapacityRetirement(operation, owner.proof);
}


const originalActiveRuntimeWork = new Set<{ settled: boolean; storage: string; actors: readonly OriginalNativeWorkspaceActor[]; work?: Promise<void> }>();
/** Current actual process work, not a decoded journal classification. Called only inside genuine native power capture. */
export function assertOriginalActiveRuntimeTasksSettled(): void {
  if (originalActiveRuntimeWork.size) throw new Error('Original active runtime tasks or retirement journal are still owned');
}


/** Coverage/disposition DATA check only. The caller still awaits SAME work and every original actor stop/remove. */
export function requireActiveRuntimeRetirementCoverage(owner: {
  work?: Promise<void>; settled: boolean; storage: 'not-entered' | 'entered' | 'ready';
  actors: readonly Pick<OriginalNativeWorkspaceActor, 'retired'>[];
}, exactCurrentChargeMatches: number): void {
  if (!owner.work || !owner.settled || owner.storage === 'entered' || owner.actors.length > 2
    || exactCurrentChargeMatches !== 0 && exactCurrentChargeMatches !== 1
    || exactCurrentChargeMatches !== 1 && !owner.actors.every(actor => actor.retired)) throw new Error('Original actor retirement coverage differs');
}
