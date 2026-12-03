import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NativeInitialArmDispositionSchema, parseOriginalNativeCapacityPolicyBytes, activeCapacityValueDigest,
  nativeInitialDispositionDigest, type NativeInitialArmDisposition } from '@gaia-framework/workspace-machine-protocol';
import { parseMachineAgentConfig, machineAgentConfigDigest } from '../../config/MachineAgentConfig.js';
import { parseMachineServiceInstallation } from '../MachineServiceInstallation.js';
import { MachineMaintenanceLocks } from '../activation/MachineMaintenanceLocks.js';
import { parseMaintenanceIntent } from '../activation/MachineMaintenanceIntent.js';
import { MachineReleaseSelectionStore } from '../../release/installation/MachineReleaseSelectionStore.js';
import { parseInstalledMachineRelease } from '../../release/InstalledMachineRelease.js';
import { readMachineBootstrapState, assertNoPendingBootstrapDeployment } from '../../release/MachineBootstrapState.js';
import { verifyInstalledMachineAgentRelease, verifyInstalledMachineAgentBootstrap, verifyReleaseTree } from '../../release/verifyMachineAgentRelease.js';
import { assertMaintenanceCompatible } from '../MachineMaintenanceCompatibility.js';
import { verifyMachineServiceInstance, machineServiceInstance } from '../systemd/MachineServiceInstance.js';
import { MachineInitialArmRecoveryFiles } from './MachineInitialArmRecoveryFiles.js';
import { MachineInitialArmRecoveryObservation } from './MachineInitialArmRecoveryObservation.js';
import { MachineInitialArmDispositionClient } from './MachineInitialArmDispositionClient.js';
import { INITIAL_ARM_RECOVERY_INPUT as INPUT, initialArmRecoveryBytes as bytes, initialArmRecoverySha256 as sha,
  parseInitialArmRecoveryIntent, parseInitialArmRecoveryLocal, completedInitialArmRecovery,
  type InitialArmRecoveryIntent, type InitialArmRecoveryLocalCompletion, type InitialArmRecoveryAcknowledgement } from './MachineInitialArmRecoveryRecords.js';

/** Explicit forward-only, stopped manual-v1 correction. No process start, native
 * loan, ACTIVE/seal receipt, writer refund, publisher conversion or identity edit. */
export async function recoverInitialNativeArm(installationId: string, recoveryId: string): Promise<void> {
  if (process.platform !== 'linux' || process.getuid?.() !== 0 || process.execPath !== '/opt/gaia/node/bin/node'
    || process.versions.node !== '24.22.1' || !uuid(installationId) || !uuid(recoveryId)) unavailable();
  const locks = new MachineMaintenanceLocks(), coordinator = await locks.acquireCoordinator();
  try {
    const admission = await locks.closeAdmission();
    try {
      const offline = await locks.acquireOfflineLocks();
      try { await recoverStopped(installationId, recoveryId); }
      finally { await offline.release(); }
    } finally { await admission.release(); }
  } finally { await coordinator.release(); }
}

async function recoverStopped(installationId: string, recoveryId: string): Promise<void> {
  const files = new MachineInitialArmRecoveryFiles(), history = join(INPUT, 'initial-arm-recovery');
  await verifyMachineServiceInstance(installationId);
  await assertNoPendingBootstrapDeployment();
  await assertLocalInstallation(installationId, files);
  const priorIntent = await files.read(join(INPUT, 'initial-arm-recovery.json'));
  let retained: NativeInitialArmDisposition | undefined;
  if (priorIntent !== undefined) {
    try { retained = parseInitialArmRecoveryIntent(priorIntent).disposition; }
    catch { /* A partial original marker may only be completed from the fresh authenticated backend response. */ }
  }
  if (!retained && priorIntent === undefined && await files.read(join(INPUT, 'maintenance-pending.json')) !== undefined) unavailable();
  if (retained && (retained.recoveryId !== recoveryId || retained.original.arm.nativeBirth.installationId !== installationId)) unavailable();
  const oldConfig = await original(files, history, recoveryId, 'config', join(INPUT, 'config.json'), retained?.previous.configurationSha256);
  const oldService = await original(files, history, recoveryId, 'service', join(INPUT, 'service.json'), retained?.previous.serviceSha256);
  const config = parseMachineAgentConfig(oldConfig), service = parseMachineServiceInstallation(oldService);
  if (service.version !== 1 || service.installationId !== installationId || service.configurationSha256 !== sha(oldConfig)
    || !config.nativeCapacityPolicySha256 || config.guiDelivery || config.pendingCapacityPolicyHandoff !== true) unavailable();
  const observation = await MachineInitialArmRecoveryObservation.capture(config, service);
  try {
    const client = new MachineInitialArmDispositionClient(config, observation.identity, service.assignment, () => observation.assertCurrent());
    const disposition = NativeInitialArmDispositionSchema.parse(await client.fetch(recoveryId));
    observation.assertDisposition(disposition);
    if (retained && nativeInitialDispositionDigest(retained) !== nativeInitialDispositionDigest(disposition)
      || disposition.previous.configurationSha256 !== sha(oldConfig) || disposition.previous.serviceSha256 !== sha(oldService)
      || disposition.previous.configDigest !== machineAgentConfigDigest(config)
      || disposition.previous.nativePolicySha256 !== config.nativeCapacityPolicySha256
      || disposition.machineIdentity.publicKeySha256 !== sha(service.publicKey)) unavailable();
    const previousPolicy = await original(files, history, recoveryId, 'native-policy', join(INPUT, 'native-capacity.json'), disposition.previous.nativePolicySha256);
    const previousSelection = await original(files, history, recoveryId, 'selection', join(INPUT, 'release.json'), disposition.previous.selectionSha256);
    await verifySourceAndTarget(disposition, config, previousPolicy, previousSelection, service.bootstrapAuthoritySha256);
    await files.directory(history);
    for (const [name, raw] of [['config', oldConfig], ['service', oldService], ['native-policy', previousPolicy], ['selection', previousSelection]] as const) {
      await files.write(join(history, recoveryId + '.previous-' + name + '.json'), raw);
    }
    const guard = initialArmMaintenanceGuard(disposition, installationId);
    const guardPath = join(INPUT, 'maintenance-pending.json'), retiredGuard = join(history, recoveryId + '.maintenance-intent.json');
    const alreadyAcknowledged = await files.read(join(history, recoveryId + '.acknowledged.json'));
    if (alreadyAcknowledged && await files.read(retiredGuard) === guard && await files.read(guardPath) === undefined) {
      const complete = await completedInitialArmRecovery();
      if (complete?.disposition.recoveryId !== recoveryId) unavailable();
      await observation.assertCurrent();
      return;
    }
    // Old installed bootstraps understand this exact existing-schema guard and have
    // no start authorization. It is durable BEFORE any config/selection mutation.
    const intent: InitialArmRecoveryIntent = { version: 1, profile: 'gaia-initial-arm-recovery-intent-v1', disposition };
    await files.write(join(INPUT, 'initial-arm-recovery.json'), bytes(intent));
    await files.write(guardPath, guard);
    await assertGuard(files, guard);
    await observation.assertCurrent();
    const targetInput = join(INPUT, 'initial-arm-recovery-input', recoveryId);
    const nextConfig = await required(files, join(targetInput, 'config.json'));
    const nextPolicy = await required(files, join(targetInput, 'native-capacity.json'));
    assertTargetInputs(disposition, oldConfig, previousPolicy, nextConfig, nextPolicy);
    const nextService = bytes({ ...service, configurationSha256: disposition.next.configurationSha256 });
    const selection = await new MachineReleaseSelectionStore().commitForward({ version: 1,
      releaseId: disposition.next.releaseId, manifestSha256: disposition.next.manifestSha256 }, previousSelection, recoveryId);
    for (const [path, previous, next] of [[join(INPUT, 'native-capacity.json'), previousPolicy, nextPolicy],
      [join(INPUT, 'config.json'), oldConfig, nextConfig], [join(INPUT, 'service.json'), oldService, nextService]] as const) {
      await assertGuard(files, guard);
      await observation.assertCurrent();
        await files.replace(path, previous, next, recoveryId);
    }
    await assertGuard(files, guard);
    await observation.assertCurrent();
    const local: InitialArmRecoveryLocalCompletion = { version: 1, profile: 'gaia-initial-arm-recovery-local-v1', recoveryId,
      dispositionSha256: nativeInitialDispositionDigest(disposition), selectionSha256: selection.selectionSha256,
      serviceSha256: sha(nextService), nativePreparationSha256: observation.nativePreparationSha256 };
    const localPath = join(history, recoveryId + '.local.json');
    await files.write(localPath, bytes(local));
    parseInitialArmRecoveryLocal(await required(files, localPath));
    const completion = { selectionSha256: local.selectionSha256, serviceSha256: local.serviceSha256, localCompletionSha256: sha(bytes(local)) };
    await assertGuard(files, guard);
    await observation.assertCurrent();
    await verifySourceAndTarget(disposition, config, previousPolicy, previousSelection, service.bootstrapAuthoritySha256);
    // A separate fresh proof/grant settles this same durable disposition. An uncertain
    // reply leaves the old guard in place and resumes this exact completion later.
    await client.complete(disposition, completion);
    await assertGuard(files, guard);
    await observation.assertCurrent();
    const acknowledgement: InitialArmRecoveryAcknowledgement = { version: 1, profile: 'gaia-initial-arm-recovery-acknowledged-v1', recoveryId,
      dispositionSha256: nativeInitialDispositionDigest(disposition), completion };
    await files.write(join(history, recoveryId + '.acknowledged.json'), bytes(acknowledgement));
    const completed = await completedInitialArmRecovery();
    if (completed?.disposition.recoveryId !== recoveryId) unavailable();
    await verifySourceAndTarget(disposition, config, previousPolicy, previousSelection, service.bootstrapAuthoritySha256);
    await observation.assertCurrent();
    await files.retireGuard(guardPath, retiredGuard, guard);
    // Offline/admission locks remain held until every original observation closes.
  } finally { await observation.close(); }
}

async function verifySourceAndTarget(disposition: NativeInitialArmDisposition, config: ReturnType<typeof parseMachineAgentConfig>,
  previousPolicy: string, previousSelection: string, bootstrapSha256: string): Promise<void> {
  const selected = parseInstalledMachineRelease(previousSelection);
  if (selected.releaseId !== disposition.previous.releaseId || selected.manifestSha256 !== disposition.previous.manifestSha256
    || sha(previousPolicy) !== disposition.previous.nativePolicySha256 || bootstrapSha256 !== disposition.previous.bootstrapSha256) unavailable();
  const bootstrap = await readMachineBootstrapState(bootstrapSha256);
  assertMaintenanceCompatible(await verifyInstalledMachineAgentBootstrap(bootstrap.state.manifestSha256));
  assertMaintenanceCompatible(await verifyInstalledMachineAgentRelease(selected.releaseId, selected.manifestSha256));
  const target = await verifyInstalledMachineAgentRelease(disposition.next.releaseId, disposition.next.manifestSha256);
  assertMaintenanceCompatible(target);
  const ownRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
  assertMaintenanceCompatible(await verifyReleaseTree(ownRoot, disposition.next.manifestSha256));
  const template = target.entries.find(entry => entry.path === 'apps/workspace-machine-agent/deploy/systemd/gaia-workspace-machine-agent-verified@.service');
  if (template?.kind !== 'file' || sha(await readFile('/etc/systemd/system/gaia-workspace-machine-agent-verified@.service')) !== template.sha256
    || config.disk.mountpoint !== parseMachineAgentConfig(await readFile(join(INPUT, 'initial-arm-recovery-input', disposition.recoveryId, 'config.json'), 'utf8')).disk.mountpoint) unavailable();
}

export function assertTargetInputs(disposition: NativeInitialArmDisposition, oldConfigBytes: string, oldPolicyBytes: string,
  nextConfigBytes: string, nextPolicyBytes: string): void {
  const oldConfig = parseMachineAgentConfig(oldConfigBytes), next = parseMachineAgentConfig(nextConfigBytes);
  const oldPolicy = parseOriginalNativeCapacityPolicyBytes(Buffer.from(oldPolicyBytes)), policy = parseOriginalNativeCapacityPolicyBytes(Buffer.from(nextPolicyBytes));
  if (sha(nextConfigBytes) !== disposition.next.configurationSha256 || machineAgentConfigDigest(next) !== disposition.next.configDigest
    || sha(nextPolicyBytes) !== disposition.next.nativePolicySha256 || next.nativeCapacityPolicySha256 !== disposition.next.nativePolicySha256
    || policy.build.agentReleaseSha256 !== disposition.next.manifestSha256 || policy.installationId !== oldPolicy.installationId
    || activeCapacityValueDigest({ ...next, nativeCapacityPolicySha256: oldConfig.nativeCapacityPolicySha256 }) !== activeCapacityValueDigest(oldConfig)
    || activeCapacityValueDigest({ ...policy, build: { ...policy.build, agentReleaseSha256: oldPolicy.build.agentReleaseSha256,
      independentlyQualifiedNativeProfileSha256: oldPolicy.build.independentlyQualifiedNativeProfileSha256 } }) !== activeCapacityValueDigest(oldPolicy)) unavailable();
}

export function initialArmMaintenanceGuard(disposition: NativeInitialArmDisposition, installationId: string): string {
  return bytes(parseMaintenanceIntent(JSON.stringify({ version: 1, operationId: disposition.recoveryId, action: 'upgrade', installationId,
    expectedSelectionSha256: disposition.previous.selectionSha256,
    target: { version: 1, releaseId: disposition.next.releaseId, manifestSha256: disposition.next.manifestSha256 } })));
}

async function original(files: MachineInitialArmRecoveryFiles, history: string, id: string, name: string, current: string, expected?: string): Promise<string> {
  const retained = await files.read(join(history, id + '.previous-' + name + '.json'));
  if (retained !== undefined && expected && sha(retained) === expected) return retained;
  const raw = await required(files, current);
  if (expected && sha(raw) !== expected) {
    unavailable();
  }
  return raw;
}

async function assertLocalInstallation(id: string, files: MachineInitialArmRecoveryFiles): Promise<void> {
  const { readdir, stat } = await import('node:fs/promises');
  const names = await readdir('/var/lib/gaia-machine-installations');
  if (names.length !== 1 || names[0] !== id) unavailable();
  const paths = machineServiceInstance(id);
  for (const [actual, expected] of [[INPUT, paths.input], ['/opt/gaia/workspace-machine-agent', paths.releases]] as const) {
    const one = await stat(actual), two = await stat(expected);
    if (one.dev !== two.dev || one.ino !== two.ino) unavailable();
  }
  for (const name of ['enrollment-token', 'quarantine-intent.json', 'successor-preparation.json', 'successor-prepared.json', 'bootstrap-pending.json']) {
    if (await files.read(join(INPUT, name)) !== undefined) unavailable();
  }
}

async function required(files: MachineInitialArmRecoveryFiles, path: string): Promise<string> {
  const raw = await files.read(path);
  if (raw === undefined) {
    unavailable();
  }
  return raw;
}

async function assertGuard(files: MachineInitialArmRecoveryFiles, expected: string): Promise<void> {
  if (await files.read(join(INPUT, 'maintenance-pending.json')) !== expected) unavailable();
}

function uuid(value: string): boolean { return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value); }

function unavailable(): never { throw new Error('Initial native arm correction authority or current state differs'); }
