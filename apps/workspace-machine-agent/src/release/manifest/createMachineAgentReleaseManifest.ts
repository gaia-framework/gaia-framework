import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { MachineReleaseInventory, digest } from './MachineReleaseInventory.js';
import { parseMachineAgentReleaseManifest, MAX_RELEASE_MANIFEST_BYTES, RELEASE_ENTRYPOINT, RELEASE_MANIFEST_NAME,
  type MachineAgentReleaseManifest } from './MachineAgentReleaseManifest.js';
import { assertPrivateIncomingDirectory, incomingReleasePath } from '../installation/MachineReleaseStaging.js';

/** Seal a previously staged, operator-owned release without overwriting a manifest. */
export async function createMachineAgentReleaseManifest(releaseId: string, metadata: {
  architecture: MachineAgentReleaseManifest['architecture']; sourceRevision: string; imageId: string;
}): Promise<{ sha256: string; entries: number }> {
  const root = incomingReleasePath(releaseId);
  await assertPrivateIncomingDirectory();
  const entries = await new MachineReleaseInventory(root).read();
  const manifest = parseMachineAgentReleaseManifest(JSON.stringify({ formatVersion: 1, protocolVersion: 1,
    agentStateVersion: 1, nodeMajor: 24, entrypoint: RELEASE_ENTRYPOINT, ...metadata, entries }));
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  if (bytes.length > MAX_RELEASE_MANIFEST_BYTES) throw new Error('Machine release manifest exceeds its supported size');
  const file = await open(join(root, RELEASE_MANIFEST_NAME), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.chmod(0o600);
    await file.writeFile(bytes);
    await file.sync();
  } finally { await file.close(); }
  const parent = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await parent.sync(); } finally { await parent.close(); }

  return { sha256: digest(bytes), entries: entries.length };
}
