import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { readdir } from 'node:fs/promises';
import { OperatorConfigurationFiles } from '../../config/OperatorConfigurationFiles.js';
import { machineStatePath, parseMachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { createLocalMachineDockerClient } from '../../infrastructure/docker/createLocalMachineDockerClient.js';
import { parseInstalledMachineRelease } from '../../release/InstalledMachineRelease.js';
import { assertNoPendingBootstrapDeployment, readMachineBootstrapState } from '../../release/MachineBootstrapState.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { MachineReleaseSelectionStore } from '../../release/installation/MachineReleaseSelectionStore.js';
import { verifyInstalledMachineAgentBootstrap, verifyInstalledMachineAgentRelease } from '../../release/verifyMachineAgentRelease.js';
import { ExistingProtectedState } from '../../state/ExistingProtectedState.js';
import { RetainedDataDisk } from '../../storage/RetainedDataDisk.js';
import { LinuxMachineService } from '../systemd/LinuxMachineService.js';
import { MachineMaintenanceCatalog } from '../activation/MachineMaintenanceCatalog.js';
import { MachineMaintenanceIdle } from '../activation/MachineMaintenanceIdle.js';
import { MachineMaintenanceLocks } from '../activation/MachineMaintenanceLocks.js';
import { MachineQuarantineAuthorizer } from './MachineQuarantineAuthorizer.js';
import { LinuxMachineUnitQuarantine, type QuarantineMask } from './LinuxMachineUnitQuarantine.js';
import { quarantineUnavailable, type MachineQuarantineRequest } from './MachineQuarantineIntent.js';
import type { QuarantineOriginal } from './MachineQuarantineFiles.js';
import type { QuarantineObservations, QuarantinePlatform } from './MachineQuarantineCoordinator.js';
import { parseMachineServiceInstallation } from '../MachineServiceInstallation.js';

/** Closing-only disposition. It never starts/stops an agent or grants a catalog exemption. */
export class LinuxMachineQuarantinePlatform implements QuarantinePlatform {
  private readonly locks = new MachineMaintenanceLocks();
  private readonly issuer = new MachineQuarantineAuthorizer();
  private readonly mask: LinuxMachineUnitQuarantine;

  constructor(private readonly installationId: string) { this.mask = new LinuxMachineUnitQuarantine(installationId); }

  acquireCoordinator() { return this.locks.acquireCoordinator(); }

  closeAdmission() { return this.locks.closeAdmission(); }

  acquireOfflineLocks() { return this.locks.acquireOfflineLocks(); }

  captureIssuer(request: MachineQuarantineRequest) { return this.issuer.capture(request); }

  assertIssuer(...args: Parameters<MachineQuarantineAuthorizer['assertCurrent']>) { return this.issuer.assertCurrent(...args); }

  createMask() { return this.mask.create(); }

  async reloadAndVerify(mask: QuarantineMask) { await this.mask.reloadAndVerify(mask); }

  async observe(request: MachineQuarantineRequest, original: QuarantineOriginal, mask?: QuarantineMask): Promise<QuarantineObservations> {
    if (request.installationId !== this.installationId) quarantineUnavailable();
    const issuer = await this.issuer.capture(request), files = new OperatorConfigurationFiles('/etc/gaia/workspace-machine-agent');
    const installationBytes = await files.serviceInstallation(), installation = parseMachineServiceInstallation(installationBytes), configuration = await files.configuration();
    if (installation.installationId !== request.installationId || digest(configuration) !== installation.configurationSha256
      || await files.enrollmentToken() !== undefined) quarantineUnavailable();
    await new MachineMaintenanceCatalog().assertQuarantineTarget(original.snapshot.intent, '/etc/gaia/workspace-machine-agent');
    const config = parseMachineAgentConfig(configuration), service = new LinuxMachineService(request.installationId, config.disk.mountpoint);
    const state = await this.serviceState(service, mask);
    await this.verifyCode(request, installation.bootstrapAuthoritySha256);
    const disk = new RetainedDataDisk(config.disk);
    await new MachineMaintenanceIdle(createLocalMachineDockerClient(), config, installation, { verify: () => disk.inspectReadOnly() }).assertIdle();
    const retainedStateSha256 = await protectedRecordDigest(machineStatePath(config));
    await this.serviceState(service, mask);
    if (digest(await files.configuration()) !== installation.configurationSha256 || digest(await files.releaseSelection()) !== request.selectionSha256
      || digest(await files.serviceInstallation()) !== digest(installationBytes)) quarantineUnavailable();

    return { selectionSha256: request.selectionSha256, configurationSha256: installation.configurationSha256, installationSha256: digest(installationBytes),
      bootstrapAuthoritySha256: installation.bootstrapAuthoritySha256, installedAndBootstrapTreesVerified: true, retainedStateSha256,
      existingIdentityAndRetainedIdleObserved: true, retainedDataReadOnlyInInspector: true,
      inspector: { pid: issuer.pid, unit: issuer.unit, invocationId: issuer.invocationId },
      service: { unit: service.unit, activeState: state.ActiveState, mainPid: 0, invocationId: state.InvocationID, result: state.Result, exitCode: state.ExecMainStatus } };
  }

  private async serviceState(service: LinuxMachineService, mask?: QuarantineMask): Promise<Record<string, string>> {
    if (!mask) {
      await this.mask.before();
      return service.verifyInstallation();
    }
    await service.verifySources();
    await service.assertGlobalInactive();
    return this.mask.verify(mask);
  }

  private async verifyCode(request: MachineQuarantineRequest, bootstrapAuthoritySha256: string): Promise<void> {
    await assertNoPendingBootstrapDeployment();
    const bootstrap = await readMachineBootstrapState(bootstrapAuthoritySha256);
    await verifyInstalledMachineAgentBootstrap(bootstrap.state.manifestSha256);
    const selection = await new MachineReleaseSelectionStore().compare(request.selectionSha256);
    if (!selection) quarantineUnavailable();
    const selected = parseInstalledMachineRelease(selection);
    await verifyInstalledMachineAgentRelease(selected.releaseId, selected.manifestSha256);
  }
}

async function protectedRecordDigest(root: string): Promise<string> {
  const state = new ExistingProtectedState(root), rows: string[][] = [], directories = (await readdir(root)).sort(compareOrdinalStrings);
  if (directories.length > 64) quarantineUnavailable();
  for (const directory of directories) {
    const names = (await state.names(directory)).sort(compareOrdinalStrings);
    if (names.length > 4096) quarantineUnavailable();
    for (const name of names) rows.push([directory, name, digest(await state.read(directory, name))]);
  }
  return digest(JSON.stringify(rows));
}
