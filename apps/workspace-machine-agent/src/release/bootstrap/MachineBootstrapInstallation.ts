import { randomUUID } from 'node:crypto';
import { lstat, rename } from 'node:fs/promises';
import { ExclusiveAgentProcessLock } from '../../process/ExclusiveAgentProcessLock.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { assertBootstrapTools, copyIntoExclusiveBootstrapStaging } from './MachineBootstrapPayload.js';
import { assertNoPendingBootstrapDeployment, BOOTSTRAP_HISTORY, BOOTSTRAP_STATE, completeBootstrapDeployment,
  prepareBootstrapDeployment, type BootstrapDeploymentReceipt } from '../MachineBootstrapState.js';
import { absentReleaseTarget, privateReleaseDirectory, syncReleasePath, syncReleasePayload } from '../installation/MachineReleaseDurability.js';
import { incomingReleasePath, installedReleasePath, MACHINE_RELEASE_BOOTSTRAP, MACHINE_RELEASE_INCOMING } from '../installation/MachineReleaseStaging.js';
import { verifyInstalledMachineAgentBootstrap, verifyInstalledMachineAgentRelease, verifyMachineAgentRelease } from '../verifyMachineAgentRelease.js';
import { acquireMachineReleaseMutation } from '../../maintenance/activation/MachineMaintenanceLocks.js';

const BASE = '/opt/gaia/workspace-machine-agent';
export type MachineBootstrapInstallationReceipt = BootstrapDeploymentReceipt;

/** Initial bootstrap deployment from an independently trusted installed payload only. */
export async function installMachineAgentBootstrap(sourceReleaseId: string, manifestSha256: string): Promise<MachineBootstrapInstallationReceipt> {
  const source = installedReleasePath(sourceReleaseId);
  const runtime = new ProtectedStateDirectory('/run/gaia-workspace-machine-agent');
  const gate = await acquireMachineReleaseMutation(runtime);
  try {
    const agent = await ExclusiveAgentProcessLock.acquire(runtime);
    try { return await deploy(sourceReleaseId, manifestSha256, source); }
    finally { await agent.release(); }
  } finally { await gate.release(); }
}

async function deploy(sourceReleaseId: string, manifestSha256: string, source: string): Promise<MachineBootstrapInstallationReceipt> {
  await assertNoPendingBootstrapDeployment();
  const manifest = await verifyInstalledMachineAgentRelease(sourceReleaseId, manifestSha256);
  assertBootstrapTools(manifest);
  await absentReleaseTarget(MACHINE_RELEASE_BOOTSTRAP);
  await absentReleaseTarget(BOOTSTRAP_STATE);
  await privateReleaseDirectory(MACHINE_RELEASE_INCOMING);
  if ((await lstat(MACHINE_RELEASE_INCOMING)).dev !== (await lstat(BASE)).dev) throw new Error('Bootstrap staging requires the destination filesystem');
  await privateReleaseDirectory(BOOTSTRAP_HISTORY);
  const receipt: MachineBootstrapInstallationReceipt = { version: 1, status: 'installed', role: 'trusted-bootstrap',
    operationId: randomUUID(), sourceReleaseId, manifestSha256 };
  await prepareBootstrapDeployment(receipt);
  const staged = incomingReleasePath(receipt.operationId);
  await copyIntoExclusiveBootstrapStaging(source, staged);
  await verifyMachineAgentRelease(receipt.operationId, manifestSha256);
  await syncReleasePayload(staged, manifest);
  await rename(staged, MACHINE_RELEASE_BOOTSTRAP);
  await syncReleasePath(MACHINE_RELEASE_INCOMING, true);
  await syncReleasePath(BASE, true);
  await verifyInstalledMachineAgentBootstrap(manifestSha256);
  await completeBootstrapDeployment(receipt);

  return receipt;
}
