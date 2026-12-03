import { join } from 'node:path';
import { OperatorConfigurationFiles } from '../../config/OperatorConfigurationFiles.js';
import { nativeProviderFixtureInput } from './NativeProviderFixtureInput.js';
import { MachineIdentity } from '../../identity/MachineIdentity.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { ExclusiveAgentProcessLock } from '../../process/ExclusiveAgentProcessLock.js';
import { OperationJournal } from '../../operations/OperationJournal.js';
import { MachineConnection } from '../../transport/MachineConnection.js';
import { RetainedDataDisk, type RetainedDataDiskConfig } from '../../storage/RetainedDataDisk.js';
import { ManagedWorkspaceStorage } from '../../storage/ManagedWorkspaceStorage.js';
import { DockerMachinePreflight, type MachineImagePolicy } from '../../infrastructure/docker/DockerMachinePreflight.js';
import { DockerWorkspaceRuntime } from '../../infrastructure/docker/DockerWorkspaceRuntime.js';
import { createLocalMachineDockerClient } from '../../infrastructure/docker/createLocalMachineDockerClient.js';
import { ProtectedWorkspaceStore } from '../../workspaces/ProtectedWorkspaceStore.js';
import { MachineWorkspaceLifecycle } from '../../workspaces/MachineWorkspaceLifecycle.js';
import type { MachineWorkspaceCapacity } from '../../workspaces/WorkspaceLifecycleContracts.js';

if (process.env.GAIA_MACHINE_PROVIDER_FIXTURE !== 'true' || process.platform !== 'linux' || process.getuid?.() !== 0) {
  throw new Error('The native provider fixture requires explicit root-owned Linux qualification');
}
const { attempt, directory } = nativeProviderFixtureInput(process.argv.slice(2));
const files = new OperatorConfigurationFiles(directory);
const config = JSON.parse(await files.configuration()) as {
  endpoint: string; caPem: string; disk: RetainedDataDiskConfig; images: MachineImagePolicy; capacity: MachineWorkspaceCapacity;
};
const lock = await ExclusiveAgentProcessLock.acquire(new ProtectedStateDirectory('/run/gaia-workspace-machine-agent'));
let connection: MachineConnection | undefined;
let finish!: () => void;
const stopped = new Promise<void>(resolve => { finish = resolve; });
process.once('SIGTERM', finish); process.once('SIGINT', finish);
try {
  const disk = new RetainedDataDisk(config.disk); await disk.verify();
  const state = new ProtectedStateDirectory(join(config.disk.mountpoint, 'provider-fixtures', attempt, 'agent-state'));
  const identity = await MachineIdentity.loadOrCreate(state), docker = createLocalMachineDockerClient();
  const preflight = new DockerMachinePreflight(docker, disk, config.images);
  const observed = await preflight.inspect({ supervisor: config.images.allowed.supervisor[0], workload: config.images.allowed.workload[0] });
  if (config.capacity.cpuMillis > observed.physicalCapacity.cpuMillis || config.capacity.memoryBytes > observed.physicalCapacity.memoryBytes) throw new Error('Fixture capacity exceeds its machine');
  const runtime = new DockerWorkspaceRuntime(docker, preflight, new ManagedWorkspaceStorage(disk), state, { machineId: identity.machineId });
  const lifecycle = new MachineWorkspaceLifecycle(new OperationJournal(state), new ProtectedWorkspaceStore(state), runtime, config.capacity);
  connection = new MachineConnection({ endpoint: config.endpoint, ca: config.caPem, identity, state,
    enrollmentToken: () => files.enrollmentToken(),
    onAuthorized: () => files.removeEnrollmentToken(),
    capacity: async () => {
      try { await disk.verify(); const capacity = await lifecycle.available();
        return { availableCpuMillis: capacity.cpuMillis, availableMemoryBytes: capacity.memoryBytes, storageReady: true };
      } catch { return { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false }; }
    },
    operation: (operation, assignment, authority) => lifecycle.execute(operation, assignment, authority),
    onState: status => {
      console.log(JSON.stringify({ kind: 'native-provider-agent', status, machineId: identity.machineId }));
      if (status === 'unauthorized' || status === 'revoked') { process.exitCode = 78; finish(); }
    },
  });
  await connection.start(); await stopped;
} finally {
  await connection?.stopAndDrain(); await lock.release();
  process.removeListener('SIGTERM', finish); process.removeListener('SIGINT', finish);
}
