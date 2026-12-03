import { replaceMachineAgentBootstrap } from './bootstrap/MachineBootstrapReplacement.js';

try {
  if (process.argv.length !== 5) throw new Error('Invalid operator arguments');
  const receipt = await replaceMachineAgentBootstrap(process.argv[2], process.argv[3], process.argv[4]);
  console.log(JSON.stringify({ kind: 'machine-bootstrap-replaced', ...receipt }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-bootstrap-replacement-failed' }));
  process.exitCode = 78;
}
