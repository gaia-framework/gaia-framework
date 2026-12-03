import { parseMachineAgentConfig } from '../config/MachineAgentConfig.js';
import { OperatorConfigurationFiles } from '../config/OperatorConfigurationFiles.js';
import { ExclusiveAgentProcessLock } from '../process/ExclusiveAgentProcessLock.js';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import type { MachineConnectionOptions, MachineManagementConnection } from '../transport/MachineConnection.js';
import { createMachineAgent, preflightMachineAgent } from './createMachineAgent.js';
import { assertMaintenanceStartupAllowed } from '../maintenance/activation/MachineMaintenanceStartup.js';
import { assertMachineMaintenanceHostView } from '../maintenance/activation/MachineMaintenanceCatalog.js';

export async function runMachineAgent(): Promise<void> {
  assertRuntime();
  const check = process.argv.length === 3 && process.argv[2] === '--check';
  if (process.argv.length !== 2 && !check) throw new Error('Only --check is accepted; configuration paths are fixed');
  await assertMachineMaintenanceHostView();
  await assertMaintenanceStartupAllowed();
  const lock = await ExclusiveAgentProcessLock.acquire(new ProtectedStateDirectory('/run/gaia-workspace-machine-agent'));
  try {
    const admission = await assertMaintenanceStartupAllowed();
    const files = new OperatorConfigurationFiles('/etc/gaia/workspace-machine-agent');
    const config = parseMachineAgentConfig(await files.configuration());
    if (check) {
      const { observation } = await preflightMachineAgent(config);
      console.log(JSON.stringify({ kind: 'machine-preflight', ...observation }));
      return;
    }
    await serveMachineConnection(onState => createMachineAgent(config, files, onState, admission));
  } finally { await lock.release(); }
}

export async function serveMachineConnection(
  createConnection: (onState: NonNullable<MachineConnectionOptions['onState']>) => Promise<MachineManagementConnection>,
): Promise<void> {
  let connection: MachineManagementConnection | undefined;
  let stopRequested = false;
  let resolveStopped!: () => void;
  const stopped = new Promise<void>(resolve => { resolveStopped = resolve; });
  const finish = () => {
    stopRequested = true;
    connection?.stop();
    resolveStopped();
  };
  const rotate = () => { void connection?.requestKeyRotation().catch(() => logState('rotation_unavailable')); };
  process.once('SIGTERM', finish);
  process.once('SIGINT', finish);
  process.on('SIGUSR1', rotate);
  try {
    connection = await createConnection(status => {
      logState(status);
      if (status === 'unauthorized' || status === 'revoked' || status === 'activation_expired' || status === 'recovery_required') {
        process.exitCode = 78;
        finish();
      }
    });
    if (!stopRequested) await connection.start();
    await stopped;
  } finally {
    try {
      await connection?.stopAndDrain();
      logState('stopped');
    } finally {
      process.removeListener('SIGTERM', finish);
      process.removeListener('SIGINT', finish);
      process.removeListener('SIGUSR1', rotate);
    }
  }
}

function assertRuntime(): void {
  if (process.platform !== 'linux' || process.getuid?.() !== 0 || !['x64', 'arm64'].includes(process.arch)
    || Number(process.versions.node.split('.')[0]) !== 24) throw new Error('Installed machine agent requires root-owned Linux and Node 24');
}

function logState(status: string): void { console.log(JSON.stringify({ kind: 'machine-agent-state', status })); }
