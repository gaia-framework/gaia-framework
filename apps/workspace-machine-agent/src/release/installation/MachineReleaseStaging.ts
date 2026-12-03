import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

/** Fixed operator staging boundary, never a machine/Run/workspace request parameter. */
export const MACHINE_RELEASE_INCOMING = '/opt/gaia/workspace-machine-agent/incoming';
export const MACHINE_RELEASE_INSTALLED = '/opt/gaia/workspace-machine-agent/releases';
export const MACHINE_RELEASE_BOOTSTRAP = '/opt/gaia/workspace-machine-agent/launcher';

export function incomingReleasePath(releaseId: string): string {
  assertMachineReleaseId(releaseId);
  return join(MACHINE_RELEASE_INCOMING, releaseId);
}

export function installedReleasePath(releaseId: string): string {
  assertMachineReleaseId(releaseId);
  return join(MACHINE_RELEASE_INSTALLED, releaseId);
}

export function assertMachineReleaseId(releaseId: string): void {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(releaseId)) unavailable();
}

export async function assertPrivateIncomingDirectory(): Promise<void> {
  if (process.platform !== 'linux' || process.getuid?.() !== 0) unavailable();
  const parent = await lstat(MACHINE_RELEASE_INCOMING);
  if (!parent.isDirectory() || parent.uid !== 0 || (parent.mode & 0o7777) !== 0o700) unavailable();
}

function unavailable(): never { throw new Error('Machine release staging is unavailable'); }
