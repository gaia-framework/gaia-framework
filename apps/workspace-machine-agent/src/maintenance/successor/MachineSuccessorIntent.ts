import { randomUUID } from 'node:crypto';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { checksum } from '../activation/MachineMaintenanceIntent.js';
import type { MaintenanceAuthorizerReference } from '../activation/MachineMaintenanceAuthorizer.js';

export interface SuccessorPreparationRequest {
  predecessorId: string; terminalSha256: string; releaseId: string; manifestSha256: string;
}
export interface SuccessorHandoffRequest {
  action: 'activate' | 'restart'; successorId: string; preparationSha256: string; previousCompletionSha256: string | null;
}
export interface SuccessorFileIdentity { device: string; inode: string }
export interface SuccessorSnapshot {
  predecessorInput: SuccessorFileIdentity;
  pendingSha256: string; quarantineSha256: string; terminalSha256: string; originalSha256: string;
  configurationSha256: string; retainedAuthoritySha256: string; retainedStateSha256: string;
  candidateManifestSha256: string; predecessorCodeSha256: string; maskSha256: string;
}
export interface SuccessorPreparationIntent {
  version: 1; kind: 'machine-successor-preparation'; operationId: string; successorId: string;
  request: SuccessorPreparationRequest; snapshot: SuccessorSnapshot; issuer: MaintenanceAuthorizerReference;
}
export interface SuccessorPreparationReceipt {
  version: 1; kind: 'machine-successor-prepared'; preparationSha256: string;
  successorId: string; successorInput: SuccessorFileIdentity; bootstrapAuthoritySha256: string;
  serviceSha256: string; selectionSha256: string;
}
export interface NativeSuccessorRecipient {
  version: 1; installationId: string; pid: number; startTime: string; bootId: string;
  unit: string; invocationId: string; commandSha256: string; input: SuccessorFileIdentity;
  configurationSha256: string; serviceSha256: string; selectionSha256: string; bootstrapAuthoritySha256: string;
}
export interface SuccessorHandoffIntent {
  version: 1; kind: 'machine-successor-handoff'; operationId: string; request: SuccessorHandoffRequest;
  preparation: SuccessorPreparationIntent; prepared: SuccessorPreparationReceipt; issuer: MaintenanceAuthorizerReference;
  retainedStateSha256: string;
}
export interface SuccessorStartupTicket {
  version: 1; kind: 'machine-successor-start'; operationId: string; intentSha256: string; issuer: MaintenanceAuthorizerReference;
}
export interface SuccessorStartupClaim {
  version: 1; kind: 'machine-successor-claim'; operationId: string; ticketSha256: string; recipient: NativeSuccessorRecipient;
}
export interface SuccessorCompletion {
  version: 1; kind: 'machine-successor-completed'; operationId: string; intentSha256: string;
  claimSha256: string; previousCompletionSha256: string | null; recipient: NativeSuccessorRecipient;
}

export function parseSuccessorPreparationArguments(args: readonly string[]): SuccessorPreparationRequest {
  if (args.length !== 4) successorUnavailable();
  const [predecessorId, terminalSha256, releaseId, manifestSha256] = args;
  assertMachineReleaseId(predecessorId);
  assertMachineReleaseId(releaseId);
  return { predecessorId, terminalSha256: checksum(terminalSha256), releaseId, manifestSha256: checksum(manifestSha256) };
}

export function preparationArguments(request: SuccessorPreparationRequest): string[] {
  return [request.predecessorId, request.terminalSha256, request.releaseId, request.manifestSha256];
}

export function validateSuccessorPreparationRequest(request: SuccessorPreparationRequest): void {
  exactFields(request, ['predecessorId', 'terminalSha256', 'releaseId', 'manifestSha256']);
  parseSuccessorPreparationArguments(preparationArguments(request));
}

export function parseSuccessorHandoffArguments(args: readonly string[]): SuccessorHandoffRequest {
  if (args.length !== 4) successorUnavailable();
  const [action, successorId, preparationSha256, previous] = args;
  if (action !== 'activate' && action !== 'restart') successorUnavailable();
  assertMachineReleaseId(successorId);
  if ((action === 'activate') !== (previous === 'initial')) successorUnavailable();

  return { action, successorId, preparationSha256: checksum(preparationSha256),
    previousCompletionSha256: previous === 'initial' ? null : checksum(previous) };
}

export function handoffArguments(request: SuccessorHandoffRequest): string[] {
  return [request.action, request.successorId, request.preparationSha256, request.previousCompletionSha256 ?? 'initial'];
}

export function validateSuccessorHandoffRequest(request: SuccessorHandoffRequest): void {
  exactFields(request, ['action', 'successorId', 'preparationSha256', 'previousCompletionSha256']);
  if (request.previousCompletionSha256 !== null) checksum(request.previousCompletionSha256);
  parseSuccessorHandoffArguments(handoffArguments(request));
}

export function createSuccessorPreparation(request: SuccessorPreparationRequest, snapshot: SuccessorSnapshot,
  issuer: MaintenanceAuthorizerReference): SuccessorPreparationIntent {
  validateSuccessorPreparationRequest(request);
  return { version: 1, kind: 'machine-successor-preparation', operationId: randomUUID(), successorId: randomUUID(),
    request: { ...request }, snapshot: structuredClone(snapshot), issuer: { ...issuer } };
}

export function createSuccessorHandoff(request: SuccessorHandoffRequest, preparation: SuccessorPreparationIntent,
  prepared: SuccessorPreparationReceipt, issuer: MaintenanceAuthorizerReference): SuccessorHandoffIntent {
  validateSuccessorHandoffRequest(request);
  if (request.successorId !== preparation.successorId || prepared.successorId !== request.successorId
    || prepared.preparationSha256 !== request.preparationSha256) successorUnavailable();
  return { version: 1, kind: 'machine-successor-handoff', operationId: randomUUID(), request: { ...request },
    preparation: structuredClone(preparation), prepared: structuredClone(prepared), issuer: { ...issuer },
    retainedStateSha256: preparation.snapshot.retainedStateSha256 };
}

export function exactFields(value: unknown, names: readonly string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort((left, right) => Number(left > right) - Number(left < right)).join(',') !== [...names].sort((left, right) => Number(left > right) - Number(left < right)).join(',')) successorUnavailable();
}

export function successorUnavailable(): never { throw new Error('Machine successor authority is unsafe, changed or unavailable'); }
