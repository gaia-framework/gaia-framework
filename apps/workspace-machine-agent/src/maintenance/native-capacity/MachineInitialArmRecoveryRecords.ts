import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { NativeInitialArmDispositionSchema, NativeInitialDispositionCompletionSchema, nativeInitialDispositionDigest, activeCapacityValueDigest,
  type NativeInitialArmDisposition, type NativeInitialDispositionCompletion } from '@gaia-framework/workspace-machine-protocol';
import { MachineQuarantineStorage } from '../quarantine/MachineQuarantineStorage.js';
import { parseMachineServiceInstallation } from '../MachineServiceInstallation.js';
import { parseMachineAgentConfig, machineAgentConfigDigest } from '../../config/MachineAgentConfig.js';
import { parseInstalledMachineRelease } from '../../release/InstalledMachineRelease.js';

export const INITIAL_ARM_RECOVERY_INPUT = '/etc/gaia/workspace-machine-agent';
export interface InitialArmRecoveryIntent { version: 1; profile: 'gaia-initial-arm-recovery-intent-v1'; disposition: NativeInitialArmDisposition }
export interface InitialArmRecoveryLocalCompletion {
  version: 1; profile: 'gaia-initial-arm-recovery-local-v1'; recoveryId: string; dispositionSha256: string;
  selectionSha256: string; serviceSha256: string; nativePreparationSha256: string;
}
export interface InitialArmRecoveryAcknowledgement {
  version: 1; profile: 'gaia-initial-arm-recovery-acknowledged-v1'; recoveryId: string;
  dispositionSha256: string; completion: NativeInitialDispositionCompletion;
}
export const initialArmRecoveryBytes = (value: object): string => JSON.stringify(value) + '\n';
export const initialArmRecoverySha256 = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');

export function parseInitialArmRecoveryIntent(text: string): InitialArmRecoveryIntent {
  const value = object(text, ['version', 'profile', 'disposition']);
  if (value.version !== 1 || value.profile !== 'gaia-initial-arm-recovery-intent-v1') unavailable();
  return { version: 1, profile: value.profile, disposition: NativeInitialArmDispositionSchema.parse(value.disposition) };
}

export function parseInitialArmRecoveryLocal(text: string): InitialArmRecoveryLocalCompletion {
  const row = object(text, ['version', 'profile', 'recoveryId', 'dispositionSha256', 'selectionSha256', 'serviceSha256', 'nativePreparationSha256']);
  if (row.version !== 1 || row.profile !== 'gaia-initial-arm-recovery-local-v1'
    || typeof row.recoveryId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.recoveryId)) unavailable();
  for (const key of ['dispositionSha256', 'selectionSha256', 'serviceSha256', 'nativePreparationSha256']) {
    if (typeof row[key] !== 'string' || !/^[a-f0-9]{64}$/.test(row[key])) unavailable();
  }
  return row as unknown as InitialArmRecoveryLocalCompletion;
}

/** Reads trusted protected product history. A local completion alone never clears admission:
 * the exact backend response must have been received and durably acknowledged as well. */
export async function completedInitialArmRecovery(directory = INITIAL_ARM_RECOVERY_INPUT) {
  const files = new MachineQuarantineStorage(), intentBytes = await optional(files, join(directory, 'initial-arm-recovery.json'));
  if (intentBytes === undefined) return undefined;
  const intent = parseInitialArmRecoveryIntent(intentBytes), disposition = intent.disposition, id = disposition.recoveryId;
  const localBytes = await files.read(join(directory, 'initial-arm-recovery', id + '.local.json'));
  const local = parseInitialArmRecoveryLocal(localBytes), dispositionSha256 = nativeInitialDispositionDigest(disposition);
  const ack = object(await files.read(join(directory, 'initial-arm-recovery', id + '.acknowledged.json')),
    ['version', 'profile', 'recoveryId', 'dispositionSha256', 'completion']);
  const completion = NativeInitialDispositionCompletionSchema.parse(ack.completion);
  if (local.recoveryId !== id || local.dispositionSha256 !== dispositionSha256 || ack.version !== 1
    || ack.profile !== 'gaia-initial-arm-recovery-acknowledged-v1' || ack.recoveryId !== id || ack.dispositionSha256 !== dispositionSha256
    || completion.localCompletionSha256 !== initialArmRecoverySha256(localBytes)
    || completion.selectionSha256 !== local.selectionSha256 || completion.serviceSha256 !== local.serviceSha256) unavailable();
  const configBytes = await files.read(join(directory, 'config.json')), config = parseMachineAgentConfig(configBytes);
  const serviceBytes = await files.read(join(directory, 'service.json')), service = parseMachineServiceInstallation(serviceBytes);
  const selectionBytes = await files.read(join(directory, 'release.json')), selected = parseInstalledMachineRelease(selectionBytes);
  if (initialArmRecoverySha256(configBytes) !== disposition.next.configurationSha256
    || machineAgentConfigDigest(config) !== disposition.next.configDigest || config.nativeCapacityPolicySha256 !== disposition.next.nativePolicySha256
    || initialArmRecoverySha256(serviceBytes) !== local.serviceSha256 || service.configurationSha256 !== disposition.next.configurationSha256
    || service.installationId !== disposition.original.arm.nativeBirth.installationId
    || activeCapacityValueDigest(service.assignment) !== activeCapacityValueDigest(disposition.assignment)
    || initialArmRecoverySha256(service.publicKey) !== disposition.machineIdentity.publicKeySha256
    || service.bootstrapAuthoritySha256 !== disposition.previous.bootstrapSha256
    || initialArmRecoverySha256(selectionBytes) !== local.selectionSha256 || selected.releaseId !== disposition.next.releaseId
    || selected.manifestSha256 !== disposition.next.manifestSha256
    || initialArmRecoverySha256(await files.read(join(directory, 'native-capacity.json'))) !== disposition.next.nativePolicySha256
    || initialArmRecoverySha256(await files.read(join(directory, 'native-capacity-prepared.json'))) !== local.nativePreparationSha256) unavailable();

  return { disposition, local, completion };
}

export async function assertCompletedInitialArmRecovery(disposition: NativeInitialArmDisposition): Promise<void> {
  const current = await completedInitialArmRecovery();
  if (!current || nativeInitialDispositionDigest(current.disposition) !== nativeInitialDispositionDigest(disposition)) unavailable();
}

export async function assertNoInitialArmRecoveryPending(directory: string): Promise<void> {
  await completedInitialArmRecovery(directory);
}

async function optional(files: MachineQuarantineStorage, path: string): Promise<string | undefined> {
  try { return await files.read(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
    return undefined;
  }
  throw error;
  }
}

function object(text: string, fields: string[]): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort(compareOrdinalStrings).join(',') !== fields.sort(compareOrdinalStrings).join(',')) unavailable();
  return value as Record<string, unknown>;
}

function unavailable(): never { throw new Error('Initial native arm recovery is incomplete or changed'); }
