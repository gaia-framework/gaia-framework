import { readFile } from 'node:fs/promises';
import { MachineIdentity } from '../identity/MachineIdentity.js';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { OperationJournal } from '../operations/OperationJournal.js';
import { MachineConnection } from '../transport/MachineConnection.js';
import { RetainedDataDisk, type RetainedDataDiskConfig } from '../storage/RetainedDataDisk.js';
import { ManagedWorkspaceStorage } from '../storage/ManagedWorkspaceStorage.js';
import { DockerMachinePreflight, type MachineImagePolicy } from '../infrastructure/docker/DockerMachinePreflight.js';
import { DockerWorkspaceRuntime } from '../infrastructure/docker/DockerWorkspaceRuntime.js';
import { createLocalMachineDockerClient } from '../infrastructure/docker/createLocalMachineDockerClient.js';
import { ProtectedWorkspaceStore } from '../workspaces/ProtectedWorkspaceStore.js';
import { MachineWorkspaceLifecycle } from '../workspaces/MachineWorkspaceLifecycle.js';
import type { MachineWorkspaceCapacity } from '../workspaces/WorkspaceLifecycleContracts.js';

if (process.env.GAIA_MACHINE_LIFECYCLE_FIXTURE !== 'true' || process.platform !== 'linux' || process.getuid?.() !== 0) {
  throw new Error('This native machine lifecycle fixture requires explicit root-owned Linux qualification');
}
const qualificationId = process.argv[2];
if (!qualificationId || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(qualificationId)) {
  throw new Error('The qualification fixture requires a UUID, not a filesystem path');
}
const input = `/var/lib/gaia-machine-qualification/${qualificationId}/input`;
const config = JSON.parse(await readFile(`${input}/config.json`, 'utf8')) as {
  endpoint: string; ca: string; enrollmentToken: string; state: string;
  disk: RetainedDataDiskConfig; images: MachineImagePolicy; capacity: MachineWorkspaceCapacity; supervisorExtraHosts: string[];
};
const disk = new RetainedDataDisk(config.disk), docker = createLocalMachineDockerClient();
await disk.verify(); // Missing data storage must fail before creating even private agent state.
if (config.disk.mountpoint !== '/srv/gaia-data' || config.state !== `/srv/gaia-data/machine-fixtures/${qualificationId}`) {
  throw new Error('Qualification state must remain on its selected retained disk');
}
const state = new ProtectedStateDirectory(config.state), identity = await MachineIdentity.loadOrCreate(state);
const preflight = new DockerMachinePreflight(docker, disk, config.images);
const machine = await preflight.inspect({ supervisor: config.images.allowed.supervisor[0], workload: config.images.allowed.workload[0] });
if (config.capacity.cpuMillis > machine.physicalCapacity.cpuMillis || config.capacity.memoryBytes > machine.physicalCapacity.memoryBytes) {
  throw new Error('Qualification capacity exceeds the observed machine');
}
const runtime = new DockerWorkspaceRuntime(docker, preflight, new ManagedWorkspaceStorage(disk), state,
  { machineId: identity.machineId, supervisorExtraHosts: config.supervisorExtraHosts });
const lifecycle = new MachineWorkspaceLifecycle(new OperationJournal(state), new ProtectedWorkspaceStore(state), runtime, config.capacity);
const connection = new MachineConnection({ endpoint: config.endpoint, ca: config.ca, identity, state,
  enrollmentToken: async () => config.enrollmentToken,
  capacity: async () => {
    try {
      await disk.verify(); const capacity = await lifecycle.available();
      return { availableCpuMillis: capacity.cpuMillis, availableMemoryBytes: capacity.memoryBytes, storageReady: true };
    } catch { return { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false }; }
  },
  operation: (operation, assignment, authority) => lifecycle.execute(operation, assignment, authority),
  onState: status => console.log(JSON.stringify({ kind: 'machine-lifecycle-fixture-state', status, machineId: identity.machineId })),
  reconnectMinMs: 100, reconnectMaxMs: 500,
});
let lastCommand: string | undefined;
const poll = setInterval(() => {
  void (async () => {
    let command: { id: string; action: string };
    try { command = JSON.parse(await readFile(`${input}/command.json`, 'utf8')); } catch { return; }
    if (lastCommand === command.id) return;
    lastCommand = command.id;
    if (command.action === 'rotate') await connection.requestKeyRotation();
    if (command.action === 'stop-agent') stop();
  })().catch(() => console.log(JSON.stringify({ kind: 'machine-lifecycle-fixture-command-rejected' })));
}, 100);
function stop() {
  clearInterval(poll);
  connection.stop();
}
process.once('SIGTERM', stop); process.once('SIGINT', stop);
await connection.start();
