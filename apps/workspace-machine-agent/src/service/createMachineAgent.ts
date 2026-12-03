import { WorkspacePerformanceSampler } from '../workspaces/WorkspacePerformanceSampler.js';
import { createHash } from 'node:crypto';
import { MachineInitialNativeConnection } from '../transport/MachineInitialNativeConnection.js';
import { NativeActiveMachineCapacityCoordinator } from '../workspaces/native-capacity/NativeClosedMachineCapacityReconciliation.js';
import { withOriginalLinuxMachineCapacityConfinement } from '../workspaces/LinuxMachineCapacityConfinement.js';
import { assertMaintenanceStartupAllowed } from '../maintenance/activation/MachineMaintenanceStartup.js';
import { parseMachineServiceInstallation } from '../maintenance/MachineServiceInstallation.js';
import { MachineIdentity } from '../identity/MachineIdentity.js';
import { DockerMachinePreflight } from '../infrastructure/docker/DockerMachinePreflight.js';
import { DockerWorkspaceRuntime } from '../infrastructure/docker/DockerWorkspaceRuntime.js';
import { createLocalMachineDockerClient } from '../infrastructure/docker/createLocalMachineDockerClient.js';
import { OperationJournal } from '../operations/OperationJournal.js';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { ManagedWorkspaceStorage } from '../storage/ManagedWorkspaceStorage.js';
import { RetainedDataDisk } from '../storage/RetainedDataDisk.js';
import { MachineConnection, type MachineConnectionOptions, type MachineManagementConnection } from '../transport/MachineConnection.js';
import { MachineWorkspaceLifecycle } from '../workspaces/MachineWorkspaceLifecycle.js';
import { ProtectedWorkspaceStore } from '../workspaces/ProtectedWorkspaceStore.js';
import { machineAgentConfigDigest, machineStatePath, parseMachineAgentConfig, type MachineAgentConfig } from '../config/MachineAgentConfig.js';
import type { OperatorConfigurationFiles } from '../config/OperatorConfigurationFiles.js';
import { MachineOperationGate } from '../process/MachineOperationGate.js';
import type { MachineSuccessorAdmission } from '../maintenance/successor/MachineSuccessorAdmission.js';
import { machineAgentWork } from './machineAgentWork.js';
import { MachineCapacityAdmission } from '../workspaces/capacity/MachineCapacityAdmission.js';

/** Optional Linux-machine composition. The existing local Docker provider never calls this. */
export async function createMachineAgent(config: MachineAgentConfig, files: OperatorConfigurationFiles,
  onState: NonNullable<MachineConnectionOptions['onState']>, admission?: MachineSuccessorAdmission): Promise<MachineManagementConnection> {
  const { disk, docker, preflight } = await preflightMachineAgent(config);
  const state = new ProtectedStateDirectory(machineStatePath(config));
  if (config.nativeCapacityPolicySha256 && admission) throw new Error('Initial native capacity cannot enter successor maintenance');
  const identity = config.nativeCapacityPolicySha256 || admission ? await MachineIdentity.loadExisting(state) : await MachineIdentity.loadOrCreate(state);
  const runtime = new DockerWorkspaceRuntime(docker, preflight, new ManagedWorkspaceStorage(disk), state, { machineId: identity.machineId, guiDelivery: config.guiDelivery });
  const capacityAdmission = new MachineCapacityAdmission(state, { machineId: identity.machineId,
    configDigest: machineAgentConfigDigest(config), total: config.capacity,
    ...(config.nativeCapacityPolicySha256 === undefined ? {} : { nativeCapacityPolicySha256: config.nativeCapacityPolicySha256 }) });
  const store = new ProtectedWorkspaceStore(state);
  const lifecycle = new MachineWorkspaceLifecycle(new OperationJournal(state), store, runtime, config.capacity, capacityAdmission);
  const operations = new MachineOperationGate(undefined, admission);
  if (config.nativeCapacityPolicySha256 !== undefined) {
    const revalidateStartup = async () => {
      if (await assertMaintenanceStartupAllowed()) throw new Error('Initial native startup cannot adopt successor authority');
      const rawConfiguration = await files.configuration();
      if (machineAgentConfigDigest(parseMachineAgentConfig(rawConfiguration)) !== machineAgentConfigDigest(config)) throw new Error('Original native configuration changed');
      const service = parseMachineServiceInstallation(await files.serviceInstallation());
      if (service.version !== 1 || service.assignment.machineId !== identity.machineId || service.publicKey !== identity.publicKey
        || service.configurationSha256 !== createHash('sha256').update(rawConfiguration).digest('hex')
        || await files.enrollmentToken() !== undefined || await identity.pendingRotation()) throw new Error('Existing verified ordinary native installation required');
    };
    await revalidateStartup();
    await withOriginalLinuxMachineCapacityConfinement(async () => {});
    return new MachineInitialNativeConnection({ endpoint: config.endpoint, ca: config.caPem, state, identity,
      pendingCapacityPolicyHandoff: config.pendingCapacityPolicyHandoff, revalidateStartup,
      activeCapacity: new NativeActiveMachineCapacityCoordinator(operations, lifecycle), onState,
      ...machineAgentWork(operations, disk, lifecycle) });
  }
  const performance = new WorkspacePerformanceSampler(store, workspace => runtime.performanceCounters(workspace));

  return new MachineConnection({ workspacePerformance: assignment => performance.snapshot(assignment), endpoint: config.endpoint, ca: config.caPem, state, identity,
    pendingCapacityPolicyHandoff: config.pendingCapacityPolicyHandoff,
    enrollmentToken: () => files.enrollmentToken(), onAuthorized: () => files.removeEnrollmentToken(), onState,
    ...machineAgentWork(operations, disk, lifecycle),
  });
}

export async function preflightMachineAgent(config: MachineAgentConfig) {
  const disk = new RetainedDataDisk(config.disk);
  await disk.verify(); // Do not create private identity on an absent/incorrect data disk.
  await new ManagedWorkspaceStorage(disk).verify();
  const docker = createLocalMachineDockerClient();
  const preflight = new DockerMachinePreflight(docker, disk, config.images, config.guiDelivery);
  const observation = await preflight.inspect({ supervisor: config.images.allowed.supervisor[0], workload: config.images.allowed.workload[0] });
  if (config.capacity.cpuMillis > observation.physicalCapacity.cpuMillis || config.capacity.memoryBytes > observation.physicalCapacity.memoryBytes) {
    throw new Error('Configured machine capacity exceeds physical capacity');
  }

  return { disk, docker, preflight, observation };
}
