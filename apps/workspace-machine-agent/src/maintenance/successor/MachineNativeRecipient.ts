import { lstat, readFile } from 'node:fs/promises';
import { OperatorConfigurationFiles } from '../../config/OperatorConfigurationFiles.js';
import { parseMachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { parseInstalledMachineRelease } from '../../release/InstalledMachineRelease.js';
import { assertNoPendingBootstrapDeployment, readMachineBootstrapState } from '../../release/MachineBootstrapState.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { verifyInstalledMachineAgentBootstrap, verifyInstalledMachineAgentRelease } from '../../release/verifyMachineAgentRelease.js';
import { assertMaintenanceCompatible } from '../MachineMaintenanceCompatibility.js';
import { LinuxMachineService, assertMachineServiceProcessStatus, verifiedMachineServiceCgroup } from '../systemd/LinuxMachineService.js';
import { processStart } from '../activation/MachineMaintenanceAuthorizer.js';
import { maintenanceServiceUnit } from '../activation/MachineMaintenanceIntent.js';
import { machineServiceInstance } from '../systemd/MachineServiceInstance.js';
import { parseMachineServiceInstallation } from '../MachineServiceInstallation.js';
import { successorUnavailable, type NativeSuccessorRecipient } from './MachineSuccessorIntent.js';
import { validateNativeRecipient } from './MachineSuccessorRecords.js';

const CONFIGURATION = '/etc/gaia/workspace-machine-agent';
const COMMAND = '/opt/gaia/node/bin/node\0/opt/gaia/workspace-machine-agent/launcher/apps/workspace-machine-agent/dist/release/run-selected-release.js\0';

/** Derive recipient authority from actual native kernel/unit/config-bind observations.
 * No environment-only UUID, request object, or copied JSON can supply this context. */
export class MachineNativeRecipientReader {
  async captureCurrent(): Promise<NativeSuccessorRecipient> {
    assertNativeRuntime();
    await assertOutsideContainer();
    const files = new OperatorConfigurationFiles(CONFIGURATION);
    const configuration = await files.configuration(), serviceBytes = await files.serviceInstallation();
    const installation = parseMachineServiceInstallation(serviceBytes);
    if (digest(configuration) !== installation.configurationSha256 || await files.enrollmentToken() !== undefined) successorUnavailable();
    await verifySelectedAuthority(files, installation.bootstrapAuthoritySha256);
    const root = machineServiceInstance(installation.installationId).input;
    const [actual, declared] = await Promise.all([lstat(CONFIGURATION, { bigint: true }), lstat(root, { bigint: true })]);
    if (actual.dev !== declared.dev || actual.ino !== declared.ino) successorUnavailable();
    const service = new LinuxMachineService(installation.installationId, parseMachineAgentConfig(configuration).disk.mountpoint);
    const state = await service.verifyInstallation();
    if (state.ActiveState !== 'active' || state.MainPID !== String(process.pid)) successorUnavailable();
    const processIdentity = await readNativeProcess(process.pid, maintenanceServiceUnit(installation.installationId));
    const recipient: NativeSuccessorRecipient = { version: 1, installationId: installation.installationId,
      pid: process.pid, ...processIdentity, unit: service.unit, invocationId: state.InvocationID,
      input: { device: String(actual.dev), inode: String(actual.ino) }, configurationSha256: digest(configuration),
      serviceSha256: digest(serviceBytes), selectionSha256: digest(await files.releaseSelection()),
      bootstrapAuthoritySha256: installation.bootstrapAuthoritySha256 };
    validateNativeRecipient(recipient);
    await assertNativeRecipientProcess(recipient, service);

    return Object.freeze({ ...recipient, input: Object.freeze(recipient.input) });
  }
}

/** Independent operator observation of the exact claimed native invocation; never trust its supplied PID alone. */
export async function assertNativeRecipientProcess(recipient: NativeSuccessorRecipient, service: LinuxMachineService): Promise<void> {
  validateNativeRecipient(recipient);
  if (recipient.unit !== service.unit) successorUnavailable();
  const state = await service.verifyInstallation();
  if (state.ActiveState !== 'active' || state.MainPID !== String(recipient.pid) || state.InvocationID !== recipient.invocationId) successorUnavailable();
  const observed = await readNativeProcess(recipient.pid, service.unit);
  if (observed.bootId !== recipient.bootId || observed.startTime !== recipient.startTime || observed.commandSha256 !== recipient.commandSha256) successorUnavailable();
}

async function verifySelectedAuthority(files: OperatorConfigurationFiles, bootstrapSha256: string): Promise<void> {
  await assertNoPendingBootstrapDeployment();
  const selected = parseInstalledMachineRelease(await files.releaseSelection());
  assertMaintenanceCompatible(await verifyInstalledMachineAgentRelease(selected.releaseId, selected.manifestSha256));
  const bootstrap = await readMachineBootstrapState(bootstrapSha256);
  assertMaintenanceCompatible(await verifyInstalledMachineAgentBootstrap(bootstrap.state.manifestSha256));
}

async function readNativeProcess(pid: number, unit: string): Promise<Pick<NativeSuccessorRecipient, 'startTime' | 'bootId' | 'commandSha256'>> {
  const root = '/proc/' + pid, startTime = processStart(await readFile(root + '/stat', 'utf8'), pid);
  const [command, groups, status, boot] = await Promise.all([readFile(root + '/cmdline', 'utf8'), readFile(root + '/cgroup', 'utf8'),
    readFile(root + '/status', 'utf8'), readFile('/proc/sys/kernel/random/boot_id', 'utf8')]);
  assertMachineServiceProcessStatus(status);
  if (command !== COMMAND) successorUnavailable();
  assertNativeRecipientCgroup(groups, unit);
  if (startTime !== processStart(await readFile(root + '/stat', 'utf8'), pid)) successorUnavailable();

  return { startTime, bootId: boot.trim(), commandSha256: digest(command) };
}

/** Exact kernel membership for the shipped verified template; no suffix or alternate slice. */
export function assertNativeRecipientCgroup(groups: string, unit: string): void {
  if (groups.trim() !== '0::' + verifiedMachineServiceCgroup(unit)) successorUnavailable();
}

function assertNativeRuntime(): void {
  if (process.platform !== 'linux' || process.getuid?.() !== 0 || process.execPath !== '/opt/gaia/node/bin/node'
    || Number(process.versions.node.split('.')[0]) !== 24 || process.argv.length !== 2) successorUnavailable();
}

async function assertOutsideContainer(): Promise<void> {
  try { await lstat('/.dockerenv'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  successorUnavailable();
}
