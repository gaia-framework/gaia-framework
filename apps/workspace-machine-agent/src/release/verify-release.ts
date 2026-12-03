import { verifyMachineAgentRelease } from './verifyMachineAgentRelease.js';

try {
  if (process.argv.length !== 4) throw new Error('Release verification requires a release identity and trusted manifest digest');
  const manifest = await verifyMachineAgentRelease(process.argv[2], process.argv[3]);
  console.log(JSON.stringify({ kind: 'machine-release-verified', sourceRevision: manifest.sourceRevision,
    imageId: manifest.imageId, architecture: manifest.architecture, entries: manifest.entries.length, activated: false }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-release-verification-failed' }));
  process.exitCode = 78;
}
