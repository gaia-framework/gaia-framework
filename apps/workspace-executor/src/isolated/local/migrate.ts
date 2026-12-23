import { lstat, mkdir, open, opendir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { directory as validDirectory } from '../protocol/ActionFrames.js';
import { CommandJournal } from '../../runtime/CommandJournal.js';

async function inspect(file: string) {
  try { return await lstat(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

// Runs before admission with no network, no credentials and both old volumes read-only.
// A previous executor shared its receipts with commands. Preserve their idempotency
// fences, never their purported results or permissions.
export async function migrateLocalJournal(previous: string, destination: string, workspace: string): Promise<void> {
  const source = await inspect(previous);
  if (!source) return;
  if (!source.isDirectory()) throw new Error('Invalid prior command directory');
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const syncDirectory = async (directory: string) => {
    const descriptor = await open(directory, 'r');
    try { await descriptor.sync(); } finally { await descriptor.close(); }
  };
  for await (const entry of await opendir(previous)) {
    if (!/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
    // An empty exclusive claim makes CommandJournal return command_outcome_unknown.
    const claim = await open(path.join(destination, entry.name), 'ax', 0o600).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (claim) await claim.close();
  }
  await syncDirectory(destination);
  await syncDirectory(path.dirname(destination));
  const cwdFile = path.join(previous, 'working-directory.json');
  const info = await inspect(cwdFile);
  if (!info) return;
  if (!info.isFile() || info.size > 16_384) throw new Error('Invalid prior workspace directory record');
  const directory: unknown = JSON.parse(await readFile(cwdFile, 'utf8'));
  const inside = (value: string) => value === workspace || value.startsWith(workspace + path.sep);
  if (typeof directory !== 'string' || !inside(path.resolve(directory))) throw new Error('Invalid prior working directory');
  const restored = await realpath(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    return workspace;
  });
  if (!inside(restored)) throw new Error('Working directory is outside workspace storage');
  // A valid old Linux name can be unrepresentable on the new action socket.
  // Leave its contents intact and provide a usable starting point for the next cd.
  const usable = validDirectory(path.relative(workspace, restored) || '.') && (await stat(restored)).isDirectory();
  await new CommandJournal(destination, { syncDirectory }).saveWorkingDirectory(
    usable ? restored : workspace,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await migrateLocalJournal('/previous-state/commands', '/workspace-state/commands', '/workspace');
}
