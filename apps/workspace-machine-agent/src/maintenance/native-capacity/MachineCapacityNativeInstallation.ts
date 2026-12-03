import { constants, type BigIntStats } from 'node:fs';
import { open, lstat, readdir, readFile, mkdir, statfs, type FileHandle } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { request, type ClientRequest, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { release, arch, totalmem, availableParallelism } from 'node:os';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parseOriginalNativeCapacityPolicyBytes, NativeCapacityStaticPolicySchema, MachineAssignmentSchema, IdentitySchema } from '@gaia-framework/workspace-machine-protocol';
import { parseMachineAgentConfig, machineAgentConfigDigest, machineStatePath, type MachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { RetainedDataDisk } from '../../storage/RetainedDataDisk.js';
import { ProtectedMachineCapacitySnapshot } from '../../workspaces/ProtectedMachineCapacitySnapshot.js';
import { parsePendingMachineCapacityRecord } from '../../workspaces/PendingMachineCapacityPolicyStore.js';
import { parseMachineServiceInstallation } from '../MachineServiceInstallation.js';
import { machineServiceInstance, verifyMachineServiceInstance } from '../systemd/MachineServiceInstance.js';
import { maintenanceServiceUnit } from '../activation/MachineMaintenanceIntent.js';
import { parseInstalledMachineRelease } from '../../release/InstalledMachineRelease.js';
import { verifyReleaseTree } from '../../release/verifyMachineAgentRelease.js';
import { assertMaintenanceCompatible } from '../MachineMaintenanceCompatibility.js';
import { assertMachineServicePolicy, assertServiceBind, machineServiceDiskDropIn } from '../systemd/LinuxMachineService.js';
import { assertNativeCapacityHostBudget, assertNativeCapacityLimits, parseProperties } from '../../workspaces/LinuxMachineCapacityConfinement.js';
import { nativeCgroupControllerEnableCommand, nativeCgroupControllerBootConfiguration, requireCompleteNativeCgroupControllers } from '../../workspaces/native-capacity/NativeCgroupControllers.js';

const INSTANCES = '/var/lib/gaia-machine-installations';
const SLICE = '/etc/systemd/system/gaiaworkloads.slice';
const DROPIN = '/etc/systemd/system/gaiaworkloads.slice.d';
const DOMAIN = '/sys/fs/cgroup/gaiaworkloads.slice';
const CONTROLLER_BOOT = '/etc/tmpfiles.d/gaia-native-capacity-controllers.conf';
const SERVICE_PROPERTIES = ['Id','LoadState','ActiveState','SubState','MainPID','InvocationID','Result','ExecMainStatus','ExecMainCode',
  'FragmentPath','DropInPaths','User','Group','Restart','KillMode','NoNewPrivileges','ProtectSystem','ProtectHome','PrivateTmp',
  'ProtectKernelTunables','ProtectKernelModules','ProtectKernelLogs','ProtectControlGroups','RestrictNamespaces','RestrictSUIDSGID',
  'NeedDaemonReload','BindPaths','BindReadOnlyPaths','RootDirectory','RootImage','Slice','ControlGroup','UnsetEnvironment'];
interface Held { file: FileHandle; path: string; before: string; bytes: Buffer; closed: boolean; close?: Promise<void>; kernel?: true }
interface Command { child?: ChildProcess; promise?: Promise<string>; close: boolean; outEnd: boolean; outClose: boolean;
  errEnd: boolean; errClose: boolean; failed: boolean; error: unknown }
interface InstallationOwner { opened: Held[]; acquisitions: Promise<FileHandle>[]; commands: Command[]; deadline: number; expired: boolean;
  firstError: unknown; failed: boolean; entered: boolean; http?: OriginalNativeInstallationDaemonRead;
  initialState?: ProtectedMachineCapacitySnapshot; initialStateClose?: Promise<void>; initialStateClosed: boolean }
const originals = new Set<InstallationOwner>();
const fixedSlice = '[Unit]\nDescription=GAIA explicitly admitted native workload domain\nBefore=slices.target\n\n[Slice]\nCPUAccounting=yes\nMemoryAccounting=yes\nTasksAccounting=yes\n';

/** Pure fixed renderer; output is NOT an installed/native boundary or an admission grant. */
export function nativeCapacitySliceLimits(input: unknown): string {
  const policy = NativeCapacityStaticPolicySchema.parse(input);
  assertNativeCapacityHostBudget(policy, { cpuMillis: policy.total.cpuMillis + policy.hostReserve.cpuMillis,
    memoryBytes: policy.total.memoryBytes + policy.hostReserve.memoryBytes });
  return '[Slice]\nCPUQuota=' + (policy.total.cpuMillis / 10) + '%\nCPUQuotaPeriodSec=100ms\nMemoryMax=' + policy.total.memoryBytes
    + '\nMemorySwapMax=0\nTasksMax=' + policy.domain.pidsMax + '\n';
}

/** Separately invoked local operator preparation. No argument can select a path, unit, command or existing actor.
 * The normal agent never calls this. Any entered/unknown attempt is retained and cannot be replayed. */
export async function prepareMachineCapacityNativeInstallation(): Promise<void> {
  if (originals.size || process.platform !== 'linux' || arch() !== 'x64' || process.getuid?.() !== 0
    || process.geteuid?.() !== 0 || process.execPath !== '/opt/gaia/node/bin/node' || process.versions.node !== '24.22.1'
    || process.argv.length !== 2) throw unavailable();
  const owner: InstallationOwner = { opened: [], acquisitions: [], commands: [], deadline: performance.now() + 180000,
    expired: false, firstError: undefined, failed: false, entered: false, initialStateClosed: false };
  originals.add(owner);
  try {
    await directory(INSTANCES, 0o700n);
    const names = await readdir(INSTANCES);
    if (names.length !== 1 || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(names[0])) throw unavailable();
    const installationId = names[0], paths = machineServiceInstance(installationId);
    await verifyMachineServiceInstance(installationId);
    const rawPolicy = await hold(owner, paths.input + '/native-capacity.json', 16384, true);
    const policy = parseOriginalNativeCapacityPolicyBytes(rawPolicy.bytes);
    const rawConfig = await hold(owner, paths.input + '/config.json', 131072, true), config = parseMachineAgentConfig(text(rawConfig.bytes));
    const service = parseMachineServiceInstallation(text((await hold(owner, paths.input + '/service.json', 131072, true)).bytes));
    const selected = parseInstalledMachineRelease(text((await hold(owner, paths.input + '/release.json', 131072, true)).bytes));
    if (policy.installationId !== installationId || service.installationId !== installationId || service.configurationSha256 !== sha(rawConfig.bytes)
      || config.nativeCapacityPolicySha256 !== sha(rawPolicy.bytes) || config.pendingCapacityPolicyHandoff !== true
      || JSON.stringify(config.capacity) !== JSON.stringify(policy.total) || policy.build.kernelRelease !== release()
      || policy.build.agentReleaseSha256 !== selected.manifestSha256) throw unavailable();
    assertNativeCapacityHostBudget(policy, { cpuMillis: availableParallelism() * 1000, memoryBytes: totalmem() });
    const manifest = await verifyReleaseTree(paths.releases + '/releases/' + selected.releaseId, selected.manifestSha256);
    assertMaintenanceCompatible(manifest);
    const unit = maintenanceServiceUnit(installationId), template = '../../../deploy/systemd/gaia-workspace-machine-agent-verified@.service';
    const shipped = await hold(owner, fileURLToPath(new URL(template, import.meta.url)), 16384);
    const installed = await hold(owner, '/etc/systemd/system/gaia-workspace-machine-agent-verified@.service', 16384);
    if (!shipped.bytes.equals(installed.bytes)) throw unavailable();
    const serviceDropIn = '/etc/systemd/system/' + unit + '.d/10-retained-disk.conf';
    if (text((await hold(owner, serviceDropIn, 16384)).bytes) !== machineServiceDiskDropIn(config.disk.mountpoint)) throw unavailable();
    const state = parseProperties(await command(owner, ['--no-pager','show',unit,'--property=' + SERVICE_PROPERTIES.join(',')]), SERVICE_PROPERTIES);
    assertMachineServicePolicy(state, unit, serviceDropIn);
    assertServiceBind(state.BindPaths, paths.input, '/etc/gaia/workspace-machine-agent');
    assertServiceBind(state.BindReadOnlyPaths, paths.releases, '/opt/gaia/workspace-machine-agent');
    if (state.ActiveState !== 'inactive' || state.MainPID !== '0') throw unavailable();
    for (const name of ['gaia-workspace-machine-agent.service','gaia-workspace-machine-agent-verified.service']) {
      const other = parseProperties(await command(owner, ['--no-pager','show',name,'--property=ActiveState,MainPID']), ['ActiveState','MainPID']);
      if (other.ActiveState !== 'inactive' || other.MainPID !== '0') throw unavailable();
    }
    await absent(SLICE);
    await absent(DROPIN);
    await absent(DOMAIN);
    await absent(CONTROLLER_BOOT);
    if ((await command(owner, ['list-units','--all','--plain','--no-legend','--no-pager','gaiaworkloads.slice'])).trim() !== '') throw unavailable();
    // No container, even stopped/unlabelled, is adopted or stopped by initial preparation.
    await requireEmptyOriginalDaemon(owner);
    await retainInitialNativeCapacityState(owner, config, service);
    const slice = await hold(owner, fileURLToPath(new URL('../../../deploy/systemd/gaiaworkloads.slice', import.meta.url)), 16384);
    if (text(slice.bytes) !== fixedSlice || sha(slice.bytes) !== policy.build.sliceTemplateSha256) throw unavailable();
    for (const [path, expected] of [
      ['/boot/vmlinuz-' + policy.build.kernelRelease, policy.build.kernelImageSha256],
      ['/usr/lib/systemd/systemd', policy.build.systemdExecutableSha256], ['/usr/bin/dockerd', policy.build.dockerExecutableSha256],
      ['/usr/bin/containerd', policy.build.containerdExecutableSha256], ['/usr/bin/runc', policy.build.runcExecutableSha256],
      ['/opt/gaia/node/bin/node', policy.build.nodeExecutableSha256],
    ] as const) if (await hashFile(owner, path) !== expected) throw unavailable();
    const daemon = await hold(owner, '/etc/docker/daemon.json', 65536);
    if (sha(daemon.bytes) !== policy.build.daemonConfigurationSha256) throw unavailable();
    await verify(owner);
    eligible(owner);
    // Durable one-shot entry comes BEFORE the first filesystem/manager mutation. Never delete on failure.
    await createOriginalNativeInstallationFile(owner, paths.input + '/native-capacity-preparation-entered.json', Buffer.from(JSON.stringify({ version: 1,
      profile: 'gaia-native-capacity-preparation-entered-v1', installationId, policySha256: sha(rawPolicy.bytes),
      configDigest: machineAgentConfigDigest(config), processId: process.pid, bootId: text(await readFile('/proc/sys/kernel/random/boot_id')).trim() }) + '\n'), 0o600);
    owner.entered = true;
    await prepareNativeRootControllers(owner);
    await createOriginalNativeInstallationFile(owner, SLICE, slice.bytes, 0o644);
    await createOriginalNativeInstallationDirectory(owner, DROPIN, 0o755);
    await createOriginalNativeInstallationFile(owner, DROPIN + '/10-native-total.conf', Buffer.from(nativeCapacitySliceLimits(policy)), 0o644);
    await command(owner, ['daemon-reload']);
    // A synchronous original start Job is awaited naturally; no --no-block adoption, kill, stop or retry.
    await command(owner, ['start','gaiaworkloads.slice']);
    await requireFullNativeRootControllers(owner);
    const values = { cpuMax: text(await readFile(DOMAIN + '/cpu.max')).trim(), memoryMax: text(await readFile(DOMAIN + '/memory.max')).trim(),
      memorySwapMax: text(await readFile(DOMAIN + '/memory.swap.max')).trim(), pidsMax: text(await readFile(DOMAIN + '/pids.max')).trim() };
    assertNativeCapacityLimits(policy, values);
    if (text(await readFile(DOMAIN + '/cgroup.procs')).trim() !== '' || text(await readFile(DOMAIN + '/cgroup.events')).trim() !== 'populated 0\nfrozen 0') throw unavailable();
    await requireEmptyOriginalDaemon(owner);
    await verify(owner);
    await requireFullNativeRootControllers(owner);
    const actual = await lstat(DOMAIN, { bigint: true });
    await createOriginalNativeInstallationFile(owner, paths.input + '/native-capacity-prepared.json', Buffer.from(JSON.stringify({ version: 1,
      profile: 'gaia-native-capacity-preparation-component-v1', installationId, policySha256: sha(rawPolicy.bytes),
      configDigest: machineAgentConfigDigest(config), cgroup: { dev: String(actual.dev), ino: String(actual.ino), limits: values },
      admission: 'closed-awaiting-current-sql-and-full-native-reconciliation' }) + '\n'), 0o600);
  } catch (error) {
    owner.failed = true;
    owner.firstError = error;
  }
  finally {
    const errors: unknown[] = [];
    for (const value of [...owner.opened].reverse()) {
      try { await closeOriginalNativeInstallationFile(value); } catch (error) { errors.push(error); }
    }
    if (owner.initialState) {
      owner.initialStateClose ??= owner.initialState.close();
      try {
        await owner.initialStateClose;
        owner.initialStateClosed = true;
      } catch (error) { errors.push(error); }
    }
    if (errors.length) {
      owner.failed = true;
      owner.firstError = new AggregateError([owner.firstError, ...errors], 'Native preparation original descriptor closure is uncertain');
    }
    if (owner.opened.some(value => !value.closed) || owner.commands.some(value => !value.close || !value.outClose || !value.errClose)
      || owner.http || owner.initialState && !owner.initialStateClosed) {
      // Unknown original ownership cannot return a completion or permit another attempt.
      while (true) await new Promise<void>(resolve => setTimeout(resolve, 250));
    }
    try { eligible(owner); } catch (error) { if (!owner.failed) {
      owner.failed = true;
      owner.firstError = error;
    } }
    originals.delete(owner);
  }
  if (owner.failed) throw owner.firstError;
}

function eligible(owner: InstallationOwner): void {
  if (performance.now() >= owner.deadline) {
  owner.expired = true;
}
if (owner.expired) throw new Error('Original native preparation budget expired');
}

function text(bytes: Uint8Array): string { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }

function sha(bytes: Buffer): string { return createHash('sha256').update(bytes).digest('hex'); }

function unavailable(): Error { return new Error('Fresh native capacity installation is unavailable'); }

function identity(s: BigIntStats): string { return [s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':'); }

async function directory(path: string, mode: bigint): Promise<void> {
  const value = await lstat(path, { bigint: true });
  if (!value.isDirectory() || value.uid !== 0n || value.isSymbolicLink() || (value.mode & 0o7777n) !== mode) throw unavailable();
}

async function absent(path: string): Promise<void> {
  try { await lstat(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
    return;
  }
  throw error;
  }
  throw unavailable();
}

async function hold(owner: InstallationOwner, path: string, maximum: number, secret = false): Promise<Held> {
  eligible(owner);
  const pending = open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  owner.acquisitions.push(pending);
  const file = await pending, value: Held = { file, path, before: '', bytes: Buffer.alloc(0), closed: false };
  owner.opened.push(value);
  const stat = await file.stat({ bigint: true });
  if (!stat.isFile() || stat.uid !== 0n || stat.nlink !== 1n || (stat.mode & 0o022n) !== 0n
    || secret && (stat.mode & 0o077n) !== 0n || stat.size > BigInt(maximum)) throw unavailable();
  value.before = identity(stat);
  value.bytes = await readOriginal(file, maximum);
  if (identity(await file.stat({ bigint: true })) !== value.before || identity(await lstat(path, { bigint: true })) !== value.before) throw unavailable();
  eligible(owner);
  return value;
}

async function readOriginal(file: FileHandle, maximum: number): Promise<Buffer> {
  const buffer = Buffer.alloc(maximum + 1);
  let position = 0;
  while (position < buffer.length) {
    const result = await file.read(buffer, position, buffer.length - position, position);
    if (!result.bytesRead) {
      return buffer.subarray(0,position);
    }
    position += result.bytesRead;
  }
  throw unavailable();
}

async function hashFile(owner: InstallationOwner, path: string): Promise<string> {
  eligible(owner);
  const pending = open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  owner.acquisitions.push(pending);
  const file = await pending, value: Held = { file, path, before: '', bytes: Buffer.alloc(0), closed: false };
  owner.opened.push(value);
  const stat = await file.stat({ bigint: true });
  if (!stat.isFile() || stat.uid !== 0n || stat.nlink !== 1n || (stat.mode & 0o022n) !== 0n || stat.size > 268435456n) throw unavailable();
  value.before = identity(stat);
  const hash = createHash('sha256'), buffer = Buffer.alloc(65536);
  let offset = 0;
  while (true) {
    const read = await file.read(buffer,0,buffer.length,offset);
    if (!read.bytesRead) {
    break;
  }
  offset += read.bytesRead;
    if (offset > 268435456) {
      throw unavailable();
    }
    hash.update(buffer.subarray(0,read.bytesRead));
  }
  if (identity(await file.stat({ bigint: true })) !== value.before || identity(await lstat(path, { bigint: true })) !== value.before) throw unavailable();

  return hash.digest('hex');
}

async function verify(owner: InstallationOwner): Promise<void> {
  if (owner.initialState) await owner.initialState.verify();
  for (const value of owner.opened) {
    const identify = value.kernel ? kernelIdentity : identity;
    if (identify(await value.file.stat({ bigint: true })) !== value.before || identify(await lstat(value.path, { bigint: true })) !== value.before) throw unavailable();
    if (value.bytes.length && !(await readOriginal(value.file,value.bytes.length)).equals(value.bytes)) throw unavailable();
  }
  eligible(owner);
}

// Root link counts/timestamps may change when our original slice is created; its inode and owner must not.
function kernelIdentity(value: BigIntStats): string { return [value.dev,value.ino,value.mode,value.uid,value.gid].join(':'); }

async function nativeControllerFile(owner: InstallationOwner, path: '/sys/fs/cgroup' | '/sys/fs/cgroup/cgroup.controllers'
  | '/sys/fs/cgroup/cgroup.subtree_control'): Promise<Held> {
  eligible(owner);
  const directory = path === '/sys/fs/cgroup';
  const flags = (path.endsWith('/cgroup.subtree_control') ? constants.O_RDWR : constants.O_RDONLY)
    | constants.O_NOFOLLOW | constants.O_NONBLOCK | (directory ? constants.O_DIRECTORY : 0);
  const pending = open(path, flags);
  owner.acquisitions.push(pending);
  const file = await pending, value: Held = { file, path, before: '', bytes: Buffer.alloc(0), closed: false, kernel: true };
  owner.opened.push(value);
  const info = await file.stat({ bigint: true });
  if (info.uid !== 0n || info.gid !== 0n || (info.mode & 0o022n) !== 0n
    || (directory ? !info.isDirectory() : !info.isFile())
    || kernelIdentity(info) !== kernelIdentity(await lstat(path, { bigint: true }))) throw unavailable();
  value.before = kernelIdentity(info);
  eligible(owner);
  return value;
}

async function controllerObservation(owner: InstallationOwner): Promise<{ available: string; enabled: string; subtree: Held }> {
  if ((await statfs('/sys/fs/cgroup', { bigint: true })).type !== 0x63677270n) throw unavailable();
  const root = owner.opened.find(value => value.kernel && value.path === '/sys/fs/cgroup')
    ?? await nativeControllerFile(owner, '/sys/fs/cgroup');
  const available = owner.opened.find(value => value.kernel && value.path === '/sys/fs/cgroup/cgroup.controllers')
    ?? await nativeControllerFile(owner, '/sys/fs/cgroup/cgroup.controllers');
  const subtree = owner.opened.find(value => value.kernel && value.path === '/sys/fs/cgroup/cgroup.subtree_control')
    ?? await nativeControllerFile(owner, '/sys/fs/cgroup/cgroup.subtree_control');
  const rootInfo = await root.file.stat({ bigint: true });
  if ((await available.file.stat({ bigint: true })).dev !== rootInfo.dev
    || (await subtree.file.stat({ bigint: true })).dev !== rootInfo.dev) throw unavailable();
  await verify(owner);
  const result = { available: text(await readOriginal(available.file, 4096)).trim(), enabled: text(await readOriginal(subtree.file, 4096)).trim(), subtree };
  await verify(owner);
  if (text(await readOriginal(available.file, 4096)).trim() !== result.available
    || text(await readOriginal(subtree.file, 4096)).trim() !== result.enabled
    || (await statfs('/sys/fs/cgroup', { bigint: true })).type !== 0x63677270n) throw unavailable();
  await verify(owner);
  return result;
}

async function requireFullNativeRootControllers(owner: InstallationOwner): Promise<void> {
  const current = await controllerObservation(owner);
  requireCompleteNativeCgroupControllers(current.available, current.enabled);
}

/** Fresh empty-host operator only. One additive kernel write; an uncertain/partial result is never retried. */
async function prepareNativeRootControllers(owner: InstallationOwner): Promise<void> {
  if (!owner.entered) throw unavailable();
  const before = await controllerObservation(owner), command = nativeCgroupControllerEnableCommand(before.available, before.enabled);
  await createOriginalNativeInstallationFile(owner, CONTROLLER_BOOT,
    Buffer.from(nativeCgroupControllerBootConfiguration(before.available)), 0o644);
  await verify(owner);
  eligible(owner);
  if (command !== undefined) {
    const bytes = Buffer.from(command);
    const result = await before.subtree.file.write(bytes, 0, bytes.length, 0);
    if (result.bytesWritten !== bytes.length) throw unavailable();
  }
  const after = await controllerObservation(owner);
  if (after.available !== before.available) throw unavailable();
  requireCompleteNativeCgroupControllers(after.available, after.enabled);
}

/** Exclusive private birth; the original descriptor sets the final mode without changing the process umask. */
export async function createOriginalNativeInstallationFile(owner: InstallationOwner, path: string, bytes: Buffer,
  mode: 0o600 | 0o644): Promise<void> {
  eligible(owner);
  const parentPath = path.slice(0,path.lastIndexOf('/'));
  const parentPending = open(parentPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  owner.acquisitions.push(parentPending);
  const parent = await parentPending;
  const holder = await retainOriginalNativeInstallationParent(owner.opened, parent, parentPath);
  eligible(owner);
  const pending = open(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  owner.acquisitions.push(pending);
  const file = await pending, value: Held = { file, path, before: '', bytes, closed: false };
  owner.opened.push(value);
  const born = await originalCreatedNativeEntry(file, path, 'file');
  if ((born.mode & 0o7177n) !== 0n) throw unavailable();
  await file.writeFile(bytes);
  await file.sync();
  if (!(await readOriginal(file,bytes.length)).equals(bytes)) throw unavailable();
  // Check the original no-follow pathname while contents are still private, before chmod exposes them.
  const privateInfo = await originalCreatedNativeEntry(file, path, 'file', born);
  if ((privateInfo.mode & 0o7777n) !== (born.mode & 0o7777n)) throw unavailable();
  eligible(owner);
  await file.chmod(mode);
  await file.sync();
  const info = await originalCreatedNativeEntry(file, path, 'file', born);
  if ((info.mode & 0o7777n) !== BigInt(mode) || !(await readOriginal(file,bytes.length)).equals(bytes)) throw unavailable();
  await parent.sync();
  value.before = identity(info);
  holder.before = identity(await parent.stat({ bigint: true }));
  await refreshOwnedParent(owner, parentPath);
  eligible(owner);
}

/** mkdir is exclusive; open/retain that exact private inode before descriptor-only permission publication. */
export async function createOriginalNativeInstallationDirectory(owner: InstallationOwner, path: string, mode: 0o755): Promise<void> {
  eligible(owner);
  const parentPath = path.slice(0,path.lastIndexOf('/'));
  const parentPending = open(parentPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  owner.acquisitions.push(parentPending);
  const parent = await parentPending;
  const holder = await retainOriginalNativeInstallationParent(owner.opened, parent, parentPath);
  eligible(owner);
  await mkdir(path, { mode: 0o700 });
  const born = await lstat(path, { bigint: true });
  if (!born.isDirectory() || born.uid !== 0n || (born.mode & 0o7077n) !== 0n) throw unavailable();
  const pending = open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  owner.acquisitions.push(pending);
  const file = await pending;
  const value = await retainOriginalNativeInstallationParent(owner.opened, file, path);
  const original = await originalCreatedNativeEntry(file, path, 'directory', born);
  if (identity(original) !== identity(born)) throw unavailable();
  eligible(owner);
  await file.chmod(mode);
  await file.sync();
  const info = await originalCreatedNativeEntry(file, path, 'directory', born);
  if ((info.mode & 0o7777n) !== BigInt(mode)) throw unavailable();
  await parent.sync();
  value.before = identity(info);
  holder.before = identity(await parent.stat({ bigint: true }));
  await refreshOwnedParent(owner, parentPath);
  eligible(owner);
}

async function originalCreatedNativeEntry(file: FileHandle, path: string, kind: 'file' | 'directory', born?: BigIntStats): Promise<BigIntStats> {
  const info = await file.stat({ bigint: true });
  if (info.uid !== 0n || (kind === 'file' ? !info.isFile() || info.nlink !== 1n : !info.isDirectory())) throw unavailable();
  if (born && (info.dev !== born.dev || info.ino !== born.ino || info.uid !== born.uid || info.gid !== born.gid || info.nlink !== born.nlink)) throw unavailable();
  // lstat never follows a replacement symlink; the original retained FD must still own this name.
  if (identity(info) !== identity(await lstat(path, { bigint: true }))) throw unavailable();
  return info;
}

async function command(owner: InstallationOwner, args: string[]): Promise<string> {
  eligible(owner);
  const record: Command = { close:false,outEnd:false,outClose:false,errEnd:false,errClose:false,failed:false,error:undefined };
  owner.commands.push(record);
  record.promise = new Promise((resolve,reject) => {
    const chunks: Buffer[] = [];
    let length=0, exit:number|null=null, signal:NodeJS.Signals|null=null;
    const fail=(error:unknown)=>{if(!record.failed){
      record.failed=true;
      record.error=error;
    }};
    const settle=()=>{
      if(!record.close||!record.outClose||!record.errClose)return;
      if(record.failed||!record.outEnd||!record.errEnd||exit!==0||signal!==null)reject(record.failed?record.error:unavailable());else resolve(Buffer.concat(chunks).toString('utf8'));
    };
    try {
      record.child=spawn('/usr/bin/systemctl',args,{shell:false,stdio:['ignore','pipe','pipe'],env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C',SYSTEMD_COLORS:'0',SYSTEMD_PAGER:''}});
      record.child.once('error',fail);
      for(const [stream,label] of [[record.child.stdout,'out'],[record.child.stderr,'err']] as const){
        if(!stream){
          fail(unavailable());
          continue;
        }
        stream.on('data',(part:Buffer)=>{
          length+=part.length;
          if(length>65536||label==='err'&&part.length)fail(unavailable());else if(!record.failed)chunks.push(Buffer.from(part));
        });
        stream.once('error',fail);
        stream.once('end',()=>{if(label==='out')record.outEnd=true;else record.errEnd=true;});
        stream.once('close', () => {
          if (label === 'out') record.outClose = true;
          else record.errClose = true;
          settle();
        });
      }
      record.child.once('close',(code,closedSignal)=>{
        record.close=true;
        exit=code;
        signal=closedSignal;
        settle();
      });
    } catch(error){
      fail(error);
      reject(error);
    }
  });
  void record.promise.catch(()=>undefined);
  const result=await record.promise;
  eligible(owner);
  return result;
}

/** Actual transport ownership only, never an installation/capacity capability. */
export class OriginalNativeInstallationDaemonRead {
  private request?: ClientRequest; private socket?: Socket; private response?: IncomingMessage;
  private requestClosed = false; private socketClosed = false; private responseClosed = false; private ended = false;
  private failed = false; private firstError: unknown = undefined; private positivelyClosed = false; private original?: Promise<void>;
  private readEntered = false; private constructorEntered = false; private noRequestRequired = false; private expired = false;

  constructor(private readonly deadline?: number) {
    if (deadline !== undefined && (!Number.isFinite(deadline) || deadline <= 0)) throw unavailable();
  }

  get transportClosed(): boolean { return this.positivelyClosed; }

  get settled(): boolean { return this.positivelyClosed || this.noRequestRequired; }

  private effectCurrent(): void {
    if (this.deadline === undefined) return; // Existing mechanical transport components carry no installation authority.
    if (performance.now() >= this.deadline) this.expired = true;
    if (this.expired) throw new Error('Original native preparation budget expired');
  }

  /** Fixed empty-host or exact-workspace read only. The original owner supplies its unchanged deadline. */
  async readEmptyDaemon(workspaceId?: string): Promise<void> {
    if (this.readEntered || this.original || this.deadline === undefined) throw unavailable();
    this.readEntered = true;
    try {
      if (workspaceId !== undefined) IdentitySchema.parse(workspaceId);
      const before = await lstat('/run/docker.sock', { bigint: true });
      if (!before.isSocket() || before.uid !== 0n || before.gid !== 0n
        || (before.mode & 0o7777n) !== 0o600n || before.nlink !== 1n) throw unavailable();
      const path = '/containers/json?all=1' + (workspaceId === undefined ? ''
        : '&filters=' + encodeURIComponent(JSON.stringify({ label: ['gaia.workspace.id=' + workspaceId] })));
      const options = { socketPath: '/run/docker.sock', path, method: 'GET', agent: false as const,
        headers: { Connection: 'close' } };
      this.effectCurrent();
      this.constructorEntered = true;
      const original = request(options);
      await this.enter(original);
      await verifyOriginalNativeInstallationDaemonSocket('/run/docker.sock', before);
      this.effectCurrent();
    } catch (error_) {
      if (!this.constructorEntered) this.noRequestRequired = true; // Known zero native HTTP entry; never a closed-FH claim.
      throw error_;
    }
  }

  enter(request: ClientRequest): Promise<void> {
    if (this.original) {
      if (this.request !== request) {
      throw unavailable();
    }
    return this.original;
    }
    let resolve!: () => void, reject!: (actual: unknown) => void;
    const original = new Promise<void>((done, refused) => {
      resolve = done;
      reject = refused;
    });
    this.original = original;
    this.request = request;
    void original.catch(() => undefined);
    let bytes = 0;
    const chunks: Buffer[] = [];
    const fail = (actual: unknown) => { if (!this.failed) {
      this.failed = true;
      this.firstError = actual;
    } };
    const settle = () => {
      if (!this.requestClosed || (this.socket ? !this.socketClosed : !this.failed) || this.response && !this.responseClosed) return;
      this.positivelyClosed = true;
      if (this.failed || !this.ended) reject(this.failed ? this.firstError : unavailable()); else resolve();
    };
    request.once('error', actual => {
      fail(actual);
      settle();
    });
    request.once('close', () => {
      this.requestClosed = true;
      settle();
    });
    request.once('socket', socket => {
      this.socket = socket;
      socket.once('error', fail);
      socket.once('close', () => {
        this.socketClosed = true;
        settle();
      });
    });
    request.once('response', response => {
      this.response = response;
      if (response.statusCode !== 200) fail(unavailable());
      response.on('data', (part: Buffer) => {
        bytes += part.length;
        if (bytes > 65536) fail(unavailable()); else if (!this.failed) chunks.push(Buffer.from(part));
      });
      response.once('error', fail);
      response.once('aborted', () => fail(unavailable()));
      response.once('end', () => {
        this.ended = true;
        try { if (JSON.stringify(JSON.parse(text(Buffer.concat(chunks))) as unknown) !== '[]') fail(unavailable()); }
        catch (error_) { fail(error_); }
      });
      response.once('close', () => {
        this.responseClosed = true;
        settle();
      });
    });
    // Retain the exact original outcome and install all observers BEFORE dispatch.
    try {
      this.effectCurrent();
      request.end();
    }
    catch (actual) {
      fail(actual);
      try { request.destroy(); } catch (error_) { fail(error_); }
      settle(); // Only SAME returned request/socket close events settle failure.
    }

    return original;
  }
}

/** Positive SAME-owner disposition only. A rejected validation result is not an unknown transport. */
export function releaseOriginalNativeInstallationDaemonRead(
  owner: { http?: OriginalNativeInstallationDaemonRead }, held: OriginalNativeInstallationDaemonRead): void {
  if (owner.http === held && held.settled) owner.http = undefined;
}

/** Same native socket birth check; production passes ONLY the fixed /run/docker.sock. */
export async function verifyOriginalNativeInstallationDaemonSocket(path: string, before: BigIntStats): Promise<void> {
  if (identity(await lstat(path, { bigint: true })) !== identity(before)) throw unavailable();
}

async function requireEmptyOriginalDaemon(owner: InstallationOwner): Promise<void> {
  eligible(owner);
  const held = new OriginalNativeInstallationDaemonRead(owner.deadline);
  owner.http = held;
  try {
    await held.readEmptyDaemon();
    eligible(owner);
  }
  finally { releaseOriginalNativeInstallationDaemonRead(owner, held); }
}

async function refreshOwnedParent(owner: InstallationOwner, path: string): Promise<void> {
  const named=await lstat(path,{bigint:true});
  for(const value of owner.opened.filter(value=>value.path===path)){
    const current=await value.file.stat({bigint:true});
    if(!current.isDirectory()||current.dev!==named.dev||current.ino!==named.ino||current.uid!==0n||(current.mode&0o022n)!==0n)throw unavailable();
    // Only this fixed create/mkdir owner calls the update, immediately after its positively observed entry birth.
    value.before=identity(current);
  }
}


const initialEmptyNativeNamespaces: readonly string[] = ['operations', 'workspaces', 'workspace-admission-fences', 'fences',
  'machine-capacity-reconciled', 'machine-capacity-armed', 'machine-capacity-active', 'managed-workspaces'];
/** Pure completeness/emptiness predicate only; the original fixed reader below owns every observation. */
export function requireNativeCapacityInitialEmptyInventory(input: ReadonlyMap<string, readonly string[]>): void {
  if (input.size !== initialEmptyNativeNamespaces.length || [...input.keys()].some(name => !initialEmptyNativeNamespaces.includes(name))) throw unavailable();
  for (const name of initialEmptyNativeNamespaces) {
    const entries = input.get(name);
    if (!Array.isArray(entries) || entries.length !== 0) throw unavailable();
  }
}

async function retainInitialNativeCapacityState(owner: InstallationOwner, config: MachineAgentConfig,
  service: ReturnType<typeof parseMachineServiceInstallation>): Promise<void> {
  eligible(owner);
  await new RetainedDataDisk(config.disk).verify();
  eligible(owner);
  const snapshot = new ProtectedMachineCapacitySnapshot();
  owner.initialState = snapshot;
  const root = machineStatePath(config), names = await snapshot.entries(root, true), present = snapshot.originalDirectoryPresent(root);
  const permitted = new Set<string>(['identity', 'machine-capacity', ...initialEmptyNativeNamespaces.filter(name => name !== 'managed-workspaces')]);
  if (names.some(name => !permitted.has(name))) throw unavailable();
  const empty = new Map<string, readonly string[]>();
  for (const name of initialEmptyNativeNamespaces) {
    const path = name === 'managed-workspaces' ? config.disk.mountpoint + '/managed-workspaces' : root + '/' + name;
    empty.set(name, name !== 'managed-workspaces' && !present ? [] : await snapshot.entries(path, true));
    eligible(owner);
  }
  requireNativeCapacityInitialEmptyInventory(empty);
  if (present && names.includes('identity')) {
    const rows = await snapshot.namespace(root + '/identity');
    if (JSON.stringify([...rows.keys()]) !== JSON.stringify(['assignment.json', 'machine.json'])) throw unavailable();
    const assignment = MachineAssignmentSchema.parse(JSON.parse(rows.get('assignment.json')!));
    if (JSON.stringify(assignment) !== JSON.stringify(service.assignment)) throw unavailable();
    // The original secret record remains retained as opaque private bytes; no replacement/repair is attempted.
  }
  if (present && names.includes('machine-capacity')) {
    const rows = await snapshot.namespace(root + '/machine-capacity');
    if (rows.size !== 1 || !rows.has('policy.json')) throw unavailable();
    const pending = parsePendingMachineCapacityRecord(rows.get('policy.json')!);
    if (JSON.stringify(pending.handoff.policy.assignment) !== JSON.stringify(service.assignment)
      || pending.handoff.policy.configDigest !== machineAgentConfigDigest(config)
      || JSON.stringify(pending.handoff.policy.total) !== JSON.stringify(config.capacity)) throw unavailable();
  }
  await snapshot.verify();
  eligible(owner);
}

/** The actual returned handle is owned before its first validation await. No capability is minted here. */
export async function retainOriginalNativeInstallationParent(opened: Held[], file: FileHandle, path: string): Promise<Held> {
  const value: Held = { file, path, before: '', bytes: Buffer.alloc(0), closed: false };
  opened.push(value);
  const actual = await file.stat({ bigint: true });
  if (!actual.isDirectory() || actual.uid !== 0n || (actual.mode & 0o022n) !== 0n) throw unavailable();
  value.before = identity(actual);
  return value;
}

/** Sole original close promise survives rejection; never retry an uncertain close. */
export function closeOriginalNativeInstallationFile(value: Held): Promise<void> {
  value.close ??= Promise.resolve().then(() => value.file.close()).then(() => { value.closed = true; });
  return value.close;
}
