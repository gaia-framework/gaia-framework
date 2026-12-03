import { parseMaintenanceArguments } from './activation/MachineMaintenanceIntent.js';
import { runMachineOperatorUnit } from './systemd/MachineOperatorUnit.js';

try {
  const args = process.argv.slice(2), request = parseMaintenanceArguments(args);
  await runMachineOperatorUnit('maintenance', request.installationId, args);
} catch {
  console.error(JSON.stringify({ kind: 'machine-maintenance-operator-launch-failed' }));
  process.exitCode = 78;
}
