import { readFile } from 'node:fs/promises';
import { MachineMaintenanceFiles } from './MachineMaintenanceFiles.js';
import { maintenanceServiceUnit, type MachineMaintenanceIntent } from './MachineMaintenanceIntent.js';
import type { InstalledMachineRelease } from '../../release/InstalledMachineRelease.js';
import { MachineMaintenanceCatalog } from './MachineMaintenanceCatalog.js';
import { nativeSuccessorAdmission } from '../successor/MachineNativeSuccessorAdmission.js';
import type { MachineSuccessorAdmission } from '../successor/MachineSuccessorAdmission.js';

/** Verify recipient/catalog authority before acquiring the bootstrap release lock. */
export async function assertMaintenanceBootstrapAllowed(): Promise<void> {
  const successor = await nativeSuccessorAdmission();
  if (successor) {
    await successor.assertBootstrapClaimable();
    return;
  }
  const intent = await new MachineMaintenanceFiles().pending();
  await new MachineMaintenanceCatalog().assertOnlyLocal(intent, '/etc/gaia/workspace-machine-agent');
}

/** Only the verified bootstrap in the exact fixed systemd instance may consume one startup ticket. */
export async function claimMaintenanceStartup(selectionSha256: string, selected: InstalledMachineRelease): Promise<void> {
  const successor = await nativeSuccessorAdmission();
  if (successor) {
    await successor.claimBootstrap(selectionSha256);
    return;
  }
  const files = new MachineMaintenanceFiles(), intent = await files.pending();
  await new MachineMaintenanceCatalog().assertOnlyLocal(intent, '/etc/gaia/workspace-machine-agent');
  if (!intent) return;
  if (intent.target.releaseId !== selected.releaseId || intent.target.manifestSha256 !== selected.manifestSha256) unavailable();
  const invocationId = await serviceInvocation(intent);
  await files.claimStart(intent, selectionSha256, invocationId, process.pid);
}

/** Direct native/Compose starts and --check cannot bypass a pending maintenance transaction. */
export async function assertMaintenanceStartupAllowed(): Promise<MachineSuccessorAdmission | undefined> {
  // Exact Compose target waits before identity/authentication or the agent flock.
  // This returns no work-admission capability; normal operation gates retain their denial.
  const { waitForMachineComposeStartup } = await import('../../release/installation/MachineComposeImageAdmission.js');
  await waitForMachineComposeStartup();
  const successor = await nativeSuccessorAdmission();
  if (successor) {
    await successor.assertStartup();
    return successor;
  }
  const files = new MachineMaintenanceFiles(), intent = await files.pending();
  await new MachineMaintenanceCatalog().assertOnlyLocal(intent, '/etc/gaia/workspace-machine-agent');
  if (!intent) return;
  await files.assertClaim(intent, await serviceInvocation(intent), process.pid);
}

async function serviceInvocation(intent: MachineMaintenanceIntent): Promise<string> {
  const invocationId = process.env.INVOCATION_ID;
  if (process.argv.length !== 2 || !invocationId || !/^[a-f0-9]{32}$/.test(invocationId)) unavailable();
  const unit = maintenanceServiceUnit(intent.installationId);
  const groups = (await readFile('/proc/self/cgroup', 'utf8')).trim().split('\n');
  if (!groups.some(group => group.startsWith('0::/') && group.endsWith('/' + unit))) unavailable();
  return invocationId;
}

function unavailable(): never { throw new Error('Machine maintenance startup is not authorized'); }
