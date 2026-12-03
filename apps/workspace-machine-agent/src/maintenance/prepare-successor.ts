import { parseSuccessorPreparationArguments } from './successor/MachineSuccessorIntent.js';
import { runMachineOperatorUnit } from './systemd/MachineOperatorUnit.js';
try {
  const args = process.argv.slice(2), request = parseSuccessorPreparationArguments(args);
  await runMachineOperatorUnit('successor-preparation', request.predecessorId, args);
} catch {
  console.error(JSON.stringify({ kind: 'machine-successor-preparation-launch-failed' }));
  process.exitCode = 78;
}
