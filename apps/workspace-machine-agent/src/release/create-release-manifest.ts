import { createMachineAgentReleaseManifest } from './manifest/createMachineAgentReleaseManifest.js';

try {
  if (process.argv.length !== 6) throw new Error('Release identity, source revision, image identity and architecture are required');
  const [releaseId, sourceRevision, imageId, architecture] = process.argv.slice(2);
  if (architecture !== 'linux/amd64' && architecture !== 'linux/arm64') throw new Error('Unsupported release architecture');
  const receipt = await createMachineAgentReleaseManifest(releaseId, { sourceRevision, imageId, architecture });
  console.log(JSON.stringify({ kind: 'machine-release-manifest-created', ...receipt, activated: false }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-release-manifest-failed' }));
  process.exitCode = 78;
}
