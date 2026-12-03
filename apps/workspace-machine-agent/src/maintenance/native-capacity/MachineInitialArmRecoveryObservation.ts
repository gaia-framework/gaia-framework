import { constants } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { activeCapacityValueDigest, parseNativeCapacityPhaseBytes, nativeInitialDispositionDigest,
  type NativeInitialArmDisposition, type NativeCapacityPhaseRecord } from '@gaia-framework/workspace-machine-protocol';
import { MachineIdentity } from '../../identity/MachineIdentity.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { ProtectedFileCustody } from '../../state/ProtectedFileCustody.js';
import { ProtectedMachineCapacitySnapshot } from '../../workspaces/ProtectedMachineCapacitySnapshot.js';
import { assertDisposedInitialNativeArm } from '../../workspaces/native-capacity/InitialNativeArmDisposition.js';
import { parsePendingMachineCapacityRecord } from '../../workspaces/PendingMachineCapacityPolicyStore.js';
import { createLocalMachineDockerClient } from '../../infrastructure/docker/createLocalMachineDockerClient.js';
import { RetainedDataDisk } from '../../storage/RetainedDataDisk.js';
import { LinuxMachineService, LinuxMachineServiceCommands, parseSystemdProperties } from '../systemd/LinuxMachineService.js';
import { processStart } from '../activation/MachineMaintenanceAuthorizer.js';
import type { MachineAgentConfig } from '../../config/MachineAgentConfig.js';
import type { MachineServiceInstallation } from '../MachineServiceInstallation.js';
import { initialArmRecoverySha256 } from './MachineInitialArmRecoveryRecords.js';

/** One retained source observation. Empty means every local writer namespace,
 * Docker container (including stopped ones), and native child scope was observed. */
export class MachineInitialArmRecoveryObservation {
  private readonly snapshot = new ProtectedMachineCapacitySnapshot();
  private readonly custody = new ProtectedFileCustody();
  private readonly docker = createLocalMachineDockerClient();
  private readonly service: LinuxMachineService;
  private phaseRows?: ReadonlyMap<string, string>;
  private arm?: Extract<NativeCapacityPhaseRecord, { kind: 'arm' }>;
  private domain?: import('node:fs/promises').FileHandle;
  private pending?: ReturnType<typeof parsePendingMachineCapacityRecord>;
  private nativePreparation?: string;

  private constructor(readonly config: MachineAgentConfig, readonly installation: MachineServiceInstallation,
    readonly identity: MachineIdentity) { this.service = new LinuxMachineService(installation.installationId, config.disk.mountpoint); }

  static async capture(config: MachineAgentConfig, installation: MachineServiceInstallation) {
    const root = join(config.disk.mountpoint, 'machine-agent');
    const identity = await MachineIdentity.loadExisting(new ProtectedStateDirectory(root));
    if (identity.machineId !== installation.assignment.machineId || identity.publicKey !== installation.publicKey) unavailable();
    const owner = new MachineInitialArmRecoveryObservation(config, installation, identity);
    try {
      await owner.initialize(root);
      await owner.assertCurrent();
      return owner;
    }
    catch (error) {
      await owner.close();
      throw error;
    }
  }

  private async initialize(root: string): Promise<void> {
    const names = await this.snapshot.entries(root);
    const allowed = new Set(['identity', 'workspaces', 'operations', 'workspace-admission-fences', 'fences', 'machine-capacity', 'machine-capacity-active']);
    if (names.some(name => !allowed.has(name))) unavailable();
    const identityRows = await this.snapshot.identityNamespace(join(root, 'identity'));
    if (activeCapacityValueDigest(JSON.parse(identityRows.get('assignment.json')!)) !== activeCapacityValueDigest(this.installation.assignment)) unavailable();
    const pending = await this.snapshot.namespace(join(root, 'machine-capacity'));
    if (pending.size !== 1 || !pending.has('policy.json')) unavailable();
    this.pending = parsePendingMachineCapacityRecord(pending.get('policy.json')!);
    if (this.pending.handoff.initialDisposition) unavailable();
    this.phaseRows = await this.snapshot.namespace(join(root, 'machine-capacity-active'));
    if (this.phaseRows.size !== 2) unavailable();
    const parsed = [...this.phaseRows].map(([name, text]) => parseNativeCapacityPhaseBytes(Buffer.from(text), name));
    this.arm = parsed.find((row): row is Extract<NativeCapacityPhaseRecord, { kind: 'arm' }> => row.kind === 'arm');
    if (!this.arm || parsed.some(row => !['header', 'arm'].includes(row.kind) || row.activationId !== this.arm!.activationId)) unavailable();
    for (const name of ['workspaces', 'operations', 'workspace-admission-fences', 'fences']) {
      if ((await this.snapshot.entries(join(root, name), true)).length) unavailable();
    }
    if ((await this.snapshot.entries(join(this.config.disk.mountpoint, 'managed-workspaces'), true)).length) unavailable();
    this.nativePreparation = await this.snapshot.file('/etc/gaia/workspace-machine-agent/native-capacity-prepared.json');
    this.domain = await this.custody.file('/sys/fs/cgroup/gaiaworkloads.slice', constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  }

  assertDisposition(disposition: NativeInitialArmDisposition): void {
    if (!this.phaseRows || !this.pending) unavailable();
    assertDisposedInitialNativeArm(this.phaseRows, disposition);
    if (!this.nativePreparation) unavailable();
    const prepared = JSON.parse(this.nativePreparation);
    if (prepared.version !== 1 || prepared.profile !== 'gaia-native-capacity-preparation-component-v1'
      || prepared.installationId !== this.installation.installationId || prepared.policySha256 !== disposition.previous.nativePolicySha256
      || prepared.configDigest !== disposition.previous.configDigest || prepared.cgroup?.dev !== this.arm!.nativeBirth.cgroup.dev
      || prepared.cgroup?.ino !== this.arm!.nativeBirth.cgroup.ino) unavailable();
    if (activeCapacityValueDigest(this.pending.handoff.policy) !== activeCapacityValueDigest(disposition.priorPolicy)
      || activeCapacityValueDigest(disposition.assignment) !== activeCapacityValueDigest(this.installation.assignment)) unavailable();
    // Parsing/digest checks are DATA checks; only the live authenticated client supplies this object to the coordinator.
    nativeInitialDispositionDigest(disposition);
  }

  get nativePreparationSha256(): string {
    if (!this.nativePreparation) {
    unavailable();
  }
  return initialArmRecoverySha256(this.nativePreparation);
  }

  async assertCurrent(): Promise<void> {
    if (!this.arm || !this.domain) unavailable();
    await this.snapshot.verify();
    await new RetainedDataDisk(this.config.disk).verify();
    const birth = this.arm.nativeBirth;
    const service = await this.service.verifyClosedInitialArmInstallation(birth.service.invocationId);
    const closedFailure = service.ActiveState === 'failed' && service.SubState === 'failed' && service.Result === 'exit-code'
      && service.ExecMainCode === '1' && service.ExecMainStatus === '78' && service.InvocationID === birth.service.invocationId;
    if (service.MainPID !== '0' || service.ActiveState !== 'inactive' && !closedFailure) unavailable();
    if ((await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim() !== birth.bootId) unavailable();
    try {
      if (processStart(await readFile('/proc/' + birth.service.pid + '/stat', 'utf8'), birth.service.pid) === birth.service.startTicks) unavailable();
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const domain = await this.domain.stat({ bigint: true }), named = await lstat('/sys/fs/cgroup/gaiaworkloads.slice', { bigint: true });
    if (String(domain.dev) !== birth.cgroup.dev || String(domain.ino) !== birth.cgroup.ino
      || named.dev !== domain.dev || named.ino !== domain.ino) unavailable();
    for (const [name, expected] of [['cpu.max', birth.cgroup.cpuMax.join(' ')], ['memory.max', birth.cgroup.memoryMax],
      ['memory.swap.max', birth.cgroup.memorySwapMax], ['pids.max', birth.cgroup.pidsMax], ['cgroup.procs', ''],
      ['cgroup.threads', ''], ['cgroup.events', 'populated 0\nfrozen 0']] as const) {
      if ((await readFile('/sys/fs/cgroup/gaiaworkloads.slice/' + name, 'utf8')).trim() !== expected) unavailable();
    }
    if ((await readdir('/sys/fs/cgroup/gaiaworkloads.slice', { withFileTypes: true })).some(entry => entry.isDirectory())) unavailable();
    const daemon = parseSystemdProperties(await new LinuxMachineServiceCommands().systemctl(['--no-pager', 'show', 'docker.service',
      '--property=ActiveState,MainPID,InvocationID']));
    if (daemon.ActiveState !== 'active' || daemon.MainPID !== String(birth.daemon.pid) || daemon.InvocationID !== birth.daemon.invocationId
      || processStart(await readFile('/proc/' + birth.daemon.pid + '/stat', 'utf8'), birth.daemon.pid) !== birth.daemon.startTicks) unavailable();
    const socket = await lstat('/run/docker.sock', { bigint: true });
    if (!socket.isSocket() || socket.uid !== 0n || (socket.mode & 0o7777n) !== 0o600n
      || String(socket.dev) !== birth.daemon.endpointDev || String(socket.ino) !== birth.daemon.endpointIno) unavailable();
    if ((await this.docker.info()).ID !== birth.daemon.dockerId || (await this.docker.listContainers({ all: true })).length) unavailable();
    await this.snapshot.verify();
    const after = await lstat('/sys/fs/cgroup/gaiaworkloads.slice', { bigint: true });
    if (after.dev !== domain.dev || after.ino !== domain.ino) unavailable();
  }

  async close(): Promise<void> { await Promise.all([this.snapshot.close(), this.custody.finish()]); }
}

function unavailable(): never { throw new Error('Initial arm recovery lacks the same stopped empty native host'); }
