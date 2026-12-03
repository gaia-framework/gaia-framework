import { cp, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { MachineAgentReleaseManifest } from '../manifest/MachineAgentReleaseManifest.js';

/** Both initial deployment and replacement require the same complete operator bundle. */
export function assertBootstrapTools(manifest: MachineAgentReleaseManifest): void {
  const files = new Set(manifest.entries.filter(entry => entry.kind === 'file').map(entry => entry.path));
  const tools = ['run-selected-release.js', 'select-release.js', 'install-release.js', 'install-bootstrap.js', 'replace-bootstrap.js'];
  if (tools.some(tool => !files.has('apps/workspace-machine-agent/dist/release/' + tool))) {
    throw new Error('Machine payload does not contain the complete bootstrap tool set');
  }
}

export async function copyIntoExclusiveBootstrapStaging(source: string, staged: string): Promise<void> {
  await mkdir(staged, { mode: 0o700 });
  // Each child destination must be absent; preserve internal links without rebasing.
  for (const name of (await readdir(source)).sort()) {
    await cp(join(source, name), join(staged, name), { recursive: true, dereference: false,
      verbatimSymlinks: true, force: false, errorOnExist: true });
  }
}
