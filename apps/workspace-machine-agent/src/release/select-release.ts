import { selectInstalledMachineRelease } from './installation/selectInstalledMachineRelease.js';

try {
  if (process.argv.length !== 5) throw new Error('Invalid operator arguments');
  const [releaseId, manifestSha256, expected] = process.argv.slice(2);
  const receipt = await selectInstalledMachineRelease({ version: 1, releaseId, manifestSha256 }, expected === 'absent' ? null : expected);
  console.log(JSON.stringify({ kind: 'machine-release-selection-committed', ...receipt }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-release-selection-failed' }));
  process.exitCode = 78;
}
