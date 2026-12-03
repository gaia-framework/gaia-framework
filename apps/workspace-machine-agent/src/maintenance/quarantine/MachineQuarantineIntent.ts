import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { randomUUID } from 'node:crypto';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { checksum } from '../activation/MachineMaintenanceIntent.js';
import type { MaintenanceAuthorizerReference } from '../activation/MachineMaintenanceAuthorizer.js';

export interface MachineQuarantineRequest {
  installationId: string; pendingSha256: string; selectionSha256: string; inspectionId: string; inspectionSha256: string;
}
export interface MachineQuarantineIntent {
  version: 1; dispositionId: string; request: MachineQuarantineRequest; snapshotSha256: string;
  observationSha256: string; issuer: MaintenanceAuthorizerReference;
}

export function parseQuarantineArguments(args: readonly string[]): MachineQuarantineRequest {
  if (args.length !== 5) quarantineUnavailable();
  const [installationId, pendingSha256, selectionSha256, inspectionId, inspectionSha256] = args;
  assertMachineReleaseId(installationId);
  assertMachineReleaseId(inspectionId);
  return { installationId, pendingSha256: checksum(pendingSha256), selectionSha256: checksum(selectionSha256), inspectionId,
    inspectionSha256: checksum(inspectionSha256) };
}

export function validateQuarantineRequest(request: MachineQuarantineRequest): void {
  if (Object.keys(request).sort(compareOrdinalStrings).join(',') !== 'inspectionId,inspectionSha256,installationId,pendingSha256,selectionSha256') quarantineUnavailable();
  parseQuarantineArguments(quarantineArguments(request));
}

export function quarantineArguments(request: MachineQuarantineRequest): string[] {
  return [request.installationId, request.pendingSha256, request.selectionSha256, request.inspectionId, request.inspectionSha256];
}

export function createQuarantineIntent(request: MachineQuarantineRequest, snapshotSha256: string, observationSha256: string,
  issuer: MaintenanceAuthorizerReference): MachineQuarantineIntent {
  validateQuarantineRequest(request);
  return { version: 1, dispositionId: randomUUID(), request: { ...request }, snapshotSha256: checksum(snapshotSha256),
    observationSha256: checksum(observationSha256), issuer: { ...issuer } };
}

export function validateQuarantineIntent(intent: MachineQuarantineIntent): void {
  if (Object.keys(intent).sort(compareOrdinalStrings).join(',') !== 'dispositionId,issuer,observationSha256,request,snapshotSha256,version' || intent.version !== 1) quarantineUnavailable();
  assertMachineReleaseId(intent.dispositionId);
  validateQuarantineRequest(intent.request);
  checksum(intent.snapshotSha256);
  checksum(intent.observationSha256);
  validateIssuer(intent.issuer);
}

function validateIssuer(issuer: MaintenanceAuthorizerReference): void {
  if (!issuer || Object.keys(issuer).sort((left, right) => Number(left > right) - Number(left < right)).join(',') !== 'bootId,commandSha256,invocationId,pid,startTime,unit,version'
    || issuer.version !== 1 || !Number.isSafeInteger(issuer.pid) || issuer.pid < 1) quarantineUnavailable();
  assertMachineReleaseId(issuer.bootId);
  checksum(issuer.commandSha256);
  if (!/^[1-9]\d*$/.test(issuer.startTime) || !/^[a-f0-9]{32}$/.test(issuer.invocationId)) quarantineUnavailable();
  const match = /^gaia-machine-quarantine-([a-f0-9-]{36})\.service$/.exec(issuer.unit);
  if (!match) { quarantineUnavailable(); }
  assertMachineReleaseId(match[1]);
}

export function quarantineUnavailable(): never { throw new Error('Machine quarantine authority is unsafe, changed or unavailable'); }
