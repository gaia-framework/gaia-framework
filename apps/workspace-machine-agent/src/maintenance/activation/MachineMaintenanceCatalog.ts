import { constants, type Stats } from 'node:fs';
import { lstat, open, readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { parseMaintenanceIntent, type MachineMaintenanceIntent } from './MachineMaintenanceIntent.js';
import { MachineMaintenancePendingError } from './MachineMaintenancePendingError.js';
import { validateQuarantineIntent, type MachineQuarantineIntent } from '../quarantine/MachineQuarantineIntent.js';
import { MachineSuccessorCatalog, type SuccessorCatalogAllowance } from '../successor/MachineSuccessorCatalog.js';
import { assertNoInitialArmRecoveryPending } from '../native-capacity/MachineInitialArmRecoveryRecords.js';

const INSTALLATIONS = '/var/lib/gaia-machine-installations';
interface Pending { intent: MachineMaintenanceIntent; bytes: string; info: Stats }

/** A Docker image's private /var/lib is not the host installation catalog. */
export async function assertMachineMaintenanceHostView(): Promise<void> {
  if (!await directoryInfo('/.dockerenv', true)) return;
  assertMachineMaintenanceCatalogMount(await readFile('/proc/self/mountinfo', 'utf8'));
}

export function assertMachineMaintenanceCatalogMount(mountinfo: string): void {
  const entries = mountinfo.trim().split('\n').map(line => line.split(' '));
  const matches = entries.filter(entry => entry[4] === INSTALLATIONS);
  if (matches.length !== 1 || !matches[0][5]?.split(',').includes('ro')) unsafe();
}

/** Read-only discovery of supported host installations, including retained legacy intents.
 * Configuration bind mounts never hide this host path. No adoption, migration or resolution. */
export class MachineMaintenanceCatalog {
  constructor(private readonly directory = INSTALLATIONS) {
    if (resolve(directory) !== directory || dirname(directory) === directory) unsafe();
  }

  async assertAbsent(): Promise<void> { await this.check(); }

  /** Explicit native authority uses the complete same host inventory, never a terminal-file exemption. */
  async assertSuccessor(allowance: SuccessorCatalogAllowance): Promise<void> {
    if (this.directory !== INSTALLATIONS) unsafe();
    await new MachineSuccessorCatalog().assert(allowance);
  }

  async assertOnlyLocal(intent: MachineMaintenanceIntent | undefined, directory: string): Promise<void> {
    if (!intent) {
      await this.check();
      return;
    }
    await privateDirectory(directory);
    const local = await readPending(directory);
    if (!local || JSON.stringify(local.intent) !== JSON.stringify(intent)) unsafe();
    await this.check(local);
  }

  /** Read-only discovery for an explicit closing disposition. Never grants startup or admission. */
  async assertQuarantineTarget(intent: MachineMaintenanceIntent, directory: string): Promise<void> {
    await privateDirectory(directory);
    const local = await readPending(directory), input = join(this.directory, intent.installationId, 'input');
    await privateDirectory(input);
    const target = await readPending(input);
    if (!local || !target || !samePending(local, target) || JSON.stringify(local.intent) !== JSON.stringify(intent)) unsafe();
    await this.check(undefined, true);
  }

  private async check(allowed?: Pending, dispositionRead = false): Promise<void> {
    if (process.platform !== 'linux' || process.getuid?.() !== 0) unsafe();
    if (!await directoryBoundary(this.directory, false, true)) return;
    const names = await readdir(this.directory);
    if (names.length > 1024) unsafe();
    await Promise.all(names.map(name => this.inspect(name, allowed, dispositionRead)));
  }

  private async inspect(name: string, allowed?: Pending, dispositionRead = false): Promise<void> {
    assertMachineReleaseId(name);
    const installation = join(this.directory, name), input = join(installation, 'input');
    await privateDirectory(installation);
    await privateDirectory(input);
    await assertNoInitialArmRecoveryPending(input);
    await assertNoSuccessorMarkers(input);
    const quarantine = await readPrivateCatalogFile(input, 'quarantine-intent.json');
    if (quarantine) {
      const disposition = JSON.parse(quarantine.bytes) as MachineQuarantineIntent;
      validateQuarantineIntent(disposition);
      if (disposition.request.installationId !== name) unsafe();
      if (!dispositionRead) throw new MachineMaintenancePendingError();
    }
    const pending = await readPending(input);
    if (!pending) return;
    if (pending.intent.installationId !== name) unsafe();
    if (!dispositionRead && (!allowed || !samePending(pending, allowed))) throw new MachineMaintenancePendingError();
  }
}

async function assertNoSuccessorMarkers(input: string): Promise<void> {
  if (await readPrivateCatalogFile(input, 'successor-preparation.json')
    || await readPrivateCatalogFile(input, 'successor-prepared.json')) throw new MachineMaintenancePendingError();
}

function samePending(one: Pending, two: Pending): boolean {
  // Equal copied JSON is not authority to claim another installation's intent.
  // A legitimate configuration bind alias refers to this very same file inode.
  return one.info.dev === two.info.dev && one.info.ino === two.info.ino && one.bytes === two.bytes;
}

async function readPending(directory: string): Promise<Pending | undefined> {
  const file = await readPrivateCatalogFile(directory, 'maintenance-pending.json');
  return file ? { ...file, intent: parseMaintenanceIntent(file.bytes) } : undefined;
}

async function readPrivateCatalogFile(directory: string, name: 'maintenance-pending.json' | 'quarantine-intent.json' | 'successor-preparation.json' | 'successor-prepared.json'): Promise<{ bytes: string; info: Stats } | undefined> {
  let file;
  try { file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
    throw error;
  }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.size > 16_384) unsafe();
    const bytes = await file.readFile('utf8');
    return { bytes, info };
  } finally { await file.close(); }
}

async function privateDirectory(path: string): Promise<void> { await directoryBoundary(path, true, false); }

async function directoryBoundary(path: string, privateLeaf: boolean, allowAbsent: boolean): Promise<boolean> {
  let current = path;
  while (true) {
    const info = await directoryInfo(current, allowAbsent && current === path);
    if (!info) return false;
    const forbidden = privateLeaf && current === path ? 0o077 : 0o022;
    assertDirectory(info, forbidden);
    if (await realpath(current) !== current) unsafe();
    const parent = dirname(current);
    if (parent === current) { return true; }
    current = parent;
  }
}

function assertDirectory(info: Stats, forbidden: number): void {
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & forbidden)) unsafe();
}

async function directoryInfo(path: string, allowAbsent: boolean): Promise<Stats | undefined> {
  try { return await lstat(path); }
  catch (error) {
    if (allowAbsent && (error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
    throw error;
  }
}

function unsafe(): never { throw new Error('Machine maintenance installation catalog is unsafe or unavailable'); }
