import { parseSuccessorHandoffArguments } from './successor/MachineSuccessorIntent.js';
import { runMachineOperatorUnit } from './systemd/MachineOperatorUnit.js';
try {
  const args = process.argv.slice(2), request = parseSuccessorHandoffArguments(args);
  await runMachineOperatorUnit('successor-handoff', request.successorId, args);
} catch {
  console.error(JSON.stringify({ kind: 'machine-successor-handoff-launch-failed' }));
  process.exitCode = 78;
}
