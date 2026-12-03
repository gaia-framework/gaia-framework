import { constants, type Stats } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, readlink, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { OperatorConfigurationFiles } from '../../config/OperatorConfigurationFiles.js';
import { parseMachineAgentConfig, type MachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { parseInstalledMachineRelease, type InstalledMachineRelease } from '../../release/InstalledMachineRelease.js';
import { parseMachineBootstrapState, type MachineBootstrapState } from '../../release/MachineBootstrapState.js';
import { assertBootstrapTools } from '../../release/bootstrap/MachineBootstrapPayload.js';
import { digest, readProtectedReleaseFile } from '../../release/manifest/MachineReleaseInventory.js';
import { RELEASE_MANIFEST_NAME, MAX_RELEASE_MANIFEST_BYTES, type MachineAgentReleaseManifest, type MachineReleaseEntry } from '../../release/manifest/MachineAgentReleaseManifest.js';
import { machineServiceInstance } from '../systemd/MachineServiceInstance.js';
import { parseMachineServiceInstallation, type MachineServiceInstallation } from '../MachineServiceInstallation.js';
import { machineServiceDiskDropIn } from '../systemd/LinuxMachineService.js';
import { maintenanceServiceUnit } from '../activation/MachineMaintenanceIntent.js';
import { assertMaintenanceCompatible } from '../MachineMaintenanceCompatibility.js';
import { MachineQuarantineStorage } from '../quarantine/MachineQuarantineStorage.js';
import { MachineSuccessorAuthorizer } from './MachineSuccessorAuthorizer.js';
import { parseSuccessorPreparation, parseSuccessorPrepared } from './MachineSuccessorRecords.js';
import { successorUnavailable, validateSuccessorPreparationRequest, type SuccessorFileIdentity,
  type SuccessorPreparationIntent, type SuccessorPreparationReceipt, type SuccessorPreparationRequest } from './MachineSuccessorIntent.js';

const CANDIDATES = '/var/lib/gaia-machine-successor-candidates';
const SYSTEMD = '/etc/systemd/system';
const files = new MachineQuarantineStorage();
export type SuccessorTreeVerifier = (root: string, manifestSha256: string) => Promise<MachineAgentReleaseManifest>;
export interface SuccessorCodeBindings {
  configurationBytes: string; serviceBytes: string; selectionBytes: string; bootstrapBytes: string;
  config: MachineAgentConfig; installation: MachineServiceInstallation; selected: InstalledMachineRelease;
  bootstrap: MachineBootstrapState; input: SuccessorFileIdentity; codeSha256: string;
}

export function successorCandidatePath(request: SuccessorPreparationRequest): string {
  validateSuccessorPreparationRequest(request);
  return CANDIDATES + '/' + request.releaseId;
}

/** One shared reader for payload preparation and the independent authority observer. */
export async function readSuccessorCodeBindings(installationId: string, verifyTree: SuccessorTreeVerifier): Promise<SuccessorCodeBindings> {
  const paths = machineServiceInstance(installationId);
  await files.directory(paths.input);
  await files.directory(paths.releases);
  const before = await inputIdentity(paths.input), operator = new OperatorConfigurationFiles(paths.input);
  const configurationBytes = await operator.configuration(), serviceBytes = await operator.serviceInstallation();
  const installation = parseMachineServiceInstallation(serviceBytes), config = parseMachineAgentConfig(configurationBytes);
  if (installation.installationId !== installationId || installation.configurationSha256 !== digest(configurationBytes)
    || await operator.enrollmentToken() !== undefined) successorUnavailable();
  const selectionBytes = await operator.releaseSelection(), selected = parseInstalledMachineRelease(selectionBytes);
  await files.absent(join(paths.releases, 'bootstrap-pending.json'));
  const bootstrapBytes = await files.read(join(paths.releases, 'bootstrap-current.json'));
  if (digest(bootstrapBytes) !== installation.bootstrapAuthoritySha256) successorUnavailable();
  const bootstrap = parseMachineBootstrapState(bootstrapBytes);
  const installed = JSON.parse(await files.read(join(paths.releases, 'bootstrap-history', bootstrap.operationId + '.installed.json')));
  for (const [name, value] of Object.entries({ ...bootstrap, status: 'installed', role: 'trusted-bootstrap' })) {
    if (installed[name] !== value) successorUnavailable();
  }
  await verifyTree(join(paths.releases, 'launcher'), bootstrap.manifestSha256);
  await verifyTree(join(paths.releases, 'releases', selected.releaseId), selected.manifestSha256);
  if (JSON.stringify(before) !== JSON.stringify(await inputIdentity(paths.input))) successorUnavailable();
  const codeSha256 = digest(JSON.stringify({ selectionSha256: digest(selectionBytes), bootstrapAuthoritySha256: digest(bootstrapBytes),
    selectedManifestSha256: selected.manifestSha256, bootstrapManifestSha256: bootstrap.manifestSha256 }));

  return { configurationBytes, serviceBytes, selectionBytes, bootstrapBytes, config, installation, selected, bootstrap, input: before, codeSha256 };
}

/** Pure record construction: only code/public installation metadata and unchanged raw configuration. */
export function successorPayloadRecords(intent: SuccessorPreparationIntent, original: SuccessorCodeBindings) {
  parseSuccessorPreparation(JSON.stringify(intent));
  assertOriginalBinding(intent, original);
  const bootstrap: MachineBootstrapState = { version: 1, operationId: intent.operationId,
    sourceReleaseId: intent.request.releaseId, manifestSha256: intent.request.manifestSha256 };
  const bootstrapBytes = JSON.stringify(bootstrap) + '\n', bootstrapAuthoritySha256 = digest(bootstrapBytes);
  const installation: MachineServiceInstallation = { ...original.installation, installationId: intent.successorId, bootstrapAuthoritySha256 };
  const serviceBytes = JSON.stringify(installation) + '\n';
  const selected = { version: 2 as const, operationId: intent.operationId, releaseId: intent.request.releaseId, manifestSha256: intent.request.manifestSha256 };
  const selectionBytes = JSON.stringify(selected) + '\n';

  return { bootstrap, bootstrapBytes, bootstrapAuthoritySha256, installation, serviceBytes, selected, selectionBytes };
}

/** Exact new-recipient history, separate from accepted legacy predecessor receipt shapes. */
export function successorPayloadHistories(intent: SuccessorPreparationIntent, records: ReturnType<typeof successorPayloadRecords>) {
  parseSuccessorPreparation(JSON.stringify(intent));
  const selection = { version: 1, operationId: intent.operationId, previousSelectionSha256: null,
    selectionSha256: digest(records.selectionBytes), selected: records.selected };
  return {
    bootstrap: new Map([
      [intent.operationId + '.prepared.json', JSON.stringify({ ...records.bootstrap, status: 'prepared', role: 'trusted-bootstrap' }) + '\n'],
      [intent.operationId + '.installed.json', JSON.stringify({ ...records.bootstrap, status: 'installed', role: 'trusted-bootstrap' }) + '\n'],
    ]),
    selection: new Map([
      [intent.operationId + '.prepared.json', JSON.stringify({ ...selection, status: 'prepared', previous: null, contents: records.selectionBytes }) + '\n'],
      [intent.operationId + '.committed.json', JSON.stringify({ ...selection, status: 'committed' }) + '\n'],
    ]),
  };
}

export function assertSuccessorPayloadHistories(intent: SuccessorPreparationIntent, records: ReturnType<typeof successorPayloadRecords>,
  bootstrap: ReadonlyMap<string, string>, selection: ReadonlyMap<string, string>): void {
  const expected = successorPayloadHistories(intent, records);
  assertHistoryFiles(bootstrap, expected.bootstrap);
  assertHistoryFiles(selection, expected.selection);
}

/** Offline, one-shot provisioning. It grants no catalog/startup authority and never writes retained data. */
export class MachineSuccessorPayload {
  constructor(private readonly verifyTree: SuccessorTreeVerifier) {}

  async verifyCandidate(request: SuccessorPreparationRequest): Promise<void> {
    const root = successorCandidatePath(request);
    await files.directory(root);
    const manifest = await this.verifyTree(root, request.manifestSha256);
    assertBootstrapTools(manifest);
    assertMaintenanceCompatible(manifest);
  }

  async provision(intent: SuccessorPreparationIntent): Promise<SuccessorPreparationReceipt> {
    parseSuccessorPreparation(JSON.stringify(intent));
    await this.assertIntent(intent, true);
    const original = await readSuccessorCodeBindings(intent.request.predecessorId, this.verifyTree);
    assertOriginalBinding(intent, original);
    await this.verifyCandidate(intent.request);
    const paths = machineServiceInstance(intent.successorId), dropIn = this.dropIn(intent.successorId);
    await files.absent(paths.root);
    await files.absent(dirname(dropIn));
    await files.absent(join(SYSTEMD, maintenanceServiceUnit(intent.successorId)));
    await this.assertIntent(intent, true);
    await files.createDirectory(paths.root);
    await files.createDirectory(paths.input);
    await files.createDirectory(paths.releases);
    await files.write(join(paths.input, 'successor-preparation.json'), intent);
    await this.copyPayload(intent, paths.releases);
    await this.assertIntent(intent, true);
    const records = successorPayloadRecords(intent, original);
    await this.writeInputs(intent, original, records);
    await this.assertIntent(intent, true);
    await files.directory(SYSTEMD, false);
    await mkdir(dirname(dropIn), { mode: 0o700 });
    await files.sync(SYSTEMD);
    await writePrivateBytes(dropIn, machineServiceDiskDropIn(original.config.disk.mountpoint));
    await this.assertUnchanged(intent, original);
    const receipt: SuccessorPreparationReceipt = { version: 1, kind: 'machine-successor-prepared',
      preparationSha256: digest(JSON.stringify(intent) + '\n'), successorId: intent.successorId,
      successorInput: await inputIdentity(paths.input), bootstrapAuthoritySha256: records.bootstrapAuthoritySha256,
      serviceSha256: digest(records.serviceBytes), selectionSha256: digest(records.selectionBytes) };
    await this.verifyPrepared(intent, receipt);
    await this.assertIntent(intent, true);

    return receipt;
  }

  async verifyPrepared(intent: SuccessorPreparationIntent, receipt: SuccessorPreparationReceipt): Promise<void> {
    parseSuccessorPreparation(JSON.stringify(intent));
    parseSuccessorPrepared(JSON.stringify(receipt));
    await this.assertIntent(intent, false);
    const original = await readSuccessorCodeBindings(intent.request.predecessorId, this.verifyTree);
    assertOriginalBinding(intent, original);
    const current = await readSuccessorCodeBindings(intent.successorId, this.verifyTree);
    const records = successorPayloadRecords(intent, original);
    assertPreparedReceipt(intent, receipt, current, records);
    assertPreparedContents(original, current, records);
    const input = machineServiceInstance(intent.successorId).input;
    assertSuccessorPayloadHistories(intent, records,
      await this.readHistory(join(machineServiceInstance(intent.successorId).releases, 'bootstrap-history')),
      await this.readHistory(join(input, 'release-history')));
    if (await files.read(join(input, 'successor-preparation.json')) !== JSON.stringify(intent) + '\n') successorUnavailable();
    const dropIn = this.dropIn(intent.successorId);
    if (await files.read(dropIn) !== machineServiceDiskDropIn(original.config.disk.mountpoint)) successorUnavailable();
    await this.assertUnchanged(intent, original);
  }

  private async copyPayload(intent: SuccessorPreparationIntent, destination: string): Promise<void> {
    await files.createDirectory(join(destination, 'releases'));
    const source = successorCandidatePath(intent.request), manifest = await this.verifyTree(source, intent.request.manifestSha256);
    await copyVerifiedTree(source, join(destination, 'launcher'), manifest, intent.request.manifestSha256);
    await this.assertIntent(intent, true);
    await copyVerifiedTree(source, join(destination, 'releases', intent.request.releaseId), manifest, intent.request.manifestSha256);
    await this.assertIntent(intent, true);
    await this.verifyTree(join(destination, 'launcher'), intent.request.manifestSha256);
    await this.verifyTree(join(destination, 'releases', intent.request.releaseId), intent.request.manifestSha256);
    await this.verifyCandidate(intent.request);
  }

  private async writeInputs(intent: SuccessorPreparationIntent, original: SuccessorCodeBindings, records: ReturnType<typeof successorPayloadRecords>): Promise<void> {
    const paths = machineServiceInstance(intent.successorId);
    const histories = successorPayloadHistories(intent, records);
    await writePrivateBytes(join(paths.input, 'config.json'), original.configurationBytes);
    await files.write(join(paths.input, 'service.json'), records.installation);
    const bootstrapHistory = join(paths.releases, 'bootstrap-history');
    await files.createDirectory(bootstrapHistory);
    await writePrivateBytes(join(bootstrapHistory, intent.operationId + '.prepared.json'), histories.bootstrap.get(intent.operationId + '.prepared.json')!);
    await files.write(join(paths.releases, 'bootstrap-current.json'), records.bootstrap);
    await writePrivateBytes(join(bootstrapHistory, intent.operationId + '.installed.json'), histories.bootstrap.get(intent.operationId + '.installed.json')!);
    const history = join(paths.input, 'release-history');
    await files.createDirectory(history);
    await writePrivateBytes(join(history, intent.operationId + '.prepared.json'), histories.selection.get(intent.operationId + '.prepared.json')!);
    await files.write(join(paths.input, 'release.json'), records.selected);
    await writePrivateBytes(join(history, intent.operationId + '.committed.json'), histories.selection.get(intent.operationId + '.committed.json')!);
  }

  private async readHistory(directory: string): Promise<Map<string, string>> {
    await files.directory(directory);
    const names = await readdir(directory);
    if (names.length !== 2) successorUnavailable();
    const history = new Map<string, string>();
    for (const name of names) history.set(name, await files.read(join(directory, name)));
    return history;
  }

  private async assertIntent(intent: SuccessorPreparationIntent, live: boolean): Promise<void> {
    const predecessor = machineServiceInstance(intent.request.predecessorId).input;
    if (await files.read(join(predecessor, 'successor-preparation.json')) !== JSON.stringify(intent) + '\n') successorUnavailable();
    if (live) await new MachineSuccessorAuthorizer().assertLive(intent.issuer, intent.request);
  }

  private async assertUnchanged(intent: SuccessorPreparationIntent, original: SuccessorCodeBindings): Promise<void> {
    await this.assertIntent(intent, false);
    const current = await readSuccessorCodeBindings(intent.request.predecessorId, this.verifyTree);
    if (JSON.stringify(current) !== JSON.stringify(original)) successorUnavailable();
  }

  private dropIn(installationId: string): string { return join(SYSTEMD, maintenanceServiceUnit(installationId) + '.d', '10-retained-disk.conf'); }
}

function assertOriginalBinding(intent: SuccessorPreparationIntent, original: SuccessorCodeBindings): void {
  if (original.installation.installationId !== intent.request.predecessorId
    || JSON.stringify(original.input) !== JSON.stringify(intent.snapshot.predecessorInput)
    || digest(original.configurationBytes) !== intent.snapshot.configurationSha256
    || original.codeSha256 !== intent.snapshot.predecessorCodeSha256) successorUnavailable();
}

function assertHistoryFiles(actual: ReadonlyMap<string, string>, expected: ReadonlyMap<string, string>): void {
  if (JSON.stringify([...actual.keys()].sort()) !== JSON.stringify([...expected.keys()].sort())) successorUnavailable();
  for (const [name, bytes] of expected) if (actual.get(name) !== bytes) successorUnavailable();
}

function assertPreparedReceipt(intent: SuccessorPreparationIntent, receipt: SuccessorPreparationReceipt, current: SuccessorCodeBindings,
  records: ReturnType<typeof successorPayloadRecords>): void {
  if (receipt.successorId !== intent.successorId || receipt.preparationSha256 !== digest(JSON.stringify(intent) + '\n')
    || JSON.stringify(receipt.successorInput) !== JSON.stringify(current.input) || receipt.bootstrapAuthoritySha256 !== records.bootstrapAuthoritySha256
    || receipt.serviceSha256 !== digest(current.serviceBytes) || receipt.selectionSha256 !== digest(current.selectionBytes)) successorUnavailable();
}

function assertPreparedContents(original: SuccessorCodeBindings, current: SuccessorCodeBindings, records: ReturnType<typeof successorPayloadRecords>): void {
  if (current.configurationBytes !== original.configurationBytes || current.serviceBytes !== records.serviceBytes
    || current.selectionBytes !== records.selectionBytes || current.bootstrapBytes !== records.bootstrapBytes) successorUnavailable();
}

async function inputIdentity(input: string): Promise<SuccessorFileIdentity> {
  await files.directory(input);
  const info = await lstat(input, { bigint: true });
  return { device: String(info.dev), inode: String(info.ino) };
}

async function writePrivateBytes(path: string, bytes: string): Promise<void> {
  if (Buffer.byteLength(bytes) > 131_072) successorUnavailable();
  await files.directory(dirname(path));
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.chmod(0o600);
    await file.writeFile(bytes);
    await file.sync();
  } finally { await file.close(); }
  await files.sync(dirname(path));
}

async function copyVerifiedTree(source: string, destination: string, manifest: MachineAgentReleaseManifest, manifestSha256: string): Promise<void> {
  await mkdir(destination, { mode: 0o700 });
  await files.sync(dirname(destination));
  const directories = manifest.entries.filter(entry => entry.kind === 'directory').sort((a, b) => a.path.split('/').length - b.path.split('/').length);
  for (const directory of directories) {
    if (directory.kind !== 'directory') successorUnavailable();
    await mkdir(join(destination, directory.path), { mode: 0o700 });
  }
  for (const entry of manifest.entries) if (entry.kind !== 'directory') await copyEntry(source, destination, entry);
  const bytes = await readProtectedReleaseFile(join(source, RELEASE_MANIFEST_NAME), MAX_RELEASE_MANIFEST_BYTES);
  if (digest(bytes) !== manifestSha256) successorUnavailable();
  const file = await open(join(destination, RELEASE_MANIFEST_NAME), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally { await file.close(); }
  for (const directory of [...directories].reverse()) {
    if (directory.kind !== 'directory') successorUnavailable();
    await chmod(join(destination, directory.path), directory.mode);
    await files.sync(join(destination, directory.path));
  }
  await files.sync(destination);
}

async function copyEntry(source: string, destination: string, entry: Exclude<MachineReleaseEntry, { kind: 'directory' }>): Promise<void> {
  if (entry.kind === 'symlink') {
    if (await readlink(join(source, entry.path)) !== entry.target) successorUnavailable();
    await symlink(entry.target, join(destination, entry.path));
    return;
  }
  await copyRegularEntry(source, destination, entry);
}

async function copyRegularEntry(source: string, destination: string, entry: Extract<MachineReleaseEntry, { kind: 'file' }>): Promise<void> {
  const input = await open(join(source, entry.path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await input.stat();
    assertCopySource(before, entry);
    const output = await open(join(destination, entry.path), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, entry.mode);
    try {
      const hash = createHash('sha256');
      let bytes = 0;
      for await (const chunk of input.createReadStream({ autoClose: false, highWaterMark: 65_536 })) {
        bytes += chunk.length;
        if (bytes > entry.bytes) successorUnavailable();
        hash.update(chunk);
        await output.writeFile(chunk);
      }
      const after = await input.stat();
      if (bytes !== entry.bytes || hash.digest('hex') !== entry.sha256) successorUnavailable();
      if (before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || after.size !== before.size) successorUnavailable();
      await output.chmod(entry.mode);
      await output.sync();
    } finally { await output.close(); }
  } finally { await input.close(); }
}

function assertCopySource(info: Stats, entry: Extract<MachineReleaseEntry, { kind: 'file' }>): void {
  if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || (info.mode & 0o7777) !== entry.mode || info.size !== entry.bytes) successorUnavailable();
}
