import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, rename } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { checksum, parseMaintenanceIntent, type MachineMaintenanceIntent } from './MachineMaintenanceIntent.js';
import { MachineMaintenanceCatalog } from './MachineMaintenanceCatalog.js';
import { MachineMaintenancePendingError } from './MachineMaintenancePendingError.js';
import { MachineMaintenanceAuthorizer, type MaintenanceAuthorizer } from './MachineMaintenanceAuthorizer.js';
import { inspectionSnapshotDigest, type MaintenanceInspectionSnapshot, type MaintenanceInspectionReport } from '../inspection/MachineMaintenanceInspection.js';
import { randomUUID } from 'node:crypto';

export { MachineMaintenancePendingError } from './MachineMaintenancePendingError.js';

export const MACHINE_MAINTENANCE_DIRECTORY = '/etc/gaia/workspace-machine-agent';

/** Root-only, immutable intent and append-only receipts. There is deliberately no recovery/delete API. */
export class MachineMaintenanceFiles {
  constructor(private readonly directory = MACHINE_MAINTENANCE_DIRECTORY,
    private readonly catalog: Pick<MachineMaintenanceCatalog, 'assertAbsent'> = new MachineMaintenanceCatalog(),
    private readonly authorizer: MaintenanceAuthorizer = new MachineMaintenanceAuthorizer()) {
    if (resolve(directory) !== directory || dirname(directory) === directory) unsafe();
  }

  async assertAbsent(): Promise<void> {
    await this.catalog.assertAbsent();
    if (await this.boundary(false) && (await this.read(join(this.directory, 'successor-preparation.json')) !== undefined
      || await this.read(join(this.directory, 'successor-prepared.json')) !== undefined)) throw new MachineMaintenancePendingError();
    if (await this.boundary(false) && await this.read(join(this.directory, 'quarantine-intent.json')) !== undefined) throw new MachineMaintenancePendingError();
    if (await this.pending() !== undefined) throw new MachineMaintenancePendingError();
  }

  async pending(): Promise<MachineMaintenanceIntent | undefined> {
    if (!await this.boundary(false)) return undefined;
    const bytes = await this.read(join(this.directory, 'maintenance-pending.json'));
    return bytes === undefined ? undefined : parseMaintenanceIntent(bytes);
  }

  /** Exact private bytes, never a claim that absent receipts prove an operation had no effects. */
  async inspectionSnapshot(expectedPendingSha256: string): Promise<MaintenanceInspectionSnapshot> {
    await this.boundary(true);
    const bytes = await this.read(join(this.directory, 'maintenance-pending.json'));
    if (bytes === undefined || digest(bytes) !== checksum(expectedPendingSha256)) unsafe();
    const intent = parseMaintenanceIntent(bytes), receipts: MaintenanceInspectionSnapshot['receipts'] = {};
    await Promise.all(['prepared', 'start', 'launch', 'completed', 'intent'].map(async phase => {
      const raw = await this.read(this.path(intent, phase));
      if (raw === undefined) return;
      const value = JSON.parse(raw) as Record<string, unknown>;
      if (value.version !== 1 || value.operationId !== intent.operationId || value.intentSha256 !== digest(JSON.stringify(intent) + '\n')) unsafe();
      receipts[phase] = { sha256: digest(raw), authorizerReferencePresent: phase === 'start' && value.authorizer !== undefined };
    }));
    if (await this.read(join(this.directory, 'maintenance-pending.json')) !== bytes) unsafe();

    return { intent, pendingSha256: digest(bytes), receipts };
  }

  /** Inspection is a new append-only audit artifact, never a pending/history mutation or resolution. */
  async recordInspection(report: MaintenanceInspectionReport): Promise<{ inspectionId: string; sha256: string }> {
    await this.boundary(true);
    if (report.version !== 1 || report.kind !== 'machine-maintenance-inspection' || report.resolutionAllowed !== false) unsafe();
    if (inspectionSnapshotDigest(await this.inspectionSnapshot(report.snapshot.pendingSha256)) !== inspectionSnapshotDigest(report.snapshot)) unsafe();
    const directory = join(this.directory, 'maintenance-inspections');
    await mkdir(directory, { mode: 0o700 }).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & 0o7777) !== 0o700) unsafe();
    await this.sync(this.directory);
    const inspectionId = randomUUID(), contents = { ...report, inspectionId };
    if (Buffer.byteLength(JSON.stringify(contents) + '\n') > 16_384) unsafe();
    await this.write(join(directory, inspectionId + '.json'), contents);

    return { inspectionId, sha256: digest(JSON.stringify(contents) + '\n') };
  }

  async prepare(intent: MachineMaintenanceIntent): Promise<void> {
    parseMaintenanceIntent(JSON.stringify(intent));
    await this.boundary(true);
    await this.assertAbsent();
    await this.history();
    // Intent is synced before service stop, selection or startup can be attempted.
    await this.write(join(this.directory, 'maintenance-pending.json'), intent);
    await this.record(intent, 'prepared', { intentSha256: digest(JSON.stringify(intent) + '\n') });
  }

  async authorizeStart(intent: MachineMaintenanceIntent, selectionSha256: string): Promise<void> {
    checksum(selectionSha256);
    await this.assertCurrent(intent);
    const authorizer = await this.authorizer.capture(intent);
    await this.authorizer.assertLive(authorizer, intent);
    await this.record(intent, 'start', { selectionSha256, authorizer });
  }

  async claimStart(intent: MachineMaintenanceIntent, selectionSha256: string, invocationId: string, pid: number): Promise<void> {
    await this.assertCurrent(intent);
    if (!/^[a-f0-9]{32}$/.test(invocationId) || !Number.isSafeInteger(pid) || pid < 1) unsafe();
    const start = await this.receipt(intent, 'start');
    if (start.selectionSha256 !== checksum(selectionSha256)) unsafe();
    await this.authorizer.assertLive(start.authorizer, intent);
    // O_EXCL means even a service restart cannot reuse an incomplete startup authorization.
    await this.record(intent, 'launch', { selectionSha256, invocationId, pid });
    await this.authorizer.assertLive(start.authorizer, intent);
  }

  async assertClaim(intent: MachineMaintenanceIntent, invocationId: string, pid: number): Promise<void> {
    const claim = await this.receipt(intent, 'launch');
    if (claim.invocationId !== invocationId || claim.pid !== pid) unsafe();
    const start = await this.receipt(intent, 'start');
    await this.authorizer.assertLive(start.authorizer, intent);
  }

  async assertClaimIfPresent(intent: MachineMaintenanceIntent, invocationId: string, pid: number): Promise<boolean> {
    if (!/^[a-f0-9]{32}$/.test(invocationId) || !Number.isSafeInteger(pid) || pid < 1) unsafe();
    await this.assertCurrent(intent);
    // A live verified bootstrap still verifies its complete payload before claiming.
    // Only an absent receipt means "not ready"; unsafe or mismatched receipts refuse.
    if (await this.read(this.path(intent, 'launch')) === undefined) { return false; }
    await this.assertClaim(intent, invocationId, pid);

    return true;
  }

  async complete(intent: MachineMaintenanceIntent, selectionSha256: string, invocationId: string, pid: number): Promise<void> {
    await this.assertCurrent(intent);
    await this.assertClaim(intent, invocationId, pid);
    const claim = await this.receipt(intent, 'launch');
    if (claim.selectionSha256 !== checksum(selectionSha256)) unsafe();
    await this.record(intent, 'completed', { selectionSha256, invocationId, pid });
    const retained = this.path(intent, 'intent');
    await this.absent(retained);
    await rename(join(this.directory, 'maintenance-pending.json'), retained);
    await this.sync(this.directory);
    await this.sync(join(this.directory, 'maintenance-history'));
  }

  private async assertCurrent(intent: MachineMaintenanceIntent): Promise<void> {
    await this.boundary(true);
    if (await this.read(join(this.directory, 'quarantine-intent.json')) !== undefined) throw new MachineMaintenancePendingError();
    if (JSON.stringify(await this.pending()) !== JSON.stringify(intent)) unsafe();
  }

  private async receipt(intent: MachineMaintenanceIntent, phase: string): Promise<Record<string, unknown>> {
    await this.assertCurrent(intent);
    const bytes = await this.read(this.path(intent, phase));
    if (bytes === undefined) unsafe();
    const value = JSON.parse(bytes) as Record<string, unknown>;
    if (value.version !== 1 || value.operationId !== intent.operationId || value.intentSha256 !== digest(JSON.stringify(intent) + '\n')) unsafe();
    return value;
  }

  private async record(intent: MachineMaintenanceIntent, phase: string, value: object): Promise<void> {
    await this.historyBoundary();
    await this.write(this.path(intent, phase), { version: 1, operationId: intent.operationId,
      intentSha256: digest(JSON.stringify(intent) + '\n'), ...value });
  }

  private path(intent: MachineMaintenanceIntent, phase: string): string {
    parseMaintenanceIntent(JSON.stringify(intent));
    return join(this.directory, 'maintenance-history', intent.operationId + '.' + phase + '.json');
  }

  private async boundary(required: boolean): Promise<boolean> {
    if (process.platform !== 'linux' || process.getuid?.() !== 0) unsafe();
    let path = this.directory;
    while (true) {
      const info = await this.directoryInfo(path, !required && path === this.directory);
      if (info === undefined) return false;
      this.assertDirectory(path, info);
      const parent = dirname(path);
      if (parent === path) { return true; }
      path = parent;
    }
  }

  private assertDirectory(path: string, info: Stats): void {
    const forbidden = path === this.directory ? 0o077 : 0o022;
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & forbidden)) unsafe();
  }

  private async directoryInfo(path: string, allowAbsent: boolean) {
    try { return await lstat(path); }
    catch (error) {
      if (allowAbsent && (error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
      throw error;
    }
  }

  private async history(): Promise<void> {
    const path = join(this.directory, 'maintenance-history');
    await mkdir(path, { mode: 0o700 }).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
    await this.historyBoundary();
    await this.sync(this.directory);
  }

  private async historyBoundary(): Promise<void> {
    const info = await lstat(join(this.directory, 'maintenance-history'));
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & 0o7777) !== 0o700) unsafe();
  }

  private async read(path: string): Promise<string | undefined> {
    if (dirname(path) !== this.directory) await this.historyBoundary();
    let file;
    try { file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
      throw error;
    }
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.size > 16_384) unsafe();
      return await file.readFile('utf8');
    } finally { await file.close(); }
  }

  private async write(path: string, value: object): Promise<void> {
    const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      await file.chmod(0o600);
      await file.writeFile(JSON.stringify(value) + '\n');
      await file.sync();
    }
    finally { await file.close(); }
    await this.sync(dirname(path));
  }

  private async absent(path: string): Promise<void> {
    try { await lstat(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return; }
      throw error;
    }
    unsafe();
  }

  private async sync(path: string): Promise<void> {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
    try { await file.sync(); } finally { await file.close(); }
  }
}

function unsafe(): never { throw new Error('Machine maintenance files are unsafe or unavailable'); }
