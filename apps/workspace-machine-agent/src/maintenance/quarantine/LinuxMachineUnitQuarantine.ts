import { lstat, readFile, readlink, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { maintenanceServiceUnit } from '../activation/MachineMaintenanceIntent.js';
import { assertMachineServiceCgroup, LinuxMachineServiceCommands, parseSystemdProperties, verifiedMachineServiceCgroup, type MachineServiceCommands } from '../systemd/LinuxMachineService.js';
import { MachineQuarantineStorage } from './MachineQuarantineStorage.js';
import { quarantineUnavailable } from './MachineQuarantineIntent.js';
import { readQuarantineDropIn, type QuarantineDropIn } from './MachineQuarantineDropIn.js';

export interface QuarantineMask { path: string; device: string; inode: string; target: '/dev/null'; dropIn: QuarantineDropIn | null }

/** Exact UUID instance only. Never stop, force, replace, unmask, enable or reset a unit. */
export class LinuxMachineUnitQuarantine {
  readonly unit: string;
  private readonly files = new MachineQuarantineStorage();

  constructor(installationId: string, private readonly commands: MachineServiceCommands = new LinuxMachineServiceCommands(),
    private readonly directory = '/etc/systemd/system') { this.unit = maintenanceServiceUnit(installationId); }

  async before(): Promise<void> {
    await this.files.directory(this.directory, false);
    await this.files.absent(this.path());
    const state = await this.inactive();
    if (state.LoadState !== 'loaded') quarantineUnavailable();
  }

  async create(): Promise<QuarantineMask> {
    await this.before();
    const dropIn = await readQuarantineDropIn(this.directory, this.unit);
    // symlink() is exclusive. The only permitted symlink target is this fixed mask.
    await symlink('/dev/null', this.path());
    await this.files.sync(this.directory);
    return { ...await this.mask(), dropIn };
  }

  async reloadAndVerify(expected: QuarantineMask): Promise<Record<string, string>> {
    await this.commands.systemctl(['--no-ask-password', 'daemon-reload']);
    return this.verify(expected);
  }

  async verify(expected: QuarantineMask): Promise<Record<string, string>> {
    const { dropIn, ...mask } = expected;
    if (JSON.stringify(await this.mask()) !== JSON.stringify(mask)
      || JSON.stringify(await readQuarantineDropIn(this.directory, this.unit)) !== JSON.stringify(dropIn)) quarantineUnavailable();
    const state = await this.inactive();
    assertQuarantineMaskedState(state, this.path(), dropIn);
    return state;
  }

  private async inactive(): Promise<Record<string, string>> {
    const state = await this.inactiveState();
    assertNoQuarantineJob(await this.commands.systemctl(['--no-pager', '--no-legend', 'list-jobs']), this.unit);
    await assertQuarantineCgroup(quarantineCgroupPath(state, this.unit));
    const after = await this.inactiveState();
    if (JSON.stringify(after) !== JSON.stringify(state)) quarantineUnavailable();
    assertNoQuarantineJob(await this.commands.systemctl(['--no-pager', '--no-legend', 'list-jobs']), this.unit);

    return after;
  }

  private async inactiveState(): Promise<Record<string, string>> {
    const state = parseSystemdProperties(await this.commands.systemctl(['--no-pager', 'show', this.unit,
      '--property=Id,Names,LoadState,ActiveState,MainPID,Slice,ControlGroup,FragmentPath,DropInPaths,SourcePath,Transient,NeedDaemonReload,InvocationID,Result,ExecMainStatus']));
    assertQuarantineInactive(state, this.unit);
    return state;
  }

  private async mask(): Promise<Omit<QuarantineMask, 'dropIn'>> {
    await this.files.directory(this.directory, false);
    const info = await lstat(this.path(), { bigint: true });
    if (!info.isSymbolicLink() || info.uid !== 0n || info.nlink !== 1n || await readlink(this.path()) !== '/dev/null') quarantineUnavailable();
    return { path: this.path(), device: String(info.dev), inode: String(info.ino), target: '/dev/null' };
  }

  private path(): string { return join(this.directory, this.unit); }
}

export function assertQuarantineMaskedState(state: Record<string, string>, path: string, dropIn: QuarantineDropIn | null): void {
  assertMaskedSource(state, path, dropIn);
  // systemd255 retains drop-in paths for masked units but compares them with an
  // empty fresh list, so NeedDaemonReload may stay yes after a successful reload.
  // Exact mask identity and unchanged protected drop-in bytes are checked above.
  if (state.NeedDaemonReload === 'no') return;
  if (state.NeedDaemonReload !== 'yes' || dropIn?.path !== path + '.d/10-retained-disk.conf') quarantineUnavailable();
}

function assertMaskedSource(state: Record<string, string>, path: string, dropIn: QuarantineDropIn | null): void {
  if (state.LoadState !== 'masked' || state.FragmentPath !== path || state.SourcePath !== '' || state.Transient !== 'no'
    || state.DropInPaths !== (dropIn?.path ?? '')) quarantineUnavailable();
}

export function assertQuarantineInactive(state: Record<string, string>, unit: string): void {
  if (state.Id !== unit || state.Names !== unit || state.ActiveState !== 'inactive' || state.MainPID !== '0') quarantineUnavailable();
  assertQuarantineCgroupPolicy(state, unit);
}

function assertQuarantineCgroupPolicy(state: Record<string, string>, unit: string): void {
  if (state.LoadState !== 'loaded' && state.LoadState !== 'masked') quarantineUnavailable();
  // A mask can clear effective template metadata, but cannot choose a different filesystem path.
  if (state.LoadState === 'masked' && state.Slice === '' && state.ControlGroup === '') {
    verifiedMachineServiceCgroup(unit);
    return;
  }
  try { assertMachineServiceCgroup(state, unit); } catch { quarantineUnavailable(); }
}

/** Always inspect the deterministic actual template group, including after manager metadata clears. */
export function quarantineCgroupPath(state: Record<string, string>, unit: string): string {
  assertQuarantineInactive(state, unit);
  return '/sys/fs/cgroup' + verifiedMachineServiceCgroup(unit);
}

export function assertNoQuarantineJob(contents: string, unit: string): void {
  for (const line of contents.trim().split('\n').filter(Boolean)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4 || !/^\d+$/.test(fields[0]) || fields[1] === unit) quarantineUnavailable();
  }
}

async function assertQuarantineCgroup(path: string): Promise<void> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return; }
    throw error;
  }
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0) quarantineUnavailable();
  const [events, processes] = await Promise.all([readFile(path + '/cgroup.events', 'utf8'), readFile(path + '/cgroup.procs', 'utf8')]);
  assertQuarantineCgroupEmpty(events, processes);
}

/** Pure kernel-file content guard; the owning adapter reads only its derived fixed path. */
export function assertQuarantineCgroupEmpty(events: string, processes: string): void {
  const populated = events.trim().split('\n').filter(line => line.startsWith('populated '));
  if (populated.length !== 1 || populated[0] !== 'populated 0' || processes.trim() !== '') quarantineUnavailable();
}
