import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { assertNativeReadOnlySoftwareObservationActive, assertNoNativeReadOnlySoftwareObservation } from '../../workspaces/native-capacity/NativeReadOnlySoftwareObservation.js';
import { constants, type Stats } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { maintenanceServiceUnit } from '../activation/MachineMaintenanceIntent.js';
import type { MaintenanceStartup } from '../activation/MachineMaintenanceCoordinator.js';
import { machineServiceInstance, verifyMachineServiceInstance } from './MachineServiceInstance.js';

const execute = promisify(execFile);
const TEMPLATE = '/etc/systemd/system/gaia-workspace-machine-agent-verified@.service';
const LAUNCHER = '/opt/gaia/workspace-machine-agent/launcher/apps/workspace-machine-agent/dist/release/run-selected-release.js';
const NODE = '/opt/gaia/node/bin/node';
const VERIFIED_SLICE = String.raw`system-gaia\x2dworkspace\x2dmachine\x2dagent\x2dverified.slice`;
const PROPERTIES = ['Id', 'LoadState', 'ActiveState', 'SubState', 'MainPID', 'InvocationID', 'Result', 'ExecMainStatus', 'ExecMainCode',
  'FragmentPath', 'DropInPaths', 'User', 'Group', 'Restart', 'KillMode', 'NoNewPrivileges', 'ProtectSystem', 'ProtectHome',
  'PrivateTmp', 'ProtectKernelTunables', 'ProtectKernelModules', 'ProtectKernelLogs', 'ProtectControlGroups',
  'RestrictNamespaces', 'RestrictSUIDSGID', 'NeedDaemonReload', 'BindPaths', 'BindReadOnlyPaths', 'RootDirectory', 'RootImage', 'Slice', 'ControlGroup'];

export interface MachineServiceCommands {
  systemctl(args: readonly string[]): Promise<string>;
  journal(args: readonly string[]): Promise<string>;
}

/** Fixed system bus and fixed binaries; no shell, inherited bus address or caller command/path. */
export class LinuxMachineServiceCommands implements MachineServiceCommands {
  async systemctl(args: readonly string[]): Promise<string> { return this.command('/usr/bin/systemctl', args); }

  async journal(args: readonly string[]): Promise<string> { return this.command('/usr/bin/journalctl', args); }

  private async command(binary: '/usr/bin/systemctl' | '/usr/bin/journalctl', args: readonly string[]): Promise<string> {
    const { stdout } = await execute(binary, [...args], { timeout: 5_000, maxBuffer: 4_194_304,
      env: { PATH: '/usr/bin:/bin', LANG: 'C', SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' } });
    return stdout;
  }
}

const readOnlyTemplates = new WeakMap<MachineServiceReadOnlyTemplate, { unit: string; mountpoint: string; bytes: string }>();
/** Memory-only template bytes matched to the full-verified selected manifest; never a native/service capability. */
export class MachineServiceReadOnlyTemplate {
  private constructor() {}

  static async capture(unit: string, mountpoint: string, expectedSha256: string): Promise<MachineServiceReadOnlyTemplate> {
    assertNoNativeReadOnlySoftwareObservation();
    if (!/^[a-f0-9]{64}$/.test(expectedSha256)) unavailable();
    const bytes = await protectedServiceFile(fileURLToPath(new URL('../../../deploy/systemd/gaia-workspace-machine-agent-verified@.service', import.meta.url)));
    if (createHash('sha256').update(bytes).digest('hex') !== expectedSha256) unavailable();
    const value = Object.freeze(new MachineServiceReadOnlyTemplate());
    readOnlyTemplates.set(value, { unit, mountpoint, bytes });
    return value;
  }
}

/** An already provisioned exact instance only. This adapter never installs/enables/rewrites a unit. */
export class LinuxMachineService {
  readonly unit: string;

  constructor(installationId: string, private readonly mountpoint: string,
    private readonly commands: MachineServiceCommands = new LinuxMachineServiceCommands()) {
    this.unit = maintenanceServiceUnit(installationId);
    if (!/^\/srv\/gaia-data(?:-[a-z0-9-]+)?$/.test(mountpoint)) unavailable();
  }

  async verifyInstallation(readOnlyTemplate?: MachineServiceReadOnlyTemplate): Promise<Record<string, string>> {
    await this.verifySources(readOnlyTemplate);
    const state = await this.observe();
    assertMachineServicePolicy(state, this.unit, this.dropIn());
    this.verifyInstalledBindings(state);
    await this.assertGlobalInactive();
    return state;
  }

  /** Stopped initial-arm recovery only; this observation never starts or authorizes a service. */
  async verifyClosedInitialArmInstallation(originalInvocationId: string): Promise<Record<string, string>> {
    await this.verifySources();
    const state = await this.observe();
    assertClosedInitialArmServicePolicy(state, this.unit, this.dropIn(), originalInvocationId);
    this.verifyInstalledBindings(state);
    await this.assertGlobalInactive();
    return state;
  }

  private verifyInstalledBindings(state: Record<string, string>): void {
    const installationId = this.unit.slice('gaia-workspace-machine-agent-verified@'.length, -'.service'.length);
    const instance = machineServiceInstance(installationId);
    assertServiceBind(state.BindPaths, instance.input, '/etc/gaia/workspace-machine-agent');
    assertServiceBind(state.BindReadOnlyPaths, instance.releases, '/opt/gaia/workspace-machine-agent');
  }

  async verifySources(readOnlyTemplate?: MachineServiceReadOnlyTemplate): Promise<void> {
    if (process.platform !== 'linux' || process.getuid?.() !== 0) unavailable();
    const installationId = this.unit.slice('gaia-workspace-machine-agent-verified@'.length, -'.service'.length);
    await verifyMachineServiceInstance(installationId);
    if (readOnlyTemplate !== undefined) assertNativeReadOnlySoftwareObservationActive();
    else assertNoNativeReadOnlySoftwareObservation();
    const captured = readOnlyTemplate === undefined ? undefined : readOnlyTemplates.get(readOnlyTemplate);
    if (readOnlyTemplate !== undefined && (captured?.unit !== this.unit || captured.mountpoint !== this.mountpoint)) unavailable();
    const shipped = captured?.bytes ?? await protectedServiceFile(fileURLToPath(new URL('../../../deploy/systemd/gaia-workspace-machine-agent-verified@.service', import.meta.url)));
    if (await protectedServiceFile(TEMPLATE) !== shipped) unavailable();
    if (await protectedServiceFile(this.dropIn()) !== machineServiceDiskDropIn(this.mountpoint)) unavailable();
  }

  async assertGlobalInactive(): Promise<void> {
    for (const unit of ['gaia-workspace-machine-agent.service', 'gaia-workspace-machine-agent-verified.service']) {
      const other = parseSystemdProperties(await this.commands.systemctl(['--no-pager', 'show', unit, '--property=ActiveState,MainPID']));
      if (other.ActiveState !== 'inactive' || other.MainPID !== '0') unavailable();
    }
  }

  async stopAndConfirm(): Promise<void> {
    await this.verifyInstallation();
    await this.commands.systemctl(['--no-ask-password', '--no-pager', 'stop', '--no-block', this.unit]);
    const state = await this.wait(state => state.ActiveState === 'inactive' && state.MainPID === '0', 125_000);
    if (state.Result !== 'success' || state.ExecMainStatus !== '0') unavailable();
  }

  async startAndConfirm(selectionSha256: string, claimed: (startup: MaintenanceStartup) => Promise<boolean>): Promise<MaintenanceStartup> {
    const before = await this.verifyInstallation();
    if (before.ActiveState !== 'inactive' || before.MainPID !== '0') unavailable();
    await this.commands.systemctl(['--no-ask-password', '--no-pager', 'start', '--no-block', this.unit]);
    let startup: MaintenanceStartup | undefined;
    await this.wait(async state => {
      if (state.ActiveState !== 'active' || Number(state.MainPID) < 1) return false;
      if (state.InvocationID === before.InvocationID) unavailable();
      const candidate = { selectionSha256, invocationId: state.InvocationID, pid: Number(state.MainPID) };
      if (!await this.observeProcess(candidate)) return false;
      if (!await claimed(candidate)) return false;
      startup = candidate;
      return true;
    }, 60_000);
    if (!startup) unavailable();

    return startup;
  }

  async assertAuthenticated(startup: MaintenanceStartup): Promise<void> {
    await this.wait(async () => {
      await this.assertProcess(startup);
      const journal = await this.commands.journal(['--no-pager', '--all', '--output=json', '--unit=' + this.unit,
        '_SYSTEMD_INVOCATION_ID=' + startup.invocationId, '_PID=' + startup.pid, '_UID=0']);
      return hasMachineServiceAuthorization(journal, this.unit, startup);
    }, 60_000);
    await this.assertProcess(startup);
  }

  async assertProcess(startup: MaintenanceStartup): Promise<void> {
    if (!await this.observeProcess(startup)) unavailable();
  }

  private async observeProcess(startup: MaintenanceStartup): Promise<boolean> {
    assertStartupReference(startup);
    const state = await this.observe();
    if (state.ActiveState !== 'active' || state.MainPID !== String(startup.pid) || state.InvocationID !== startup.invocationId) unavailable();
    const processPath = '/proc/' + startup.pid;
    const [command, status, groups] = await Promise.all([readFile(processPath + '/cmdline', 'utf8'), readFile(processPath + '/status', 'utf8'), readFile(processPath + '/cgroup', 'utf8')]);
    assertMachineServiceProcessStatus(status);
    if (command !== NODE + '\0' + LAUNCHER + '\0'
      || !groups.trim().split('\n').some(line => line.startsWith('0::/') && line.endsWith('/' + this.unit))) unavailable();
    // Linux denies /proc/PID/exe to this zero-capability observer when the target
    // retains ownership capabilities. Require kernel journal identity instead;
    // never add ptrace authority or accept only a user-supplied executable path.
    const journal = await this.commands.journal(['--no-pager', '--all', '--output=json', '--unit=' + this.unit,
      '_SYSTEMD_INVOCATION_ID=' + startup.invocationId, '_PID=' + startup.pid, '_UID=0']);

    return hasMachineServiceProcessEvent(journal, this.unit, startup);
  }

  observe(): Promise<Record<string, string>> {
    return this.commands.systemctl(['--no-pager', 'show', this.unit, '--property=' + PROPERTIES.join(',')]).then(parseSystemdProperties);
  }

  private dropIn(): string { return '/etc/systemd/system/' + this.unit + '.d/10-retained-disk.conf'; }

  private async wait(predicate: (state: Record<string, string>) => boolean | Promise<boolean>, milliseconds: number): Promise<Record<string, string>> {
    const deadline = performance.now() + milliseconds;
    do {
      const state = await this.observe();
      if (await predicate(state)) return state;
      if (state.ActiveState === 'failed') unavailable();
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (performance.now() < deadline);
    unavailable();
  }
}

export function machineServiceDiskDropIn(mountpoint: string): string {
  if (!/^\/srv\/gaia-data(?:-[a-z0-9-]+)?$/.test(mountpoint)) unavailable();
  return '[Unit]\nRequiresMountsFor=' + mountpoint + '\n\n[Service]\nReadWritePaths=' + mountpoint + '\n';
}

export function parseSystemdProperties(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.trim().split('\n')) {
    const separator = line.indexOf('=');
    if (separator < 1 || Object.hasOwn(result, line.slice(0, separator))) unavailable();
    result[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return result;
}

export function assertMachineServicePolicy(state: Record<string, string>, unit: string, dropIn: string): void {
  assertMachineServiceUnitPolicy(state, unit, dropIn);
  assertMachineServiceCgroup(state, unit);
}

/** Exact closed failed/78 metadata is historical DATA, never a live-unit exception. */
export function assertClosedInitialArmServicePolicy(state: Record<string, string>, unit: string, dropIn: string,
  originalInvocationId: string): void {
  assertMachineServiceUnitPolicy(state, unit, dropIn);
  if (!/^[a-f0-9]{32}$/.test(originalInvocationId) || state.MainPID !== '0') unavailable();
  if (state.ActiveState === 'inactive') {
    assertMachineServiceCgroup(state, unit);
    return;
  }
  if (state.ActiveState !== 'failed' || state.SubState !== 'failed' || state.Result !== 'exit-code'
    || state.ExecMainCode !== '1' || state.ExecMainStatus !== '78' || state.InvocationID !== originalInvocationId
    || state.Slice !== VERIFIED_SLICE || !['', verifiedMachineServiceCgroup(unit)].includes(state.ControlGroup)) unavailable();
}

function assertMachineServiceUnitPolicy(state: Record<string, string>, unit: string, dropIn: string): void {
  const expected = { Id: unit, LoadState: 'loaded', FragmentPath: TEMPLATE, DropInPaths: dropIn, User: 'root', Group: 'root',
    Restart: 'no', KillMode: 'control-group', NoNewPrivileges: 'yes', ProtectSystem: 'strict', ProtectHome: 'yes', PrivateTmp: 'yes',
    ProtectKernelTunables: 'yes', ProtectKernelModules: 'yes', ProtectKernelLogs: 'yes', ProtectControlGroups: 'yes',
    RestrictNamespaces: 'yes', RestrictSUIDSGID: 'yes', NeedDaemonReload: 'no', RootDirectory: '', RootImage: '' };
  if (!Object.entries(expected).every(([key, value]) => state[key] === value)) unavailable();
}

/** One fixed shipped-template default only; this is not a caller-selected cgroup path. */
export function verifiedMachineServiceCgroup(unit: string): string {
  const prefix = 'gaia-workspace-machine-agent-verified@';
  const installationId = unit.slice(prefix.length, -'.service'.length);
  if (maintenanceServiceUnit(installationId) !== unit) unavailable();
  return '/system.slice/' + VERIFIED_SLICE + '/' + unit;
}

/** Loaded template metadata must agree with the fixed path; live groups cannot be empty. */
export function assertMachineServiceCgroup(state: Record<string, string>, unit: string): void {
  const expected = verifiedMachineServiceCgroup(unit);
  if (state.Slice !== VERIFIED_SLICE || state.ControlGroup === undefined) unavailable();
  if (state.ControlGroup === expected) return;
  if (state.ControlGroup !== '' || state.ActiveState !== 'inactive' || state.MainPID !== '0') unavailable();
}

export function assertServiceBind(value: string, source: string, target: string): void {
  if (value !== source + ':' + target + ':rbind' && value !== source + ':' + target) unavailable();
}

export function assertMachineServiceProcessStatus(status: string): void {
  if (!/^Uid:\s+0\s+0\s+0\s+0$/m.test(status) || !/^NoNewPrivs:\s+1$/m.test(status)
    || !/^CapEff:\s+0{15}b$/m.test(status) || !/^CapBnd:\s+0{15}b$/m.test(status)
    || !/^CapAmb:\s+0{16}$/m.test(status)) unavailable();
}

export function hasMachineServiceAuthorization(journal: string, unit: string, startup: MaintenanceStartup): boolean {
  return hasServiceMessage(journal, unit, startup, message => message.kind === 'machine-agent-state' && message.status === 'authorized');
}

export function hasMachineServiceProcessEvent(journal: string, unit: string, startup: MaintenanceStartup): boolean {
  return hasServiceMessage(journal, unit, startup, message => message.kind === 'machine-release-launch-verified'
    || (message.kind === 'machine-agent-state' && message.status === 'authorized'));
}

function hasServiceMessage(journal: string, unit: string, startup: MaintenanceStartup, matches: (message: Record<string, unknown>) => boolean): boolean {
  return journal.trim().split('\n').filter(Boolean).some(line => {
    const row = JSON.parse(line);
    if (row._SYSTEMD_UNIT !== unit || row._SYSTEMD_INVOCATION_ID !== startup.invocationId
      || row._PID !== String(startup.pid) || row._UID !== '0' || row._EXE !== NODE || row._CMDLINE !== NODE + ' ' + LAUNCHER) return false;
    try {
      const message = JSON.parse(row.MESSAGE);
      return matches(message);
    } catch { return false; }
  });
}

async function protectedServiceFile(path: string): Promise<string> {
  let parent = dirname(path);
  while (true) {
    assertServiceParent(await lstat(parent));
    const next = dirname(parent);
    if (next === parent) { break; }
    parent = next;
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || (info.mode & 0o022) || info.size > 16_384) unavailable();
    return await file.readFile('utf8');
  } finally { await file.close(); }
}

function assertStartupReference(startup: MaintenanceStartup): void {
  if (!Number.isSafeInteger(startup.pid) || startup.pid < 1 || !/^[a-f0-9]{32}$/.test(startup.invocationId)) unavailable();
}

function assertServiceParent(info: Stats): void {
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & 0o022)) unavailable();
}

function unavailable(): never { throw new Error('Verified machine service is unsafe or unavailable'); }
