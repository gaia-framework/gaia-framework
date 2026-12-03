import { parseInspectionArguments } from './inspection/MachineMaintenanceInspection.js';
import { runMachineOperatorUnit } from './systemd/MachineOperatorUnit.js';

try {
  const args = process.argv.slice(2), request = parseInspectionArguments(args);
  await runMachineOperatorUnit('inspection', request.installationId, args);
} catch {
  console.error(JSON.stringify({ kind: 'machine-inspection-operator-launch-failed' }));
  process.exitCode = 78;
}
