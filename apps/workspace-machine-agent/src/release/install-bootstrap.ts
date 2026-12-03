import { installMachineAgentBootstrap } from './bootstrap/MachineBootstrapInstallation.js';

try {
  if (process.argv.length !== 4) throw new Error('Invalid operator arguments');
  const receipt = await installMachineAgentBootstrap(process.argv[2], process.argv[3]);
  console.log(JSON.stringify({ kind: 'machine-bootstrap-installed', ...receipt }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-bootstrap-installation-failed' }));
  process.exitCode = 78;
}
