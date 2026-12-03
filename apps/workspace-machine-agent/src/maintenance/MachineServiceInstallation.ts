import { MachineAssignmentSchema, type MachineAssignment } from '@gaia-framework/workspace-machine-protocol';
import { assertMachineReleaseId } from '../release/installation/MachineReleaseStaging.js';
import { checksum } from './activation/MachineMaintenanceIntent.js';

export interface MachineServiceInstallation {
  version: 1;
  installationId: string;
  assignment: MachineAssignment;
  publicKey: string;
  configurationSha256: string;
  bootstrapAuthoritySha256: string;
}

/** Provisioned by a trusted local operator; no automatic adoption of an existing service/identity. */
export function parseMachineServiceInstallation(text: string): MachineServiceInstallation {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
    const record = value as Record<string, unknown>;
    if (Object.keys(record).length !== 6 || record.version !== 1 || typeof record.installationId !== 'string'
      || typeof record.publicKey !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(record.publicKey)) invalid();
    assertMachineReleaseId(record.installationId);
    return { version: 1, installationId: record.installationId, assignment: MachineAssignmentSchema.parse(record.assignment),
      publicKey: record.publicKey, configurationSha256: checksum(record.configurationSha256),
      bootstrapAuthoritySha256: checksum(record.bootstrapAuthoritySha256) };
  } catch { invalid(); }
}

function invalid(): never { throw new Error('Machine service installation authority is invalid'); }
