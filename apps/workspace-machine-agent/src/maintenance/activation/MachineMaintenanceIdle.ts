import { MachineAssignmentSchema, MachineOperationSchema, operationDigest, WorkspaceBindingSchema,
  type MachineAssignment } from '@gaia-framework/workspace-machine-protocol';
import type Docker from 'dockerode';
import { lstat, realpath, readdir } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { MachineIdentity } from '../../identity/MachineIdentity.js';
import { ExistingProtectedState } from '../../state/ExistingProtectedState.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { parseStoredManagedWorkspace } from '../../workspaces/ProtectedWorkspaceStore.js';
import type { ManagedWorkspace } from '../../workspaces/WorkspaceLifecycleContracts.js';
import { machineStatePath, type MachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { RetainedDataDisk } from '../../storage/RetainedDataDisk.js';
import type { MachineServiceInstallation } from '../MachineServiceInstallation.js';

/** Observations under closed cooperative admission. No stop/delete/adoption or physical-writer claim. */
export class MachineMaintenanceIdle {
  constructor(private readonly docker: Docker, private readonly config: MachineAgentConfig,
    private readonly installation: MachineServiceInstallation,
    private readonly disk: Pick<RetainedDataDisk, 'verify'> = new RetainedDataDisk(config.disk)) {}

  async assertIdle(): Promise<void> {
    await this.disk.verify();
    const state = new ExistingProtectedState(machineStatePath(this.config));
    await this.identity(state);
    const workspaces = await this.workspaces(state);
    await this.operations(state);
    await this.storage(workspaces);
    const protectedPaths = [machineStatePath(this.config), join(this.config.disk.mountpoint, 'managed-workspaces')];
    const protectedDevice = (await lstat(this.config.disk.mountpoint)).dev;
    for (const container of await this.docker.listContainers({ all: true })) {
      const info = await this.docker.getContainer(container.Id).inspect();
      if (info.Id !== container.Id) unavailable();
      await assertNoMaintenanceWriter(info, this.installation.assignment.machineId, protectedPaths, protectedDevice);
    }
    await this.disk.verify();
  }

  private async identity(state: ExistingProtectedState): Promise<void> {
    const identity = await MachineIdentity.loadExisting(new ProtectedStateDirectory(state.root));
    if (identity.machineId !== this.installation.assignment.machineId || identity.publicKey !== this.installation.publicKey) unavailable();
    assertAssignment(MachineAssignmentSchema.parse(JSON.parse(await state.read('identity', 'assignment.json'))), this.installation.assignment);
    if ((await state.names('identity')).includes('pending-machine.json')) {
      const pending = JSON.parse(await state.read('identity', 'pending-machine.json'));
      if (pending.machineId !== identity.machineId || pending.publicKey !== identity.publicKey) unavailable();
    }
  }

  private async workspaces(state: ExistingProtectedState): Promise<ManagedWorkspace[]> {
    const workspaces: ManagedWorkspace[] = [];
    for (const name of await state.names('workspaces')) {
      const workspace = parseStoredManagedWorkspace(await state.read('workspaces', stateName(name)), name.slice(0, -5));
      assertAssignment(workspace.binding, this.installation.assignment);
      if (!['stopped', 'deleted'].includes(workspace.state)) unavailable();
      const fence = JSON.parse(await state.read('workspace-admission-fences', name));
      assertMaintenanceAdmissionFence(workspace, fence, this.installation.assignment);
      await this.stoppedWriters(state, workspace);
      workspaces.push(workspace);
    }
    return workspaces;
  }

  private async stoppedWriters(state: ExistingProtectedState, workspace: ManagedWorkspace): Promise<void> {
    const binding = workspace.binding;
    const receipt = JSON.parse(await state.read('fences', binding.workspaceId + '-' + binding.workspaceGeneration + '.json'));
    const stoppedBinding = WorkspaceBindingSchema.parse(receipt.binding);
    if (!Object.entries(binding).every(([key, value]) => stoppedBinding[key as keyof typeof stoppedBinding] === value)
      || !Array.isArray(receipt.stopped) || !Number.isFinite(Date.parse(receipt.observedAt))) unavailable();
    if (receipt.stopped.some((item: Record<string, unknown>) => item?.pid !== 0 || item.exitCode !== 0
      || !['supervisor', 'workload'].includes(String(item.role)) || !/^[a-f0-9]{64}$/.test(String(item.id)))) unavailable();
  }

  private async operations(state: ExistingProtectedState): Promise<void> {
    for (const name of await state.names('operations')) {
      const record = JSON.parse(await state.read('operations', stateName(name)));
      const operation = MachineOperationSchema.parse(record.operation), { requestDigest, ...request } = operation;
      assertAssignment(operation.binding, this.installation.assignment);
      if (operation.id !== name.slice(0, -5) || operationDigest(request) !== requestDigest
        || !['running', 'stopped', 'deleted', 'rejected'].includes(record.state)) unavailable();
    }
  }

  private async storage(workspaces: ManagedWorkspace[]): Promise<void> {
    const root = join(this.config.disk.mountpoint, 'managed-workspaces');
    let names: string[];
    try { names = await readdir(root); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return; }
      throw error;
    }
    await assertWorkspaceStorageRoot(root);
    for (const name of names) {
      const workspace = workspaces.find(item => item.binding.workspaceId === name);
      if (workspace?.state !== 'stopped') unavailable();
      const owner = JSON.parse(await new ExistingProtectedState(root).read(name, 'owner.json'));
      const { machineId, computerId, userId, assignmentGeneration, workspaceId } = workspace.binding;
      const expected = { machineId, computerId, userId, assignmentGeneration, workspaceId };
      if (Object.keys(owner).length !== Object.keys(expected).length || !Object.entries(expected).every(([key, value]) => owner[key] === value)) unavailable();
    }
  }
}

export function assertMaintenanceAdmissionFence(workspace: ManagedWorkspace, fence: Record<string, unknown>, assignment: MachineAssignment): void {
  const binding = WorkspaceBindingSchema.parse(fence.binding);
  assertAssignment(binding, assignment);
  // A newer stop/delete fences delayed starts while the stored record and physical
  // stop receipt continue to identify the older writer. The receipt is checked separately.
  if (Object.keys(fence).length !== 2 || binding.workspaceId !== workspace.binding.workspaceId
    || binding.workspaceGeneration < workspace.binding.workspaceGeneration || typeof fence.deleted !== 'boolean'
    || (workspace.state === 'deleted' && !fence.deleted)) unavailable();
}

export interface MaintenanceContainerObservation {
  Config: { Labels?: Record<string, string> | null };
  State: { Running: boolean; Status?: string; Pid?: number; Paused?: boolean; Restarting?: boolean };
  HostConfig: { Privileged?: boolean; PidMode?: string; RestartPolicy?: { Name: string; MaximumRetryCount?: number } };
  Mounts: readonly { Type: string; Source: string; RW: boolean }[];
}

export async function assertNoMaintenanceWriter(info: MaintenanceContainerObservation, machineId: string, roots: readonly string[], protectedDevice?: number): Promise<void> {
  if (info.Config.Labels?.['gaia.machine.id'] === machineId) unavailable();
  assertNoPrivilegedWriter(info);
  for (const mount of info.Mounts) {
    if (mount.Type === 'tmpfs') continue;
    const source = await canonicalHostPath(mount.Source);
    if ((source === '/run/docker.sock' || source === '/var/run/docker.sock') && !isTerminalWithoutAutomaticRestart(info)) unavailable();
    if (mount.RW) await assertOutsideRetainedStorage(source, roots, protectedDevice);
  }
}

function isTerminalWithoutAutomaticRestart(info: MaintenanceContainerObservation): boolean {
  const state = info.State, restart = info.HostConfig.RestartPolicy;
  // Retained unrelated preflight containers have no actor after terminal PID0 and
  // no daemon restart policy. An external root can still restart them; these
  // observations and cooperative admission are not physical or malicious-root fencing.
  return state.Running === false && state.Status === 'exited' && state.Pid === 0
    && state.Paused === false && state.Restarting === false
    && restart?.Name === 'no' && restart.MaximumRetryCount === 0;
}

function assertNoPrivilegedWriter(info: MaintenanceContainerObservation): void {
  if (info.State.Running && (info.HostConfig.Privileged || info.HostConfig.PidMode === 'host')) unavailable();
}

async function assertOutsideRetainedStorage(source: string, roots: readonly string[], protectedDevice: number | undefined): Promise<void> {
  if (roots.some(root => pathsOverlap(source, root))) unavailable();
  // realpath does not resolve bind-mount aliases. Refuse every writable source on
  // the retained filesystem, including Docker local-driver volumes backed by it.
  if (protectedDevice !== undefined && await filesystemDevice(source) === protectedDevice) unavailable();
}

async function filesystemDevice(source: string): Promise<number> {
  let path = source;
  while (true) {
    try { return (await lstat(path)).dev; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(path);
      if (parent === path) { unavailable(); }
      path = parent;
    }
  }
}

async function assertWorkspaceStorageRoot(root: string): Promise<void> {
  const info = await lstat(root);
  if (!info.isDirectory() || info.uid !== 0 || (info.mode & 0o077) || await realpath(root) !== root) unavailable();
}

export function pathsOverlap(one: string, two: string): boolean {
  if (one === '/' || two === '/') return true;
  return one === two || one.startsWith(two + '/') || two.startsWith(one + '/');
}

async function canonicalHostPath(source: string): Promise<string> {
  if (!posix.isAbsolute(source) || posix.normalize(source) !== source) unavailable();
  let path = source;
  const suffix: string[] = [];
  while (true) {
    try {
      const resolved = await realpath(path);
      suffix.reverse();
      return join(resolved, ...suffix);
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(path);
      if (parent === path) { unavailable(); }
      suffix.push(path.slice(parent.length + (parent === '/' ? 0 : 1)));
      path = parent;
    }
  }
}

function stateName(name: string): string {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/.test(name)) unavailable();
  return name;
}

function assertAssignment(actual: MachineAssignment, expected: MachineAssignment): void {
  if (!Object.entries(expected).every(([key, value]) => actual[key as keyof MachineAssignment] === value)) unavailable();
}

function unavailable(): never { throw new Error('Machine maintenance idle state is unconfirmed'); }
