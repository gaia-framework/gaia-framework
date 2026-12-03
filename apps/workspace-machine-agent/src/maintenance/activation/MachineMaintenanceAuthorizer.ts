import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import type { MachineMaintenanceIntent } from './MachineMaintenanceIntent.js';

export interface MaintenanceAuthorizerReference {
  version: 1;
  pid: number;
  startTime: string;
  bootId: string;
  unit: string;
  invocationId: string;
  commandSha256: string;
}

export interface MaintenanceAuthorizer {
  capture(intent: MachineMaintenanceIntent): Promise<MaintenanceAuthorizerReference>;
  assertLive(reference: unknown, intent: MachineMaintenanceIntent): Promise<void>;
}

/** A durable ticket is insufficient after its exact issuing process exits, stops or is replaced.
 * These repeated observations are cooperative liveness checks, not atomic process-death fencing. */
export class MachineMaintenanceAuthorizer implements MaintenanceAuthorizer {
  async capture(intent: MachineMaintenanceIntent): Promise<MaintenanceAuthorizerReference> {
    const current = await observe(process.pid, intent);
    if (current.invocationId !== process.env.INVOCATION_ID) unavailable();
    return current;
  }

  async assertLive(reference: unknown, intent: MachineMaintenanceIntent): Promise<void> {
    const expected = parseReference(reference), current = await observe(expected.pid, intent);
    if (!Object.entries(expected).every(([key, value]) => current[key as keyof MaintenanceAuthorizerReference] === value)) unavailable();
  }
}

async function observe(pid: number, intent: MachineMaintenanceIntent): Promise<MaintenanceAuthorizerReference> {
  if (process.platform !== 'linux' || process.getuid?.() !== 0 || !Number.isSafeInteger(pid) || pid < 1) unavailable();
  const root = '/proc/' + pid, before = processStart(await readFile(root + '/stat', 'utf8'), pid);
  const [status, groups, command, environment, boot] = await Promise.all([
    readFile(root + '/status', 'utf8'), readFile(root + '/cgroup', 'utf8'), readFile(root + '/cmdline', 'utf8'),
    readFile(root + '/environ', 'utf8'), readFile('/proc/sys/kernel/random/boot_id', 'utf8')]);
  assertAuthorizerStatus(status);
  assertAuthorizerCommand(command, intent);
  const unit = authorizerUnit(groups), invocationId = invocation(environment);
  if (before !== processStart(await readFile(root + '/stat', 'utf8'), pid)) unavailable();

  return parseReference({ version: 1, pid, startTime: before, bootId: boot.trim(), unit, invocationId, commandSha256: digest(command) });
}

export function assertAuthorizerStatus(status: string): void {
  if (!/^Uid:\s+0\s+0\s+0\s+0$/m.test(status) || !/^NoNewPrivs:\s+1$/m.test(status)) unavailable();
  for (const field of ['CapEff', 'CapBnd', 'CapAmb']) {
    if (!new RegExp('^' + field + String.raw`:\s+0{16}$`, 'm').test(status)) unavailable();
  }
}

export function assertAuthorizerCommand(command: string, intent: MachineMaintenanceIntent): void {
  const values = command.split('\0'), script = values[1];
  const expected = [intent.action, intent.installationId, intent.target.releaseId, intent.target.manifestSha256, intent.expectedSelectionSha256, ''];
  if (values.length !== 8 || values[0] !== '/opt/gaia/node/bin/node' || !isAbsolute(script)
    || !script.endsWith('/maintain-service.js') || script.startsWith('/opt/gaia/workspace-machine-agent/')) unavailable();
  if (!expected.every((value, index) => values[index + 2] === value)) unavailable();
}

export function processStart(stat: string, pid: number): string {
  const end = stat.lastIndexOf(') '), fields = stat.slice(end + 2).trim().split(/\s+/);
  if (!stat.startsWith(pid + ' (') || end < 0 || !['R', 'S'].includes(fields[0]) || !/^[1-9]\d*$/.test(fields[19])) unavailable();
  return fields[19];
}

function authorizerUnit(groups: string): string {
  const unified = groups.trim().split('\n').filter(value => value.startsWith('0::/'));
  if (unified.length !== 1) unavailable();
  const unit = unified[0].split('/').at(-1) ?? '';
  const match = /^gaia-machine-maintenance-([a-f0-9-]{36})\.service$/.exec(unit);
  if (!match) unavailable();
  assertMachineReleaseId(match[1]);

  return unit;
}

function invocation(environment: string): string {
  const matches = environment.split('\0').filter(value => value.startsWith('INVOCATION_ID='));
  if (matches.length !== 1) unavailable();
  const value = matches[0].slice('INVOCATION_ID='.length);
  if (!/^[a-f0-9]{32}$/.test(value)) unavailable();
  return value;
}

function parseReference(value: unknown): MaintenanceAuthorizerReference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) unavailable();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 7 || record.version !== 1 || !Number.isSafeInteger(record.pid) || Number(record.pid) < 1) unavailable();
  assertReferenceIdentity(record);
  assertReferenceChecksums(record);
  return record as unknown as MaintenanceAuthorizerReference;
}

function assertReferenceIdentity(record: Record<string, unknown>): void {
  if (typeof record.startTime !== 'string' || !/^[1-9]\d*$/.test(record.startTime)) unavailable();
  assertMachineReleaseId(String(record.bootId));
  if (typeof record.unit !== 'string' || authorizerUnit('0::/system.slice/' + record.unit) !== record.unit) unavailable();
}

function assertReferenceChecksums(record: Record<string, unknown>): void {
  if (typeof record.invocationId !== 'string' || !/^[a-f0-9]{32}$/.test(record.invocationId)
    || typeof record.commandSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.commandSha256)) unavailable();
}

function unavailable(): never { throw new Error('Machine maintenance authorizer is not live or cannot be verified'); }
