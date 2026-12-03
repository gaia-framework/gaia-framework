import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LinuxJournalDurability } from './LinuxJournalDurability.js';
import { CommandJournal } from '../../runtime/CommandJournal.js';

test('commits actual Linux journal directory entries and refuses an aliased journal directory', { skip: process.platform !== 'linux' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-journal-barrier-'));
  try {
    const journal = new CommandJournal(join(root, 'commands'), new LinuxJournalDurability());
    const request = { id: 'durable-write', action: 'write_file' };
    let effects = 0;
    const operation = async () => {
      effects++;
      await writeFile(join(root, 'effect'), 'once');
      return { ...request, success: true };
    };
    assert((await journal.execute(request, operation)).success);
    assert((await new CommandJournal(join(root, 'commands'), new LinuxJournalDurability()).execute(request, operation)).success);
    assert.equal(effects, 1);
    assert.equal(await readFile(join(root, 'effect'), 'utf8'), 'once');
    await symlink(join(root, 'commands'), join(root, 'aliased'), 'dir');
    await assert.rejects(new LinuxJournalDurability().syncDirectory(join(root, 'aliased')));
  } finally { await rm(root, { recursive: true, force: true }); }
});
