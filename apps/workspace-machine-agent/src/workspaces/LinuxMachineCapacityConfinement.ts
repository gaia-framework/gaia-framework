import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { posix } from 'node:path';
import { atNativeWriterStage, markNativeWriterStage, nativeWriterRefusal, tagNativeWriterCause, withNativeWriterDiagnostics } from './native-capacity/NativeWriterDiagnostics.js';
import { constants, type BigIntStats } from 'node:fs';
import { requireCompleteNativeCgroupControllers } from './native-capacity/NativeCgroupControllers.js';
import { NativeReadOnlySoftwareObservation, assertNoNativeReadOnlySoftwareObservation } from './native-capacity/NativeReadOnlySoftwareObservation.js';
import { lstat, open, readdir, readFile, readlink, statfs, type FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { request } from 'node:http';
import { arch, release, totalmem, availableParallelism } from 'node:os';
import { performance } from 'node:perf_hooks';
import { parseMachineAgentConfig, machineAgentConfigDigest, machineStatePath, type MachineAgentConfig } from '../config/MachineAgentConfig.js';
import { LinuxMachineService, MachineServiceReadOnlyTemplate, assertMachineServiceProcessStatus, verifiedMachineServiceCgroup } from '../maintenance/systemd/LinuxMachineService.js';
import { parseMachineServiceInstallation } from '../maintenance/MachineServiceInstallation.js';
import { machineServiceInstance } from '../maintenance/systemd/MachineServiceInstance.js';
import { readMachineBootstrapState } from '../release/MachineBootstrapState.js';
import { assertCurrentNativeActivationSourceAudit, type NativeActivationSourceAudit } from './native-capacity/LinuxNativeMachineCapacityReconciliationSource.js';
import { verifyInstalledMachineAgentRelease, verifyInstalledMachineAgentBootstrap } from '../release/verifyMachineAgentRelease.js';
import { assertMaintenanceCompatible } from '../maintenance/MachineMaintenanceCompatibility.js';
import { parseDiskMount, type VerifiedDataDisk } from '../storage/RetainedDataDisk.js';
import { processStart } from '../maintenance/activation/MachineMaintenanceAuthorizer.js';
import { OperatorConfigurationFiles } from '../config/OperatorConfigurationFiles.js';
import { parseInstalledMachineRelease } from '../release/InstalledMachineRelease.js';
import {
  NativeCapacityStaticPolicySchema as NativeCapacityRuntimePolicySchema,
  OriginalCapacityNativeBirthSchema, parseOriginalNativeCapacityPolicyBytes,
  activeCapacityNativeBoundaryDigest, activeCapacityValueDigest,
  type NativeCapacityStaticPolicy as NativeCapacityRuntimePolicy, type OriginalCapacityNativeBirth,
  type ActiveCapacityEnsureOperation, type ActiveCapacityOperation, type WorkspaceBinding,
} from '@gaia-framework/workspace-machine-protocol';
import { assertOriginalActiveCapacityOperation, type OriginalActiveMachineCapacityGeneration } from './native-capacity/NativeClosedMachineCapacityReconciliation.js';
import { workspaceContainerResources, workloadReadinessTimeoutMs } from '../infrastructure/docker/DockerWorkspaceResourceProfile.js';
import { guiWorkloadSecurityOptions } from '../infrastructure/docker/GuiSeccompProfile.js';

const ROOT = '/sys/fs/cgroup', DOMAIN = ROOT + '/gaiaworkloads.slice';
const CONFIG = '/etc/gaia/workspace-machine-agent';
const SOCKET = '/run/docker.sock';
const Cgroup2Magic = 0x63677270n;
const MAX_DOCKER_BYTES = 16 * 1024 * 1024;
const MAX_KERNEL_BYTES = 65536;
interface RetainedFile { path: string; file: FileHandle; identity: string; sha256: string; maximum: number; role?: 'installed-binary' }
interface RetainedDirectory { path: string; file: FileHandle; identity: string }
interface CommandOwner { child?: ChildProcess; work?: Promise<string>; errorSeen: boolean; firstError: unknown;
  stdoutEnd: boolean; stderrEnd: boolean; stdoutClose: boolean; stderrClose: boolean; childClose: boolean }
/** These owners remain strongly held even when a syscall/event does not positively settle. */
const originalCommandOwners = new Set<CommandOwner>();
const originalFileOwners = new Set<Promise<FileHandle>>();
const originalOpenFiles = new Set<FileHandle>();
const unresolvedConfinements = new Set<NativeOwner>();
let originalNativeCloseUncertainty: { actual: unknown } | undefined;
const originalNativeCloses = new WeakMap<FileHandle, { entered: boolean; promise?: Promise<void>; returned: boolean; error?: { actual: unknown } }>();
const member = new WeakMap<OriginalLinuxMachineCapacityConfinement, NativeOwner>();
type SoftwareCheck = 'publisherFull' | 'publisherAudit' | 'selectedRelease' | 'bootstrapRelease' | 'installedBinary';
const softwareChecks = ['publisherFull', 'publisherAudit', 'selectedRelease', 'bootstrapRelease', 'installedBinary'] as const;

/** Per activation-frame DATA. A timed verifier invokes no methods on a caller-provided object. */
export class NativeCapacitySoftwareTimings {
  readonly #totals = new Map<SoftwareCheck, { calls: number; elapsedMs: number }>(
    softwareChecks.map(check => [check, { calls: 0, elapsedMs: 0 }]));

  static start(timing: NativeCapacitySoftwareTimings | undefined): number | undefined {
    if (timing && typeof timing === 'object' && #totals in timing) return performance.now();
  }

  static end(timing: NativeCapacitySoftwareTimings | undefined, check: SoftwareCheck, start: number | undefined): void {
    if (start === undefined || !timing) return;
    const total = timing.#totals.get(check)!;
    total.calls += 1;
    total.elapsedMs += performance.now() - start;
  }

  snapshot() {
    return Object.fromEntries(softwareChecks.map(check => {
      const total = this.#totals.get(check)!;
      return [check, { calls: total.calls, elapsedMs: Math.floor(total.elapsedMs) }];
    }));
  }
}
interface NativeOwner { policy: NativeCapacityRuntimePolicy; configuration: MachineAgentConfig; birth: OriginalCapacityNativeBirth;
  files: RetainedFile[]; directories: RetainedDirectory[]; deadline: number; expired: boolean; failed: boolean; active: boolean;
  close?: Promise<void>; socketIdentity: string; retainedDisk?: VerifiedDataDisk; installation?: ReturnType<typeof parseMachineServiceInstallation>;
  softwareTiming?: NativeCapacitySoftwareTimings; readOnlyTemplate?: MachineServiceReadOnlyTemplate }

/** Only the actual native factory registers a member. Parsed receipts cannot construct this loan. */
export class OriginalLinuxMachineCapacityConfinement {
  private constructor() {}

  static async withOriginal<T>(use: (confinement: OriginalLinuxMachineCapacityConfinement) => Promise<T>, softwareTiming?: NativeCapacitySoftwareTimings): Promise<T> {
    if (originalNativeCloseUncertainty) throw originalNativeCloseUncertainty.actual;
    const state: NativeOwner = { policy: undefined!, configuration: undefined!, birth: undefined!, files: [], directories: [],
      deadline: performance.now() + 90000, expired: false, failed: false, active: true, socketIdentity: '', softwareTiming };
    unresolvedConfinements.add(state);
    try {
      await capture(state);
      const loan = new OriginalLinuxMachineCapacityConfinement();
      member.set(loan, state);
      Object.freeze(loan);
      // Complete the capture against live inputs before the first caller receives the loan.
      await assertOriginalLinuxMachineCapacityConfinement(loan);
      const value = await use(loan);
      await assertOriginalLinuxMachineCapacityConfinement(loan);
      state.active = false;
      await closeOriginal(state);
      eligibility(state);
      unresolvedConfinements.delete(state);
      return value;
    } catch (error) {
      state.failed = true;
      state.active = false;
      try { await closeOriginal(state); } catch (closeError) { throw new AggregateError([error, closeError], 'Original capacity failure and uncertain descriptor closure'); }
      unresolvedConfinements.delete(state);
      throw error;
    } finally { state.softwareTiming = undefined; }
  }

  get birth(): OriginalCapacityNativeBirth { return structuredClone(original(this).birth); }

  get boundaryDigest(): string { return activeCapacityNativeBoundaryDigest(original(this).birth); }

  get protectedStateRoot(): string { return machineStatePath(original(this).configuration); }

  get retainedDisk(): VerifiedDataDisk {
    const value=original(this).retainedDisk;
    if(!value) {
    throw unavailable();
  }
  return {...value};
  }

  get policy(): NativeCapacityRuntimePolicy { return structuredClone(original(this).policy); }

  get configuration(): MachineAgentConfig { return structuredClone(original(this).configuration); }

  get installation(): ReturnType<typeof parseMachineServiceInstallation> {
    const value = original(this).installation;
    if (!value) {
      throw unavailable();
    }
    return structuredClone(value);
  }
}

function original(loan: OriginalLinuxMachineCapacityConfinement): NativeOwner {
  NativeReadOnlySoftwareObservation.assertOwner(loan);
  const state = member.get(loan);
  if (!state || !state.active || state.failed) {
    throw unavailable();
  }
  eligibility(state);
  return state;
}

export function assertActiveLinuxMachineCapacityConfinement(loan: OriginalLinuxMachineCapacityConfinement): void {
  original(loan);
}

export async function assertOriginalLinuxMachineCapacityConfinement(loan: OriginalLinuxMachineCapacityConfinement): Promise<void> {
  return assertOriginalNativeCapacityObservation(loan);
}

/** A scoped audit only skips its own enclosing software check. Writers always request full confinement. */
export async function assertOriginalNativeCapacityObservation(loan: OriginalLinuxMachineCapacityConfinement, audit?: NativeActivationSourceAudit): Promise<void> {
  return atNativeWriterStage('confinement', async () => {
    const state = original(loan);
    try {
      if (audit !== undefined) assertCurrentNativeActivationSourceAudit(audit, loan);
      else assertNoNativeReadOnlySoftwareObservation();
      await verify(state, audit === undefined ? undefined : { audit, current: loan });
      if (audit !== undefined) assertCurrentNativeActivationSourceAudit(audit, loan);
      eligibility(state);
    } catch (error) {
      state.failed = true;
      throw error;
    }
  });
}

export async function withOriginalLinuxMachineCapacityConfinement<T>(use: (loan: OriginalLinuxMachineCapacityConfinement) => Promise<T>, softwareTiming?: NativeCapacitySoftwareTimings): Promise<T> {
  return OriginalLinuxMachineCapacityConfinement.withOriginal(use, softwareTiming);
}

async function capture(state: NativeOwner): Promise<void> {
  if (process.platform !== 'linux' || arch() !== 'x64' || process.getuid?.() !== 0 || process.geteuid?.() !== 0
    || process.execPath !== '/opt/gaia/node/bin/node' || process.versions.node !== '24.22.1') throw unavailable();
  const rawConfiguration = await protectedBytes(state, CONFIG + '/config.json', 1024 * 1024);
  state.configuration = parseMachineAgentConfig(rawConfiguration.toString('utf8'));
  if (!state.configuration.nativeCapacityPolicySha256 || state.configuration.pendingCapacityPolicyHandoff !== true) throw unavailable();
  const rawPolicy = await protectedBytes(state, CONFIG + '/native-capacity.json', 16384);
  const policy = parseOriginalNativeCapacityPolicyBytes(rawPolicy);
  state.policy = policy;
  state.installation = parseMachineServiceInstallation((await protectedBytes(state, CONFIG + '/service.json', 131072)).toString('utf8'));
  const native = await captureCurrentNativeCapacityService(state);
  eligibility(state);
  if (sha(rawPolicy) !== state.configuration.nativeCapacityPolicySha256 || sha(rawConfiguration) !== native.configurationSha256
    || policy.installationId !== native.installationId || release() !== policy.build.kernelRelease
    || JSON.stringify(policy.total) !== JSON.stringify(state.configuration.capacity)) throw unavailable();
  assertNativeCapacityHostBudget(policy, { cpuMillis: availableParallelism() * 1000, memoryBytes: totalmem() });
  const selectedRaw = await protectedBytes(state, CONFIG + '/release.json', 262_144);
  const selected = parseInstalledMachineRelease(selectedRaw.toString('utf8'));
  if (selected.manifestSha256 !== policy.build.agentReleaseSha256) throw unavailable();
  const pinned = [
    ['/boot/vmlinuz-' + policy.build.kernelRelease, policy.build.kernelImageSha256],
    ['/usr/lib/systemd/systemd', policy.build.systemdExecutableSha256],
    ['/usr/bin/dockerd', policy.build.dockerExecutableSha256],
    ['/usr/bin/containerd', policy.build.containerdExecutableSha256],
    ['/usr/bin/runc', policy.build.runcExecutableSha256],
    ['/opt/gaia/node/bin/node', policy.build.nodeExecutableSha256],
  ] as const;
  for (const [path, expected] of pinned) {
    eligibility(state);
    if (await retainHashedFile(state, path, 256 * 1024 * 1024, 'installed-binary') !== expected) throw unavailable();
  }
  eligibility(state);
  if (await retainHashedFile(state, '/etc/systemd/system/gaiaworkloads.slice', 256 * 1024 * 1024) !== policy.build.sliceTemplateSha256) throw unavailable();
  const configuration = await protectedBytes(state, '/etc/docker/daemon.json', 65536, true);
  if (sha(configuration) !== policy.build.daemonConfigurationSha256) throw unavailable();
  assertFixedCapacityDaemonConfiguration(JSON.parse(configuration.toString('utf8')) as unknown);
  if ((await statfs(ROOT, { bigint: true })).type !== Cgroup2Magic) throw unavailable();
  for (const path of [ROOT, DOMAIN,state.configuration.disk.mountpoint]) await retainDirectory(state, path);
  state.retainedDisk=await observeNativeRetainedDisk(state);
  const slice = parseProperties(await observeFixedCapacitySystemd('slice'), ['ActiveState', 'ControlGroup', 'CPUAccounting', 'MemoryAccounting', 'TasksAccounting', 'CPUQuotaPerSecUSec', 'MemoryMax', 'MemorySwapMax', 'TasksMax']);
  if (slice.ActiveState !== 'active' || slice.ControlGroup !== '/gaiaworkloads.slice'
    || ['CPUAccounting', 'MemoryAccounting', 'TasksAccounting'].some(name => slice[name] !== 'yes')
    || slice.MemoryMax !== String(policy.total.memoryBytes) || slice.MemorySwapMax !== '0'
    || slice.TasksMax !== String(policy.domain.pidsMax)) throw unavailable();
  const limitValues = await limits(DOMAIN);
  assertNativeCapacityLimits(policy, limitValues);
  const ancestors = await ancestorLimits(policy);
  const endpoint = await lstat(SOCKET, { bigint: true });
  assertDockerSocket(endpoint);
  state.socketIdentity = nodeIdentity(endpoint);
  const docker = await dockerObservation(state);
  state.birth = OriginalCapacityNativeBirthSchema.parse({ version: 1, profile: 'gaia-original-native-capacity-birth-v1',
    policySha256: sha(rawPolicy), configurationSha256: native.configurationSha256,
    configDigest: machineAgentConfigDigest(state.configuration), installationId: native.installationId, bootId: native.bootId,
    service: { invocationId: native.invocationId, pid: native.pid, startTicks: native.startTime },
    cgroup: { path: '/gaiaworkloads.slice', dev: String((await domainDirectory(state).file.stat({ bigint: true })).dev),
      ino: String((await domainDirectory(state).file.stat({ bigint: true })).ino), cpuMax: limitValues.cpuMax.split(' '),
      memoryMax: limitValues.memoryMax, memorySwapMax: limitValues.memorySwapMax, pidsMax: limitValues.pidsMax,
      ancestorEffectiveLimitsSha256: activeCapacityValueDigest(ancestors) }, daemon: docker });
}

function domainDirectory(state: NativeOwner): RetainedDirectory {
  const row = state.directories.find(value => value.path === DOMAIN);
  if (!row) {
    throw unavailable();
  }
  return row;
}

interface NativeSourceRead { audit: NativeActivationSourceAudit; current: OriginalLinuxMachineCapacityConfinement }

async function verify(state: NativeOwner, read?: NativeSourceRead): Promise<void> {
  eligibility(state);
  for (const value of state.files) {
    const before = await value.file.stat({ bigint: true });
    if (nodeIdentity(before) !== value.identity || nodeIdentity(await lstat(value.path, { bigint: true })) !== value.identity) throw unavailable();
    if (!read || state.installation?.version === 1 || value.role !== 'installed-binary') {
      const start = value.role === 'installed-binary' ? NativeCapacitySoftwareTimings.start(state.softwareTiming) : undefined;
      try {
        if (await hashNativeCapacityFile(value.file, value.maximum, before.size) !== value.sha256) throw unavailable();
      } finally { NativeCapacitySoftwareTimings.end(state.softwareTiming, 'installedBinary', start); }
    }
    if (nodeIdentity(await value.file.stat({ bigint: true })) !== value.identity
      || nodeIdentity(await lstat(value.path, { bigint: true })) !== value.identity) throw unavailable();
  }
  for (const value of state.directories) {
    if (directoryIdentity(await value.file.stat({ bigint: true })) !== value.identity
      || directoryIdentity(await lstat(value.path, { bigint: true })) !== value.identity) throw unavailable();
  }
  if (nodeIdentity(await lstat(SOCKET, { bigint: true })) !== state.socketIdentity) throw unavailable();
  const native = await captureCurrentNativeCapacityService(state, read);
  eligibility(state);
  if (native.bootId !== state.birth.bootId || native.pid !== state.birth.service.pid || native.startTime !== state.birth.service.startTicks
    || native.invocationId !== state.birth.service.invocationId || native.configurationSha256 !== state.birth.configurationSha256) throw unavailable();
  assertNativeCapacityLimits(state.policy, await limits(DOMAIN));
  const disk=await observeNativeRetainedDisk(state);
  if(!state.retainedDisk||disk.mountId!==state.retainedDisk.mountId||disk.device!==state.retainedDisk.device
    ||disk.filesystemUuid!==state.retainedDisk.filesystemUuid||disk.mountpoint!==state.retainedDisk.mountpoint)throw unavailable();
  if (activeCapacityValueDigest(await ancestorLimits(state.policy)) !== state.birth.cgroup.ancestorEffectiveLimitsSha256
    || JSON.stringify(await dockerObservation(state)) !== JSON.stringify(state.birth.daemon)) throw unavailable();
}

function eligibility(state: { deadline: number; expired: boolean }): void {
  if (originalNativeCloseUncertainty) throw originalNativeCloseUncertainty.actual;
  if (performance.now() >= state.deadline) state.expired = true;
  if (state.expired) throw new Error('Original native capacity observation budget expired');
}

async function acquire(path: string, flags: number): Promise<FileHandle> {
  const work = open(path, flags);
  originalFileOwners.add(work);
  const file = await work;
  originalOpenFiles.add(file);
  originalFileOwners.delete(work);
  return file;
}

async function retainDirectory(state: NativeOwner, path: string): Promise<void> {
  const file = await acquire(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
  const value = { path, file, identity: '' };
  state.directories.push(value);
  const info = await file.stat({ bigint: true });
  if (!info.isDirectory() || info.uid !== 0n || (info.mode & 0o022n) !== 0n) throw unavailable();
  value.identity = directoryIdentity(info);
  if (directoryIdentity(await lstat(path, { bigint: true })) !== value.identity) throw unavailable();
}

async function protectedBytes(state: NativeOwner, path: string, maximum: number, daemon = false): Promise<Buffer> {
  const file = await acquire(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const value: RetainedFile = { path, file, identity: '', sha256: '', maximum };
  state.files.push(value);
  const info = await file.stat({ bigint: true });
  if (!info.isFile() || info.uid !== 0n || info.nlink !== 1n || (info.mode & 0o022n) !== 0n
    || !daemon && ![0o400n, 0o600n].includes(info.mode & 0o7777n)) throw unavailable();
  value.identity = nodeIdentity(info);
  const bytes = await boundedOriginal(file, maximum);
  value.sha256 = sha(bytes);
  new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  if (nodeIdentity(await file.stat({ bigint: true })) !== value.identity
    || nodeIdentity(await lstat(path, { bigint: true })) !== value.identity) {
    throw unavailable();
  }

  return bytes;
}

async function retainHashedFile(state: NativeOwner, path: string, maximum: number, role?: 'installed-binary'): Promise<string> {
  const file = await acquire(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const value: RetainedFile = { path, file, identity: '', sha256: '', maximum };
  state.files.push(value);
  const info = await file.stat({ bigint: true });
  if (!info.isFile() || info.uid !== 0n || (info.mode & 0o022n) !== 0n || info.nlink !== 1n) throw unavailable();
  value.identity = nodeIdentity(info);
  value.role = role;
  const start = role === 'installed-binary' ? NativeCapacitySoftwareTimings.start(state.softwareTiming) : undefined;
  try { value.sha256 = await hashNativeCapacityFile(file, maximum, info.size); }
  finally { NativeCapacitySoftwareTimings.end(state.softwareTiming, 'installedBinary', start); }
  if (nodeIdentity(await file.stat({ bigint: true })) !== value.identity
    || nodeIdentity(await lstat(path, { bigint: true })) !== value.identity) {
    throw unavailable();
  }

  return value.sha256;
}

async function boundedOriginal(file: FileHandle, maximum: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let position = 0;
  while (true) {
    const part = Buffer.alloc(Math.min(65536, maximum + 1 - position));
    const read = await file.read(part, 0, part.length, position);
    if (!read.bytesRead) return Buffer.concat(chunks, position);
    position += read.bytesRead;
    if (position > maximum) {
      throw unavailable();
    }
    chunks.push(part.subarray(0, read.bytesRead));
  }
}

/** Positional read through actual EOF. The observed size bounds allocation only. */
export async function hashNativeCapacityFile(file: FileHandle, maximum: number, size: bigint): Promise<string> {
  if (size < 0n || size > BigInt(maximum)) throw unavailable();
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(Math.min(Number(size) + 1, 1024 * 1024));
  let position = 0;
  while (true) {
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, maximum + 1 - position), position);
    if (!bytesRead) return hash.digest('hex');
    position += bytesRead;
    if (position > maximum) throw unavailable();
    hash.update(buffer.subarray(0, bytesRead));
  }
}

async function closeOriginal(state: NativeOwner): Promise<void> {
  if (!state.close) {
    state.close = (async () => {
      const errors: unknown[] = [];
      for (const value of [...state.files, ...state.directories].reverse()) {
        try { await closeHeldFile(value.file); } catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, 'Original native capacity descriptor close is uncertain');
    })();
  }
  await state.close;
}

async function closeHeldFile(file: FileHandle): Promise<void> {
  let owner = originalNativeCloses.get(file);
  if (!owner) {
    owner = { entered: false, returned: false };
    originalNativeCloses.set(file, owner);
  }
  if (owner.error) throw owner.error.actual;
  if (!owner.entered) {
    owner.entered = true; // Retain the actual handle/one original attempt before calling its close implementation.
    try { owner.promise = file.close(); } catch (error_) {
      owner.error = { actual: error_ };
      originalNativeCloseUncertainty ??= owner.error;
      throw error_;
    }
  }
  if (!owner.promise) throw unavailable();
  try {
    await owner.promise;
    owner.returned = true;
    originalOpenFiles.delete(file);
  }
  catch (error_) {
    owner.error ??= { actual: error_ };
    originalNativeCloseUncertainty ??= owner.error;
    throw owner.error.actual;
  }
}

function directoryIdentity(info: BigIntStats): string { return [info.dev, info.ino, info.uid, info.gid, info.mode].join(':'); }

function nodeIdentity(info: BigIntStats): string { return [directoryIdentity(info), info.nlink, info.size, info.mtimeNs, info.ctimeNs].join(':'); }

function sha(bytes: Buffer): string { return createHash('sha256').update(bytes).digest('hex'); }

function unavailable(): Error { return new Error('Native capacity confinement is unavailable'); }

export interface NativeCapacityLimitValues { cpuMax: string; memoryMax: string; memorySwapMax: string; pidsMax: string }

export function assertNativeCapacityLimits(policyInput: NativeCapacityRuntimePolicy, value: NativeCapacityLimitValues): void {
  const policy = NativeCapacityRuntimePolicySchema.parse(policyInput);
  const quota = BigInt(policy.total.cpuMillis) * 100000n / 1000n;
  if (value.cpuMax !== `${quota} 100000` || value.memoryMax !== String(policy.total.memoryBytes)
    || value.memorySwapMax !== '0' || value.pidsMax !== String(policy.domain.pidsMax)) throw unavailable();
}

export function assertNativeCapacityHostBudget(policyInput: NativeCapacityRuntimePolicy, host: { cpuMillis: number; memoryBytes: number }): void {
  const policy = NativeCapacityRuntimePolicySchema.parse(policyInput);
  if (!Number.isSafeInteger(host.cpuMillis) || !Number.isSafeInteger(host.memoryBytes)
    || BigInt(policy.total.cpuMillis) + BigInt(policy.hostReserve.cpuMillis) > BigInt(host.cpuMillis)
    || BigInt(policy.total.memoryBytes) + BigInt(policy.hostReserve.memoryBytes) > BigInt(host.memoryBytes)) throw unavailable();
}

export function assertFixedCapacityDaemonConfiguration(input: unknown): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw unavailable();
  const value = input as Record<string, unknown>;
  if (!Array.isArray(value['exec-opts']) || value['exec-opts'].filter(v => v === 'native.cgroupdriver=systemd').length !== 1
    || value['exec-opts'].some(v => typeof v !== 'string' || v.startsWith('native.cgroupdriver=') && v !== 'native.cgroupdriver=systemd')
    || value.hosts !== undefined && JSON.stringify(value.hosts) !== '["unix:///run/docker.sock"]'
    || value['userns-remap'] !== undefined || value['default-cgroupns-mode'] !== undefined && value['default-cgroupns-mode'] !== 'private') throw unavailable();
}

async function kernel(path: string): Promise<string> {
  const file = await acquire(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(await boundedOriginal(file, MAX_KERNEL_BYTES)).trim(); }
  finally { await closeHeldFile(file); }
}

async function limits(path: string): Promise<NativeCapacityLimitValues> {
  return { cpuMax: await kernel(path + '/cpu.max'), memoryMax: await kernel(path + '/memory.max'),
    memorySwapMax: await kernel(path + '/memory.swap.max'), pidsMax: await kernel(path + '/pids.max') };
}

async function ancestorLimits(policy: NativeCapacityRuntimePolicy) {
  const controllerRaw = await kernel(ROOT + '/cgroup.controllers'), subtreeRaw = await kernel(ROOT + '/cgroup.subtree_control');
  requireCompleteNativeCgroupControllers(controllerRaw, subtreeRaw);
  const controllers = controllerRaw.split(/\s+/), subtree = subtreeRaw.split(/\s+/);
  const effective = (await kernel(DOMAIN + '/cpuset.cpus.effective')).split(',');
  let cpus = 0;
  for (const range of effective) {
    const match = /^(0|[1-9]\d*)(?:-(0|[1-9]\d*))?$/.exec(range);
    if (!match) {
      throw unavailable();
    }
    const end = Number(match[2] ?? match[1]), start = Number(match[1]);
    if (end < start || end > 1048575) {
      throw unavailable();
    }
    cpus += end - start + 1;
  }
  if (cpus * 1000 < policy.total.cpuMillis) throw unavailable();
  if (await kernel(ROOT + '/cgroup.controllers') !== controllerRaw
    || await kernel(ROOT + '/cgroup.subtree_control') !== subtreeRaw) throw unavailable();

  // The fixed direct child has only the cgroup2 root as ancestor. Host reserve is checked independently.
  return { root: directoryIdentity(await lstat(ROOT, { bigint: true })), controllers, subtree, cpus };
}

function assertDockerSocket(info: BigIntStats): void {
  if (!info.isSocket() || info.uid !== 0n || info.gid !== 0n || (info.mode & 0o7777n) !== 0o600n || info.nlink !== 1n) throw unavailable();
}
export interface FixedCapacityDockerJournalIdentity { pid: number; invocationId: string; bootId: string }

/** Read-only fixed daemon executable witness. This creates no native scope or admission. */
export async function assertFixedCapacityDockerJournalIdentity(expected: FixedCapacityDockerJournalIdentity): Promise<void> {
  if (!Number.isSafeInteger(expected.pid) || expected.pid < 1 || !/^[a-f0-9]{32}$/.test(expected.invocationId)
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(expected.bootId)) throw unavailable();
  const boot = expected.bootId.replaceAll('-', ''), command = '/usr/bin/dockerd -H unix:///run/docker.sock --containerd=/run/containerd/containerd.sock';
  const raw = await originalCapacityReadCommand('/usr/bin/journalctl', ['--no-pager', '--all', '--output=json', '--lines=64', '--unit=docker.service',
    '_BOOT_ID=' + boot, '_SYSTEMD_INVOCATION_ID=' + expected.invocationId, '_PID=' + expected.pid, '_UID=0']);
  const lines = raw.trim().split('\n').filter(Boolean);
  if (lines.length === 0 || lines.length > 64) throw unavailable();
  let matched = false;
  for (const line of lines) {
    const value: unknown = JSON.parse(line);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable();
    const row = value as Record<string, unknown>;
    if (row._BOOT_ID === boot && row._SYSTEMD_UNIT === 'docker.service' && row._SYSTEMD_INVOCATION_ID === expected.invocationId
      && row._PID === String(expected.pid) && row._UID === '0' && row._EXE === '/usr/bin/dockerd' && row._CMDLINE === command) matched = true;
    else throw unavailable();
  }
  if (!matched) throw unavailable();
}

async function dockerObservation(state: { deadline: number; expired: boolean; policy: NativeCapacityRuntimePolicy; socketIdentity: string }): Promise<OriginalCapacityNativeBirth['daemon']> {
  eligibility(state);
  const show = await observeFixedCapacitySystemd('docker');
  eligibility(state);
  const value = parseProperties(show, ['ActiveState', 'SubState', 'MainPID', 'InvocationID', 'ControlGroup']);
  if (value.ActiveState !== 'active' || value.SubState !== 'running' || value.ControlGroup !== '/system.slice/docker.service'
    || !/^[1-9]\d*$/.test(value.MainPID) || !/^[a-f0-9]{32}$/.test(value.InvocationID)) throw unavailable();
  const boot = await kernel('/proc/sys/kernel/random/boot_id'), pid = Number(value.MainPID), before = processStart(await kernel(`/proc/${pid}/stat`), pid);
  if (await kernel(`/proc/${pid}/cgroup`) !== '0::/system.slice/docker.service') throw unavailable();
  const command = (await readFile(`/proc/${pid}/cmdline`)).toString('utf8').split('\0');
  if (JSON.stringify(command) !== '["/usr/bin/dockerd","-H","unix:///run/docker.sock","--containerd=/run/containerd/containerd.sock",""]') throw unavailable();
  eligibility(state);
  await assertFixedCapacityDockerJournalIdentity({ pid, invocationId: value.InvocationID, bootId: boot });
  eligibility(state);
  let daemons = 0;
  const names = await readdir('/proc');
  if (names.length > 32768) throw unavailable();
  for (const name of names) {
    if (!/^[1-9]\d*$/.test(name)) continue;
    try { if ((await kernel(`/proc/${name}/comm`)) === 'dockerd') daemons++; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  }
  if (daemons !== 1) throw unavailable();
  const info = dockerRecord(await originalDockerGet(state, '/info')), version = dockerRecord(await originalDockerGet(state, '/version'));
  if (info.CgroupVersion !== '2' || info.CgroupDriver !== 'systemd' || version.Version !== state.policy.build.dockerVersion
    || version.Arch !== 'amd64' || version.Os !== 'linux' || typeof info.ID !== 'string'
    || !Array.isArray(info.SecurityOptions) || info.SecurityOptions.some(v => typeof v === 'string' && /rootless|userns/.test(v))) throw unavailable();
  if (before !== processStart(await kernel(`/proc/${pid}/stat`), pid)
    || await kernel('/proc/sys/kernel/random/boot_id') !== boot) throw unavailable();
  const endpoint = await lstat(SOCKET, { bigint: true });
  assertDockerSocket(endpoint);
  if (nodeIdentity(endpoint) !== state.socketIdentity) throw unavailable();

  return { unit: 'docker.service', pid, startTicks: before, invocationId: value.InvocationID, dockerId: info.ID,
    endpointDev: String(endpoint.dev), endpointIno: String(endpoint.ino), configurationSha256: state.policy.build.daemonConfigurationSha256 };
}
const dockerOwners = new Set<object>();
type OriginalDockerReadPath = '/info' | '/version' | '/containers/json?all=1' | `/containers/${string}/json`;
async function originalDockerGet(state: { deadline: number; expired: boolean }, path: OriginalDockerReadPath): Promise<unknown> {
  if (!['/info','/version','/containers/json?all=1'].includes(path) && !/^\/containers\/[a-f0-9]{64}\/json$/.test(path)) throw unavailable();
  eligibility(state);
  const owner = { request: undefined as ReturnType<typeof request> | undefined, work: undefined as Promise<unknown> | undefined,
    failed: false, first: undefined as unknown, end: false, responseClose: false, requestClose: false, socketClose: false };
  dockerOwners.add(owner);
  owner.work = new Promise((resolve, reject) => {
    let body: unknown, parsedBody = false;
    const fail = (error: unknown) => { if (!owner.failed) {
      owner.failed = true;
      owner.first = error;
    } };
    const finish = () => {
      if (!owner.requestClose || !owner.socketClose || !owner.responseClose) return;
      if (owner.failed || !owner.end || !parsedBody) reject(owner.failed ? owner.first : unavailable()); else resolve(body);
    };
    const original = request({ socketPath: SOCKET, path, method: 'GET', agent: false, headers: { Connection: 'close' } });
    owner.request = original;
    original.once('error', error => {
      fail(error);
      if (!owner.end) {
      owner.responseClose = true;
    }
    finish();
    });
    original.once('socket', socket => socket.once('close', () => {
      owner.socketClose = true;
      finish();
    }));
    original.once('close', () => {
      owner.requestClose = true;
      finish();
    });
    original.once('response', response => {
      const chunks: Buffer[] = [];
      let length = 0;
      if (response.statusCode !== 200) fail(unavailable());
      response.on('data', (part: Buffer) => {
        length += part.length;
        if (length > MAX_DOCKER_BYTES) fail(unavailable()); else if (!owner.failed) chunks.push(Buffer.from(part));
      });
      response.once('error', fail);
      response.once('end', () => {
        owner.end = true;
        if (!owner.failed) { try {
          const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
          body = parsed;
          parsedBody = true;
        }
          catch (error) { fail(error); } }
      });
      response.once('close', () => {
        owner.responseClose = true;
        finish();
      });
    });
    original.end();
  });
  void owner.work.catch(() => undefined);
  try {
    const value = await owner.work;
    eligibility(state);
    dockerOwners.delete(owner);
    return value;
  }
  catch (error) {
    if (owner.requestClose && owner.socketClose && owner.responseClose) {
    dockerOwners.delete(owner);
  }
  throw error;
  }
}

/** Closed read-only subprocess set; no shell, mutation, timeout-kill, retry or caller command selector. */
export async function observeFixedCapacitySystemd(subject: 'docker' | 'slice'): Promise<string> {
  const properties = subject === 'docker' ? ['ActiveState', 'SubState', 'MainPID', 'InvocationID', 'ControlGroup']
    : ['ActiveState', 'ControlGroup', 'CPUAccounting', 'MemoryAccounting', 'TasksAccounting', 'CPUQuotaPerSecUSec', 'MemoryMax', 'MemorySwapMax', 'TasksMax'];
  return originalCapacitySystemctl(['show', subject === 'docker' ? 'docker.service' : 'gaiaworkloads.slice', '--no-pager', '--property=' + properties.join(',')]);
}

async function originalCapacitySystemctl(args: readonly string[]): Promise<string> {
  return originalCapacityReadCommand('/usr/bin/systemctl',args);
}

async function originalCapacityReadCommand(binary:'/usr/bin/systemctl'|'/usr/bin/findmnt'|'/usr/bin/journalctl',args: readonly string[],
  effectEntry?: () => void, maximum = 65536): Promise<string> {
  const owner: CommandOwner = { errorSeen: false, firstError: undefined, stdoutEnd: false, stderrEnd: false,
    stdoutClose: false, stderrClose: false, childClose: false };
  originalCommandOwners.add(owner);
  owner.work = new Promise((resolve, reject) => {
    let status: number | null = null, signal: NodeJS.Signals | null = null, size = 0;
    const output: Buffer[] = [];
    const fail = (error: unknown) => { if (!owner.errorSeen) {
      owner.errorSeen = true;
      owner.firstError = error;
    } };
    const settle = () => {
      if (!owner.childClose || !owner.stdoutClose || !owner.stderrClose) return;
      if (owner.errorSeen || !owner.stdoutEnd || !owner.stderrEnd || status !== 0 || signal !== null) reject(owner.errorSeen ? owner.firstError : unavailable());
      else resolve(Buffer.concat(output).toString('utf8'));
    };
    try {
      effectEntry?.();
      const child = spawn(binary, [...args], { shell: false, stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C', LC_ALL: 'C', SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' } });
      owner.child = child;
      child.once('error', fail);
      for (const [stream, label] of [[child.stdout, 'stdout'], [child.stderr, 'stderr']] as const) {
        if (!stream) {
          fail(unavailable());
          continue;
        }
        stream.on('data', (part: Buffer) => {
          size += part.length;
          if (size > maximum) fail(unavailable());
          else if (label === 'stderr' && part.length) fail(unavailable()); else if (!owner.errorSeen) output.push(Buffer.from(part));
        });
        stream.once('error', fail);
        stream.once('end', () => { if (label === 'stdout') owner.stdoutEnd = true; else owner.stderrEnd = true; });
        stream.once('close', () => {
          if (label === 'stdout') owner.stdoutClose = true;
          else owner.stderrClose = true;
          settle();
        });
      }
      child.once('close', (code, closedSignal) => {
        status = code;
        signal = closedSignal;
        owner.childClose = true;
        settle();
      });
    } catch (error) {
      fail(error);
      if (!owner.child) {
      owner.childClose = true;
      owner.stdoutClose = true;
      owner.stderrClose = true;
    }
      reject(error);
    }
  });
  void owner.work.catch(() => undefined);
  try {
    const value = await owner.work;
    originalCommandOwners.delete(owner);
    return value;
  }
  catch (error) {
    if (owner.childClose && owner.stdoutClose && owner.stderrClose) {
    originalCommandOwners.delete(owner);
  }
  throw error;
  }
}

export function parseProperties(text: string, expected: readonly string[]): Record<string, string> {
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const line of text.trimEnd().split('\n')) {
    const at = line.indexOf('=');
    if (at < 1 || !expected.includes(line.slice(0, at)) || Object.hasOwn(result, line.slice(0, at))) throw unavailable();
    result[line.slice(0, at)] = line.slice(at + 1);
  }
  if (Object.keys(result).length !== expected.length) {
    throw unavailable();
  }
  return result;
}

async function captureCurrentNativeCapacityService(state: NativeOwner, read?: NativeSourceRead) {
  const files = new OperatorConfigurationFiles(CONFIG);
  const service = parseMachineServiceInstallation(await files.serviceInstallation());
  if (service.installationId !== state.policy.installationId || service.configurationSha256 !== state.files.find(value => value.path === CONFIG + '/config.json')?.sha256
    || await files.enrollmentToken() !== undefined) throw unavailable();
  const selected = parseInstalledMachineRelease(await files.releaseSelection());
  const compatible = assertMaintenanceCompatible;
  let templateSha256: string | undefined;
  if (!read) {
    const start = NativeCapacitySoftwareTimings.start(state.softwareTiming);
    try {
      const manifest = await verifyInstalledMachineAgentRelease(selected.releaseId, selected.manifestSha256);
      compatible(manifest);
      if (service.version === 1) {
        const template = manifest.entries.find(entry => entry.path === 'apps/workspace-machine-agent/deploy/systemd/gaia-workspace-machine-agent-verified@.service');
        if (template?.kind !== 'file') {
          throw unavailable();
        }
        templateSha256 = template.sha256;
      }
    } finally { NativeCapacitySoftwareTimings.end(state.softwareTiming, 'selectedRelease', start); }
  }
  const bootstrap = await readMachineBootstrapState(service.bootstrapAuthoritySha256);
  if (!read) {
    const start = NativeCapacitySoftwareTimings.start(state.softwareTiming);
    try { compatible(await verifyInstalledMachineAgentBootstrap(bootstrap.state.manifestSha256)); }
    finally { NativeCapacitySoftwareTimings.end(state.softwareTiming, 'bootstrapRelease', start); }
  }
  const root = machineServiceInstance(service.installationId).input;
  const actual = await lstat(CONFIG, { bigint: true }), declared = await lstat(root, { bigint: true });
  if (actual.dev !== declared.dev || actual.ino !== declared.ino) throw unavailable();
  const installed: LinuxMachineService = new LinuxMachineService(service.installationId, state.configuration.disk.mountpoint, {
    systemctl: async args => {
      const unit = args[2];
      if (args[0] !== '--no-pager' || args[1] !== 'show' || args.length !== 4 || !args[3].startsWith('--property=')
        || ![installed.unit, 'gaia-workspace-machine-agent.service', 'gaia-workspace-machine-agent-verified.service'].includes(unit)
        || !/^--property=[A-Za-z,]+$/.test(args[3])) throw unavailable();
      return originalCapacitySystemctl(args);
    },
    journal: async () => { throw unavailable(); },
  });
  // Manual read-only collection consumes only the manifest-bound in-memory shipped template.
  // Installed template/drop-in, instance paths, current unit/process and authority records remain freshly read.
  if (read && service.version === 1 && !state.readOnlyTemplate) throw unavailable();
  const properties = await installed.verifyInstallation(read && service.version === 1 ? state.readOnlyTemplate : undefined);
  eligibility(state);
  if (!read && service.version === 1) {
    if (!templateSha256) throw unavailable();
    state.readOnlyTemplate = await MachineServiceReadOnlyTemplate.capture(installed.unit, state.configuration.disk.mountpoint, templateSha256);
    eligibility(state);
  }
  if (properties.ActiveState !== 'active' || properties.MainPID !== String(process.pid)) throw unavailable();
  const before = processStart(await kernel('/proc/self/stat'), process.pid);
  const command = (await readFile('/proc/self/cmdline')).toString('utf8');
  if (command !== '/opt/gaia/node/bin/node\0/opt/gaia/workspace-machine-agent/launcher/apps/workspace-machine-agent/dist/release/run-selected-release.js\0'
    || await kernel('/proc/self/cgroup') !== '0::' + verifiedMachineServiceCgroup(installed.unit)) throw unavailable();
  assertMachineServiceProcessStatus(await kernel('/proc/self/status'));
  const bootId = await kernel('/proc/sys/kernel/random/boot_id');
  if (before !== processStart(await kernel('/proc/self/stat'), process.pid)) throw unavailable();

  return { installationId: service.installationId, configurationSha256: service.configurationSha256,
    pid: process.pid, startTime: before, bootId, invocationId: properties.InvocationID };
}

interface HeldDomain { file: FileHandle; birth: OriginalCapacityNativeBirth; identity: string; closed: boolean; close?: Promise<void> }
const heldDomains = new WeakMap<OriginalMachineCapacityDomain,HeldDomain>();
const retainedDomainOwners = new Set<HeldDomain>();
/** A companion is opened and joined while the original qualifying FD is still held.
 * Its lifetime does not extend/reset the original qualification deadline or grant SQL admission. */
export class OriginalMachineCapacityDomain {
  private constructor() {}

  static async retain(current: OriginalLinuxMachineCapacityConfinement, audit?: NativeActivationSourceAudit): Promise<OriginalMachineCapacityDomain> {
    const originalState = original(current);
    await assertOriginalNativeCapacityObservation(current, audit);
    const birth = structuredClone(originalState.birth);
    const file = await acquire(DOMAIN, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const value: HeldDomain = { file, birth, identity: '', closed: false };
    retainedDomainOwners.add(value);

    return finishNativeDomainRetention(async () => {
      const actual = await file.stat({ bigint: true });
      value.identity = directoryIdentity(actual);
      if (String(actual.dev) !== value.birth.cgroup.dev || String(actual.ino) !== value.birth.cgroup.ino
        || directoryIdentity(await domainDirectory(originalState).file.stat({ bigint: true })) !== value.identity
        || directoryIdentity(await lstat(DOMAIN,{bigint:true})) !== value.identity) throw unavailable();
      await assertOriginalNativeCapacityObservation(current, audit);
      const held = Object.freeze(new OriginalMachineCapacityDomain());
      heldDomains.set(held,value);
      return held;
    }, () => closeHeldDomain(value));
  }

  get birth(): OriginalCapacityNativeBirth {
    const state=heldDomains.get(this);
    if(!state||state.closed) {
    throw unavailable();
  }
  return structuredClone(state.birth);
  }
}

export async function assertOriginalMachineCapacityDomain(held: OriginalMachineCapacityDomain, current: OriginalLinuxMachineCapacityConfinement,
  audit?: NativeActivationSourceAudit): Promise<void> {
  const state=heldDomains.get(held);
  if(!state||state.closed||state.close)throw unavailable();
  await assertOriginalNativeCapacityObservation(current, audit);
  await assertOriginalNativeDomainDescriptor(held,current);
}

/** Descriptor half of a domain join. The enclosing observation verifies confinement at close. */
export async function assertOriginalNativeDomainDescriptor(held: OriginalMachineCapacityDomain, current: OriginalLinuxMachineCapacityConfinement): Promise<void> {
  const state=heldDomains.get(held);
  if(!state||state.closed||state.close)throw unavailable();
  if(activeCapacityNativeBoundaryDigest(current.birth)!==activeCapacityNativeBoundaryDigest(state.birth)
    ||directoryIdentity(await state.file.stat({bigint:true}))!==state.identity
    ||directoryIdentity(await lstat(DOMAIN,{bigint:true}))!==state.identity)throw unavailable();
}

export async function closeOriginalMachineCapacityDomain(held: OriginalMachineCapacityDomain): Promise<void> {
  const state=heldDomains.get(held);
  if(!state)throw unavailable();
  await closeHeldDomain(state);
}

async function closeHeldDomain(state: HeldDomain): Promise<void> {
  state.close??=closeHeldFile(state.file);
  await state.close;
  state.closed=true;
  retainedDomainOwners.delete(state);
}

/** During validation the caller cannot yet close the companion through a published domain. */
export async function finishNativeDomainRetention<T>(validate: () => Promise<T>, discard: () => Promise<void>): Promise<T> {
  try {
    return await validate();
  } catch (failure) {
    try { await discard(); }
    catch (error_) { throw new AggregateError([failure, error_], 'Native domain retention failed and descriptor closure is uncertain'); }
    throw failure;
  }
}

function dockerRecord(input: unknown): Record<string,unknown> {
  if(!input||typeof input!=='object'||Array.isArray(input)) {
    throw unavailable();
  }
  return input as Record<string,unknown>;
}
interface ContainerInventoryOwner { current: OriginalLinuxMachineCapacityConfinement; rows: readonly Record<string,unknown>[]; digest:string; active:boolean }
const originalContainerInventories = new WeakMap<OriginalNativeContainerInventory,ContainerInventoryOwner>();
/** Actual two-pass daemon DATA with original Unix response EOF/socket closure. It does not assert host completeness. */
export class OriginalNativeContainerInventory {
  private constructor() {}

  static async withOriginal<T>(current:OriginalLinuxMachineCapacityConfinement,use:(inventory:OriginalNativeContainerInventory)=>Promise<T>,
    audit?: NativeActivationSourceAudit):Promise<T>{
    await atNativeWriterStage('inventory-before-confinement', () => assertOriginalNativeCapacityObservation(current,audit));
    const state=original(current);
    const before=await atNativeWriterStage('inventory-first-pass', () => originalContainerPass(state));
    const after=await atNativeWriterStage('inventory-second-pass', () => originalContainerPass(state));
    markNativeWriterStage('inventory-compare');
    const digest=activeCapacityValueDigest(before);
    if(digest!==activeCapacityValueDigest(after))throw nativeWriterRefusal('inventory_changed');
    await atNativeWriterStage('inventory-after-confinement', () => assertOriginalNativeCapacityObservation(current,audit));
    const loan=new OriginalNativeContainerInventory(),owner:ContainerInventoryOwner={current,rows:before,digest,active:true};
    originalContainerInventories.set(loan,owner);
    Object.freeze(loan);
    try{
      const result=await use(loan);
      await assertOriginalNativeContainerInventory(loan,current,audit);
      return result;
    }finally{owner.active=false;}
  }

  get rows():readonly Record<string,unknown>[]{
    const owner=originalContainerInventories.get(this);
    if(!owner?.active) {
    throw unavailable();
  }
  return structuredClone(owner.rows);
  }

  get digest():string{
    const owner=originalContainerInventories.get(this);
    if(!owner?.active) {
    throw unavailable();
  }
  return owner.digest;
  }
}

export async function assertOriginalNativeContainerInventory(loan:OriginalNativeContainerInventory,current:OriginalLinuxMachineCapacityConfinement,audit?:NativeActivationSourceAudit):Promise<void>{
  const owner=originalContainerInventories.get(loan);
  if(!owner?.active||owner.current!==current)throw unavailable();
  await assertOriginalNativeCapacityObservation(current,audit);
  const repeated = await atNativeWriterStage('inventory-recheck', () => originalContainerPass(original(current)));
  if(owner.digest!==activeCapacityValueDigest(repeated))throw nativeWriterRefusal('inventory_changed');
}

export async function withOriginalNativeContainerInventory<T>(current:OriginalLinuxMachineCapacityConfinement,use:(inventory:OriginalNativeContainerInventory)=>Promise<T>,audit?:NativeActivationSourceAudit):Promise<T>{
  return OriginalNativeContainerInventory.withOriginal(current,use,audit);
}

async function originalContainerPass(state: { deadline: number; expired: boolean }):Promise<readonly Record<string,unknown>[]>{
  const first=await originalDockerGet(state,'/containers/json?all=1');
  if(!Array.isArray(first)||first.length>8192)throw unavailable();
  const ids = first.map(input => {
    const row = dockerRecord(input);
    if (typeof row.Id !== 'string' || !/^[a-f0-9]{64}$/.test(row.Id)) throw unavailable();
    return row.Id;
  }).sort(compareOrdinalStrings);
  if(new Set(ids).size!==ids.length)throw unavailable();
  const rows:Record<string,unknown>[]=[];
  let bytes=0;
  for(const id of ids){
    eligibility(state);
    const row=dockerRecord(await originalDockerGet(state,`/containers/${id}/json`));
    if(row.Id!==id) {
      throw unavailable();
    }
    bytes+=Buffer.byteLength(JSON.stringify(row));
    if(bytes>MAX_DOCKER_BYTES) {
      throw unavailable();
    }
    rows.push(normalizeOriginalNativeContainerMounts(row));
  }
  const last=await originalDockerGet(state,'/containers/json?all=1');
  if(!Array.isArray(last)||last.length>8192)throw unavailable();
  const repeated = last.map(input => {
    const row = dockerRecord(input);
    if (typeof row.Id !== 'string') throw unavailable();
    return row.Id;
  }).sort(compareOrdinalStrings);
  if(JSON.stringify(ids)!==JSON.stringify(repeated)) {
    throw unavailable();
  }

  return rows;
}

/** Docker emits Mounts from an unordered collection. Preserve every complete entry and all other
 * fields/array orders; only unique canonical destinations determine this one collection's order. */
export function normalizeOriginalNativeContainerMounts(row: Record<string,unknown>): Record<string,unknown> {
  if (!Array.isArray(row.Mounts)) throw unavailable();
  const destinations = new Set<string>();
  const mounts = row.Mounts.map(input => {
    const mount = dockerRecord(input), destination = mount.Destination;
    if (typeof destination !== 'string' || !posix.isAbsolute(destination) || posix.normalize(destination) !== destination
      || /[\x00-\x1f\x7f]/.test(destination) || destinations.has(destination)) throw unavailable();
    destinations.add(destination);
    return { mount,destination };
  }).sort((a,b) => compareOrdinalStrings(a.destination, b.destination));
  return { ...row,Mounts: mounts.map(value => value.mount) };
}

export type OriginalNativeWorkloadScopeFact = { containerId:string; present:false; pid:0; exitCode:number }
  | { containerId:string; present:true; dev:string; ino:string; pid:number; startTicks:string|null;
    processes:readonly {pid:number;startTicks:string}[]; threads:readonly string[]; populated:0|1 };
interface WorkloadScopesOwner { current:OriginalLinuxMachineCapacityConfinement; containers:OriginalNativeContainerInventory;
  facts:readonly OriginalNativeWorkloadScopeFact[]; directories:RetainedDirectory[]; active:boolean; close?:Promise<void> }
const originalWorkloadScopes=new WeakMap<OriginalNativeWorkloadScopes,WorkloadScopesOwner>();
const retainedScopeOwners=new Set<WorkloadScopesOwner>();
/** Actual complete fixed-slice directory/process observations, distinct from the old closed inventory false flag. */
export class OriginalNativeWorkloadScopes {
  private constructor(){}

  static async withOriginal<T>(current:OriginalLinuxMachineCapacityConfinement,containers:OriginalNativeContainerInventory,
    use:(scopes:OriginalNativeWorkloadScopes)=>Promise<T>,audit?:NativeActivationSourceAudit):Promise<T>{
    await atNativeWriterStage('scope-inventory', () => assertOriginalNativeContainerInventory(containers,current,audit));
    const owner:WorkloadScopesOwner={current,containers,facts:[],directories:[],active:true};
    retainedScopeOwners.add(owner);
    try{
      owner.facts=await atNativeWriterStage('scope-parent', () => sampleOriginalWorkloadScopes(owner,true));
      const loan=new OriginalNativeWorkloadScopes();
      originalWorkloadScopes.set(loan,owner);
      Object.freeze(loan);
      const value=await use(loan);
      await assertOriginalNativeWorkloadScopes(loan,current,containers,audit);
      return value;
    }finally{
      owner.active=false;
      owner.close??=(async()=>{
        const errors:unknown[]=[];
        for(const row of [...owner.directories].reverse())try{await closeHeldFile(row.file);}catch(error){errors.push(error);}
        if(errors.length)throw new AggregateError(errors,'Original workload cgroup directory closure is uncertain');
      })();
      await owner.close;
      retainedScopeOwners.delete(owner);
    }
  }

  get facts():readonly OriginalNativeWorkloadScopeFact[]{
    const owner=originalWorkloadScopes.get(this);
    if(!owner?.active) {
    throw unavailable();
  }
  return structuredClone(owner.facts);
  }
}

export async function withOriginalNativeWorkloadScopes<T>(current:OriginalLinuxMachineCapacityConfinement,containers:OriginalNativeContainerInventory,
  use:(scopes:OriginalNativeWorkloadScopes)=>Promise<T>,audit?:NativeActivationSourceAudit):Promise<T>{return OriginalNativeWorkloadScopes.withOriginal(current,containers,use,audit);}

export async function assertOriginalNativeWorkloadScopes(loan:OriginalNativeWorkloadScopes,current:OriginalLinuxMachineCapacityConfinement,
  containers:OriginalNativeContainerInventory,audit?:NativeActivationSourceAudit):Promise<void>{
  const owner=originalWorkloadScopes.get(loan);
  if(!owner?.active||owner.current!==current||owner.containers!==containers)throw unavailable();
  await assertOriginalNativeContainerInventory(containers,current,audit);
  for(const row of owner.directories){if(directoryIdentity(await row.file.stat({bigint:true}))!==row.identity
    ||directoryIdentity(await lstat(row.path,{bigint:true}))!==row.identity)throw unavailable();}
  const now=await atNativeWriterStage('scope-recheck', () => sampleOriginalWorkloadScopes(owner,false));
  // Descendant processes may fork/exit inside the SAME enforced parent. No new scope/leader/birth is adopted.
  const identity=(rows:readonly OriginalNativeWorkloadScopeFact[])=>rows.map(row=>row.present
    ?{containerId:row.containerId,present:true,dev:row.dev,ino:row.ino,pid:row.pid,startTicks:row.startTicks}
    :row);
  markNativeWriterStage('scope-recheck-identity');
  if(activeCapacityValueDigest(identity(now))!==activeCapacityValueDigest(identity(owner.facts)))throw nativeWriterRefusal('scope_identity');
}

async function sampleOriginalWorkloadScopes(owner:WorkloadScopesOwner,retain:boolean):Promise<readonly OriginalNativeWorkloadScopeFact[]>{
  const state=original(owner.current),rows=owner.containers.rows;
  markNativeWriterStage('scope-parent');
  if(await kernel(DOMAIN+'/cgroup.type')!=='domain'||await kernel(DOMAIN+'/cgroup.procs')!==''||await kernel(DOMAIN+'/cgroup.threads')!=='')throw nativeWriterRefusal('scope_policy');
  markNativeWriterStage('scope-membership');
  const entries=await readdir(DOMAIN,{withFileTypes:true}),scopeNames:string[]=[];
  for(const entry of entries){
    if(entry.isDirectory()){
      if(!/^docker-[a-f0-9]{64}\.scope$/.test(entry.name)) {
      throw nativeWriterRefusal('scope_membership');
    }
    scopeNames.push(entry.name);
    }
    else if(!entry.isFile()||! /^(cgroup|cpu|memory|pids|cpuset|io|hugetlb|misc|rdma|dmem)\.[A-Za-z0-9_.]+$/.test(entry.name))throw nativeWriterRefusal('scope_membership');
  }
  const ids=new Set(rows.map(row=>String(row.Id)));
  if(scopeNames.some(name=>!ids.has(name.slice(7,-6))))throw nativeWriterRefusal('scope_membership');
  const facts:OriginalNativeWorkloadScopeFact[]=[];
  let processes=0;
  for(const row of rows){
    eligibility(state);
    const id=String(row.Id),host=dockerRecord(row.HostConfig),status=dockerRecord(row.State);
    markNativeWriterStage('scope-host-config');
    if(host.CgroupParent!=='gaiaworkloads.slice'||host.Privileged!==false||host.PidMode!==''||host.CgroupnsMode!=='private'
      ||host.ReadonlyRootfs!==true||JSON.stringify(host.CapDrop)!=='["ALL"]'||Array.isArray(host.CapAdd)&&host.CapAdd.length
      ||!Array.isArray(host.SecurityOpt)||!host.SecurityOpt.some(value=>value==='no-new-privileges'||value==='no-new-privileges=true'))throw nativeWriterRefusal('scope_policy');
    markNativeWriterStage('scope-state');
    const pid=typeof status.Pid==='number'&&Number.isSafeInteger(status.Pid)&&status.Pid>=0?status.Pid:-1;
    if(pid<0||typeof status.Running!=='boolean'||status.Running!==(pid>0)||status.Paused===true||status.Restarting===true)throw nativeWriterRefusal('scope_state');
    const path=DOMAIN+'/docker-'+id+'.scope',present=scopeNames.includes('docker-'+id+'.scope');
    if(!present){
      if(pid!==0||typeof status.ExitCode!=='number'||!Number.isInteger(status.ExitCode)||status.ExitCode<0||status.ExitCode>255)throw nativeWriterRefusal('scope_state');
      facts.push({containerId:id,present:false,pid:0,exitCode:status.ExitCode});
      continue;
    }
    markNativeWriterStage('scope-directory');
    const file=retain?await acquire(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW):undefined;
    const retained=file?{path,file,identity:''}:undefined;
    if(retained)owner.directories.push(retained);
    const info=file?await file.stat({bigint:true}):await lstat(path,{bigint:true});
    if(!info.isDirectory()||info.uid!==0n||(info.mode&0o022n)!==0n)throw nativeWriterRefusal('scope_identity');
    if(retained)retained.identity=directoryIdentity(info);
    markNativeWriterStage('scope-tasks');
    const procs=(await kernel(path+'/cgroup.procs')).split('\n').filter(Boolean);
    const threads=(await kernel(path+'/cgroup.threads')).split('\n').filter(Boolean);
    const events=await kernel(path+'/cgroup.events'),populated=/^populated ([01])$/m.exec(events);
    if(!populated||new Set(procs).size!==procs.length||new Set(threads).size!==threads.length)throw nativeWriterRefusal('scope_membership');
    if(procs.some(value=>!/^[1-9]\d*$/.test(value))||threads.some(value=>!/^[1-9]\d*$/.test(value)))throw nativeWriterRefusal('scope_membership');
    processes+=threads.length;
    if(processes>state.policy.domain.pidsMax)throw nativeWriterRefusal('scope_membership');
    if(pid===0&&(procs.length||threads.length||populated[1]!=='0')||pid>0&&!procs.includes(String(pid)))throw nativeWriterRefusal('scope_membership');
    const sampled:{pid:number;startTicks:string}[]=[];
    markNativeWriterStage('scope-process-birth');
    for(const value of procs){
      const processId=Number(value),before=await nativeProcessStart(processId);
      if(await kernel('/proc/'+processId+'/cgroup')!=='0::/gaiaworkloads.slice/docker-'+id+'.scope'
        ||await nativeProcessStart(processId)!==before) {
        throw nativeWriterRefusal('scope_process_birth');
      }
      sampled.push({pid:processId,startTicks:before});
    }
    for(const entry of await readdir(path,{withFileTypes:true}))if(entry.isDirectory()||!entry.isFile())throw nativeWriterRefusal('scope_process_birth');
    const named=await lstat(path,{bigint:true});
    if(directoryIdentity(named)!==directoryIdentity(info))throw nativeWriterRefusal('scope_process_birth');
    facts.push({containerId:id,present:true,dev:String(info.dev),ino:String(info.ino),pid,
      startTicks:pid?await nativeProcessStart(pid):null,processes:sampled,threads,populated:populated[1]==='1'?1:0});
  }
  markNativeWriterStage('scope-final-membership');
  const after=(await readdir(DOMAIN,{withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>entry.name).sort(compareOrdinalStrings);
  if (JSON.stringify(after) !== JSON.stringify(scopeNames.sort(compareOrdinalStrings))) {
    throw nativeWriterRefusal('scope_membership');
  }

  return facts;
}

async function nativeProcessStart(pid:number):Promise<string>{
  if(!Number.isSafeInteger(pid)||pid<1||pid>0x7fffffff)throw unavailable();
  const text=await kernel('/proc/'+pid+'/stat'),end=text.lastIndexOf(') '),fields=text.slice(end+2).split(/\s+/);
  if(!text.startsWith(pid+' (')||end<0||!['R','S','D','I'].includes(fields[0])||!/^[1-9]\d*$/.test(fields[19])) {
    throw unavailable();
  }
  return fields[19];
}

async function observeNativeRetainedDisk(state:NativeOwner):Promise<VerifiedDataDisk>{
  eligibility(state);
  const config=state.configuration.disk;
  const raw=await originalCapacityReadCommand('/usr/bin/findmnt',['--json','--mountpoint',config.mountpoint,'--output','TARGET,FSTYPE,UUID,FSROOT,OPTIONS,ID,MAJ:MIN']);
  const observed=parseDiskMount(raw,config),filesystem=await statfs(config.mountpoint,{bigint:true});
  if(filesystem.type!==0xef53n||filesystem.bavail*filesystem.bsize<BigInt(config.minimumAvailableBytes))throw unavailable();
  const directory=await lstat(config.mountpoint,{bigint:true});
  if(!directory.isDirectory()||directory.uid!==0n||(directory.mode&0o022n)!==0n)throw unavailable();
  return {...observed,availableBytes:filesystem.bavail*filesystem.bsize,observedAt:new Date().toISOString()};
}


type NativeActorRole = 'workload' | 'supervisor';
interface OriginalDockerMutationOwner {
  request?: ReturnType<typeof request>; work?: Promise<unknown>; response?: import('node:http').IncomingMessage;
  first?: { actual: unknown }; requestClose: boolean; responseEnd: boolean; responseClose: boolean;
  socketAssigned: boolean; socketClose: boolean; writeReturned: boolean;
}
const originalDockerMutations = new Set<OriginalDockerMutationOwner>();
type DockerMutation = { kind: 'create'; name: string; body: unknown } | { kind: 'start' | 'stop' | 'remove' | 'logs'; id: string };

/** Keep each fixed operation together with its method and expected success response. */
function dockerMutationRequest(command: DockerMutation) {
  if (command.kind === 'create') {
    return { path: '/containers/create?name=' + encodeURIComponent(command.name), method: 'POST', expected: 201 };
  }
  const path = '/containers/' + command.id;
  switch (command.kind) {
    case 'start': return { path: path + '/start', method: 'POST', expected: 204 };
    case 'stop': return { path: path + '/stop?t=15', method: 'POST', expected: 204 };
    case 'remove': return { path, method: 'DELETE', expected: 204 };
    case 'logs': return { path: path + '/logs?stdout=1&stderr=0&tail=10', method: 'GET', expected: 200 };
    default: throw unavailable();
  }
}

/** Only these fixed Docker operations can enter this writer. No caller URL/method/command selector. */
async function originalDockerMutation(current: OriginalLinuxMachineCapacityConfinement,
  command: DockerMutation,
  assertPermission: () => void, originalActor?: NativeActorOwner): Promise<unknown> {
  const state = original(current);
  await atNativeWriterStage('docker-before-confinement', () => assertOriginalLinuxMachineCapacityConfinement(current));
  assertPermission();
  if (command.kind === 'create' ? !/^gaia-machine-[a-f0-9]{8}-[a-f0-9-]{36}-[1-9]\d*-(workload|supervisor)$/i.test(command.name)
    : !/^[a-f0-9]{64}$/.test(command.id)) throw unavailable();
  const payload = command.kind === 'create' ? Buffer.from(JSON.stringify(command.body)) : Buffer.alloc(0);
  if (payload.length > 65536) throw unavailable();
  const { path, method, expected } = dockerMutationRequest(command);
  const owner: OriginalDockerMutationOwner = { requestClose: false, responseEnd: false, responseClose: false,
    socketAssigned: false, socketClose: false, writeReturned: false };
  originalDockerMutations.add(owner);
  owner.work = Promise.resolve().then(() => new Promise<unknown>((resolve, reject) => {
    let result: unknown;
    const chunks: Buffer[] = [];
    let bytes = 0;
    const fail = (actual: unknown) => { owner.first ??= { actual }; };
    const finish = () => {
      if (!owner.requestClose || !owner.socketClose || !owner.responseClose) return;
      if (owner.first) {
        reject(owner.first.actual);
        return;
      }
      if (!owner.responseEnd || !owner.writeReturned) {
        reject(nativeWriterRefusal('docker_closure'));
        return;
      }
      resolve(result);
    };
    let originalRequest: ReturnType<typeof request>;
    try {
      markNativeWriterStage('docker-request');
      eligibility(state);
      assertPermission();
      if (originalActor && command.kind === 'create') originalActor.createWriteEntered = true;
      if (originalActor && command.kind === 'start') originalActor.startWriteEntered = true;
      originalRequest = request({ socketPath: SOCKET, path, method, agent: false,
        headers: { Connection: 'close', 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } });
    } catch (error_) {
      // No request object was returned and end was never entered: no accepted socket/request is discarded.
      fail(error_);
      owner.requestClose = true;
      owner.responseClose = true;
      owner.socketClose = true;
      finish();
      return;
    }
    owner.request = originalRequest;
    originalRequest.once('error', fail);
    originalRequest.once('socket', socket => {
      owner.socketAssigned = true;
      socket.once('error', fail);
      socket.once('close', () => {
      owner.socketClose = true;
      finish();
    });
    });
    originalRequest.once('response', response => {
      owner.response = response;
      markNativeWriterStage('docker-response');
      // 304 is only raw stop-response DATA; the caller still proves the SAME original actor terminal.
      if (response.statusCode !== expected && !(command.kind === 'stop' && response.statusCode === 304)) fail(nativeWriterRefusal('docker_status', response.statusCode));
      response.on('data', (part: Buffer) => {
        bytes += part.length;
        if (bytes > 65536) fail(nativeWriterRefusal('docker_body_limit')); else if (!owner.first) chunks.push(Buffer.from(part));
      });
      response.once('error', fail);
      response.once('end', () => {
        owner.responseEnd = true;
        if (!owner.first) try {
          if (command.kind === 'create') result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
          else if (command.kind === 'logs') result = Buffer.concat(chunks);
          else if (bytes !== 0) fail(nativeWriterRefusal('docker_nonempty_body'));
        } catch (error_) { fail(tagNativeWriterCause(error_, 'docker_response_decode')); }
        finish();
      });
      response.once('close', () => {
        owner.responseClose = true;
        finish();
      });
    });
    originalRequest.once('close', () => {
      owner.requestClose = true;
      if (!owner.socketAssigned) owner.socketClose = true;
      if (!owner.response) owner.responseClose = true;
      finish();
    });
    // Never abort/destroy on error, output overflow or budget expiry. Original natural closure is retained.
    try { originalRequest.end(payload, (error?: Error | null) => {
      owner.writeReturned = true;
      if (error !== undefined && error !== null) {
      fail(error);
    }
    finish();
    }); }
    catch (error_) {
      fail(error_);
      finish();
    }
  }));
  void owner.work.catch(() => {});
  try {
    const result = await owner.work;
    await atNativeWriterStage('docker-after-confinement', () => assertOriginalLinuxMachineCapacityConfinement(current));
    eligibility(state);
    originalDockerMutations.delete(owner);
    return result;
  } catch (error_) {
    if (owner.requestClose && owner.socketClose && owner.responseClose) originalDockerMutations.delete(owner);
    throw error_;
  }
}
interface NativeActorOwner {
  readonly boundary: string; readonly operation: ActiveCapacityEnsureOperation; readonly role: NativeActorRole;
  readonly name: string; readonly createBody: unknown; readonly tasks: Promise<unknown>[];
  id?: string; immutable?: string; scope?: { directory: RetainedDirectory; events: FileHandle; processes: FileHandle; threads: FileHandle;
    dev: string; ino: string; pid: number; startTicks: string };
  create?: Promise<unknown>; createWriteEntered?: boolean; createSettled?: boolean; knownNoSend?: boolean;
  start?: Promise<void>; startWriteEntered?: boolean; startSettled?: boolean; startKnownNoSend?: boolean; stop?: Promise<void>; remove?: Promise<void>;
  stopDigest?: string; removeDigest?: string;
  close?: Promise<void>; closed?: boolean;
  state: 'creating' | 'created' | 'running' | 'stopping' | 'terminal' | 'removed' | 'unknown' | 'no-send';
  terminal?: { containerId: string; role: NativeActorRole; pid: 0; exitCode: number };
  emptyScope?: { containerId: string; role: NativeActorRole; cgroupDev: string; cgroupIno: string; populated: 0; pid: 0; exitCode: number };
}
const nativeActorMembers = new WeakMap<OriginalNativeWorkspaceActor, NativeActorOwner>();
const originalNativeActors = new Set<NativeActorOwner>();
function actorOriginal(actor: OriginalNativeWorkspaceActor): NativeActorOwner {
  const owner = nativeActorMembers.get(actor);
  if (!owner) {
    throw unavailable();
  }
  return owner;
}

/** Actual original returned create/start owner. No loader, label lookup or decoded record mints an actor. */
export class OriginalNativeWorkspaceActor {
  private constructor() {}

  static async create(current: OriginalLinuxMachineCapacityConfinement, generation: OriginalActiveMachineCapacityGeneration,
    operation: ActiveCapacityEnsureOperation, role: NativeActorRole, name: string, inputBody: unknown,
    retain: (original: OriginalNativeWorkspaceActor) => void): Promise<OriginalNativeWorkspaceActor> {
    assertOriginalActiveCapacityOperation(generation, operation);
    await assertOriginalLinuxMachineCapacityConfinement(current);
    assertOriginalActiveCapacityOperation(generation, operation);
    requireNativeCapacityCreateOptions(operation, role, inputBody);
    if (name !== 'gaia-machine-' + operation.binding.machineId.slice(0, 8) + '-' + operation.binding.workspaceId + '-'
      + operation.binding.workspaceGeneration + '-' + role) throw unavailable();
    const boundary = current.boundaryDigest;
    if ([...originalNativeActors].some(value => value.boundary === boundary && value.name === name)) throw unavailable();
    if (originalNativeActors.size >= 16384) throw unavailable();
    const owner: NativeActorOwner = { boundary, operation: structuredClone(operation), role, name,
      createBody: structuredClone(inputBody), tasks: [], state: 'creating' };
    originalNativeActors.add(owner);
    const actor = new OriginalNativeWorkspaceActor();
    nativeActorMembers.set(actor, owner);
    Object.freeze(actor);
    // The actual actor reaches its owning runtime BEFORE the original create can enter HTTP.
    retain(actor);

    return withNativeWriterDiagnostics('create', role, original(current).deadline, async () => {
      owner.create = Promise.resolve().then(() => originalDockerMutation(current, { kind: 'create', name, body: owner.createBody },
        () => assertOriginalActiveCapacityOperation(generation, operation), owner));
      owner.tasks.push(owner.create);
      void owner.create.catch(() => {});
      try {
        const response = dockerRecord(await owner.create);
        if (typeof response.Id !== 'string' || !/^[a-f0-9]{64}$/.test(response.Id)
          || [...originalNativeActors].some(other => other !== owner && other.id === response.Id)) throw unavailable();
        owner.id = response.Id;
        owner.state = 'created';
        const actual = dockerRecord(await atNativeWriterStage('created-inspect', () => originalDockerGet(original(current), `/containers/${owner.id}/json`)));
        markNativeWriterStage('created-identity');
        if (actual.Id !== owner.id || actual.Name !== '/' + name) throw nativeWriterRefusal('actor_identity');
        owner.immutable = nativeActorImmutable(actual);
        assertOriginalActiveCapacityOperation(generation, operation);
        await atNativeWriterStage('created-confinement', () => assertOriginalLinuxMachineCapacityConfinement(current));
        return actor;
      } catch (error_) {
        if (!owner.createWriteEntered && !owner.id) {
          owner.knownNoSend = true;
          owner.state = 'no-send';
        }
        else owner.state = 'unknown';
        throw error_;
      } finally { owner.createSettled = true; }
    });
  }

  start(current: OriginalLinuxMachineCapacityConfinement, generation: OriginalActiveMachineCapacityGeneration): Promise<void> {
    const owner = actorOriginal(this);
    assertOriginalActiveCapacityOperation(generation, owner.operation);
    return enterOriginalNativeActorTask(owner, 'start', () => withNativeWriterDiagnostics('start', owner.role, original(current).deadline, async () => {
      const id = owner.id;
      if (owner.boundary !== current.boundaryDigest || owner.state !== 'created' || !id) throw unavailable();
      try {
        await atNativeWriterStage('pre-start-inspect', () => assertActorInspect(owner, current));
        assertOriginalActiveCapacityOperation(generation, owner.operation);
        await originalDockerMutation(current, { kind: 'start', id }, () => assertOriginalActiveCapacityOperation(generation, owner.operation), owner);
        markNativeWriterStage('start-permission');
        assertOriginalActiveCapacityOperation(generation, owner.operation);
        await withOriginalNativeContainerInventory(current, inventory => withOriginalNativeWorkloadScopes(current, inventory, async scopes => {
          const row = inventory.rows.find(value => value.Id === id), fact = scopes.facts.find(value => value.containerId === id);
          markNativeWriterStage('started-identity');
          if (!row) throw nativeWriterRefusal('actor_identity');
          if (nativeActorImmutable(row) !== owner.immutable) throw nativeWriterRefusal('actor_immutable');
          if (!fact?.present || fact.pid <= 0 || !fact.startTicks || fact.populated !== 1) throw nativeWriterRefusal('actor_scope');
          const path = DOMAIN + '/docker-' + id + '.scope';
          markNativeWriterStage('retain-scope-directory');
          const file = await acquire(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
          const directory = { path, file, identity: directoryIdentity(await file.stat({ bigint: true })) };
          markNativeWriterStage('retain-scope-events');
          const events = await acquire(path + '/cgroup.events', constants.O_RDONLY | constants.O_NOFOLLOW);
          markNativeWriterStage('retain-scope-processes');
          const processes = await acquire(path + '/cgroup.procs', constants.O_RDONLY | constants.O_NOFOLLOW);
          markNativeWriterStage('retain-scope-threads');
          const threads = await acquire(path + '/cgroup.threads', constants.O_RDONLY | constants.O_NOFOLLOW);
          const scope = { directory, events, processes, threads,
            dev: fact.dev, ino: fact.ino, pid: fact.pid, startTicks: fact.startTicks };
          owner.scope = scope;
          markNativeWriterStage('retained-scope-identity');
          if (String((await file.stat({ bigint: true })).dev) !== fact.dev || String((await file.stat({ bigint: true })).ino) !== fact.ino
            || directoryIdentity(await lstat(path, { bigint: true })) !== directory.identity) throw unavailable();
          await atNativeWriterStage('retained-scope-verification', () => assertOriginalNativeWorkloadScopes(scopes, current, inventory));
          assertOriginalActiveCapacityOperation(generation, owner.operation);
        }));
        owner.state = 'running';
      } catch (error_) {
        // Only an original start that NEVER entered the writer can preserve the known created actor.
        // An entered request, opaque result, scope acquisition or close failure remains unknown.
        if (!owner.startWriteEntered) {
          owner.startKnownNoSend = true;
          owner.state = 'created';
        }
        else owner.state = 'unknown';
        throw error_;
      } finally { owner.startSettled = true; }
    }));
  }

  async observe(current: OriginalLinuxMachineCapacityConfinement): Promise<'running' | 'terminal'> {
    const owner = actorOriginal(this);
    await assertActorInspect(owner, current);
    if (!owner.scope) throw unavailable();
    const row = dockerRecord(await originalDockerGet(original(current), `/containers/${owner.id!}/json`)), state = dockerRecord(row.State);
    if (state.Running === true && state.Pid === owner.scope.pid && await nativeProcessStart(owner.scope.pid) === owner.scope.startTicks) return 'running';
    if (state.Running !== false || state.Pid !== 0 || !Number.isInteger(state.ExitCode) || Number(state.ExitCode) < 0 || Number(state.ExitCode) > 255) throw unavailable();
    await actorScopeEmpty(owner);
    owner.terminal = { containerId: owner.id!, role: owner.role, pid: 0, exitCode: Number(state.ExitCode) };
    owner.emptyScope = { ...owner.terminal, cgroupDev: owner.scope.dev, cgroupIno: owner.scope.ino, populated: 0 };
    owner.state = 'terminal';
    return 'terminal';
  }

  stop(current: OriginalLinuxMachineCapacityConfinement, generation: OriginalActiveMachineCapacityGeneration,
    operation: ActiveCapacityOperation): Promise<void> {
    const owner = actorOriginal(this);
    assertOriginalActiveCapacityOperation(generation, operation);
    requireActorRetirement(owner, operation);
    if (owner.stopDigest !== undefined && owner.stopDigest !== operation.requestDigest) throw unavailable();
    owner.stopDigest = operation.requestDigest;

    return enterOriginalNativeActorTask(owner, 'stop', async () => {
      if (owner.knownNoSend && owner.createSettled && !owner.createWriteEntered && !owner.id) return;
      const id = owner.id;
      if (!id || owner.boundary !== current.boundaryDigest || !['created', 'running', 'terminal'].includes(owner.state)) throw unavailable();
      try {
        await assertActorInspect(owner, current);
        assertOriginalActiveCapacityOperation(generation, operation);
        const before = dockerRecord(await originalDockerGet(original(current), `/containers/${id}/json`));
        const status = dockerRecord(before.State);
        if (nativeActorStopRequired({ Running: status.Running, Pid: status.Pid }, owner.scope?.pid)) {
          if (!owner.scope || owner.state !== 'running') throw unavailable();
          owner.state = 'stopping';
          await originalDockerMutation(current, { kind: 'stop', id }, () => assertOriginalActiveCapacityOperation(generation, operation));
        }
        const row = dockerRecord(await originalDockerGet(original(current), `/containers/${id}/json`)), terminal = dockerRecord(row.State);
        if (nativeActorImmutable(row) !== owner.immutable || terminal.Running !== false || terminal.Pid !== 0
          || !Number.isInteger(terminal.ExitCode) || Number(terminal.ExitCode) < 0 || Number(terminal.ExitCode) > 255) throw unavailable();
        if (owner.scope) {
          await actorScopeEmpty(owner);
          owner.emptyScope = { containerId: id, role: owner.role, cgroupDev: owner.scope.dev, cgroupIno: owner.scope.ino,
            populated: 0, pid: 0, exitCode: Number(terminal.ExitCode) };
        } else {
          // Never-started original: complete SAME native inventory proves the scope has never appeared.
          if (owner.start && !(owner.startKnownNoSend && owner.startSettled && !owner.startWriteEntered) || !owner.createSettled) throw unavailable();
          await withOriginalNativeContainerInventory(current, inventory => withOriginalNativeWorkloadScopes(current, inventory, async scopes => {
            if (!inventory.rows.some(value => value.Id === id) || scopes.facts.some(value => value.containerId === id && value.present)) throw unavailable();
            await assertOriginalNativeWorkloadScopes(scopes, current, inventory);
          }));
        }
        owner.terminal = { containerId: id, role: owner.role, pid: 0, exitCode: Number(terminal.ExitCode) };
        owner.state = 'terminal';
        assertOriginalActiveCapacityOperation(generation, operation);
      } catch (error_) {
        owner.state = 'unknown';
        throw error_;
      }
    });
  }

  remove(current: OriginalLinuxMachineCapacityConfinement, generation: OriginalActiveMachineCapacityGeneration,
    operation: ActiveCapacityOperation): Promise<void> {
    const owner = actorOriginal(this);
    assertOriginalActiveCapacityOperation(generation, operation);
    requireActorRetirement(owner, operation);
    if (owner.removeDigest !== undefined && owner.removeDigest !== operation.requestDigest) throw unavailable();
    owner.removeDigest = operation.requestDigest;

    return enterOriginalNativeActorTask(owner, 'remove', async () => {
      const id = owner.id, scope = owner.scope;
      if (owner.knownNoSend && owner.createSettled && !owner.createWriteEntered && !id) {
        owner.closed = true;
        owner.state = 'removed';
        originalNativeActors.delete(owner);
        return;
      }
      if (owner.state !== 'terminal' || !owner.terminal || !id) throw unavailable();
      try {
        if (scope) {
          await actorScopeEmpty(owner);
        }
        assertOriginalActiveCapacityOperation(generation, operation);
        await originalDockerMutation(current, { kind: 'remove', id }, () => assertOriginalActiveCapacityOperation(generation, operation));
        owner.close ??= Promise.resolve().then(async () => {
          const errors: unknown[] = [];
          for (const file of scope ? [scope.threads, scope.processes, scope.events, scope.directory.file] : []) try { await closeHeldFile(file); } catch (error_) { errors.push(error_); }
          if (errors.length) throw new AggregateError(errors, 'Original actor scope close is uncertain');
        });
        owner.tasks.push(owner.close);
        void owner.close.catch(() => {});
        await owner.close;
        owner.closed = true;
        assertOriginalActiveCapacityOperation(generation, operation);
        owner.state = 'removed';
        originalNativeActors.delete(owner);
      } catch (error_) {
        owner.state = 'unknown';
        throw error_;
      }
    });
  }

  async waitForReadiness(current: OriginalLinuxMachineCapacityConfinement, generation: OriginalActiveMachineCapacityGeneration): Promise<void> {
    const owner = actorOriginal(this), deadline = performance.now() + workloadReadinessTimeoutMs(owner.operation.spec);
    if (owner.role !== 'workload' || !owner.id || owner.state !== 'running') throw unavailable();
    while (performance.now() < deadline) {
      assertOriginalActiveCapacityOperation(generation, owner.operation);
      if (await this.observe(current) !== 'running') throw unavailable();
      const work = Promise.resolve().then(() => originalDockerMutation(current, { kind: 'logs', id: owner.id! }, () => assertOriginalActiveCapacityOperation(generation, owner.operation)));
      owner.tasks.push(work);
      void work.catch(() => {});
      const logs = await work;
      assertOriginalActiveCapacityOperation(generation, owner.operation);
      if (performance.now() >= deadline) throw unavailable();
      if (Buffer.isBuffer(logs) && logs.includes(Buffer.from('Isolated workload action service ready'))) return;
      await new Promise<void>(resolve => setTimeout(resolve, 50));
    }
    throw unavailable();
  }

  get id(): string {
    const value = actorOriginal(this).id;
    if (!value) {
    throw unavailable();
  }
  return value;
  }

  get retired(): boolean {
    const owner = actorOriginal(this);
    return owner.state === 'removed' && owner.closed === true;
  }

  get knownNoSend(): boolean {
    const owner = actorOriginal(this);
    return owner.knownNoSend === true && owner.createSettled === true && !owner.createWriteEntered && !owner.id;
  }

  get retirementScopes() {
    const owner = actorOriginal(this);
    if (!this.retired) {
    throw unavailable();
  }
  return owner.emptyScope ? [{ ...owner.emptyScope }] : [];
  }

  get terminal() {
    const owner = actorOriginal(this);
    if (owner.state !== 'removed' || !owner.closed || !owner.terminal) {
    throw unavailable();
  }
  return { ...owner.terminal };
  }

  get lifetimesSha256(): string {
    const owner = actorOriginal(this);
    if (owner.state !== 'removed' || !owner.closed || !owner.terminal && !owner.knownNoSend) throw unavailable();
    return activeCapacityValueDigest({ id: owner.id ?? null, knownNoSend: owner.knownNoSend === true, requestDigest: owner.operation.requestDigest, role: owner.role,
      create: Boolean(owner.create), start: Boolean(owner.start), stop: Boolean(owner.stop), remove: Boolean(owner.remove), terminal: owner.terminal });
  }
}

async function assertActorInspect(owner: NativeActorOwner, current: OriginalLinuxMachineCapacityConfinement): Promise<void> {
  await assertOriginalLinuxMachineCapacityConfinement(current);
  if (!owner.id || owner.boundary !== current.boundaryDigest || !owner.immutable) throw unavailable();
  const actual = dockerRecord(await originalDockerGet(original(current), `/containers/${owner.id}/json`));
  if (nativeActorImmutable(actual) !== owner.immutable) throw unavailable();
  if (owner.scope) {
    if (directoryIdentity(await owner.scope.directory.file.stat({ bigint: true })) !== owner.scope.directory.identity) throw unavailable();
    const status = dockerRecord(actual.State);
    if (status.Running === true && (status.Pid !== owner.scope.pid || await nativeProcessStart(owner.scope.pid) !== owner.scope.startTicks)) throw unavailable();
  }
}

async function actorScopeEmpty(owner: NativeActorOwner): Promise<void> {
  const scope = owner.scope;
  if (!scope || directoryIdentity(await scope.directory.file.stat({ bigint: true })) !== scope.directory.identity) throw unavailable();
  const directoryFd = '/proc/self/fd/' + scope.directory.file.fd;
  const target = await readlink(directoryFd);
  if (target === scope.directory.path + ' (deleted)') {
    // Docker/systemd may remove an empty cgroup before stop returns. Its retained
    // kernfs files then return ENODEV even though their directory is still open.
    if ((await statfs(directoryFd, { bigint: true })).type !== Cgroup2Magic) throw unavailable();
    for (const file of [scope.events, scope.processes, scope.threads]) {
      try { await hashableKernelFile(file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENODEV') {
        continue;
      }
      throw error;
      }
      throw unavailable();
    }
    try { await lstat(scope.directory.path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw error;
    }
    throw unavailable();
  }
  if (target !== scope.directory.path) throw unavailable();
  const events = await hashableKernelFile(scope.events), procs = await hashableKernelFile(scope.processes), threads = await hashableKernelFile(scope.threads);
  if (!/^populated 0$/m.test(events) || procs.trim() !== '' || threads.trim() !== '') throw unavailable();
}

async function hashableKernelFile(file: FileHandle): Promise<string> {
  const bytes = Buffer.alloc(MAX_KERNEL_BYTES + 1);
  let at = 0;
  while (at < bytes.length) {
    const read = await file.read(bytes, at, bytes.length - at, at);
    if (!read.bytesRead) {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, at));
  }
  at += read.bytesRead;
  }
  throw unavailable();
}

export function nativeActorImmutable(row: Record<string, unknown>): string {
  if (typeof row.Id !== 'string' || typeof row.Created !== 'string' || typeof row.Image !== 'string') throw unavailable();
  const host = dockerRecord(row.HostConfig);
  // On cgroup v2 Docker reports false at creation and null after start for the same enabled OOM killer.
  if (host.OomKillDisable !== false && host.OomKillDisable !== null) throw nativeWriterRefusal('actor_immutable');
  return activeCapacityValueDigest({ Id: row.Id, Created: row.Created, Image: row.Image, Config: row.Config,
    HostConfig: { ...host, OomKillDisable: false } });
}

/** Complete native inventory must consist of SAME private original returned births, never label adoption. */
export async function assertOriginalOwnedCapacityActors(current: OriginalLinuxMachineCapacityConfinement,
  inventory: OriginalNativeContainerInventory, scopes: OriginalNativeWorkloadScopes,
  workspaces: readonly { binding: WorkspaceBinding; state: string }[], audit?: NativeActivationSourceAudit): Promise<void> {
  await assertOriginalNativeWorkloadScopes(scopes, current, inventory, audit);
  const originalActors = [...originalNativeActors].filter(value => value.boundary === current.boundaryDigest);
  for (const row of inventory.rows) {
    const matches = originalActors.filter(value => value.id === row.Id);
    if (matches.length !== 1) {
      throw unavailable();
    }
    const owner = matches[0], scope = scopes.facts.find(value => value.containerId === owner.id);
    if (owner.immutable !== nativeActorImmutable(row) || !owner.createSettled || owner.state === 'unknown'
      || !workspaces.some(value => activeCapacityValueDigest(value.binding) === activeCapacityValueDigest(owner.operation.binding)
        && !['stopped', 'deleted'].includes(value.state))) throw unavailable();
    const status = dockerRecord(row.State);
    if (status.Running === true) {
      if (!owner.scope || !scope?.present || scope.dev !== owner.scope.dev || scope.ino !== owner.scope.ino
        || owner.state !== 'running' || scope.pid !== owner.scope.pid || scope.startTicks !== owner.scope.startTicks) throw unavailable();
    } else {
      if (status.Running !== false || status.Pid !== 0 || !['created', 'running', 'terminal'].includes(owner.state)) throw unavailable();
      if (owner.scope) {
        await actorScopeEmpty(owner);
        if (scope?.present && (scope.dev !== owner.scope.dev || scope.ino !== owner.scope.ino || scope.populated !== 0)) throw unavailable();
      }
      else if (owner.start && !(owner.startKnownNoSend && owner.startSettled && !owner.startWriteEntered) || scope?.present) throw unavailable();
    }
  }
  for (const owner of originalActors) {
    if (owner.state === 'removed') {
      if (inventory.rows.some(value => value.Id === owner.id)) {
      throw unavailable();
    }
    continue;
    }
    if (owner.knownNoSend && owner.createSettled && !owner.createWriteEntered && !owner.id) continue;
    if (!owner.id || !inventory.rows.some(value => value.Id === owner.id)) throw unavailable();
  }
}

/** Fixed resource/security recipe check only; valid DATA is not a native mutation capability. */
export function requireNativeCapacityCreateOptions(operation: ActiveCapacityEnsureOperation, role: NativeActorRole, input: unknown): void {
  const body = dockerRecord(input), host = dockerRecord(body.HostConfig), resources = workspaceContainerResources(operation.spec, role);
  if (host.CgroupParent !== 'gaiaworkloads.slice' || host.CgroupnsMode !== 'private' || host.ReadonlyRootfs !== true
    || host.Privileged !== false || host.PidMode !== '' || JSON.stringify(host.CapDrop) !== '["ALL"]'
    || host.CapAdd !== undefined && JSON.stringify(host.CapAdd) !== '[]'
    || JSON.stringify(host.RestartPolicy) !== '{"Name":"no"}' || host.NanoCpus !== resources.nanoCpus
    || host.Memory !== resources.memoryBytes || host.PidsLimit !== resources.pidsLimit
    || (resources.init ? host.Init !== true : host.Init !== undefined && host.Init !== false && host.Init !== null)
    || body.User !== '1000:1000' || body.WorkingDir !== '/workspace'
    || body.Image !== (role === 'supervisor' ? operation.spec.supervisorImage : operation.spec.workloadImage)
    || JSON.stringify(body.Cmd) !== JSON.stringify(['node', '/app/apps/workspace-executor/dist/isolated/' + role + '/main.js'])
    || JSON.stringify(host.SecurityOpt) !== JSON.stringify(guiWorkloadSecurityOptions(role === 'workload' && Boolean(operation.spec.gui)))
    || host.NetworkMode !== (role === 'supervisor' ? 'bridge' : 'none')) throw unavailable();
}

function requireActorRetirement(owner: NativeActorOwner, operation: ActiveCapacityOperation): void {
  if (operation.kind === 'workspace.ensure' || operation.binding.workspaceId !== owner.operation.binding.workspaceId
    || operation.binding.machineId !== owner.operation.binding.machineId || operation.binding.computerId !== owner.operation.binding.computerId
    || operation.binding.userId !== owner.operation.binding.userId || operation.binding.assignmentGeneration !== owner.operation.binding.assignmentGeneration
    || operation.fenceThroughGeneration < owner.operation.binding.workspaceGeneration
    || !operation.retirements.some(value => value.ensureOperationId === owner.operation.id
      && value.reservationId === owner.operation.reservation.id && value.specDigest === owner.operation.specDigest
      && value.workspaceGeneration === owner.operation.binding.workspaceGeneration)) throw unavailable();
}

/** The whole original action is installed synchronously before its first inspection await.
 * Concurrent identical use returns the same Promise; a failure never opens a second attempt. */
export function enterOriginalNativeActorTask(owner: Pick<NativeActorOwner, 'start' | 'stop' | 'remove' | 'tasks'>, phase: 'start' | 'stop' | 'remove', action: () => Promise<void>): Promise<void> {
  const prior = owner[phase];
  if (prior) return prior;
  const actual = Promise.resolve().then(action);
  owner[phase] = actual;
  owner.tasks.push(actual);
  void actual.catch(() => {});
  return actual;
}

/** All actual current-process native actor/request owners must settle before the private power history join. */
export async function assertOriginalNativeActorTasksSettled(current: OriginalLinuxMachineCapacityConfinement): Promise<void> {
  await assertOriginalLinuxMachineCapacityConfinement(current);
  if (originalDockerMutations.size || [...originalNativeActors].some(owner => owner.boundary === current.boundaryDigest)) throw unavailable();
}


/** Docker state DATA only; original actor/immutable identity and held task/scope are checked by stop(). */
export function nativeActorStopRequired(state: { Running?: unknown; Pid?: unknown }, originalPid: number | undefined): boolean {
  if (state.Running === false && state.Pid === 0) return false;
  if (state.Running === true && Number.isSafeInteger(originalPid) && Number(originalPid) > 0 && state.Pid === originalPid) return true;
  throw unavailable();
}
