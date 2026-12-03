import { join } from 'node:path';
import { MachineReleaseInventory, digest, readProtectedReleaseFile } from './manifest/MachineReleaseInventory.js';
import { parseMachineAgentReleaseManifest, MAX_RELEASE_MANIFEST_BYTES, RELEASE_MANIFEST_NAME, type MachineAgentReleaseManifest } from './manifest/MachineAgentReleaseManifest.js';
import { assertPrivateIncomingDirectory, incomingReleasePath, installedReleasePath, MACHINE_RELEASE_BOOTSTRAP } from './installation/MachineReleaseStaging.js';

/** Verification only: never select a release, change state, launch code or restart a service. */
export async function verifyMachineAgentRelease(releaseId: string, manifestSha256: string): Promise<MachineAgentReleaseManifest> {
  const root = incomingReleasePath(releaseId);
  await assertPrivateIncomingDirectory();
  return verifyReleaseTree(root, manifestSha256);
}

/** Installed verification uses a separate fixed tree; staging is never executable selection. */
export async function verifyInstalledMachineAgentRelease(releaseId: string, manifestSha256: string): Promise<MachineAgentReleaseManifest> {
  return verifyReleaseTree(installedReleasePath(releaseId), manifestSha256);
}

/** Fixed trusted-bootstrap destination; no caller-provided execution path. */
export async function verifyInstalledMachineAgentBootstrap(manifestSha256: string): Promise<MachineAgentReleaseManifest> {
  return verifyReleaseTree(MACHINE_RELEASE_BOOTSTRAP, manifestSha256);
}

export async function verifyReleaseTree(root: string, manifestSha256: string): Promise<MachineAgentReleaseManifest> {
  if (!/^[a-f0-9]{64}$/.test(manifestSha256)) unavailable();
  const inventory = await new MachineReleaseInventory(root).read();
  const contents = await readProtectedReleaseFile(join(root, RELEASE_MANIFEST_NAME), MAX_RELEASE_MANIFEST_BYTES);
  if (digest(contents) !== manifestSha256) unavailable();
  const manifest = parseMachineAgentReleaseManifest(contents.toString('utf8'));
  assertCompatibleRuntime(manifest);
  // Compare all paths, modes, bytes and internal symlink targets, including dependencies.
  const ordered = [...manifest.entries].sort((a, b) => a.path.localeCompare(b.path, 'en'));
  if (JSON.stringify(ordered) !== JSON.stringify(inventory)) unavailable();

  return manifest;
}

export function assertCompatibleRuntime(manifest: MachineAgentReleaseManifest): void {
  const architecture = process.arch === 'x64' ? 'linux/amd64' : 'linux/arm64';
  if (process.platform !== 'linux' || process.getuid?.() !== 0 || !['x64', 'arm64'].includes(process.arch)
    || Number(process.versions.node.split('.')[0]) !== manifest.nodeMajor || architecture !== manifest.architecture) unavailable();
}

function unavailable(): never { throw new Error('Machine release is unavailable or incompatible'); }
