import { randomUUID } from 'node:crypto';
import { lstat, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { OperatorConfigurationFiles } from '../../config/OperatorConfigurationFiles.js';
import { parseInstalledMachineRelease, type MachineReleaseTarget, type ManagedInstalledMachineRelease } from '../InstalledMachineRelease.js';
import { digest } from '../manifest/MachineReleaseInventory.js';
import { writeExclusiveReleaseFile, syncReleasePath } from './MachineReleaseDurability.js';
import { assertMachineReleaseId } from './MachineReleaseStaging.js';
import { completeMachineForwardRecoveryFile } from '../../maintenance/native-capacity/MachineInitialArmRecoveryFiles.js';

const DIRECTORY = '/etc/gaia/workspace-machine-agent';
const HISTORY = join(DIRECTORY, 'release-history');

export interface MachineReleaseSelectionReceipt {
  status: 'committed';
  operationId: string;
  previousSelectionSha256: string | null;
  selectionSha256: string;
  selected: ManagedInstalledMachineRelease;
}

/** Call only while holding both cooperative release and agent locks, in that order. */
export class MachineReleaseSelectionStore {
  private readonly files = new OperatorConfigurationFiles(DIRECTORY);

  async compare(expected: string | null): Promise<string | undefined> {
    const previous = await this.files.releaseSelectionIfPresent();
    if (previous !== undefined) parseInstalledMachineRelease(previous);
    const checksum = previous === undefined ? null : digest(previous);
    if (checksum !== expected) throw new Error('Machine release selection changed');
    return previous;
  }

  async commit(target: MachineReleaseTarget, previous: string | undefined): Promise<MachineReleaseSelectionReceipt> {
    await this.historyDirectory();
    const operationId = randomUUID();
    // A fresh selection identity prevents ABA when an operator returns to older bytes.
    const selected: ManagedInstalledMachineRelease = { version: 2, operationId, releaseId: target.releaseId, manifestSha256: target.manifestSha256 };
    const contents = JSON.stringify(selected) + '\n';
    const previousSelectionSha256 = previous === undefined ? null : digest(previous);
    const receipt: MachineReleaseSelectionReceipt = { status: 'committed', operationId, previousSelectionSha256,
      selectionSha256: digest(contents), selected };

    // Preparation durably retains original bytes before any selection replacement.
    await writeExclusiveReleaseFile(join(HISTORY, operationId + '.prepared.json'), JSON.stringify({ version: 1, ...receipt,
      status: 'prepared', previous: previous ?? null, contents }) + '\n');
    await syncReleasePath(HISTORY, true);

    const temporary = join(DIRECTORY, '.release-selection-' + operationId + '.tmp');
    await writeExclusiveReleaseFile(temporary, contents);
    await rename(temporary, join(DIRECTORY, 'release.json'));
    await syncReleasePath(DIRECTORY, true);

    await writeExclusiveReleaseFile(join(HISTORY, operationId + '.committed.json'), JSON.stringify({ version: 1, ...receipt }) + '\n');
    await syncReleasePath(HISTORY, true);

    return receipt;
  }

  /** Explicit stopped recovery only, under the same coordinator/release/agent locks.
   * The backend-bound recovery UUID fixes the selection operation before any write.
   * A restart completes that exact prepare/rename/commit; it never generates another selection. */
  async commitForward(target: MachineReleaseTarget, previous: string, operationId: string): Promise<MachineReleaseSelectionReceipt> {
    assertMachineReleaseId(operationId);
    const parsed = parseInstalledMachineRelease(JSON.stringify(target));
    if (parsed.version !== 1) throw new Error('Forward selection requires a release target');
    parseInstalledMachineRelease(previous);
    await this.historyDirectory();
    const selected: ManagedInstalledMachineRelease = { version: 2, operationId, releaseId: target.releaseId, manifestSha256: target.manifestSha256 };
    const contents = JSON.stringify(selected) + '\n', previousSelectionSha256 = digest(previous);
    const receipt: MachineReleaseSelectionReceipt = { status: 'committed', operationId, previousSelectionSha256,
      selectionSha256: digest(contents), selected };
    const current = await this.files.releaseSelection();
    if (current !== previous && current !== contents) throw new Error('Forward selection current bytes differ');
    await completeMachineForwardRecoveryFile(join(HISTORY, operationId + '.prepared.json'), JSON.stringify({ version: 1, ...receipt,
      status: 'prepared', previous, contents }) + '\n');
    if (current === previous) {
      const temporary = join(DIRECTORY, '.release-selection-' + operationId + '.tmp');
      await completeMachineForwardRecoveryFile(temporary, contents);
      if (await this.files.releaseSelection() !== previous) throw new Error('Forward selection compare-and-swap changed');
      await rename(temporary, join(DIRECTORY, 'release.json'));
      await syncReleasePath(DIRECTORY, true);
    }
    if (await this.files.releaseSelection() !== contents) throw new Error('Forward selection publication changed');
    await completeMachineForwardRecoveryFile(join(HISTORY, operationId + '.committed.json'), JSON.stringify({ version: 1, ...receipt }) + '\n');

    return receipt;
  }

  private async historyDirectory(): Promise<void> {
    // Revalidate the fixed operator boundary before creating anything beneath it.
    await this.files.releaseSelectionIfPresent();
    await mkdir(HISTORY, { mode: 0o700 }).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    const info = await lstat(HISTORY);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & 0o7777) !== 0o700) {
      throw new Error('Machine release selection history is unsafe');
    }
  }
}
