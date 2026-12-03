import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { checksum, maintenanceServiceUnit } from '../activation/MachineMaintenanceIntent.js';
import { exactFields, successorUnavailable, validateSuccessorHandoffRequest, validateSuccessorPreparationRequest,
  type NativeSuccessorRecipient, type SuccessorCompletion, type SuccessorFileIdentity, type SuccessorHandoffIntent,
  type SuccessorPreparationIntent, type SuccessorPreparationReceipt, type SuccessorSnapshot,
  type SuccessorStartupClaim, type SuccessorStartupTicket } from './MachineSuccessorIntent.js';
import type { MaintenanceAuthorizerReference } from '../activation/MachineMaintenanceAuthorizer.js';

export function parseSuccessorPreparation(bytes: string): SuccessorPreparationIntent {
  const value = JSON.parse(bytes) as SuccessorPreparationIntent;
  record(value, 'machine-successor-preparation', ['operationId', 'successorId', 'request', 'snapshot', 'issuer']);
  assertMachineReleaseId(value.operationId);
  assertMachineReleaseId(value.successorId);
  validateSuccessorPreparationRequest(value.request);
  validateSnapshot(value.snapshot);
  validateSuccessorIssuer(value.issuer, 'successor-preparation');
  if (value.successorId === value.request.predecessorId || value.snapshot.terminalSha256 !== value.request.terminalSha256
    || value.snapshot.candidateManifestSha256 !== value.request.manifestSha256) successorUnavailable();

  return value;
}

export function parseSuccessorPrepared(bytes: string): SuccessorPreparationReceipt {
  const value = JSON.parse(bytes) as SuccessorPreparationReceipt;
  record(value, 'machine-successor-prepared', ['preparationSha256', 'successorId', 'successorInput', 'bootstrapAuthoritySha256', 'serviceSha256', 'selectionSha256']);
  assertMachineReleaseId(value.successorId);
  validateFileIdentity(value.successorInput);
  for (const item of [value.preparationSha256, value.bootstrapAuthoritySha256, value.serviceSha256, value.selectionSha256]) checksum(item);
  return value;
}

export function parseSuccessorHandoff(bytes: string): SuccessorHandoffIntent {
  const value = JSON.parse(bytes) as SuccessorHandoffIntent;
  record(value, 'machine-successor-handoff', ['operationId', 'request', 'preparation', 'prepared', 'issuer', 'retainedStateSha256']);
  assertMachineReleaseId(value.operationId);
  validateSuccessorHandoffRequest(value.request);
  checksum(value.retainedStateSha256);
  parseSuccessorPreparation(JSON.stringify(value.preparation));
  parseSuccessorPrepared(JSON.stringify(value.prepared));
  validateSuccessorIssuer(value.issuer, 'successor-handoff');
  if (value.request.successorId !== value.preparation.successorId || value.request.successorId !== value.prepared.successorId
    || value.request.preparationSha256 !== value.prepared.preparationSha256) successorUnavailable();

  return value;
}

export function parseSuccessorTicket(bytes: string): SuccessorStartupTicket {
  const value = JSON.parse(bytes) as SuccessorStartupTicket;
  record(value, 'machine-successor-start', ['operationId', 'intentSha256', 'issuer']);
  assertMachineReleaseId(value.operationId);
  checksum(value.intentSha256);
  validateSuccessorIssuer(value.issuer, 'successor-handoff');
  return value;
}

export function parseSuccessorClaim(bytes: string): SuccessorStartupClaim {
  const value = JSON.parse(bytes) as SuccessorStartupClaim;
  record(value, 'machine-successor-claim', ['operationId', 'ticketSha256', 'recipient']);
  assertMachineReleaseId(value.operationId);
  checksum(value.ticketSha256);
  validateNativeRecipient(value.recipient);
  return value;
}

export function parseSuccessorCompletion(bytes: string): SuccessorCompletion {
  const value = JSON.parse(bytes) as SuccessorCompletion;
  record(value, 'machine-successor-completed', ['operationId', 'intentSha256', 'claimSha256', 'previousCompletionSha256', 'recipient']);
  assertMachineReleaseId(value.operationId);
  checksum(value.intentSha256);
  checksum(value.claimSha256);
  if (value.previousCompletionSha256 !== null) checksum(value.previousCompletionSha256);
  validateNativeRecipient(value.recipient);
  return value;
}

export function validateNativeRecipient(value: NativeSuccessorRecipient): void {
  exactFields(value, ['version', 'installationId', 'pid', 'startTime', 'bootId', 'unit', 'invocationId', 'commandSha256', 'input',
    'configurationSha256', 'serviceSha256', 'selectionSha256', 'bootstrapAuthoritySha256']);
  processReference(value);
  assertMachineReleaseId(value.installationId);
  validateFileIdentity(value.input);
  if (value.unit !== maintenanceServiceUnit(value.installationId)) successorUnavailable();
  for (const item of [value.configurationSha256, value.serviceSha256, value.selectionSha256, value.bootstrapAuthoritySha256]) checksum(item);
}

export function validateSuccessorIssuer(value: MaintenanceAuthorizerReference, role: 'successor-preparation' | 'successor-handoff'): void {
  exactFields(value, ['version', 'pid', 'startTime', 'bootId', 'unit', 'invocationId', 'commandSha256']);
  processReference(value);
  const prefix = 'gaia-machine-' + role + '-';
  if (!value.unit.startsWith(prefix) || !value.unit.endsWith('.service')) successorUnavailable();
  assertMachineReleaseId(value.unit.slice(prefix.length, -'.service'.length));
}

export function validateFileIdentity(value: SuccessorFileIdentity): void {
  exactFields(value, ['device', 'inode']);
  if (typeof value.device !== 'string' || typeof value.inode !== 'string'
    || !/^\d+$/.test(value.device) || !/^[1-9]\d*$/.test(value.inode)) successorUnavailable();
}

function processReference(value: MaintenanceAuthorizerReference | NativeSuccessorRecipient): void {
  if (value.version !== 1 || !Number.isSafeInteger(value.pid) || value.pid < 1) successorUnavailable();
  if (typeof value.startTime !== 'string' || typeof value.invocationId !== 'string'
    || !/^[1-9]\d*$/.test(value.startTime) || !/^[a-f0-9]{32}$/.test(value.invocationId)) successorUnavailable();
  assertMachineReleaseId(value.bootId);
  checksum(value.commandSha256);
}

function validateSnapshot(value: SuccessorSnapshot): void {
  exactFields(value, ['predecessorInput', 'pendingSha256', 'quarantineSha256', 'terminalSha256', 'originalSha256',
    'configurationSha256', 'retainedAuthoritySha256', 'retainedStateSha256', 'candidateManifestSha256', 'predecessorCodeSha256', 'maskSha256']);
  validateFileIdentity(value.predecessorInput);
  for (const [name, item] of Object.entries(value)) if (name !== 'predecessorInput') checksum(item);
}

function record(value: unknown, kind: string, fields: string[]): void {
  exactFields(value, ['version', 'kind', ...fields]);
  if (value.version !== 1 || value.kind !== kind) successorUnavailable();
}
