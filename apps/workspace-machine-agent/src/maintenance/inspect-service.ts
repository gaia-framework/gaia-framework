import { LinuxMachineInspectionPlatform } from './inspection/LinuxMachineInspectionPlatform.js';
import { MachineMaintenanceFiles } from './activation/MachineMaintenanceFiles.js';
import { MachineMaintenanceInspection, parseInspectionArguments } from './inspection/MachineMaintenanceInspection.js';

try {
  const request = parseInspectionArguments(process.argv.slice(2));
  const result = await new MachineMaintenanceInspection(new LinuxMachineInspectionPlatform(), new MachineMaintenanceFiles()).execute(request);
  console.log(JSON.stringify({ kind: 'machine-maintenance-inspection-recorded', ...result, resolutionAllowed: false }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-maintenance-inspection-failed' }));
  process.exitCode = 78;
}
