import { runMachineAgent } from './service/runMachineAgent.js';

try { await runMachineAgent(); }
catch {
  // Configuration/transport errors can contain private input. Never forward their raw messages.
  console.error(JSON.stringify({ kind: 'machine-agent-startup-failed' }));
  process.exitCode = 78;
}
