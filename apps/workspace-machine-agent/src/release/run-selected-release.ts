import { launchInstalledMachineAgent } from './InstalledMachineRelease.js';

try { await launchInstalledMachineAgent(); }
catch {
  console.error(JSON.stringify({ kind: 'machine-release-launch-failed' }));
  process.exitCode = 78;
}
