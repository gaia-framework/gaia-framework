import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OperatorConfigurationFiles } from '../config/OperatorConfigurationFiles.js';
import { ExclusiveAgentProcessLock } from '../process/ExclusiveAgentProcessLock.js';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { assertNoPendingBootstrapDeployment } from './MachineBootstrapState.js';
import { assertMachineReleaseId, installedReleasePath } from './installation/MachineReleaseStaging.js';
import { verifyInstalledMachineAgentRelease } from './verifyMachineAgentRelease.js';
import { claimMaintenanceStartup, assertMaintenanceBootstrapAllowed } from '../maintenance/activation/MachineMaintenanceStartup.js';
import { digest } from './manifest/MachineReleaseInventory.js';

export interface MachineReleaseTarget {
  version: 1;
  releaseId: string;
  manifestSha256: string;
}

export interface ManagedInstalledMachineRelease {
  version: 2;
  operationId: string;
  releaseId: string;
  manifestSha256: string;
}

export type InstalledMachineRelease = MachineReleaseTarget | ManagedInstalledMachineRelease;

/** A private operator choice, never a path/argument received from the control plane. */
export function parseInstalledMachineRelease(text: string): InstalledMachineRelease {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) unavailable();
  const record = value as Record<string, unknown>;
  const reference = releaseReference(record);
  if (record.version === 1) {
    fields(record, ['version', 'releaseId', 'manifestSha256']);
    return { version: 1, ...reference };
  }
  if (record.version !== 2 || typeof record.operationId !== 'string') unavailable();
  fields(record, ['version', 'operationId', 'releaseId', 'manifestSha256']);
  assertMachineReleaseId(record.operationId);

  return { version: 2, operationId: record.operationId, ...reference };
}

function releaseReference(record: Record<string, unknown>): Omit<MachineReleaseTarget, 'version'> {
  if (typeof record.releaseId !== 'string' || typeof record.manifestSha256 !== 'string'
    || !/^[a-f0-9]{64}$/.test(record.manifestSha256)) unavailable();
  assertMachineReleaseId(record.releaseId);
  return { releaseId: record.releaseId, manifestSha256: record.manifestSha256 };
}

function fields(record: Record<string, unknown>, expected: string[]): void {
  if (Object.keys(record).length !== expected.length || expected.some(name => !Object.hasOwn(record, name))) unavailable();
}

/** Trusted bootstrap remains outside selected releases. It never mutates selection or state. */
export async function launchInstalledMachineAgent(): Promise<void> {
  if (process.argv.length !== 2 && !(process.argv.length === 3 && process.argv[2] === '--check')) unavailable();
  await assertMaintenanceBootstrapAllowed();
  const gate = await ExclusiveAgentProcessLock.acquire(new ProtectedStateDirectory('/run/gaia-workspace-machine-agent'), 'release.lock');
  try { await launchSelected(); }
  finally { await gate.release(); }
}

async function launchSelected(): Promise<void> {
  await assertNoPendingBootstrapDeployment();
  const files = new OperatorConfigurationFiles('/etc/gaia/workspace-machine-agent');
  const selectionBytes = await files.releaseSelection();
  const selected = parseInstalledMachineRelease(selectionBytes);
  const manifest = await verifyInstalledMachineAgentRelease(selected.releaseId, selected.manifestSha256);
  await claimMaintenanceStartup(digest(selectionBytes), selected);
  console.log(JSON.stringify({ kind: 'machine-release-launch-verified', releaseId: selected.releaseId,
    manifestSha256: selected.manifestSha256, entries: manifest.entries.length }));
  // Import in this process: the normal entrypoint owns signals, host flock and drain.
  // Root can change protected files; this is not protection from a malicious host operator.
  await import(pathToFileURL(join(installedReleasePath(selected.releaseId), manifest.entrypoint)).href);
}

function unavailable(): never { throw new Error('Installed machine release is unavailable'); }
