import { OperatorConfigurationFiles } from '../../config/OperatorConfigurationFiles.js';
import { parseMachineAgentConfig, type MachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { createLocalMachineDockerClient } from '../../infrastructure/docker/createLocalMachineDockerClient.js';
import { parseInstalledMachineRelease } from '../../release/InstalledMachineRelease.js';
import { assertNoPendingBootstrapDeployment, readMachineBootstrapState } from '../../release/MachineBootstrapState.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { MachineReleaseSelectionStore } from '../../release/installation/MachineReleaseSelectionStore.js';
import { verifyInstalledMachineAgentBootstrap, verifyInstalledMachineAgentRelease } from '../../release/verifyMachineAgentRelease.js';
import { LinuxMachineService } from '../systemd/LinuxMachineService.js';
import { MachineMaintenanceFiles } from './MachineMaintenanceFiles.js';
import { MachineMaintenanceIdle } from './MachineMaintenanceIdle.js';
import { MachineMaintenanceLocks } from './MachineMaintenanceLocks.js';
import { assertMaintenanceCompatible } from '../MachineMaintenanceCompatibility.js';
import { parseMachineServiceInstallation, type MachineServiceInstallation } from '../MachineServiceInstallation.js';
import type { MachineMaintenanceIntent } from './MachineMaintenanceIntent.js';
import type { MachineMaintenancePlatform, MaintenanceStartup } from './MachineMaintenanceCoordinator.js';
import { MachineMaintenanceAuthorizer } from './MachineMaintenanceAuthorizer.js';

/** Fixed local host adapter. An incomplete intent cannot be adopted by another instance of it. */
export class LinuxMachineMaintenancePlatform implements MachineMaintenancePlatform {
  private stopped = false;
  private readonly locks = new MachineMaintenanceLocks();
  private readonly files = new OperatorConfigurationFiles('/etc/gaia/workspace-machine-agent');
  private readonly selections = new MachineReleaseSelectionStore();
  private readonly ledger = new MachineMaintenanceFiles();
  private readonly service: LinuxMachineService;
  private readonly idle: MachineMaintenanceIdle;

  private constructor(private readonly installation: MachineServiceInstallation, config: MachineAgentConfig,
    private readonly installationSha256: string) {
    this.service = new LinuxMachineService(installation.installationId, config.disk.mountpoint);
    this.idle = new MachineMaintenanceIdle(createLocalMachineDockerClient(), config, installation);
  }

  static async fromOperatorConfiguration(): Promise<LinuxMachineMaintenancePlatform> {
    if (process.platform !== 'linux' || process.getuid?.() !== 0 || Number(process.versions.node.split('.')[0]) !== 24) unavailable();
    const files = new OperatorConfigurationFiles('/etc/gaia/workspace-machine-agent');
    const bytes = await files.serviceInstallation(), installation = parseMachineServiceInstallation(bytes);
    const config = await files.configuration();
    if (digest(config) !== installation.configurationSha256) unavailable();
    return new LinuxMachineMaintenancePlatform(installation, parseMachineAgentConfig(config), digest(bytes));
  }

  acquireCoordinator() { return this.locks.acquireCoordinator(); }

  closeAdmission() { return this.locks.closeAdmission(); }

  acquireOfflineLocks() { return this.locks.acquireOfflineLocks(); }

  assertIdle() { return this.idle.assertIdle(); }

  async verify(intent: MachineMaintenanceIntent): Promise<void> {
    // Reject an unsupported issuing process before durable preparation or selection.
    await new MachineMaintenanceAuthorizer().capture(intent);
    await this.assertAuthority(intent);
    await assertNoPendingBootstrapDeployment();
    const bootstrap = await readMachineBootstrapState(this.installation.bootstrapAuthoritySha256);
    assertMaintenanceCompatible(await verifyInstalledMachineAgentBootstrap(bootstrap.state.manifestSha256));
    const previous = await this.selections.compare(intent.expectedSelectionSha256);
    if (!previous) unavailable();
    const selected = parseInstalledMachineRelease(previous);
    assertMaintenanceCompatible(await verifyInstalledMachineAgentRelease(selected.releaseId, selected.manifestSha256));
    assertMaintenanceCompatible(await verifyInstalledMachineAgentRelease(intent.target.releaseId, intent.target.manifestSha256));
    const same = selected.releaseId === intent.target.releaseId && selected.manifestSha256 === intent.target.manifestSha256;
    if ((intent.action === 'activate') !== same) unavailable();
    const state = await this.service.verifyInstallation();
    if (this.stopped || intent.action === 'activate') {
      if (state.ActiveState !== 'inactive' || state.MainPID !== '0') unavailable();
    } else await this.service.assertProcess({ selectionSha256: intent.expectedSelectionSha256, invocationId: state.InvocationID, pid: Number(state.MainPID) });
  }

  private async assertAuthority(intent: MachineMaintenanceIntent): Promise<void> {
    if (intent.installationId !== this.installation.installationId
      || digest(await this.files.serviceInstallation()) !== this.installationSha256
      || digest(await this.files.configuration()) !== this.installation.configurationSha256) unavailable();
    if (await this.files.enrollmentToken() !== undefined) unavailable();
  }

  async stopAndConfirm(): Promise<void> {
    await this.service.stopAndConfirm();
    this.stopped = true;
  }

  async select(intent: MachineMaintenanceIntent): Promise<string> {
    if (!this.stopped) unavailable();
    const previous = await this.selections.compare(intent.expectedSelectionSha256);
    if (!previous) unavailable();
    if (intent.action === 'activate') return intent.expectedSelectionSha256;
    return (await this.selections.commit(intent.target, previous)).selectionSha256;
  }

  async startAndConfirm(intent: MachineMaintenanceIntent, selectionSha256: string): Promise<MaintenanceStartup> {
    if (!this.stopped || digest(await this.files.releaseSelection()) !== selectionSha256) unavailable();
    const startup = await this.service.startAndConfirm(selectionSha256,
      value => this.ledger.assertClaimIfPresent(intent, value.invocationId, value.pid));
    await this.ledger.assertClaim(intent, startup.invocationId, startup.pid);
    return startup;
  }

  async assertAuthenticated(intent: MachineMaintenanceIntent, startup: MaintenanceStartup): Promise<void> {
    await this.service.assertAuthenticated(startup);
    await this.ledger.assertClaim(intent, startup.invocationId, startup.pid);
    if (digest(await this.files.releaseSelection()) !== startup.selectionSha256) unavailable();
    await this.idle.assertIdle();
  }
}

function unavailable(): never { throw new Error('Machine maintenance installation or selection changed'); }
