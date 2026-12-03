import { MachineMaintenanceCoordinator } from './activation/MachineMaintenanceCoordinator.js';
import { MachineMaintenanceFiles } from './activation/MachineMaintenanceFiles.js';
import { parseMaintenanceArguments } from './activation/MachineMaintenanceIntent.js';
import { LinuxMachineMaintenancePlatform } from './activation/LinuxMachineMaintenancePlatform.js';

try {
  const request = parseMaintenanceArguments(process.argv.slice(2));
  const platform = await LinuxMachineMaintenancePlatform.fromOperatorConfiguration();
  const result = await new MachineMaintenanceCoordinator(platform, new MachineMaintenanceFiles()).execute(request);
  console.log(JSON.stringify({ kind: 'machine-service-maintenance-completed', ...result }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-service-maintenance-failed' }));
  process.exitCode = 78;
}
