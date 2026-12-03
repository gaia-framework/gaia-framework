import { parseQuarantineArguments } from './quarantine/MachineQuarantineIntent.js';
import { MachineQuarantineFiles } from './quarantine/MachineQuarantineFiles.js';
import { MachineQuarantineCoordinator } from './quarantine/MachineQuarantineCoordinator.js';
import { LinuxMachineQuarantinePlatform } from './quarantine/LinuxMachineQuarantinePlatform.js';
try {
  const request = parseQuarantineArguments(process.argv.slice(2));
  const result = await new MachineQuarantineCoordinator(new LinuxMachineQuarantinePlatform(request.installationId), new MachineQuarantineFiles()).execute(request);
  console.log(JSON.stringify({ kind: 'machine-quarantine-terminal-recorded', ...result, disposition: 'abandoned_outcome_unknown' }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-quarantine-failed' }));
  process.exitCode = 78;
}
