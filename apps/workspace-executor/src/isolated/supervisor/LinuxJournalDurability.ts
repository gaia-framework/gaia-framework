import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { CommandJournalDurability } from '../../runtime/CommandJournal.js';

/** Commit directory entries as well as file contents before a new VM action is acknowledged. */
export class LinuxJournalDurability implements CommandJournalDurability {
  async syncDirectory(directory: string): Promise<void> {
    if (process.platform !== 'linux') throw new Error('Strict journal durability requires Linux');
    await this.sync(directory);
    await this.sync(dirname(directory));
  }

  private async sync(directory: string): Promise<void> {
    const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await handle.sync(); } finally { await handle.close(); }
  }
}
