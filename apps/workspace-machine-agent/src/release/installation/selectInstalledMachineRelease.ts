import { ExclusiveAgentProcessLock } from '../../process/ExclusiveAgentProcessLock.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { parseInstalledMachineRelease, type MachineReleaseTarget } from '../InstalledMachineRelease.js';
import { assertNoPendingBootstrapDeployment } from '../MachineBootstrapState.js';
import { MachineReleaseSelectionStore, type MachineReleaseSelectionReceipt } from './MachineReleaseSelectionStore.js';
import { verifyInstalledMachineAgentRelease } from '../verifyMachineAgentRelease.js';
import { acquireMachineReleaseMutation } from '../../maintenance/activation/MachineMaintenanceLocks.js';

/** Explicit operator CAS only; never stop/restart an agent or change identity/workspace state. */
export async function selectInstalledMachineRelease(selected: MachineReleaseTarget, expectedSelectionSha256: string | null): Promise<MachineReleaseSelectionReceipt> {
  const input = parseInstalledMachineRelease(JSON.stringify(selected));
  if (input.version !== 1) throw new Error('Only an operator release target is accepted');
  if (expectedSelectionSha256 !== null && !/^[a-f0-9]{64}$/.test(expectedSelectionSha256)) throw new Error('Invalid expected machine selection');
  const runtime = new ProtectedStateDirectory('/run/gaia-workspace-machine-agent');
  const gate = await acquireMachineReleaseMutation(runtime);
  try {
    const agent = await ExclusiveAgentProcessLock.acquire(runtime);
    try {
      await assertNoPendingBootstrapDeployment();
      const store = new MachineReleaseSelectionStore(), previous = await store.compare(expectedSelectionSha256);
      rejectUnchanged(input, previous);
      await verifyInstalledMachineAgentRelease(input.releaseId, input.manifestSha256);
      return await store.commit(input, previous);
    } finally { await agent.release(); }
  } finally { await gate.release(); }
}

function rejectUnchanged(selected: MachineReleaseTarget, previous: string | undefined): void {
  if (previous === undefined) return;
  const current = parseInstalledMachineRelease(previous);
  if (current.releaseId === selected.releaseId && current.manifestSha256 === selected.manifestSha256) {
    throw new Error('Machine release is already selected');
  }
}
