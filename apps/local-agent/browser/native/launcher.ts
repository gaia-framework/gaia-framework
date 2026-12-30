import { rename, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readLocalFile } from './configuration.ts';

type Manifest = {
  name: string;
  path: string;
  type: 'stdio';
  description: string;
  allowed_origins: string[];
};

export function launcherScripts(registration: string, file: string, windows: boolean) {
  function script(binary: string) {
    const parts = [process.execPath, fileURLToPath(new URL(binary, registration)), file];
    if (parts.some((value) => /[\r\n"%!\x60$]/.test(value))) {
      throw new Error('Unsupported launcher path character.');
    }
    const command = parts.map((value) => '"' + value + '"').join(' ');
    return windows ? '@echo off\r\n@' + command + ' %*\r\n' : '#!/bin/sh\nexec ' + command + ' "$@"\n';
  }

  // The exported reviewer demo contains compiled modules only. Source installs
  // can recognize the old command without executing any file from that path.
  if (registration.endsWith('.ts')) return { current: script('host.ts'), legacy: script('host.mjs') };
  return { current: script('host.mjs') };
}

async function replace(file: string, contents: string, mode: number) {
  const temporary = file + '.' + process.pid + '.tmp';
  await writeFile(temporary, contents, { mode, flag: 'wx' });
  try {
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function updateRegistration(
  manifest: string,
  config: Manifest,
  scripts: ReturnType<typeof launcherScripts>,
) {
  const previous = JSON.parse((await readLocalFile(manifest, 65536)).toString('utf8'));
  const installed = (await readLocalFile(config.path, 65536)).toString('utf8');
  if (
    (installed !== scripts.current && installed !== scripts.legacy) ||
    previous?.name !== config.name ||
    previous.path !== config.path ||
    previous.type !== config.type ||
    !Array.isArray(previous.allowed_origins) ||
    !previous.allowed_origins.includes(config.allowed_origins[0])
  ) {
    throw new Error('The existing registration belongs to a different installation.');
  }

  // Switch only the host suffix, keeping the same executable, checkout and
  // configuration. A retry after a failed manifest write accepts the new script.
  if (installed === scripts.legacy) await replace(config.path, scripts.current, 0o700);
  await replace(manifest, JSON.stringify(config, null, 2), 0o600);
}
