import { randomUUID } from 'node:crypto';
import { lstat, realpath, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExclusiveAgentProcessLock } from '../../process/ExclusiveAgentProcessLock.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { assertBootstrapTools, copyIntoExclusiveBootstrapStaging } from './MachineBootstrapPayload.js';
import { assertNoPendingBootstrapDeployment, BOOTSTRAP_HISTORY, completeBootstrapDeployment,
  prepareBootstrapDeployment, readMachineBootstrapState, writePrivateBootstrapFile, type BootstrapDeploymentReceipt } from '../MachineBootstrapState.js';
import { absentReleaseTarget, privateReleaseDirectory, syncReleasePath, syncReleasePayload } from '../installation/MachineReleaseDurability.js';
import { incomingReleasePath, installedReleasePath, MACHINE_RELEASE_BOOTSTRAP, MACHINE_RELEASE_INCOMING } from '../installation/MachineReleaseStaging.js';
import { verifyInstalledMachineAgentBootstrap, verifyInstalledMachineAgentRelease, verifyMachineAgentRelease } from '../verifyMachineAgentRelease.js';
import { acquireMachineReleaseMutation } from '../../maintenance/activation/MachineMaintenanceLocks.js';

const BASE = '/opt/gaia/workspace-machine-agent';
export const RETAINED_BOOTSTRAPS = BASE + '/retained-bootstraps';

/** Explicit offline replacement. Never stop/start services, select payloads or recover an interrupted attempt. */
export async function replaceMachineAgentBootstrap(sourceReleaseId: string, manifestSha256: string,
  expectedBootstrapSha256: string): Promise<BootstrapDeploymentReceipt> {
  const source = installedReleasePath(sourceReleaseId);
  const operator = await realpath(fileURLToPath(import.meta.url));
  if (operator.startsWith(MACHINE_RELEASE_BOOTSTRAP + '/')) throw new Error('Bootstrap replacement requires an external trusted operator');
  const runtime = new ProtectedStateDirectory('/run/gaia-workspace-machine-agent');
  const gate = await acquireMachineReleaseMutation(runtime);
  try {
    const agent = await ExclusiveAgentProcessLock.acquire(runtime);
    try { return await replace(sourceReleaseId, manifestSha256, expectedBootstrapSha256, source); }
    finally { await agent.release(); }
  } finally { await gate.release(); }
}

async function replace(sourceReleaseId: string, manifestSha256: string, expectedBootstrapSha256: string,
  source: string): Promise<BootstrapDeploymentReceipt> {
  await assertNoPendingBootstrapDeployment();
  const current = await readMachineBootstrapState(expectedBootstrapSha256);
  await verifyInstalledMachineAgentBootstrap(current.state.manifestSha256);
  if (current.state.manifestSha256 === manifestSha256) throw new Error('Machine bootstrap is already selected');
  const manifest = await verifyInstalledMachineAgentRelease(sourceReleaseId, manifestSha256);
  assertBootstrapTools(manifest);
  await prepareDirectories();
  const receipt: BootstrapDeploymentReceipt = { version: 1, status: 'installed', role: 'trusted-bootstrap',
    operationId: randomUUID(), sourceReleaseId, manifestSha256, previousBootstrapSha256: expectedBootstrapSha256 };
  await prepareBootstrapDeployment(receipt);
  await writePrivateBootstrapFile(join(BOOTSTRAP_HISTORY, receipt.operationId + '.previous.json'), current.bytes);
  await syncReleasePath(BOOTSTRAP_HISTORY, true);
  const staged = incomingReleasePath(receipt.operationId);
  await copyIntoExclusiveBootstrapStaging(source, staged);
  await verifyMachineAgentRelease(receipt.operationId, manifestSha256);
  await syncReleasePayload(staged, manifest);
  await retainAndPublish(staged, receipt.operationId);
  await verifyInstalledMachineAgentBootstrap(manifestSha256);
  await completeBootstrapDeployment(receipt);

  return receipt;
}

async function prepareDirectories(): Promise<void> {
  await privateReleaseDirectory(BOOTSTRAP_HISTORY);
  await privateReleaseDirectory(RETAINED_BOOTSTRAPS);
  await privateReleaseDirectory(MACHINE_RELEASE_INCOMING);
  const device = (await lstat(BASE)).dev;
  for (const path of [RETAINED_BOOTSTRAPS, MACHINE_RELEASE_INCOMING, MACHINE_RELEASE_BOOTSTRAP]) {
    if ((await lstat(path)).dev !== device) throw new Error('Bootstrap replacement requires one filesystem');
  }
}

async function retainAndPublish(staged: string, operationId: string): Promise<void> {
  const retained = join(RETAINED_BOOTSTRAPS, operationId);
  await absentReleaseTarget(retained);
  // Two guarded renames, not an atomic exchange. A crash retains the pending intent and all available trees.
  await rename(MACHINE_RELEASE_BOOTSTRAP, retained);
  await syncReleasePath(BASE, true);
  await syncReleasePath(RETAINED_BOOTSTRAPS, true);
  await rename(staged, MACHINE_RELEASE_BOOTSTRAP);
  await syncReleasePath(MACHINE_RELEASE_INCOMING, true);
  await syncReleasePath(BASE, true);
}
