import type { MachineAgentReleaseManifest } from '../release/manifest/MachineAgentReleaseManifest.js';
import { digest } from '../release/manifest/MachineReleaseInventory.js';

export const MAINTENANCE_CAPABILITY_PATH = 'apps/workspace-machine-agent/deploy/maintenance-contract.json';
export const MAINTENANCE_CONTRACT = '{"version":1,"operationGate":1,"pendingIntent":1,"startupTicket":1,"authorizationReceipt":0,"privatePendingCatalog":1,"containerCatalogMount":1,"liveAuthorizer":1,"quarantineIntent":1,"quarantineDropIn":1,"nativeSuccessorPreparation":1,"nativeSuccessorHandoff":1,"successorInvocationAdmission":1,"explicitSuccessorRestart":1}\n';

/** Installed v1 agents look up these flat module names before admitting a replacement release. */
export const maintenanceModules = {
  activation: [
    'MachineMaintenanceStartup',
    'MachineMaintenanceFiles',
    'MachineMaintenanceCatalog',
    'MachineMaintenancePendingError',
    'MachineMaintenanceAuthorizer',
  ],
  quarantine: [
    'MachineQuarantineIntent',
    'MachineQuarantineFiles',
    'MachineQuarantineCoordinator',
    'LinuxMachineQuarantinePlatform',
    'LinuxMachineUnitQuarantine',
    'MachineQuarantineAuthorizer',
    'MachineQuarantineStorage',
    'MachineQuarantineDropIn',
  ],
  successor: [
    'MachineSuccessorIntent',
    'MachineSuccessorRecords',
    'MachineSuccessorHistory',
    'MachineSuccessorFiles',
    'MachineSuccessorCoordinator',
    'MachineSuccessorAuthorizer',
    'MachineSuccessorAdmission',
    'MachineNativeSuccessorAdmission',
    'MachineNativeRecipient',
    'MachineSuccessorCatalog',
    'MachineSuccessorPayload',
    'MachineSuccessorAuthority',
    'LinuxMachineSuccessorPlatform',
  ],
} as const;

const requiredEntrypoints = [
  'process/MachineOperationGate.js',
  'service/runMachineAgent.js',
  'maintenance/quarantine-service.js',
  'maintenance/quarantine-maintenance.js',
  'maintenance/prepare-successor.js',
  'maintenance/prepare-successor-service.js',
  'maintenance/handoff-successor.js',
  'maintenance/handoff-successor-service.js',
  'service/createMachineAgent.js',
  'service/machineAgentWork.js',
  'release/InstalledMachineRelease.js',
  'release/verifyMachineAgentRelease.js',
];

export function maintenanceModuleExport(directory: string, name: string): string {
  return `export * from './${directory}/${name}.js';\n`;
}

/** A declaration in an independently trusted, fully verified manifest, not publisher authentication. */
export function assertMaintenanceCompatible(manifest: MachineAgentReleaseManifest): void {
  const contract = manifest.entries.find(entry => entry.path === MAINTENANCE_CAPABILITY_PATH);
  if (contract?.kind !== 'file' || contract.bytes !== Buffer.byteLength(MAINTENANCE_CONTRACT)
    || contract.sha256 !== digest(MAINTENANCE_CONTRACT)) throw new Error('Machine bundle does not declare this maintenance contract');

  const base = 'apps/workspace-machine-agent/dist/';
  const files = new Map(manifest.entries.filter(entry => entry.kind === 'file').map(entry => [entry.path, entry]));
  if (requiredEntrypoints.some(path => !files.has(base + path))) {
    throw new Error('Machine maintenance tool set is incomplete');
  }

  for (const [directory, names] of Object.entries(maintenanceModules)) {
    for (const name of names) {
      const entry = files.get(base + 'maintenance/' + name + '.js');
      if (!entry) throw new Error('Machine maintenance tool set is incomplete');

      // Historical releases contain the implementation at the original path.
      // The compatibility export in a newer bundle must have its signed implementation too.
      if (entry.sha256 === digest(maintenanceModuleExport(directory, name))
        && !files.has(base + 'maintenance/' + directory + '/' + name + '.js')) {
        throw new Error('Machine maintenance tool set is incomplete');
      }
    }
  }
}
