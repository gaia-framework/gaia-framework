import { lstat, realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';

export function machineServiceInstance(installationId: string): { root: string; input: string; releases: string } {
  assertMachineReleaseId(installationId);
  const root = '/var/lib/gaia-machine-installations/' + installationId;
  return { root, input: root + '/input', releases: root + '/release-root' };
}

/** Existing private instance only; never copy/migrate/create an identity, configuration or payload. */
export async function verifyMachineServiceInstance(installationId: string): Promise<void> {
  const paths = machineServiceInstance(installationId);
  for (const leaf of [paths.input, paths.releases]) {
    let path = leaf;
    while (true) {
      const info = await lstat(path), forbidden = path.startsWith(paths.root) ? 0o077 : 0o022;
      if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & forbidden) || await realpath(path) !== path) unavailable();
      const parent = dirname(path);
      if (parent === path) { break; }
      path = parent;
    }
  }
}

function unavailable(): never { throw new Error('Machine service instance is unsafe or unavailable'); }
