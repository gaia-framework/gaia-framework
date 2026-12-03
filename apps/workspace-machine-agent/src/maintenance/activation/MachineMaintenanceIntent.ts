import { randomUUID } from 'node:crypto';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import type { MachineReleaseTarget } from '../../release/InstalledMachineRelease.js';

export interface MachineMaintenanceRequest {
  action: 'activate' | 'upgrade' | 'rollback';
  installationId: string;
  expectedSelectionSha256: string;
  target: MachineReleaseTarget;
}

export interface MachineMaintenanceIntent extends MachineMaintenanceRequest {
  version: 1;
  operationId: string;
}

export function createMaintenanceIntent(request: MachineMaintenanceRequest): MachineMaintenanceIntent {
  fields(object(request), ['action', 'installationId', 'expectedSelectionSha256', 'target']);
  return parseMaintenanceIntent(JSON.stringify({ ...request, version: 1, operationId: randomUUID() }));
}

export function parseMaintenanceArguments(args: readonly string[]): MachineMaintenanceRequest {
  if (args.length !== 5) invalid();
  const [action, installationId, releaseId, manifestSha256, expectedSelectionSha256] = args;
  const intent = createMaintenanceIntent({ action: action as MachineMaintenanceRequest['action'], installationId,
    expectedSelectionSha256, target: { version: 1, releaseId, manifestSha256 } });
  return { action: intent.action, installationId, expectedSelectionSha256, target: intent.target };
}

export function parseMaintenanceIntent(text: string): MachineMaintenanceIntent {
  const record = object(JSON.parse(text));
  fields(record, ['version', 'operationId', 'action', 'installationId', 'expectedSelectionSha256', 'target']);
  if (record.version !== 1 || !['activate', 'upgrade', 'rollback'].includes(String(record.action))) invalid();
  const target = object(record.target);
  fields(target, ['version', 'releaseId', 'manifestSha256']);
  if (target.version !== 1) invalid();

  return { version: 1, operationId: uuid(record.operationId), action: record.action as MachineMaintenanceRequest['action'],
    installationId: uuid(record.installationId), expectedSelectionSha256: checksum(record.expectedSelectionSha256),
    target: { version: 1, releaseId: uuid(target.releaseId), manifestSha256: checksum(target.manifestSha256) } };
}

export function maintenanceServiceUnit(installationId: string): string {
  return 'gaia-workspace-machine-agent-verified@' + uuid(installationId) + '.service';
}

export function checksum(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) invalid();
  return value;
}

function uuid(value: unknown): string {
  if (typeof value !== 'string') invalid();
  assertMachineReleaseId(value);
  return value;
}

function fields(value: Record<string, unknown>, names: string[]): void {
  if (Object.keys(value).length !== names.length || names.some(name => !Object.hasOwn(value, name))) invalid();
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function invalid(): never { throw new Error('Machine maintenance authority is invalid'); }
