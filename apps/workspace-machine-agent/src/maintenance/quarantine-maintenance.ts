import { parseQuarantineArguments } from './quarantine/MachineQuarantineIntent.js';
import { runMachineOperatorUnit } from './systemd/MachineOperatorUnit.js';
try {
  const args = process.argv.slice(2), request = parseQuarantineArguments(args);
  await runMachineOperatorUnit('quarantine', request.installationId, args);
} catch {
  console.error(JSON.stringify({ kind: 'machine-quarantine-operator-launch-failed' }));
  process.exitCode = 78;
}
