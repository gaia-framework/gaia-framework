import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { OperatorConfigurationFiles } from '../../config/OperatorConfigurationFiles.js';
import { parseMachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { createLocalMachineDockerClient } from '../../infrastructure/docker/createLocalMachineDockerClient.js';
import { parseInstalledMachineRelease } from '../../release/InstalledMachineRelease.js';
import { assertNoPendingBootstrapDeployment, readMachineBootstrapState } from '../../release/MachineBootstrapState.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { MachineReleaseSelectionStore } from '../../release/installation/MachineReleaseSelectionStore.js';
import { verifyInstalledMachineAgentBootstrap, verifyInstalledMachineAgentRelease } from '../../release/verifyMachineAgentRelease.js';
import { LinuxMachineService } from '../systemd/LinuxMachineService.js';
import { assertAuthorizerStatus } from '../activation/MachineMaintenanceAuthorizer.js';
import { MachineMaintenanceCatalog } from '../activation/MachineMaintenanceCatalog.js';
import { MachineMaintenanceIdle } from '../activation/MachineMaintenanceIdle.js';
import { MachineMaintenanceLocks } from '../activation/MachineMaintenanceLocks.js';
import type { MaintenanceInspectionPlatform, MaintenanceInspectionRequest, MaintenanceInspectionSnapshot, MaintenanceInspectionObservations } from './MachineMaintenanceInspection.js';
import { parseMachineServiceInstallation } from '../MachineServiceInstallation.js';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { RetainedDataDisk } from '../../storage/RetainedDataDisk.js';

/** Reads an existing stopped installation, including legacy bundles, without executing their code. */
export class LinuxMachineInspectionPlatform implements MaintenanceInspectionPlatform {
  private readonly locks = new MachineMaintenanceLocks();

  acquireCoordinator() { return this.locks.acquireCoordinator(); }

  closeAdmission() { return this.locks.closeAdmission(); }

  acquireOfflineLocks() { return this.locks.acquireOfflineLocks(); }

  async observe(request: MaintenanceInspectionRequest, snapshot: MaintenanceInspectionSnapshot): Promise<MaintenanceInspectionObservations> {
    const inspector = await inspectionProcess();
    const files = new OperatorConfigurationFiles('/etc/gaia/workspace-machine-agent');
    const installationBytes = await files.serviceInstallation(), installation = parseMachineServiceInstallation(installationBytes), configuration = await files.configuration();
    if (installation.installationId !== request.installationId || digest(configuration) !== installation.configurationSha256
      || await files.enrollmentToken() !== undefined) unavailable();
    await new MachineMaintenanceCatalog().assertOnlyLocal(snapshot.intent, '/etc/gaia/workspace-machine-agent');
    const config = parseMachineAgentConfig(configuration), service = new LinuxMachineService(request.installationId, config.disk.mountpoint);
    const state = await service.verifyInstallation();
    assertInactive(state);
    await assertNoPendingBootstrapDeployment();
    const bootstrap = await readMachineBootstrapState(installation.bootstrapAuthoritySha256);
    await verifyInstalledMachineAgentBootstrap(bootstrap.state.manifestSha256);
    const selection = await new MachineReleaseSelectionStore().compare(request.selectionSha256);
    if (!selection) unavailable();
    const selected = parseInstalledMachineRelease(selection);
    await verifyInstalledMachineAgentRelease(selected.releaseId, selected.manifestSha256);
    const disk = new RetainedDataDisk(config.disk);
    await new MachineMaintenanceIdle(createLocalMachineDockerClient(), config, installation, { verify: () => disk.inspectReadOnly() }).assertIdle();
    const after = await service.verifyInstallation();
    assertInactive(after);
    if (after.InvocationID !== state.InvocationID || digest(await files.configuration()) !== installation.configurationSha256
      || digest(await files.releaseSelection()) !== request.selectionSha256) unavailable();
    if (digest(await files.serviceInstallation()) !== digest(installationBytes)) unavailable();
    await readMachineBootstrapState(installation.bootstrapAuthoritySha256);

    return { selectionSha256: request.selectionSha256, configurationSha256: installation.configurationSha256,
      bootstrapAuthoritySha256: installation.bootstrapAuthoritySha256, installedAndBootstrapTreesVerified: true,
      existingIdentityAndRetainedIdleObserved: true, retainedDataReadOnlyInInspector: true, inspector, service: { unit: service.unit, activeState: state.ActiveState, mainPid: 0,
        invocationId: state.InvocationID, result: state.Result, exitCode: state.ExecMainStatus } };
  }
}

function assertInactive(state: Record<string, string>): void {
  if (state.ActiveState !== 'inactive' || state.MainPID !== '0') unavailable();
}

async function inspectionProcess(): Promise<MaintenanceInspectionObservations['inspector']> {
  if (process.platform !== 'linux' || process.getuid?.() !== 0 || process.execPath !== '/opt/gaia/node/bin/node'
    || Number(process.versions.node.split('.')[0]) !== 24) unavailable();
  assertAuthorizerStatus(await readFile('/proc/self/status', 'utf8'));
  assertInspectionEntrypoint();
  const invocationId = process.env.INVOCATION_ID ?? '';
  if (!/^[a-f0-9]{32}$/.test(invocationId)) unavailable();
  const groups = await readFile('/proc/self/cgroup', 'utf8');
  const unified = groups.trim().split('\n').filter(value => value.startsWith('0::/'));
  if (unified.length !== 1) unavailable();
  const match = /\/gaia-machine-inspection-([a-f0-9-]{36})\.service$/.exec(unified[0]);
  if (!match) unavailable();
  assertMachineReleaseId(match[1]);

  return { pid: process.pid, unit: 'gaia-machine-inspection-' + match[1] + '.service', invocationId };
}

function assertInspectionEntrypoint(): void {
  const script = process.argv[1];
  if (process.argv.length !== 5 || !isAbsolute(script) || !script.endsWith('/inspect-service.js')
    || script.startsWith('/opt/gaia/workspace-machine-agent/')) unavailable();
}

function unavailable(): never { throw new Error('Machine maintenance inspection is unsafe or unavailable'); }
