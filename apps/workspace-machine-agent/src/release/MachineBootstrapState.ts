import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { lstat, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { digest, readProtectedReleaseFile } from './manifest/MachineReleaseInventory.js';
import { absentReleaseTarget, syncReleasePath, writeExclusiveReleaseFile, writeReleaseReceipt } from './installation/MachineReleaseDurability.js';
import { assertMachineReleaseId, MACHINE_RELEASE_INCOMING } from './installation/MachineReleaseStaging.js';

const BASE = '/opt/gaia/workspace-machine-agent';
export const BOOTSTRAP_HISTORY = BASE + '/bootstrap-history';
export const BOOTSTRAP_STATE = BASE + '/bootstrap-current.json';
export const BOOTSTRAP_PENDING = BASE + '/bootstrap-pending.json';

export interface MachineBootstrapState {
  version: 1;
  operationId: string;
  sourceReleaseId: string;
  manifestSha256: string;
}
export interface BootstrapDeploymentReceipt extends MachineBootstrapState {
  status: 'installed';
  role: 'trusted-bootstrap';
  previousBootstrapSha256?: string;
}

/** A retained incomplete intent requires operator inspection, never implicit recovery. */
export async function assertNoPendingBootstrapDeployment(): Promise<void> {
  await absentReleaseTarget(BOOTSTRAP_PENDING);
}

export async function readMachineBootstrapState(expectedSha256: string): Promise<{ state: MachineBootstrapState; bytes: Buffer }> {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256)) unavailable();
  const bytes = await privateBytes(BOOTSTRAP_STATE);
  if (digest(bytes) !== expectedSha256) unavailable();
  const state = parseMachineBootstrapState(bytes.toString('utf8'));
  const receipt = JSON.parse((await privateBytes(join(BOOTSTRAP_HISTORY, state.operationId + '.installed.json'))).toString('utf8'));
  for (const [name, value] of Object.entries({ ...state, status: 'installed', role: 'trusted-bootstrap' })) {
    if (receipt[name] !== value) unavailable();
  }

  return { state, bytes };
}

export function parseMachineBootstrapState(text: string): MachineBootstrapState {
  const state: unknown = JSON.parse(text);
  if (!state || typeof state !== 'object' || Array.isArray(state)) unavailable();
  const record = state as Record<string, unknown>;
  if (Object.keys(record).sort(compareOrdinalStrings).join(',') !== 'manifestSha256,operationId,sourceReleaseId,version'
    || record.version !== 1 || typeof record.operationId !== 'string' || typeof record.sourceReleaseId !== 'string'
    || typeof record.manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.manifestSha256)) unavailable();
  assertMachineReleaseId(record.operationId);
  assertMachineReleaseId(record.sourceReleaseId);

  return { version: 1, operationId: record.operationId, sourceReleaseId: record.sourceReleaseId, manifestSha256: record.manifestSha256 };
}

export async function prepareBootstrapDeployment(receipt: BootstrapDeploymentReceipt): Promise<void> {
  await writeExclusiveReleaseFile(BOOTSTRAP_PENDING, Buffer.from(JSON.stringify({ ...receipt, status: 'prepared' }) + '\n'));
  await syncReleasePath(BASE, true);
  await writeReleaseReceipt(BOOTSTRAP_HISTORY, receipt.operationId, 'prepared', receipt);
}

export async function completeBootstrapDeployment(receipt: BootstrapDeploymentReceipt): Promise<void> {
  const state: MachineBootstrapState = { version: 1, operationId: receipt.operationId,
    sourceReleaseId: receipt.sourceReleaseId, manifestSha256: receipt.manifestSha256 };
  const temporary = join(MACHINE_RELEASE_INCOMING, receipt.operationId + '.bootstrap.json');
  await writeExclusiveReleaseFile(temporary, Buffer.from(JSON.stringify(state) + '\n'));
  await rename(temporary, BOOTSTRAP_STATE);
  await syncReleasePath(MACHINE_RELEASE_INCOMING, true);
  await syncReleasePath(BASE, true);
  await writeReleaseReceipt(BOOTSTRAP_HISTORY, receipt.operationId, 'installed', receipt);
  const intent = join(BOOTSTRAP_HISTORY, receipt.operationId + '.intent.json');
  await absentReleaseTarget(intent);
  await rename(BOOTSTRAP_PENDING, intent);
  await syncReleasePath(BASE, true);
  await syncReleasePath(BOOTSTRAP_HISTORY, true);
}

export { writeExclusiveReleaseFile as writePrivateBootstrapFile };

async function privateBytes(path: string): Promise<Buffer> {
  if (((await lstat(path)).mode & 0o7777) !== 0o600) unavailable();
  return readProtectedReleaseFile(path, 4096);
}

function unavailable(): never { throw new Error('Machine bootstrap authority is unavailable'); }
