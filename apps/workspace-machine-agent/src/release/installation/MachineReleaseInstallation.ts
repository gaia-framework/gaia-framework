import { randomUUID } from 'node:crypto';
import { lstat, rename } from 'node:fs/promises';
import { ExclusiveAgentProcessLock } from '../../process/ExclusiveAgentProcessLock.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { assertNoPendingBootstrapDeployment } from '../MachineBootstrapState.js';
import { absentReleaseTarget, privateReleaseDirectory, syncReleasePath, syncReleasePayload, writeReleaseReceipt } from './MachineReleaseDurability.js';
import { incomingReleasePath, installedReleasePath, MACHINE_RELEASE_INCOMING, MACHINE_RELEASE_INSTALLED } from './MachineReleaseStaging.js';
import { verifyInstalledMachineAgentRelease, verifyMachineAgentRelease } from '../verifyMachineAgentRelease.js';
import { acquireMachineReleaseMutation } from '../../maintenance/activation/MachineMaintenanceLocks.js';

const HISTORY = '/opt/gaia/workspace-machine-agent/installation-history';

export interface MachineReleaseInstallationReceipt {
  version: 1;
  status: 'installed';
  operationId: string;
  releaseId: string;
  manifestSha256: string;
}

/** Trusted local promotion only. Never download, select, execute or start/stop a service. */
export async function installMachineAgentRelease(releaseId: string, manifestSha256: string): Promise<MachineReleaseInstallationReceipt> {
  const source = incomingReleasePath(releaseId), destination = installedReleasePath(releaseId);
  const runtime = new ProtectedStateDirectory('/run/gaia-workspace-machine-agent');
  const gate = await acquireMachineReleaseMutation(runtime);
  try {
    const agent = await ExclusiveAgentProcessLock.acquire(runtime);
    try { return await promote(releaseId, manifestSha256, source, destination); }
    finally { await agent.release(); }
  } finally { await gate.release(); }
}

async function promote(releaseId: string, manifestSha256: string, source: string, destination: string): Promise<MachineReleaseInstallationReceipt> {
  await assertNoPendingBootstrapDeployment();
  const manifest = await verifyMachineAgentRelease(releaseId, manifestSha256);
  await privateReleaseDirectory(MACHINE_RELEASE_INSTALLED);
  await absentReleaseTarget(destination);
  // Never copy across devices: a partial destination must not become installable.
  if ((await lstat(source)).dev !== (await lstat(MACHINE_RELEASE_INSTALLED)).dev) unavailable();
  await privateReleaseDirectory(HISTORY);
  const receipt: MachineReleaseInstallationReceipt = { version: 1, status: 'installed', operationId: randomUUID(), releaseId, manifestSha256 };
  await writeReleaseReceipt(HISTORY, receipt.operationId, 'prepared', receipt);
  await syncReleasePayload(source, manifest);
  await rename(source, destination);
  await syncReleasePath(MACHINE_RELEASE_INCOMING, true);
  await syncReleasePath(MACHINE_RELEASE_INSTALLED, true);
  await verifyInstalledMachineAgentRelease(releaseId, manifestSha256);
  await writeReleaseReceipt(HISTORY, receipt.operationId, 'installed', receipt);

  return receipt;
}

function unavailable(): never { throw new Error('Machine release installation is unavailable'); }
