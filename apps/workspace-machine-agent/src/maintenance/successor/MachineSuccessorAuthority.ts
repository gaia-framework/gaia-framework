import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { MachineAssignmentSchema } from '@gaia-framework/workspace-machine-protocol';
import type { Stats } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { machineStatePath } from '../../config/MachineAgentConfig.js';
import { MachineIdentity } from '../../identity/MachineIdentity.js';
import { createLocalMachineDockerClient } from '../../infrastructure/docker/createLocalMachineDockerClient.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { ExistingProtectedState } from '../../state/ExistingProtectedState.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { RetainedDataDisk } from '../../storage/RetainedDataDisk.js';
import { LinuxMachineService } from '../systemd/LinuxMachineService.js';
import { LinuxMachineUnitQuarantine, type QuarantineMask } from '../quarantine/LinuxMachineUnitQuarantine.js';
import { assertMaintenanceCompatible } from '../MachineMaintenanceCompatibility.js';
import { MachineMaintenanceCatalog } from '../activation/MachineMaintenanceCatalog.js';
import { MachineMaintenanceIdle } from '../activation/MachineMaintenanceIdle.js';
import { checksum } from '../activation/MachineMaintenanceIntent.js';
import { assertNativeRecipientProcess } from './MachineNativeRecipient.js';
import { MachineQuarantineFiles, quarantineOriginalDigest, type QuarantineOriginal } from '../quarantine/MachineQuarantineFiles.js';
import { validateQuarantineIntent, type MachineQuarantineIntent } from '../quarantine/MachineQuarantineIntent.js';
import { MachineQuarantineStorage } from '../quarantine/MachineQuarantineStorage.js';
import type { QuarantineObservations } from '../quarantine/MachineQuarantineCoordinator.js';
import { machineServiceInstance } from '../systemd/MachineServiceInstance.js';
import { MachineSuccessorFiles } from './MachineSuccessorFiles.js';
import { assertRecipientBinding, type SuccessorHistoryEntry } from './MachineSuccessorHistory.js';
import { exactFields, successorUnavailable, validateSuccessorPreparationRequest, type NativeSuccessorRecipient, type SuccessorHandoffIntent,
  type SuccessorPreparationIntent, type SuccessorPreparationReceipt, type SuccessorPreparationRequest, type SuccessorSnapshot } from './MachineSuccessorIntent.js';
import { MachineSuccessorPayload, readSuccessorCodeBindings, type SuccessorCodeBindings, type SuccessorTreeVerifier } from './MachineSuccessorPayload.js';
import { parseSuccessorHandoff, parseSuccessorPreparation, parseSuccessorPrepared, validateNativeRecipient } from './MachineSuccessorRecords.js';

type PreparedPhase = 'staging' | 'offline' | 'running' | 'admission';
interface RetainedDigests { retainedAuthoritySha256: string; retainedStateSha256?: string }
interface PredecessorAuthority {
  binding: SuccessorCodeBindings; original: QuarantineOriginal; quarantine: MachineQuarantineIntent;
  quarantineBytes: string; maskedBytes: string; terminalBytes: string; mask: QuarantineMask;
  terminalStateSha256: string;
}
interface QuarantineDispositionRecord {
  version: 1; dispositionId: string; intentSha256: string; disposition: 'abandoned_outcome_unknown'; admissionAllowed: false;
  mask: QuarantineMask;
}
interface QuarantineTerminalRecord extends QuarantineDispositionRecord {
  observations: QuarantineObservations; gracefulApplicationDrainProven: false; physicalWriterFenceProven: false;
}

/** Read-only authority observations. The caller owns coordinator/admission/offline locks and durable phase writes. */
export class MachineSuccessorAuthority {
  private readonly files = new MachineQuarantineStorage();

  private get catalog(): MachineMaintenanceCatalog { return new MachineMaintenanceCatalog(); }
  private readonly ledger = new MachineSuccessorFiles();

  constructor(private readonly verifyTree: SuccessorTreeVerifier) {}

  async observePreparation(request: SuccessorPreparationRequest, preparedIntent?: SuccessorPreparationIntent): Promise<SuccessorSnapshot> {
    validateSuccessorPreparationRequest(request);
    if (preparedIntent) {
      parseSuccessorPreparation(JSON.stringify(preparedIntent));
      if (JSON.stringify(preparedIntent.request) !== JSON.stringify(request)) successorUnavailable();
    }
    const allowance = { request, preparation: preparedIntent,
      phase: preparedIntent ? 'prepared-intent' as const : 'before-preparation' as const };
    await this.catalog.assertSuccessor(allowance);
    const predecessor = await this.predecessor(request);
    await this.files.directory('/var/lib/gaia-machine-successor-candidates');
    assertMaintenanceCompatible(await this.verifyTree('/var/lib/gaia-machine-successor-candidates/' + request.releaseId, request.manifestSha256));
    const retained = await this.retained(predecessor.binding, false, true);
    if (retained.retainedStateSha256 !== predecessor.terminalStateSha256) successorUnavailable();
    const snapshot = this.snapshot(request, predecessor, retained);
    if (preparedIntent && JSON.stringify(snapshot) !== JSON.stringify(preparedIntent.snapshot)) successorUnavailable();
    await this.assertPredecessorUnchanged(predecessor);
    await this.catalog.assertSuccessor(allowance);

    return snapshot;
  }

  async verifyPrepared(preparation: SuccessorPreparationIntent, prepared: SuccessorPreparationReceipt,
    phase: PreparedPhase, expectedStateSha256?: string): Promise<void> {
    const observed = await this.prepared(preparation, prepared, phase);
    assertSuccessorRetainedState(preparation.snapshot, observed.retained, phase, expectedStateSha256);
    const state = await observed.service.verifyInstallation();
    assertSuccessorServicePhase(state, phase);
    if (phase === 'running') {
      const history = await this.ledger.history(preparation, prepared);
      const recipient = successorRunningRecipient(history, expectedStateSha256 ?? preparation.snapshot.retainedStateSha256);
      await assertNativeRecipientProcess(recipient, observed.service);
    }
    await this.assertPredecessorUnchanged(observed.predecessor);
    await this.assertRecipientFiles(preparation, prepared, observed.predecessor.binding);
  }

  async assertHandoffSource(intent: SuccessorHandoffIntent): Promise<string> {
    parseSuccessorHandoff(JSON.stringify(intent));
    const observed = await this.prepared(intent.preparation, intent.prepared, 'source');
    const latest = (await this.ledger.history(intent.preparation, intent.prepared)).at(-1);
    const state = await observed.service.verifyInstallation();
    const retainedStateSha256 = checksum(observed.retained.retainedStateSha256);
    const recipient = assertSuccessorHandoffTip(intent, latest, state, retainedStateSha256);
    await this.assertSourceProcess(intent, recipient, observed.service);
    await this.assertPredecessorUnchanged(observed.predecessor);
    await this.assertRecipientFiles(intent.preparation, intent.prepared, observed.predecessor.binding);

    return retainedStateSha256;
  }

  /** A new durable restart intent pins fresh idle state, never a historical PID as current authority. */
  async assertRestartSource(intent: SuccessorHandoffIntent): Promise<'active' | 'inactive'> {
    parseSuccessorHandoff(JSON.stringify(intent));
    const observed = await this.prepared(intent.preparation, intent.prepared, 'source');
    assertSuccessorRetainedState(intent.preparation.snapshot, observed.retained, 'offline', intent.retainedStateSha256);
    const history = await this.ledger.history(intent.preparation, intent.prepared);
    const previous = assertSuccessorRestartPending(intent, history);
    const state = await observed.service.verifyInstallation();
    const recipient = assertSuccessorHandoffTip(intent, previous, state, checksum(observed.retained.retainedStateSha256));
    await this.assertSourceProcess(intent, recipient, observed.service);
    await this.assertPredecessorUnchanged(observed.predecessor);
    await this.assertRecipientFiles(intent.preparation, intent.prepared, observed.predecessor.binding);

    return recipient ? 'active' : 'inactive';
  }

  private async assertSourceProcess(intent: SuccessorHandoffIntent, recipient: NativeSuccessorRecipient | undefined,
    service: LinuxMachineService): Promise<void> {
    if (recipient) await assertNativeRecipientProcess(recipient, service);
    else await new LinuxMachineUnitQuarantine(intent.request.successorId).before();
  }

  async verifyRecipient(recipient: NativeSuccessorRecipient): Promise<void> {
    validateNativeRecipient(recipient);
    const { preparation, prepared } = await this.ledger.preparedForRecipient(recipient.installationId);
    await this.verifyPrepared(preparation, prepared, 'admission');
    const latest = (await this.ledger.history(preparation, prepared)).at(-1);
    if (!latest) successorUnavailable();
    assertRecipientBinding(recipient, latest.intent);
    const binding = await readSuccessorCodeBindings(recipient.installationId, this.verifyTree);
    await assertNativeRecipientProcess(recipient, new LinuxMachineService(recipient.installationId, binding.config.disk.mountpoint));
  }

  private async prepared(preparation: SuccessorPreparationIntent, prepared: SuccessorPreparationReceipt,
    phase: PreparedPhase | 'source') {
    assertPreparedReference(preparation, prepared);
    const allowance = { request: preparation.request, preparation, prepared, phase: phase === 'staging' ? 'staging' as const : 'ready' as const };
    await this.catalog.assertSuccessor(allowance);
    await new MachineSuccessorPayload(this.verifyTree).verifyPrepared(preparation, prepared);
    const predecessor = await this.predecessor(preparation.request);
    const binding = await readSuccessorCodeBindings(preparation.successorId, this.verifyTree);
    assertSuccessorPublicBindings(preparation, prepared, predecessor.binding, binding);
    const retained = await this.retained(binding, phase === 'admission', phase !== 'admission');
    const snapshot = this.snapshot(preparation.request, predecessor, { ...retained,
      retainedStateSha256: preparation.snapshot.retainedStateSha256 });
    assertSuccessorImmutableSnapshot(preparation.snapshot, snapshot);
    if (phase !== 'staging') await this.ledger.history(preparation, prepared);
    const service = new LinuxMachineService(preparation.successorId, binding.config.disk.mountpoint);
    await this.catalog.assertSuccessor(allowance);

    return { predecessor, binding, retained, service };
  }

  private async predecessor(request: SuccessorPreparationRequest): Promise<PredecessorAuthority> {
    assertMachineReleaseId(request.predecessorId);
    const input = machineServiceInstance(request.predecessorId).input;
    const quarantineBytes = await this.files.read(join(input, 'quarantine-intent.json'));
    const quarantine = JSON.parse(quarantineBytes) as MachineQuarantineIntent;
    validateQuarantineIntent(quarantine);
    if (quarantine.request.installationId !== request.predecessorId) successorUnavailable();
    const quarantineFiles = new MachineQuarantineFiles(input);
    await quarantineFiles.assertOriginal(quarantine);
    const original = await quarantineFiles.original(quarantine.request);
    const history = join(input, 'quarantine-history');
    await this.files.directory(history);
    const expected = [quarantine.dispositionId + '.masked.json', quarantine.dispositionId + '.terminal.json'].sort(compareOrdinalStrings);
    if (JSON.stringify((await readdir(history)).sort(compareOrdinalStrings)) !== JSON.stringify(expected)) successorUnavailable();
    const maskedBytes = await this.files.read(join(history, quarantine.dispositionId + '.masked.json'));
    const terminalBytes = await this.files.read(join(history, quarantine.dispositionId + '.terminal.json'));
    if (digest(terminalBytes) !== request.terminalSha256) successorUnavailable();
    const binding = await readSuccessorCodeBindings(request.predecessorId, this.verifyTree);
    const terminal = assertSuccessorQuarantineRecords(quarantine, original, maskedBytes, terminalBytes, binding);
    const service = new LinuxMachineService(request.predecessorId, binding.config.disk.mountpoint);
    await service.verifySources();
    await service.assertGlobalInactive();
    await new LinuxMachineUnitQuarantine(request.predecessorId).verify(terminal.mask);

    return { binding, quarantine, original, quarantineBytes, maskedBytes, terminalBytes,
      mask: terminal.mask, terminalStateSha256: terminal.retainedStateSha256 };
  }

  private async assertPredecessorUnchanged(before: PredecessorAuthority): Promise<void> {
    const input = machineServiceInstance(before.quarantine.request.installationId).input;
    await new MachineQuarantineFiles(input).assertOriginal(before.quarantine);
    const history = join(input, 'quarantine-history', before.quarantine.dispositionId);
    if (await this.files.read(join(input, 'quarantine-intent.json')) !== before.quarantineBytes
      || await this.files.read(history + '.masked.json') !== before.maskedBytes
      || await this.files.read(history + '.terminal.json') !== before.terminalBytes) successorUnavailable();
    const binding = await readSuccessorCodeBindings(before.quarantine.request.installationId, this.verifyTree);
    if (binding.configurationBytes !== before.binding.configurationBytes || binding.serviceBytes !== before.binding.serviceBytes
      || binding.codeSha256 !== before.binding.codeSha256 || JSON.stringify(binding.input) !== JSON.stringify(before.binding.input)) successorUnavailable();
    await new LinuxMachineUnitQuarantine(before.quarantine.request.installationId).verify(before.mask);
  }

  private async assertRecipientFiles(preparation: SuccessorPreparationIntent, prepared: SuccessorPreparationReceipt,
    predecessor: SuccessorCodeBindings): Promise<void> {
    assertSuccessorPublicBindings(preparation, prepared, predecessor,
      await readSuccessorCodeBindings(preparation.successorId, this.verifyTree));
  }

  private async retained(binding: SuccessorCodeBindings, writable: boolean, idle: boolean): Promise<RetainedDigests> {
    const disk = new RetainedDataDisk(binding.config.disk);
    const observeDisk = () => writable ? disk.verify() : disk.inspectReadOnly();
    const before = await observeDisk();
    await assertRetainedPaths(binding, before.device);
    const root = machineStatePath(binding.config), state = new ExistingProtectedState(root);
    const identity = await MachineIdentity.loadExisting(new ProtectedStateDirectory(root));
    if (identity.machineId !== binding.installation.assignment.machineId || identity.publicKey !== binding.installation.publicKey) successorUnavailable();
    const assignment = MachineAssignmentSchema.parse(JSON.parse(await state.read('identity', 'assignment.json')));
    if (JSON.stringify(assignment) !== JSON.stringify(binding.installation.assignment)) successorUnavailable();
    if (idle) await new MachineMaintenanceIdle(createLocalMachineDockerClient(), binding.config, binding.installation, { verify: observeDisk }).assertIdle();
    const identityRows = await protectedRows(state, 'identity');
    const diskIdentity = { mountpoint: before.mountpoint, filesystemUuid: before.filesystemUuid, device: before.device };
    const retainedAuthoritySha256 = digest(JSON.stringify({ identity: identityRows, disk: diskIdentity,
      statePath: root, workspacesPath: join(binding.config.disk.mountpoint, 'managed-workspaces') }));
    const retainedStateSha256 = idle ? await protectedStateDigest(state) : undefined;
    const after = await observeDisk();
    if (JSON.stringify(diskIdentity) !== JSON.stringify({ mountpoint: after.mountpoint, filesystemUuid: after.filesystemUuid, device: after.device })) successorUnavailable();
    if (JSON.stringify(identityRows) !== JSON.stringify(await protectedRows(state, 'identity'))) successorUnavailable();
    await assertRetainedPaths(binding, after.device);

    return { retainedAuthoritySha256, retainedStateSha256 };
  }

  private snapshot(request: SuccessorPreparationRequest, predecessor: PredecessorAuthority,
    retained: RetainedDigests): SuccessorSnapshot {
    return { predecessorInput: predecessor.binding.input, pendingSha256: predecessor.original.snapshot.pendingSha256,
      quarantineSha256: digest(predecessor.quarantineBytes), terminalSha256: digest(predecessor.terminalBytes),
      originalSha256: quarantineOriginalDigest(predecessor.original), configurationSha256: digest(predecessor.binding.configurationBytes),
      retainedAuthoritySha256: retained.retainedAuthoritySha256, retainedStateSha256: checksum(retained.retainedStateSha256),
      candidateManifestSha256: request.manifestSha256, predecessorCodeSha256: predecessor.binding.codeSha256,
      maskSha256: digest(JSON.stringify(predecessor.mask)) };
  }
}

function assertPreparedReference(preparation: SuccessorPreparationIntent, prepared: SuccessorPreparationReceipt): void {
  parseSuccessorPreparation(JSON.stringify(preparation));
  parseSuccessorPrepared(JSON.stringify(prepared));
  if (prepared.successorId !== preparation.successorId || prepared.preparationSha256 !== digest(JSON.stringify(preparation) + '\n')) successorUnavailable();
}

export function assertSuccessorImmutableSnapshot(expected: SuccessorSnapshot, actual: SuccessorSnapshot): void {
  const authority = (snapshot: SuccessorSnapshot) => Object.fromEntries(Object.entries(snapshot).filter(([name]) => name !== 'retainedStateSha256'));
  if (JSON.stringify(authority(expected)) !== JSON.stringify(authority(actual))) successorUnavailable();
}

export function assertSuccessorRetainedState(snapshot: SuccessorSnapshot, actual: RetainedDigests,
  phase: PreparedPhase, expectedStateSha256 = snapshot.retainedStateSha256): void {
  if (actual.retainedAuthoritySha256 !== snapshot.retainedAuthoritySha256) successorUnavailable();
  if (phase !== 'admission' && actual.retainedStateSha256 !== checksum(expectedStateSha256)) successorUnavailable();
}

export function assertSuccessorServicePhase(state: Record<string, string>, phase: PreparedPhase): void {
  if (phase === 'staging' || phase === 'offline') {
    if (state.ActiveState !== 'inactive' || state.MainPID !== '0') successorUnavailable();
  } else if (state.ActiveState !== 'active' || !/^[1-9]\d*$/.test(state.MainPID)) successorUnavailable();
}

export function assertSuccessorPublicBindings(preparation: SuccessorPreparationIntent, prepared: SuccessorPreparationReceipt,
  predecessor: SuccessorCodeBindings, successor: SuccessorCodeBindings): void {
  assertPreparedReference(preparation, prepared);
  if (successor.configurationBytes !== predecessor.configurationBytes || digest(successor.configurationBytes) !== preparation.snapshot.configurationSha256
    || JSON.stringify(successor.installation.assignment) !== JSON.stringify(predecessor.installation.assignment)
    || successor.installation.publicKey !== predecessor.installation.publicKey || successor.installation.installationId !== preparation.successorId) successorUnavailable();
  if (JSON.stringify(successor.input) !== JSON.stringify(prepared.successorInput)
    || digest(successor.serviceBytes) !== prepared.serviceSha256 || digest(successor.selectionBytes) !== prepared.selectionSha256
    || digest(successor.bootstrapBytes) !== prepared.bootstrapAuthoritySha256) successorUnavailable();
  assertSuccessorSelectedCode(preparation, successor);
}

function assertSuccessorSelectedCode(preparation: SuccessorPreparationIntent, successor: SuccessorCodeBindings): void {
  const { request, operationId } = preparation, { selected, bootstrap } = successor;
  if (selected.version !== 2 || selected.operationId !== operationId || selected.releaseId !== request.releaseId
    || selected.manifestSha256 !== request.manifestSha256) successorUnavailable();
  if (bootstrap.operationId !== operationId || bootstrap.sourceReleaseId !== request.releaseId
    || bootstrap.manifestSha256 !== request.manifestSha256) successorUnavailable();
}

export function assertSuccessorHandoffTip(intent: SuccessorHandoffIntent, latest: SuccessorHistoryEntry | undefined,
  service: Record<string, string>, retainedStateSha256: string): NativeSuccessorRecipient | undefined {
  checksum(retainedStateSha256);
  if (intent.request.action === 'activate') {
    assertSuccessorActivationSource(intent, latest, retainedStateSha256);
    assertSuccessorServicePhase(service, 'offline');
    return undefined;
  }
  if (!latest?.completion || latest.completionSha256 !== intent.request.previousCompletionSha256) successorUnavailable();
  if (service.ActiveState === 'inactive') {
    assertSuccessorInactiveRestart(service);
    return undefined;
  }
  assertSuccessorServicePhase(service, 'running');
  if (service.MainPID !== String(latest.completion.recipient.pid) || service.InvocationID !== latest.completion.recipient.invocationId) successorUnavailable();

  return latest.completion.recipient;
}

function assertSuccessorActivationSource(intent: SuccessorHandoffIntent, latest: SuccessorHistoryEntry | undefined,
  retainedStateSha256: string): void {
  if (latest || intent.request.previousCompletionSha256 !== null
    || retainedStateSha256 !== intent.preparation.snapshot.retainedStateSha256) successorUnavailable();
}

function assertSuccessorInactiveRestart(service: Record<string, string>): void {
  if (service.MainPID !== '0' || service.Result !== 'success' || service.ExecMainStatus !== '0') successorUnavailable();
}

export function assertSuccessorRestartPending(intent: SuccessorHandoffIntent,
  history: readonly SuccessorHistoryEntry[]): SuccessorHistoryEntry {
  const latest = history.at(-1);
  if (!latest || latest.ticket || latest.claim || latest.completion) successorUnavailable();
  if (intent.request.action !== 'restart' || JSON.stringify(latest.intent) !== JSON.stringify(intent)) successorUnavailable();
  const previous = history.at(-2);
  if (!previous?.completion || previous.completionSha256 !== intent.request.previousCompletionSha256) successorUnavailable();
  return previous;
}

/** A fresh authorized restart is observed once before its new ticket/claim exists, against its exact completed predecessor. */
export function successorRunningRecipient(history: readonly SuccessorHistoryEntry[], expectedStateSha256: string): NativeSuccessorRecipient {
  const latest = history.at(-1);
  if (!latest) successorUnavailable();
  if (latest.intent.retainedStateSha256 !== checksum(expectedStateSha256)) successorUnavailable();
  if (latest.claim) return latest.claim.recipient;
  if (latest.ticket || latest.completion || latest.intent.request.action !== 'restart') successorUnavailable();
  const previous = history.at(-2);
  if (!previous?.completion || previous.completionSha256 !== latest.intent.request.previousCompletionSha256) successorUnavailable();
  assertRecipientBinding(previous.completion.recipient, latest.intent);

  return previous.completion.recipient;
}

export function assertSuccessorQuarantineRecords(intent: MachineQuarantineIntent,
  original: { inspection: Pick<QuarantineOriginal['inspection'], 'observations'> },
  maskedBytes: string, terminalBytes: string, binding: SuccessorCodeBindings): { mask: QuarantineMask; retainedStateSha256: string } {
  const masked = JSON.parse(maskedBytes) as QuarantineDispositionRecord, terminal = JSON.parse(terminalBytes) as QuarantineTerminalRecord;
  const dispositionFields = ['version', 'dispositionId', 'intentSha256', 'disposition', 'admissionAllowed', 'mask'];
  exactFields(masked, dispositionFields);
  exactFields(terminal, [...dispositionFields, 'observations', 'gracefulApplicationDrainProven', 'physicalWriterFenceProven']);
  assertQuarantineDisposition(masked, intent);
  assertQuarantineDisposition(terminal, intent);
  if (JSON.stringify(masked.mask) !== JSON.stringify(terminal.mask) || !terminal.mask
    || terminal.gracefulApplicationDrainProven !== false || terminal.physicalWriterFenceProven !== false) successorUnavailable();
  assertQuarantineBinding(terminal.observations, binding);
  assertOriginalObservations(terminal.observations, original.inspection.observations, binding.installation.installationId);

  return { mask: terminal.mask, retainedStateSha256: checksum(terminal.observations.retainedStateSha256) };
}

function assertQuarantineDisposition(record: QuarantineDispositionRecord, intent: MachineQuarantineIntent): void {
  if (record?.version !== 1 || record.dispositionId !== intent.dispositionId || record.intentSha256 !== digest(JSON.stringify(intent) + '\n')
    || record.disposition !== 'abandoned_outcome_unknown' || record.admissionAllowed !== false) successorUnavailable();
}

function assertQuarantineBinding(observed: QuarantineObservations, binding: SuccessorCodeBindings): void {
  if (!observed) successorUnavailable();
  if (observed.configurationSha256 !== digest(binding.configurationBytes) || observed.installationSha256 !== digest(binding.serviceBytes)
    || observed.selectionSha256 !== digest(binding.selectionBytes) || observed.bootstrapAuthoritySha256 !== digest(binding.bootstrapBytes)) successorUnavailable();
}

function assertOriginalObservations(observed: QuarantineOriginal['inspection']['observations'], inspected: QuarantineOriginal['inspection']['observations'], installationId: string): void {
  if (observed.selectionSha256 !== inspected.selectionSha256 || observed.configurationSha256 !== inspected.configurationSha256
    || observed.bootstrapAuthoritySha256 !== inspected.bootstrapAuthoritySha256) successorUnavailable();
  if (observed.installedAndBootstrapTreesVerified !== true || observed.existingIdentityAndRetainedIdleObserved !== true
    || observed.retainedDataReadOnlyInInspector !== true) successorUnavailable();
  assertOriginalService(observed, inspected, installationId);
}

function assertOriginalService(observed: QuarantineOriginal['inspection']['observations'], inspected: QuarantineOriginal['inspection']['observations'], installationId: string): void {
  const expectedUnit = 'gaia-workspace-machine-agent-verified@' + installationId + '.service';
  if (observed.service?.unit !== expectedUnit || observed.service.activeState !== 'inactive' || observed.service.mainPid !== 0
    || inspected.service.unit !== expectedUnit) successorUnavailable();
}

async function protectedRows(state: ExistingProtectedState, directory: string): Promise<string[][]> {
  const names = (await state.names(directory)).sort(compareOrdinalStrings);
  if (names.length > 4096) successorUnavailable();
  const rows: string[][] = [];
  for (const name of names) rows.push([name, digest(await state.read(directory, name))]);
  return rows;
}

async function protectedStateDigest(state: ExistingProtectedState): Promise<string> {
  const directories = (await readdir(state.root)).sort(compareOrdinalStrings), rows: string[][] = [];
  if (directories.length > 64) successorUnavailable();
  for (const directory of directories) for (const [name, sha256] of await protectedRows(state, directory)) rows.push([directory, name, sha256]);
  return digest(JSON.stringify(rows));
}

async function assertRetainedPaths(binding: SuccessorCodeBindings, device: string): Promise<void> {
  const mountpoint = binding.config.disk.mountpoint, root = machineStatePath(binding.config);
  assertSuccessorRetainedMounts(await readFile('/proc/self/mountinfo', 'utf8'), mountpoint, device);
  const mounted = await lstat(mountpoint);
  for (const path of [root, join(mountpoint, 'managed-workspaces')]) {
    let info;
    try { info = await lstat(path); }
    catch (error) {
      if (path !== root && (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    assertRetainedPathInfo(info, mounted.dev);
    if (await realpath(path) !== path) successorUnavailable();
  }
}

function assertRetainedPathInfo(info: Stats, device: number): void {
  if (!info.isDirectory() || info.isSymbolicLink() || info.dev !== device || info.uid !== 0 || (info.mode & 0o077) !== 0) successorUnavailable();
}

/** Bind aliases on the same filesystem are still different mount authority and cannot sit beneath the retained root. */
export function assertSuccessorRetainedMounts(contents: string, mountpoint: string, device: string): void {
  if (Buffer.byteLength(contents) > 4_194_304) successorUnavailable();
  let found = 0;
  for (const line of contents.trim().split('\n')) {
    const mount = retainedMountRecord(line);
    if (mount.target.startsWith(mountpoint + '/')) successorUnavailable();
    if (mount.target === mountpoint) {
      if (mount.device !== device || mount.filesystem !== 'ext4' || mount.root !== '/') successorUnavailable();
      found++;
    }
  }
  // A read-only operator namespace can stack a bind of the same full filesystem at the root itself.
  // RetainedDataDisk independently qualifies the visible top mount and its required ro/rw mode.
  if (found < 1) successorUnavailable();
}

function retainedMountRecord(line: string): { target: string; device: string; filesystem: string; root: string } {
  const fields = line.split(' '), separator = fields.indexOf('-');
  if (separator < 6 || fields.length < separator + 4 || !/^\d+:\d+$/.test(fields[2])) successorUnavailable();
  const target = fields[4].replace(/\\(040|011|012|134)/g, (_match, octal: string) => String.fromCodePoint(Number.parseInt(octal, 8)));
  return { target, device: fields[2], filesystem: fields[separator + 1], root: fields[3] };
}
