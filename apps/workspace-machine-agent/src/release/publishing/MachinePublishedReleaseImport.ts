import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { acquireMachineReleaseMutation } from '../../maintenance/activation/MachineMaintenanceLocks.js';
import { assertNoPendingBootstrapDeployment } from '../MachineBootstrapState.js';
import { extractMachineReleaseArchive } from '../archive/MachineReleaseArchive.js';
import { assertArchiveDirectory, assertArchiveOperator, assertSameDirectory, createArchiveFile } from '../archive/MachineReleaseArchiveFiles.js';
import { absentReleaseTarget, syncReleasePath, syncReleasePayload } from '../installation/MachineReleaseDurability.js';
import { assertMachineReleaseId } from '../installation/MachineReleaseStaging.js';
import { verifyReleaseTree } from '../verifyMachineAgentRelease.js';
import { MAX_RELEASE_ARCHIVE_BYTES } from '../archive/MachineReleaseUstar.js';
import { MAX_RELEASE_MANIFEST_BYTES } from '../manifest/MachineAgentReleaseManifest.js';
import { authenticatePublishedRelease, assertPublisherIntent, PUBLISHED_NAMES, PUBLISHER_DESCRIPTOR_LIMIT,
  publisherJson, publisherObject, type AuthenticatedPublishedTuple, type PublisherReleaseIntent } from '../MachinePublishedDistribution.js';
import { assertCurrentPublisherPolicy, assertPublisherPolicyIndependent, copyPublisherFile, MACHINE_PUBLISHER_POLICY,
  readCurrentPublisherPolicy, readPublisherFile, type ProtectedPublisherPolicy, type PublisherPolicyLocations } from './MachinePublisherPolicy.js';

export interface PublisherImportLocations extends PublisherPolicyLocations { store: string }
export interface PublisherImportRequest { distributionDirectory: string; releaseId: string; expected: PublisherReleaseIntent }
export interface PublishedPrivateRelease { releaseId: string; operationId: string; root: string; manifestSha256: string }
export type PublishedImportFailureOutcome =
  | { status: 'UNCOMMITTED_PRIVATE_IMPORT_FAILED_RETAINED'; committed: false; operationId: string; releaseId: string; failureJournalPersisted: boolean }
  | { status: 'PRIVATE_IMPORT_COMMIT_DURABILITY_UNCERTAIN'; committed: 'unknown'; release: PublishedPrivateRelease }
  | { status: 'COMMITTED_PRIVATE_IMPORT_REPORTING_UNCERTAIN'; committed: true; release: PublishedPrivateRelease };
/** A reporting error cannot revoke a private import that already crossed its durable complete commit point. */
export class MachinePublishedImportOutcomeError extends Error {
  constructor(readonly outcome: PublishedImportFailureOutcome, original: unknown, readonly journalError?: unknown) {
    super(outcome.status, { cause: original });
    this.outcome = Object.freeze(outcome);
    this.name = 'MachinePublishedImportOutcomeError';
    // Preserve exact causes for trusted inspection, but do not serialize arbitrary failure values.
    Object.defineProperty(this, 'cause', { value: original, enumerable: false, writable: false, configurable: false });
    Object.defineProperty(this, 'journalError', { value: journalError, enumerable: false, writable: false, configurable: false });
  }
}
interface ImportCommitState { phase: 'precommit' | 'publishing' | 'committed'; release?: PublishedPrivateRelease }

/** Trusted composition only: both import and independent policy updater must use this same protocol. */
export interface PublisherMutationGate { run<T>(operation: () => Promise<T>): Promise<T> }
export const MACHINE_PUBLISHER_STORE = '/opt/gaia/workspace-machine-agent/publisher-admission';
interface ImportBinding { version: 1; kind: 'publisher-private-release-binding'; releaseId: string; operationId: string; tuple: AuthenticatedPublishedTuple }
interface ImportComplete extends ImportBinding {
  status: 'complete-private-import'; policySha256: string; policyGeneration: number; generationFloor: number; minimumReleaseVersion: string;
}
const maxima: Record<typeof PUBLISHED_NAMES[number], number> = {
  'native-payload.tar': MAX_RELEASE_ARCHIVE_BYTES, 'release-distribution.json': PUBLISHER_DESCRIPTOR_LIMIT,
  'release-distribution.sig': 64, 'release-manifest.json': MAX_RELEASE_MANIFEST_BYTES
};
/** Existing coordinator -> release order. Policy updates must never acquire this after an agent lock. */
export const machinePublisherMutationGate: PublisherMutationGate = {
  async run<T>(operation: () => Promise<T>): Promise<T> {
    const gate = await acquireMachineReleaseMutation(new ProtectedStateDirectory('/run/gaia-workspace-machine-agent'));
    try {
      await assertNoPendingBootstrapDeployment();
      return await operation();
    } finally { await gate.release(); }
  }
};
/** No CLI/export from index yet. Default missing/disabled independent policy refuses before allocating an import. */
export function machinePublishedReleaseImports(): MachinePublishedReleaseImports {
  return new MachinePublishedReleaseImports({ store: MACHINE_PUBLISHER_STORE, ...MACHINE_PUBLISHER_POLICY }, machinePublisherMutationGate);
}

/** Root-owned private import domain, not incoming/install/select/start. Locations and gate are trusted host composition, never artifact fields. */
export class MachinePublishedReleaseImports {
  constructor(private readonly locations: PublisherImportLocations, private readonly gate: PublisherMutationGate) {
    this.locations = Object.freeze({ ...locations });
  }

  async import(request: PublisherImportRequest): Promise<PublishedPrivateRelease> {
    assertArchiveOperator();
    assertMachineReleaseId(request.releaseId);
    assertPublisherIntent(request.expected);
    assert.equal(resolve(request.distributionDirectory), request.distributionDirectory);
    assertPublisherPolicyIndependent(this.locations, request.distributionDirectory, this.locations.store);
    const intent = Object.freeze({ ...request.expected });
    request = Object.freeze({ ...request, expected: intent });
    const snapshot = await this.gate.run(async () => {
      const current = await readCurrentPublisherPolicy(this.locations);
      await this.initialize();
      await absentReleaseTarget(this.bindingPath(request.releaseId));
      return current;
    });
    const operationId = randomUUID(), operation = this.operationPath(operationId);
    await mkdir(operation, { mode: 0o700 });
    await assertArchiveDirectory(operation, true);
    await syncReleasePath(dirname(operation), true);
    await writePrivateRecord(join(operation, 'intent.json'), { version: 1, kind: 'publisher-private-import-intent',
      releaseId: request.releaseId, operationId, expected: intent });
    const commit: ImportCommitState = { phase: 'precommit' };
    try { return await this.prepareAndCommit(request, intent, snapshot, operationId, operation, commit); }
    catch (error) { return this.reportImportFailure(error, commit, request.releaseId, operationId, operation); }
  }

  /** The trusted caller must finish its use decision within this callback; returned paths are not durable authority. */
  async withAdmittedRelease<T>(releaseId: string, expected: PublisherReleaseIntent,
    use: (release: PublishedPrivateRelease) => Promise<T>): Promise<T> {
    assertArchiveOperator();
    assertMachineReleaseId(releaseId);
    assertPublisherIntent(expected);
    const intent = Object.freeze({ ...expected });
    assertPublisherPolicyIndependent(this.locations, this.locations.store, this.locations.store);

    return this.gate.run(async () => {
      const current = await readCurrentPublisherPolicy(this.locations);
      const binding = await this.readBinding(releaseId), operation = this.operationPath(binding.operationId);
      const complete = await this.readComplete(operation, binding);
      const authenticated = await verifyDistribution(join(operation, 'distribution'), current, intent);
      assert.deepEqual(authenticated, complete.tuple, 'Admission tuple changed');
      const root = join(operation, 'payload'), before = await assertArchiveDirectory(root, true);
      await verifyReleaseTree(root, authenticated.manifestSha256);
      await assertCurrentPublisherPolicy(current);
      assertSameDirectory(before, await assertArchiveDirectory(root, true));
      return use({ releaseId, operationId: binding.operationId, root, manifestSha256: authenticated.manifestSha256 });
    });
  }

  private async initialize(): Promise<void> {
    await assertArchiveDirectory(this.locations.store, true); // Independently allocated host root; never create parents or alias it.
    for (const name of ['operations', 'bindings']) await privateChild(this.locations.store, name);
  }

  private operationPath(operationId: string): string {
    assertMachineReleaseId(operationId);
    return join(this.locations.store, 'operations', operationId);
  }

  private bindingPath(releaseId: string): string {
    assertMachineReleaseId(releaseId);
    return join(this.locations.store, 'bindings', releaseId + '.json');
  }

  private async prepareAndCommit(request: PublisherImportRequest, intent: PublisherReleaseIntent,
    initialPolicy: ProtectedPublisherPolicy, operationId: string, operation: string, commit: ImportCommitState): Promise<PublishedPrivateRelease> {
    const distribution = join(operation, 'distribution');
    await mkdir(distribution, { mode: 0o700 });
    await copyDistribution(request.distributionDirectory, distribution);
    const tuple = await verifyDistribution(distribution, initialPolicy, intent);
    const manifest = await readPublisherFile(join(distribution, 'release-manifest.json'), MAX_RELEASE_MANIFEST_BYTES);
    await extractMachineReleaseArchive(join(distribution, 'native-payload.tar'),
      { bytes: tuple.payloadBytes, sha256: tuple.payloadSha256 }, manifest.raw, tuple.manifestSha256, operation);

    return this.gate.run(async () => {
      const current = await readCurrentPublisherPolicy(this.locations);
      const latest = await verifyDistribution(distribution, current, intent);
      assert.deepEqual(latest, tuple, 'Published tuple changed before admission');
      const root = join(operation, 'payload'), rootIdentity = await assertArchiveDirectory(root, true);
      const tree = await verifyReleaseTree(root, tuple.manifestSha256);
      const binding: ImportBinding = { version: 1, kind: 'publisher-private-release-binding', releaseId: request.releaseId, operationId, tuple };
      await absentReleaseTarget(this.bindingPath(request.releaseId));
      await writePrivateRecord(join(operation, 'prepared.json'), { ...binding, status: 'prepared-private-import',
        policyGeneration: current.policy.generation, policySha256: current.policySha256 });
      // Immutable UUID reservation. A crash after this write keeps the UUID occupied but unadmitted; no replay.
      await writePrivateRecord(this.bindingPath(request.releaseId), binding);
      await syncReleasePayload(root, tree);
      assertSameDirectory(rootIdentity, await assertArchiveDirectory(root, true));
      await assertCurrentPublisherPolicy(current);
      const complete: ImportComplete = { ...binding, status: 'complete-private-import', policySha256: current.policySha256,
        policyGeneration: current.policy.generation, generationFloor: current.minimumGeneration, minimumReleaseVersion: current.minimumReleaseVersion };
      const result = Object.freeze({ releaseId: request.releaseId, operationId, root, manifestSha256: tuple.manifestSha256 });
      commit.release = result;
      await writePrivateRecord(join(operation, 'complete.json'), complete, () => { commit.phase = 'publishing'; });
      commit.phase = 'committed'; // Complete file and directory sync succeeded: the private import is committed.
      return result;
    });
  }

  private async reportImportFailure(error: unknown, commit: ImportCommitState, releaseId: string,
    operationId: string, operation: string): Promise<never> {
    if (commit.phase === 'committed') {
      assert(commit.release);
      throw new MachinePublishedImportOutcomeError({ status: 'COMMITTED_PRIVATE_IMPORT_REPORTING_UNCERTAIN',
        committed: true, release: commit.release }, error);
    }
    if (commit.phase === 'publishing') {
      assert(commit.release);
      // A complete-file write/flush failure is unknown, never falsely labelled definitely uncommitted.
      throw new MachinePublishedImportOutcomeError({ status: 'PRIVATE_IMPORT_COMMIT_DURABILITY_UNCERTAIN',
        committed: 'unknown', release: commit.release }, error);
    }
    let journalError: unknown;
    try {
      await writePrivateRecord(join(operation, 'failure.json'), { version: 1, status: 'uncommitted-failed-retained-no-retry',
        releaseId, operationId, executableAdmissionGranted: false });
    } catch (error_) { journalError = error_; }
    throw new MachinePublishedImportOutcomeError({ status: 'UNCOMMITTED_PRIVATE_IMPORT_FAILED_RETAINED',
      committed: false, releaseId, operationId, failureJournalPersisted: journalError === undefined }, error, journalError);
  }

  private async readBinding(releaseId: string): Promise<ImportBinding> {
    const file = await readPublisherFile(this.bindingPath(releaseId), PUBLISHER_DESCRIPTOR_LIMIT);
    const value = publisherObject(JSON.parse(file.raw.toString('utf8')), ['version', 'kind', 'releaseId', 'operationId', 'tuple']);
    assert.equal(value.version, 1);
    assert.equal(value.kind, 'publisher-private-release-binding');
    assert.equal(value.releaseId, releaseId);
    assert(typeof value.operationId === 'string');
    assertMachineReleaseId(value.operationId);
    assert(file.raw.equals(publisherJson(value)));
    return value as unknown as ImportBinding;
  }

  private async readComplete(operation: string, binding: ImportBinding): Promise<ImportComplete> {
    await absentReleaseTarget(join(operation, 'failure.json'));
    assert.deepEqual((await readdir(operation)).sort(), ['complete.json', 'distribution', 'intent.json', 'payload', 'prepared.json']);
    const file = await readPublisherFile(join(operation, 'complete.json'), PUBLISHER_DESCRIPTOR_LIMIT);
    const value = publisherObject(JSON.parse(file.raw.toString('utf8')), ['version', 'kind', 'releaseId', 'operationId', 'tuple',
      'status', 'policySha256', 'policyGeneration', 'generationFloor', 'minimumReleaseVersion']);
    assert.equal(value.status, 'complete-private-import');
    for (const name of ['version', 'kind', 'releaseId', 'operationId', 'tuple'] as const) assert.deepEqual(value[name], binding[name]);
    assert(file.raw.equals(publisherJson(value)));
    return value as unknown as ImportComplete;
  }
}

async function privateChild(parent: string, name: string): Promise<void> {
  await assertArchiveDirectory(parent, true);
  await mkdir(join(parent, name), { mode: 0o700 }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  await assertArchiveDirectory(join(parent, name), true);
  await syncReleasePath(parent, true);
}

async function writePrivateRecord(path: string, value: unknown, onCreated: () => void = () => {}): Promise<void> {
  await assertArchiveDirectory(dirname(path), true);
  const file = await createArchiveFile(path);
  try {
    onCreated();
    await file.chmod(0o600);
    await file.writeFile(publisherJson(value));
    await file.sync();
  }
  finally { await file.close(); }
  await syncReleasePath(dirname(path), true);
}

async function copyDistribution(source: string, destination: string): Promise<void> {
  const before = await assertArchiveDirectory(source);
  const name = relative(source, destination);
  assert(name === '..' || name.startsWith('../') || name.startsWith('/'), 'Distribution cannot contain protected store');
  assert.deepEqual((await readdir(source)).sort(), [...PUBLISHED_NAMES]);
  for (const entry of PUBLISHED_NAMES) await copyPublisherFile(join(source, entry), join(destination, entry), maxima[entry]);
  assertSameDirectory(before, await assertArchiveDirectory(source));
  assert.deepEqual((await readdir(source)).sort(), [...PUBLISHED_NAMES]);
  await syncReleasePath(destination, true);
}

async function verifyDistribution(directory: string, snapshot: ProtectedPublisherPolicy, expected: PublisherReleaseIntent): Promise<AuthenticatedPublishedTuple> {
  await assertArchiveDirectory(directory, true);
  assert.deepEqual((await readdir(directory)).sort(), [...PUBLISHED_NAMES]);
  const descriptor = await readPublisherFile(join(directory, 'release-distribution.json'), PUBLISHER_DESCRIPTOR_LIMIT);
  const signature = await readPublisherFile(join(directory, 'release-distribution.sig'), 64);
  const manifest = await readPublisherFile(join(directory, 'release-manifest.json'), MAX_RELEASE_MANIFEST_BYTES);
  const tuple = authenticatePublishedRelease(descriptor.raw, signature.raw, manifest.raw, snapshot, expected);
  const payload = await readPublisherFile(join(directory, 'native-payload.tar'), MAX_RELEASE_ARCHIVE_BYTES, true, false);
  assert.equal(payload.bytes, tuple.payloadBytes);
  assert.equal(payload.sha256, tuple.payloadSha256);
  assert.deepEqual((await readdir(directory)).sort(), [...PUBLISHED_NAMES]);
  return tuple;
}
