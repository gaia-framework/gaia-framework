import { installMachineAgentRelease } from './installation/MachineReleaseInstallation.js';

try {
  if (process.argv.length === 4 && process.argv[2] === '--compose-update') {
    const { parseMachineComposeUpdateRequest, updateMachineComposeImage } = await import('./installation/MachineComposeImageAdmission.js');
    const { readPublisherFile } = await import('./publishing/MachinePublisherPolicy.js');
    const raw = await readPublisherFile(process.argv[3], 16_384);
    console.log(JSON.stringify(await updateMachineComposeImage(parseMachineComposeUpdateRequest(raw.raw.toString('utf8')))));
  } else {
    if (process.argv.length !== 4) throw new Error('Invalid operator arguments');
    const receipt = await installMachineAgentRelease(process.argv[2], process.argv[3]);
    console.log(JSON.stringify({ kind: 'machine-release-installed', ...receipt }));
  }
} catch {
  // Preparation can precede a failed completion: inspect retained files before retrying.
  console.error(JSON.stringify({ kind: 'machine-release-installation-failed' }));
  process.exitCode = 78;
}
