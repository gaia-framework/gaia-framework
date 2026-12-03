import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function resolveCliDirectory(namespace: 'cli' | 'admin-cli', home = homedir()): string {
  const root = join(home, '.gaia');
  const directory = join(root, namespace);
  const legacy = join(home, '.gaiaframework', namespace);
  if (!existsSync(legacy)) return directory;

  if (existsSync(directory) && existsSync(legacy)) {
    throw new Error(`Both ${directory} and ${legacy} exist. Reconcile your CLI directories before continuing.`);
  }

  mkdirSync(root, { recursive: true, mode: 0o700 });
  try {
    // Move the namespace atomically, including profiles, credentials and the CLI env file.
    renameSync(legacy, directory);
  } catch (error) {
    if (existsSync(legacy) || !existsSync(directory)) throw error;
    // A concurrent CLI launch already completed the move.
  }

  return directory;
}
