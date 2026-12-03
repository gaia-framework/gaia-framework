import { MachineSuccessorCoordinator } from './successor/MachineSuccessorCoordinator.js';
import { MachineSuccessorFiles } from './successor/MachineSuccessorFiles.js';
import { LinuxMachineSuccessorPlatform } from './successor/LinuxMachineSuccessorPlatform.js';
import { parseSuccessorPreparationArguments } from './successor/MachineSuccessorIntent.js';
try {
  const request = parseSuccessorPreparationArguments(process.argv.slice(2));
  const result = await new MachineSuccessorCoordinator(new LinuxMachineSuccessorPlatform(), new MachineSuccessorFiles()).prepare(request);
  console.log(JSON.stringify({ kind: 'machine-successor-prepared', ...result, admissionAllowed: false }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-successor-preparation-failed' }));
  process.exitCode = 78;
}
