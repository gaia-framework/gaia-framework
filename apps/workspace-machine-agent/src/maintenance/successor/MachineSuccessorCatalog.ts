import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { MachineMaintenancePendingError } from '../activation/MachineMaintenancePendingError.js';
import { MachineQuarantineStorage } from '../quarantine/MachineQuarantineStorage.js';
import { machineServiceInstance, verifyMachineServiceInstance } from '../systemd/MachineServiceInstance.js';
import { successorUnavailable, type SuccessorPreparationIntent, type SuccessorPreparationReceipt,
  type SuccessorPreparationRequest, type SuccessorFileIdentity } from './MachineSuccessorIntent.js';

export interface SuccessorCatalogEntry {
  installationId: string; input: SuccessorFileIdentity; pending?: string; quarantine?: string;
  preparation?: string; prepared?: string; quarantineHistory: boolean; successorHistory?: string[];
}
export interface SuccessorCatalogAllowance {
  request: SuccessorPreparationRequest; preparation?: SuccessorPreparationIntent; prepared?: SuccessorPreparationReceipt;
  phase: 'before-preparation' | 'prepared-intent' | 'staging' | 'ready';
}

/** Complete host inventory. A terminal certificate never silently exempts a foreign catalog entry. */
export class MachineSuccessorCatalog {
  private readonly files = new MachineQuarantineStorage();

  async assert(allowance: SuccessorCatalogAllowance): Promise<void> {
    const root = '/var/lib/gaia-machine-installations';
    await this.files.directory(root, false);
    const names = await readdir(root);
    if (names.length > 1024) successorUnavailable();
    const entries: SuccessorCatalogEntry[] = [];
    for (const installationId of names) entries.push(await this.read(installationId));
    assertSuccessorCatalogEntries(entries, allowance);
  }

  private async read(installationId: string): Promise<SuccessorCatalogEntry> {
    assertMachineReleaseId(installationId);
    await verifyMachineServiceInstance(installationId);
    const input = machineServiceInstance(installationId).input, info = await lstat(input, { bigint: true });
    return { installationId, input: { device: String(info.dev), inode: String(info.ino) },
      pending: await optional(this.files.read(join(input, 'maintenance-pending.json'))),
      quarantine: await optional(this.files.read(join(input, 'quarantine-intent.json'))),
      preparation: await optional(this.files.read(join(input, 'successor-preparation.json'))),
      prepared: await optional(this.files.read(join(input, 'successor-prepared.json'))),
      quarantineHistory: await exists(join(input, 'quarantine-history')),
      successorHistory: await this.history(join(input, 'successor-history')) };
  }

  private async history(root: string): Promise<string[] | undefined> {
    if (!await exists(root)) return undefined;
    await this.files.directory(root);
    const names = await readdir(root);
    if (names.length > 4096) { successorUnavailable(); }
    return names.sort();
  }
}

export function assertSuccessorCatalogEntries(entries: readonly SuccessorCatalogEntry[], allowance: SuccessorCatalogAllowance): void {
  const ids = new Set<string>();
  let predecessors = 0, successors = 0;
  for (const entry of entries) {
    assertMachineReleaseId(entry.installationId);
    if (ids.has(entry.installationId)) { successorUnavailable(); }
    ids.add(entry.installationId);
    if (entry.installationId === allowance.request.predecessorId) {
      assertPredecessorEntry(entry, allowance);
      predecessors++;
    }
    else if (entry.installationId === allowance.preparation?.successorId) {
      assertSuccessorEntry(entry, allowance);
      successors++;
    }
    else assertUnrelatedEntry(entry);
  }
  const recipientExpected = ['staging', 'ready'].includes(allowance.phase);
  if (predecessors !== 1 || successors !== Number(recipientExpected)) successorUnavailable();
}

function assertPredecessorEntry(entry: SuccessorCatalogEntry, allowance: SuccessorCatalogAllowance): void {
  if (!entry.pending || !entry.quarantine || !entry.quarantineHistory || entry.prepared) successorUnavailable();
  const intent = allowance.preparation;
  if (!intent) {
    if (entry.preparation || entry.successorHistory !== undefined) throw new MachineMaintenancePendingError();
    return;
  }
  assertPinnedPredecessor(entry, intent);
  const expected = allowance.phase === 'ready' ? [intent.operationId + '.prepared.json'] : [];
  if (JSON.stringify(entry.successorHistory) !== JSON.stringify(expected)) successorUnavailable();
}

function assertPinnedPredecessor(entry: SuccessorCatalogEntry, intent: SuccessorPreparationIntent): void {
  if (JSON.stringify(entry.input) !== JSON.stringify(intent.snapshot.predecessorInput)
    || digest(entry.pending!) !== intent.snapshot.pendingSha256 || digest(entry.quarantine!) !== intent.snapshot.quarantineSha256
    || entry.preparation !== JSON.stringify(intent) + '\n') successorUnavailable();
}

function assertSuccessorEntry(entry: SuccessorCatalogEntry, allowance: SuccessorCatalogAllowance): void {
  const { preparation, prepared } = allowance;
  if (!preparation || !prepared || entry.pending || entry.quarantine || entry.quarantineHistory) successorUnavailable();
  if (entry.preparation !== JSON.stringify(preparation) + '\n' || JSON.stringify(entry.input) !== JSON.stringify(prepared.successorInput)) successorUnavailable();
  assertSuccessorEntryPhase(entry, prepared, allowance.phase);
}

function assertSuccessorEntryPhase(entry: SuccessorCatalogEntry, prepared: SuccessorPreparationReceipt,
  phase: SuccessorCatalogAllowance['phase']): void {
  if (phase === 'ready') {
    if (entry.prepared !== JSON.stringify(prepared) + '\n' || !entry.successorHistory) successorUnavailable();
  } else if (phase !== 'staging' || entry.prepared || entry.successorHistory !== undefined) successorUnavailable();
}

function assertUnrelatedEntry(entry: SuccessorCatalogEntry): void {
  if (entry.pending || entry.quarantine || entry.preparation || entry.prepared || entry.quarantineHistory
    || entry.successorHistory !== undefined) throw new MachineMaintenancePendingError();
}

async function optional(pending: Promise<string>): Promise<string | undefined> {
  try { return await pending; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return false; }
    throw error;
  }
}
