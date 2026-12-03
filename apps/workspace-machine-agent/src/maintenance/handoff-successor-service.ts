import { MachineSuccessorCoordinator } from './successor/MachineSuccessorCoordinator.js';
import { MachineSuccessorFiles } from './successor/MachineSuccessorFiles.js';
import { LinuxMachineSuccessorPlatform } from './successor/LinuxMachineSuccessorPlatform.js';
import { parseSuccessorHandoffArguments } from './successor/MachineSuccessorIntent.js';
try {
  const request = parseSuccessorHandoffArguments(process.argv.slice(2));
  const result = await new MachineSuccessorCoordinator(new LinuxMachineSuccessorPlatform(), new MachineSuccessorFiles()).handoff(request);
  console.log(JSON.stringify({ kind: 'machine-successor-handoff-completed', successorId: request.successorId,
    operationId: result.operationId, completionSha256: result.completionSha256 }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-successor-handoff-failed' }));
  process.exitCode = 78;
}
