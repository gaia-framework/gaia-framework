import type { RecoveryOriginalCurrentColdCapture } from '../deployment/RecoveryDeploymentHost.js';
import type { RecoveryAzureColdControl } from '../azure/RecoveryAzureColdControl.js';
import { constants, type BigIntStats } from 'node:fs';
import { createHash } from 'node:crypto';
import coldFs, { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { dirname, join, resolve, posix } from 'node:path';
import {
  ColdCurrentNativePlanSchema,
  coldCurrentNativeDigest,
  coldCurrentNativePlanBytes,
  parseColdCurrentNativePlanBytes,
  parseColdCurrentNativeOfflineIntentBytes,
  coldCurrentNativeOfflineIntentBytes,
  coldCurrentNativeSignedCompletionBytes,
  parseColdCurrentNativeSignedCompletionBytes,
  assertColdCurrentNativeOfflineIntent,
  assertColdCurrentNativeCompletion,
  type ColdCurrentNativePlan,
  type ColdCurrentNativeSignedOfflineIntent,
  type ColdCurrentNativeSignedCompletion,
  ColdCurrentNativeAuthorityReadbackSchema,
  type ColdCurrentNativeAuthorityReadback,
  ColdSourceConfigurationUploadRequestV2Schema,
  ColdSourceConfigurationChallengeRequestV2Schema,
  ColdSourceConfigurationChallengeV2Schema,
  coldSourceExecutionContextBytes,
  type ColdConfigurationIssuerPayloadV2
} from '@gaia-framework/workspace-machine-protocol';
import {
  requireBackupMatches,
  requireDigest,
  requireRecovery,
  requireUuid,
  sameValue,
  validateCapturePlan,
  validateRestorePlan,
  requireManifestMatches,
  type RecoveryBackupRecord,
  type RecoveryCapturePlan,
  type RecoveryCatalog,
  type RecoveryRecordReference,
  type RecoveryRestorePlan
} from './RecoveryCoordinator.js';
import {
  assertRecoveryDirectory,
  recoveryDirectoryPath,
  type RecoveryHeldDirectory,
  type RecoveryBoundFile
} from '../bundle/RecoveryPrivateFiles.js';

export interface RecoveryCurrentWholePreparationResult {
  readonly version: 1;
  readonly profile: 'gaia-current-whole-deployment-preparation-result-v1';
  readonly operationId: string;
  readonly phase: 'deterministic-bytes-prepared-unadmitted';
  readonly finalMapReady: false;
  readonly artifact: Readonly<{ path: string; sha256: string; bytes: number }>;
  readonly inputSha256: string;
}
const originalWholePreparationResults = new WeakMap<
  RecoveryCurrentWholePreparationResult,
  {
    catalog: RecoveryCatalogFiles;
    loan: import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentSourceQ;
    artifact: Readonly<{ path: string; sha256: string; bytes: number }>;
  }
>();

/** Append-only external operator catalog. No remove, overwrite, retry, automatic resume or secret storage.
 * Its pre-existing parent must be independently protected and outside all restored data. This filesystem
 * adapter does not prove that deployment writers participate in retirement; RecoveryPlatform must do so.
 */
export class RecoveryCatalogFiles implements RecoveryCatalog {
  private identity?: BigIntStats;

  constructor(
    private readonly directory: string,
    private readonly heldDirectory?: RecoveryHeldDirectory
  ) {
    requireRecovery(
      resolve(directory) === directory && dirname(directory) !== directory,
      'Invalid external recovery catalog'
    );
    if (heldDirectory) {
      requireRecovery(heldDirectory.path === directory, 'Original catalog path/descriptor role differs');
      this.heldDirectory = Object.freeze({
        path: heldDirectory.path,
        file: heldDirectory.file,
        original: Object.freeze(heldDirectory.original)
      });
      this.identity = this.heldDirectory.original;
      const original = this.identity;
      this.coldDirectoryIdentity = JSON.stringify([
        original.dev.toString(),
        original.ino.toString(),
        original.uid.toString(),
        original.gid.toString(),
        original.mode.toString()
      ]);
    }
  }

  /** A scoped loan of the actual original catalog directory, never a pathname-only reopen. */
  async withOriginalHeldDirectory<T>(work: (directory: RecoveryHeldDirectory) => Promise<T>): Promise<T> {
    requireRecovery(this.heldDirectory, 'Actual original FD-anchored Catalog required');
    await this.boundary();
    const value = await work(this.heldDirectory);
    await this.boundary();
    return value;
  }

  /** Separate, immutable offline intent. No current registration/admission is
   * inferred by this durable append. Same bytes may be read back, never revised. */
  async appendCurrentNativeOfflineIntent(
    input: ColdCurrentNativePlan,
    intent: ColdCurrentNativeSignedOfflineIntent,
    issuerPublicKey: string,
    now: number
  ): Promise<RecoveryRecordReference> {
    const plan = ColdCurrentNativePlanSchema.parse(input),
      planBytes = coldCurrentNativePlanBytes(plan),
      intentBytes = coldCurrentNativeOfflineIntentBytes(intent),
      original = parseColdCurrentNativeOfflineIntentBytes(intentBytes);
    assertColdCurrentNativeOfflineIntent(plan, original, issuerPublicKey, now);
    const prefix = 'current-native-' + plan.operationId;
    await this.appendCurrentBytes(prefix + '.plan.json', planBytes);
    return this.appendCurrentBytes(prefix + '.offline-intent.json', intentBytes);
  }

  async readCurrentNativeOfflineIntent(
    input: ColdCurrentNativePlan,
    issuerPublicKey: string,
    now: number
  ): Promise<ColdCurrentNativeSignedOfflineIntent> {
    const plan = ColdCurrentNativePlanSchema.parse(input),
      prefix = 'current-native-' + plan.operationId;
    const actual = parseColdCurrentNativePlanBytes(await this.readCurrentBytes(prefix + '.plan.json'));
    requireRecovery(
      coldCurrentNativeDigest(actual) === coldCurrentNativeDigest(plan),
      'Original current-native plan changed'
    );
    const signed = parseColdCurrentNativeOfflineIntentBytes(
      await this.readCurrentBytes(prefix + '.offline-intent.json')
    );
    assertColdCurrentNativeOfflineIntent(plan, signed, issuerPublicKey, now);
    return signed;
  }

  /** Only the original A CAS owner calls this after actual source/target custody
   * and positive original request/response/socket settlement. HTTP never calls it. */
  async appendCurrentNativeAcceptedCompletion(
    input: ColdCurrentNativePlan,
    envelope: ColdCurrentNativeSignedCompletion,
    authority: ColdCurrentNativeAuthorityReadback,
    targetReadbackSha256: string
  ): Promise<RecoveryRecordReference> {
    const plan = ColdCurrentNativePlanSchema.parse(input),
      acceptedBytes = coldCurrentNativeSignedCompletionBytes(envelope),
      signed = parseColdCurrentNativeSignedCompletionBytes(acceptedBytes),
      currentA = ColdCurrentNativeAuthorityReadbackSchema.parse(authority);
    assertColdCurrentNativeCompletion(plan, signed, currentA, targetReadbackSha256);
    // Final acceptance may outlive the offline transformation deadline; its
    // original intent remains retained DATA, never a fresh effect permission.
    const intent = parseColdCurrentNativeOfflineIntentBytes(
      await this.readCurrentBytes('current-native-' + plan.operationId + '.offline-intent.json')
    );
    const originalPlan = parseColdCurrentNativePlanBytes(
      await this.readCurrentBytes('current-native-' + plan.operationId + '.plan.json')
    );
    requireRecovery(
      coldCurrentNativeDigest(originalPlan) === coldCurrentNativeDigest(plan),
      'Original accepted transformation plan differs'
    );
    // Validate the historical signature and ALL immutable joins at its actual
    // approval instant. This is not a live-effect reauthorization or extension.
    assertColdCurrentNativeOfflineIntent(plan, intent, currentA.issuerPublicKey, Date.parse(intent.intent.approvedAt));
    requireRecovery(
      Date.parse(intent.intent.approvedAt) <= Date.parse(signed.completion.acceptedAt),
      'Acceptance precedes original offline intent'
    );

    return this.appendCurrentBytes('current-native-' + plan.operationId + '.accepted.json', acceptedBytes);
  }

  async readCurrentNativeAcceptedCompletion(input: ColdCurrentNativePlan): Promise<ColdCurrentNativeSignedCompletion> {
    const plan = ColdCurrentNativePlanSchema.parse(input);
    const actual = parseColdCurrentNativePlanBytes(
      await this.readCurrentBytes('current-native-' + plan.operationId + '.plan.json')
    );
    requireRecovery(
      coldCurrentNativeDigest(actual) === coldCurrentNativeDigest(plan),
      'Original accepted plan differs'
    );
    return parseColdCurrentNativeSignedCompletionBytes(
      await this.readCurrentBytes('current-native-' + plan.operationId + '.accepted.json')
    );
  }

  private async appendCurrentBytes(name: string, bytes: Buffer): Promise<RecoveryRecordReference> {
    await this.boundary();
    let existing: Buffer | undefined;
    try {
      existing = await this.readCurrentBytes(name);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    if (existing) {
      requireRecovery(existing.equals(bytes), 'Immutable current-native catalog conflict');
      return { path: join(this.directory, name), sha256: digestBytes(existing) };
    }
    const result = await this.write(name, JSON.parse(bytes.toString('utf8')) as object);
    requireRecovery(
      (await this.readCurrentBytes(name)).equals(bytes),
      'Current-native durable append readback differs'
    );

    return result;
  }

  private async readCurrentBytes(name: string): Promise<Buffer> {
    requireRecovery(
      /^current-native-[a-f0-9-]{36}\.(?:plan|offline-intent|accepted)\.json$/.test(name),
      'Fixed current-native catalog role required'
    );
    await this.boundary();
    const path = join(this.directory, name),
      file = await open(this.originalPath(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat({ bigint: true });
      requireRecovery(before.size > 0n && before.size <= 262144n, 'Current-native catalog byte cap differs');
      await requireFile(file, path, before);
      const bytes = await readBounded(file, Number(before.size));
      await requireFile(file, path, before);
      await this.boundary();
      return bytes;
    } finally {
      await file.close();
    }
  }

  async prepareCapture(plan: RecoveryCapturePlan): Promise<RecoveryRecordReference> {
    validateCapturePlan(plan);
    return this.write('capture-' + plan.identity.backupId + '.intent.json', { version: 1, plan });
  }

  async completeCapture(record: RecoveryBackupRecord): Promise<RecoveryRecordReference> {
    validateCapturePlan(record.plan);
    requireDigest(record.bundleSha256);
    requireManifestMatches(record.manifest, record.plan);
    const intent = await this.read('capture-' + record.plan.identity.backupId + '.intent.json');
    requireRecovery(sameValue(intent, { version: 1, plan: record.plan }), 'Recovery capture intent differs');
    return this.write('backup-' + record.plan.identity.backupId + '.json', record);
  }

  async claimRestore(plan: RecoveryRestorePlan): Promise<RecoveryBackupRecord> {
    validateRestorePlan(plan);
    const record = await this.readBackup(plan.identity.backupId);
    requireBackupMatches(record, plan);
    await this.requireAbsent('retired-' + plan.identity.backupId + '.json');
    // One exclusive durable file both consumes the backup and records every restore parameter.
    await this.write('restore-' + plan.identity.backupId + '.claim.json', { version: 1, plan, backup: record });
    await this.requireAbsent('retired-' + plan.identity.backupId + '.json');

    return record;
  }

  async checkpoint(operationId: string, phase: string, value: object): Promise<RecoveryRecordReference> {
    requireUuid(operationId);
    requireRecovery(
      ['claimed', 'staged', 'apply-intent', 'reconciled-unadmitted', 'admission-authorized', 'completed'].includes(
        phase
      ),
      'Invalid recovery phase'
    );
    return this.write(operationId + '.' + phase + '.json', { version: 1, operationId, phase, value });
  }

  async retire(backupId: string, operationId: string, evidenceSha256: string): Promise<void> {
    requireUuid(backupId);
    requireUuid(operationId);
    requireDigest(evidenceSha256);
    // Also used by the integration before any post-capture writer advances the cut.
    await this.readBackup(backupId);
    await this.write('retired-' + backupId + '.json', { version: 1, backupId, operationId, evidenceSha256 });
  }

  private async readBackup(backupId: string): Promise<RecoveryBackupRecord> {
    requireUuid(backupId);
    const value = await this.read('backup-' + backupId + '.json');
    requireRecovery(isBackup(value), 'Invalid recovery catalog entry');
    requireRecovery(value.plan.identity.backupId === backupId, 'Recovery catalog identity differs');
    return value;
  }

  private async boundary(): Promise<void> {
    if (this.heldDirectory) await assertRecoveryDirectory(this.heldDirectory);
    requireRecovery(
      process.platform === 'linux',
      'Durable recovery catalog requires Linux private-directory enforcement'
    );
    const info = await lstat(this.directory, { bigint: true });
    requireRecovery(
      info.isDirectory() &&
        !info.isSymbolicLink() &&
        info.uid === BigInt(process.getuid!()) &&
        (info.mode & 0o077n) === 0n &&
        (await realpath(this.directory)) === this.directory,
      'Recovery catalog must remain private and canonical'
    );
    if (this.identity) requireRecovery(sameIdentity(this.identity, info), 'Recovery catalog directory changed');
    else this.identity = info;
  }

  private originalPath(name: string): string {
    return join(this.heldDirectory ? recoveryDirectoryPath(this.heldDirectory) : this.directory, name);
  }

  private async write(name: string, value: object): Promise<RecoveryRecordReference> {
    await this.boundary();
    const bytes = Buffer.from(JSON.stringify(value) + '\n');
    requireRecovery(bytes.length <= 256 * 1024, 'Recovery catalog record too large');
    const path = join(this.directory, name);
    const file = await open(
      this.originalPath(name),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600
    );
    try {
      await file.writeFile(bytes);
      await file.sync();
      await this.boundary();
      const info = await file.stat({ bigint: true });
      await requireFile(file, path, info);
      if (this.heldDirectory) await this.heldDirectory.file.sync();
      else await syncDirectory(this.directory);
      await requireFile(file, path, info);
      await this.boundary();
    } finally {
      await file.close();
    }

    return { path, sha256: digestBytes(bytes) };
  }

  private async read(name: string): Promise<unknown> {
    await this.boundary();
    const path = join(this.directory, name);
    const file = await open(this.originalPath(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat({ bigint: true });
      requireRecovery(info.size > 0n && info.size <= 256n * 1024n, 'Invalid recovery catalog record size');
      await requireFile(file, path, info);
      const bytes = await readBounded(file, Number(info.size));
      await requireFile(file, path, info);
      await this.boundary();
      return JSON.parse(bytes.toString('utf8')) as unknown;
    } finally {
      await file.close();
    }
  }

  private async requireAbsent(name: string): Promise<void> {
    await this.boundary();
    let info: BigIntStats | undefined;
    try {
      info = await lstat(this.originalPath(name), { bigint: true });
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    await this.boundary();
    requireRecovery(info === undefined, 'Recovery backup is retired');
  }

  private coldDirectoryIdentity?: string;

  /** Deterministic independent attempt claim precedes every v2 challenge response. Different client
   * nonces or fresh listener objects cannot evade the SAME bootstrap attempt's exclusive name.
   * This is observer custody only, never approval or a source/SQL/Blob/normal-I/O capability. */
  appendOriginalColdBootstrapAttemptClaim(
    input: RecoveryColdBootstrapAttemptClaim
  ): Promise<Readonly<RecoveryRecordReference>> {
    const record = parseOriginalColdBootstrapAttemptClaim(input),
      bytes = Buffer.from(JSON.stringify(record) + '\n');
    return this.originalColdEnrollmentClaimIo(
      record.bootstrapEnrollmentSha256 + '.' + record.bootstrapAttemptId + '.original-source-bootstrap-attempt',
      bytes
    );
  }

  appendOriginalColdSourceEnrollmentAdminClaim(
    input: RecoveryColdSourceEnrollmentAdminClaim
  ): Promise<Readonly<RecoveryRecordReference>> {
    const record = parseOriginalColdSourceEnrollmentAdminClaim(input),
      bytes = Buffer.from(JSON.stringify(record) + '\n');
    return this.originalColdEnrollmentClaimIo(
      record.administrationId + '.original-source-enrollment-administration-claim',
      bytes
    );
  }

  private originalColdEnrollmentClaimIo(
    name: string,
    bytes: Buffer,
    maximum: 16384 | 67108864 = 16384
  ): Promise<Readonly<RecoveryRecordReference>> {
    requireRecovery(
      process.platform === 'linux' &&
        typeof process.getuid === 'function' &&
        bytes.length > 0 &&
        bytes.length <= maximum,
      'Independent bounded Linux enrollment claim required'
    );
    const path = join(this.directory, name + '.json');
    const work: ColdCatalogWork = {
      path,
      pendingPath: join(this.directory, name + '.pending'),
      directoryPath: this.directory,
      mode: 'append',
      actuals: new Set(),
      directory: { entered: false, closeEntered: false, closed: false },
      file: { entered: false, closeEntered: false, closed: false },
      requestBytes: bytes,
      keeper: undefined!
    };
    work.keeper = setInterval(() => {
      void work.file.file;
    }, 100);
    retainedColdCatalogWork.add(work);

    return (async () => {
      let reference: RecoveryRecordReference | undefined;
      try {
        await openOriginalColdCatalogDirectory(work);
        const original = work.directory.original!,
          identity = JSON.stringify([
            original.dev.toString(),
            original.ino.toString(),
            original.uid.toString(),
            original.gid.toString(),
            original.mode.toString()
          ]);
        if (this.coldDirectoryIdentity === undefined) this.coldDirectoryIdentity = identity;
        else requireRecovery(this.coldDirectoryIdentity === identity, 'Original attempt Catalog directory changed');
        await openOriginalColdCatalogRecord(work);
        await trackColdCatalogIo(work, work.file.file!.writeFile(bytes));
        await trackColdCatalogIo(work, work.file.file!.sync());
        await trackColdCatalogIo(work, work.directory.file!.sync());
        const observed = await readOriginalColdCatalogBytes(work, maximum === 16384 ? 65536 : 67108864);
        requireRecovery(observed.equals(bytes), 'Original attempt write/readback/EOF differs');
        await assertOriginalColdCatalogDirectory(work);
        await closeOriginalColdCatalogFile(work, work.file);
        await publishOriginalColdCatalogRecord(work);
        reference = Object.freeze({ path, sha256: digestBytes(observed) });
      } catch (error_) {
        work.first ??= { actual: error_ };
      }
      if (work.directory.unreturned || work.file.unreturned || work.publicationUnknown)
        return new Promise<never>(() => {});
      if (!work.file.closeEntered) await closeOriginalColdCatalogFile(work, work.file);
      await closeOriginalColdCatalogFile(work, work.directory);
      if ((!work.file.closed && work.file.file) || (!work.directory.closed && work.directory.file))
        return new Promise<never>(() => {});
      clearInterval(work.keeper);
      retainedColdCatalogWork.delete(work);
      if (work.first) throw work.first.actual;
      requireRecovery(reference, 'Original attempt publication did not positively settle');
      return reference;
    })();
  }

  /** One exclusive challenge record precedes even a NON-ADMITTING challenge response. The actual
   * issuer owns the first request/peer and generated nonce; this Catalog return never grants access. */
  appendOriginalColdConfigurationChallenge(
    input: Readonly<{
      bootstrapEnrollmentSha256: string;
      peerCertificateSha256: string;
      requestBody: Buffer;
      payload: unknown;
    }>
  ): Promise<
    Readonly<{
      reference: Readonly<RecoveryRecordReference>;
      payload: ColdConfigurationIssuerPayloadV2;
      admissionGranted: false;
    }>
  > {
    const record = parseOriginalColdConfigurationChallenge(input),
      bytes = Buffer.from(JSON.stringify(record) + '\n');
    requireRecovery(
      bytes.length > 0 && bytes.length <= 16384 && process.platform === 'linux' && typeof process.getuid === 'function',
      'Bounded original independent Linux challenge custody required'
    );
    const name = record.payload.requestNonce + '.original-source-configuration-challenge',
      path = join(this.directory, name + '.json');
    const work: ColdCatalogWork = {
      path,
      pendingPath: join(this.directory, name + '.pending'),
      directoryPath: this.directory,
      mode: 'append',
      actuals: new Set(),
      directory: { entered: false, closeEntered: false, closed: false },
      file: { entered: false, closeEntered: false, closed: false },
      requestBytes: bytes,
      keeper: undefined!
    };
    work.keeper = setInterval(() => {
      void work.file.file;
    }, 100);
    retainedColdCatalogWork.add(work);

    return (async () => {
      let reference: RecoveryRecordReference | undefined;
      try {
        await openOriginalColdCatalogDirectory(work);
        const original = work.directory.original!,
          identity = JSON.stringify([
            original.dev.toString(),
            original.ino.toString(),
            original.uid.toString(),
            original.gid.toString(),
            original.mode.toString()
          ]);
        if (this.coldDirectoryIdentity === undefined) this.coldDirectoryIdentity = identity;
        else requireRecovery(this.coldDirectoryIdentity === identity, 'Original challenge Catalog directory changed');
        await openOriginalColdCatalogRecord(work);
        await trackColdCatalogIo(work, work.file.file!.writeFile(bytes));
        await trackColdCatalogIo(work, work.file.file!.sync());
        await trackColdCatalogIo(work, work.directory.file!.sync());
        const observed = await readOriginalColdCatalogBytes(work);
        requireRecovery(observed.equals(bytes), 'Original challenge write/readback/EOF differs');
        await assertOriginalColdCatalogDirectory(work);
        await closeOriginalColdCatalogFile(work, work.file);
        await publishOriginalColdCatalogRecord(work);
        reference = Object.freeze({ path, sha256: digestBytes(observed) });
      } catch (error_) {
        work.first ??= { actual: error_ };
      }
      if (work.directory.unreturned || work.file.unreturned || work.publicationUnknown)
        return new Promise<never>(() => {});
      if (!work.file.closeEntered) await closeOriginalColdCatalogFile(work, work.file);
      await closeOriginalColdCatalogFile(work, work.directory);
      if ((!work.file.closed && work.file.file) || (!work.directory.closed && work.directory.file))
        return new Promise<never>(() => {});
      clearInterval(work.keeper);
      retainedColdCatalogWork.delete(work);
      if (work.first) throw work.first.actual;
      requireRecovery(reference, 'Original challenge custody was not positively observed');
      return Object.freeze({ reference, payload: record.payload, admissionGranted: false as const });
    })();
  }

  /** Independently private source-configuration custody, not approval or any recovery/normal-I/O grant.
   * The issuer must bind the actual peer/nonce before invoking this one-use original publication.
   * Unlike legacy public reports, this fixed private record intentionally retains the actual startup
   * environment/validated configuration; it must never be logged or returned as an HTTP response. */
  appendOriginalColdConfigurationUpload(
    input: Readonly<{
      deploymentId: string;
      enrollmentId: string;
      sourceVmId: string;
      peerCertificateSha256: string;
      nonce: string;
      body: Buffer;
    }>
  ): Promise<Readonly<RecoveryColdConfigurationUploadCustody>> {
    const record = parseOriginalColdConfigurationUpload(input),
      bytes = Buffer.from(JSON.stringify(record) + '\n');
    requireRecovery(
      bytes.length > 0 && bytes.length <= 524288,
      'Private configuration custody record exceeds fixed limit'
    );
    requireRecovery(
      process.platform === 'linux' && typeof process.getuid === 'function',
      'Independent Linux configuration Catalog required'
    );
    const name = record.nonce + '.original-source-configuration',
      path = join(this.directory, name + '.json');
    const work: ColdCatalogWork = {
      path,
      pendingPath: join(this.directory, name + '.pending'),
      directoryPath: this.directory,
      mode: 'append',
      actuals: new Set(),
      directory: { entered: false, closeEntered: false, closed: false },
      file: { entered: false, closeEntered: false, closed: false },
      requestBytes: bytes,
      keeper: undefined!
    };
    work.keeper = setInterval(() => {
      void work.file.file;
    }, 100);
    retainedColdCatalogWork.add(work);

    return (async () => {
      let result: RecoveryColdConfigurationUploadCustody | undefined;
      try {
        await openOriginalColdCatalogDirectory(work);
        const original = work.directory.original!,
          identity = JSON.stringify([
            original.dev.toString(),
            original.ino.toString(),
            original.uid.toString(),
            original.gid.toString(),
            original.mode.toString()
          ]);
        if (this.coldDirectoryIdentity === undefined) this.coldDirectoryIdentity = identity;
        else
          requireRecovery(this.coldDirectoryIdentity === identity, 'Original configuration Catalog directory changed');
        await openOriginalColdCatalogRecord(work);
        await trackColdCatalogIo(work, work.file.file!.writeFile(bytes));
        await trackColdCatalogIo(work, work.file.file!.sync());
        await trackColdCatalogIo(work, work.directory.file!.sync());
        const file = work.file.file!,
          before = await file.stat({ bigint: true });
        requireRecovery(
          before.size === BigInt(bytes.length) &&
            before.dev === work.file.original!.dev &&
            before.ino === work.file.original!.ino,
          'Original configuration file length/identity differs'
        );
        await requireFile(file, work.pendingPath, before);
        const observed = await trackColdCatalogIo(work, readBounded(file, bytes.length));
        requireRecovery(
          observed.equals(bytes) &&
            coldCatalogFingerprint(before) === coldCatalogFingerprint(await file.stat({ bigint: true })),
          'Original configuration write/readback/EOF differs'
        );
        await requireFile(file, work.pendingPath, before);
        await assertOriginalColdCatalogDirectory(work);
        work.verified = before;
        // The sole original writer must positively close BEFORE exclusive final publication.
        await closeOriginalColdCatalogFile(work, work.file);
        await publishOriginalColdCatalogRecord(work);
        result = Object.freeze({
          reference: Object.freeze({ path, sha256: digestBytes(bytes) }),
          deploymentId: record.deploymentId,
          enrollmentId: record.enrollmentId,
          sourceVmId: record.sourceVmId,
          peerCertificateSha256: record.peerCertificateSha256,
          nonce: record.nonce,
          requestBodySha256: record.requestBodySha256,
          configurationRecordSha256: record.configurationRecordSha256,
          recordBytes: record.configurationRecordBytes,
          admissionGranted: false
        });
      } catch (error_) {
        work.first ??= { actual: error_ };
      }
      if (work.directory.unreturned || work.file.unreturned || work.publicationUnknown)
        return new Promise<never>(() => {});
      if (!work.file.closeEntered) await closeOriginalColdCatalogFile(work, work.file);
      await closeOriginalColdCatalogFile(work, work.directory);
      if ((!work.file.closed && work.file.file) || (!work.directory.closed && work.directory.file))
        return new Promise<never>(() => {});
      clearInterval(work.keeper);
      retainedColdCatalogWork.delete(work);
      if (work.first) throw work.first.actual;
      requireRecovery(result, 'Original non-admitting configuration custody was not observed');
      return result;
    })();
  }

  appendOriginalColdSourceEnrollmentCompletion(
    input: RecoveryColdSourceEnrollmentCompletion
  ): Promise<RecoveryRecordReference> {
    const record = parseOriginalColdSourceEnrollmentCompletion(input),
      bytes = Buffer.from(JSON.stringify(record) + '\n');
    return this.originalColdSourceEnrollmentCompletionIo(record.administrationId, bytes).then(
      (value) => value.reference
    );
  }

  private originalColdSourceEnrollmentCompletionIo(
    administrationId: string,
    bytes?: Buffer,
    exact?: Readonly<RecoveryRecordReference>
  ): Promise<
    Readonly<{
      record: RecoveryColdSourceEnrollmentCompletion;
      reference: RecoveryRecordReference;
    }>
  > {
    deploymentUuid(administrationId);
    requireRecovery(
      process.platform === 'linux' && typeof process.getuid === 'function',
      'Qualified independent Linux Catalog required'
    );
    const path = join(this.directory, administrationId + '.original-source-enrollment-http-completed.json');
    const work: ColdCatalogWork = {
      path,
      pendingPath: join(this.directory, administrationId + '.original-source-enrollment-http-completed.pending'),
      directoryPath: this.directory,
      mode: bytes ? 'append' : 'read',
      actuals: new Set(),
      directory: { entered: false, closeEntered: false, closed: false },
      file: { entered: false, closeEntered: false, closed: false },
      requestBytes: bytes,
      keeper: undefined!
    };
    work.keeper = setInterval(() => {
      void work.file.file;
    }, 100);
    retainedColdCatalogWork.add(work);

    return (async () => {
      let result: { record: RecoveryColdSourceEnrollmentCompletion; reference: RecoveryRecordReference } | undefined;
      try {
        await openOriginalColdCatalogDirectory(work);
        const original = work.directory.original!;
        const actualIdentity = JSON.stringify([
          original.dev.toString(),
          original.ino.toString(),
          original.uid.toString(),
          original.gid.toString(),
          original.mode.toString()
        ]);
        if (this.coldDirectoryIdentity === undefined) this.coldDirectoryIdentity = actualIdentity;
        else requireRecovery(this.coldDirectoryIdentity === actualIdentity, 'Original cold Catalog directory changed');
        await openOriginalColdCatalogRecord(work);
        if (work.mode === 'append') {
          requireRecovery(bytes && bytes.length > 0 && bytes.length <= 65536, 'Closed cold acknowledgement byte limit');
          await trackColdCatalogIo(work, work.file.file!.writeFile(bytes));
          await trackColdCatalogIo(work, work.file.file!.sync());
          await trackColdCatalogIo(work, work.directory.file!.sync());
        }
        const observed = await readOriginalColdCatalogBytes(work);
        if (bytes)
          requireRecovery(observed.equals(bytes), 'Original actual cold acknowledgement write/readback differs');
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(observed);
        const record = parseOriginalColdSourceEnrollmentCompletion(JSON.parse(decoded));
        requireRecovery(
          record.administrationId === administrationId && Buffer.from(JSON.stringify(record) + '\n').equals(observed),
          'Original acknowledgement is foreign, noncanonical or has duplicate/unknown fields'
        );
        const reference = Object.freeze({ path, sha256: digestBytes(observed) });
        if (exact)
          requireRecovery(reference.sha256 === exact.sha256, 'Original acknowledgement content reference differs');
        await assertOriginalColdCatalogDirectory(work);
        if (work.mode === 'read') await assertColdCatalogPendingAbsent(work);
        if (work.mode === 'append') {
          // Complete original file close ACK precedes ANY visibility of the final success-observation name.
          await closeOriginalColdCatalogFile(work, work.file);
          await publishOriginalColdCatalogRecord(work);
        }
        result = { record, reference };
      } catch (error_) {
        work.first ??= { actual: error_ };
      }
      if (work.directory.unreturned || work.file.unreturned || work.publicationUnknown)
        return new Promise<never>(() => {});
      if (!work.file.closeEntered) await closeOriginalColdCatalogFile(work, work.file);
      await closeOriginalColdCatalogFile(work, work.directory);
      if ((!work.file.closed && work.file.file) || (!work.directory.closed && work.directory.file))
        return new Promise<never>(() => {});
      clearInterval(work.keeper);
      retainedColdCatalogWork.delete(work);
      if (work.first) throw work.first.actual;
      requireRecovery(result, 'Original actual acknowledgement was not observed');
      return Object.freeze(result);
    })();
  }

  async claimOriginalCurrentCapture(
    scope: RecoveryOriginalCurrentColdCapture,
    control: RecoveryAzureColdControl
  ): Promise<RecoveryRecordReference> {
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.assertOriginalCurrentColdCaptureCatalog(scope, control, this);
    const selected = await host.readOriginalCurrentColdCapture(scope, control),
      i = selected.instruction;
    const record = {
      version: 1,
      profile: 'gaia-current-composite-capture-original-claim-v1',
      operationId: i.operationId,
      instructionSha256: selected.instructionSha256,
      instructionDigest: selected.planSha256,
      enrollmentSha256: selected.enrollmentSha256,
      execution: {
        hostUuid: i.execution.host.hostUuid,
        vm: i.execution.vm,
        sourceIdentitySha256: recoveryCaptureDigest(i.execution.source)
      }
    };
    const reference = await this.originalColdEnrollmentClaimIo(
      'current-capture-' + i.operationId + '.claim',
      Buffer.from(JSON.stringify(record) + '\n')
    );
    await host.assertOriginalCurrentColdCaptureCatalog(scope, control, this);
    const key = recoveryCaptureDigest({ hostUuid: i.execution.host.hostUuid, vmId: i.execution.vm.id });
    await this.originalColdEnrollmentClaimIo(
      'current-capture-resource-' + key + '.hold',
      Buffer.from(
        JSON.stringify({
          version: 1,
          profile: 'gaia-current-execution-source-permanent-hold-v1',
          resource: key,
          claim: reference
        }) + '\n'
      )
    );
    await host.assertOriginalCurrentColdCaptureCatalog(scope, control, this);
    return reference;
  }

  async beginOriginalCurrentCaptureEffect(
    scope: RecoveryOriginalCurrentColdCapture,
    control: RecoveryAzureColdControl,
    phase: CurrentCaptureEffectPhase,
    inputSha256: string
  ): Promise<CurrentCaptureEffect> {
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.assertOriginalCurrentColdCaptureCatalog(scope, control, this);
    requireRecovery(currentCapturePhases.includes(phase), 'Exact fixed current capture effect');
    requireDigest(inputSha256);
    const selected = await host.readOriginalCurrentColdCapture(scope, control),
      name = 'current-capture-' + selected.instruction.operationId + '.' + phase;
    const intent = await this.originalColdEnrollmentClaimIo(
      name + '.pending',
      Buffer.from(
        JSON.stringify({
          version: 1,
          profile: 'gaia-current-composite-capture-effect-v1',
          operationId: selected.instruction.operationId,
          instructionSha256: selected.instructionSha256,
          phase,
          inputSha256
        }) + '\n'
      )
    );
    await host.assertOriginalCurrentColdCaptureCatalog(scope, control, this);
    const loan: CurrentCaptureEffect = Object.freeze({ [currentCaptureEffectBrand]: true as const, intent });
    currentCaptureEffects.set(loan, { catalog: this, scope, control, name, phase, inputSha256, observed: false });
    return loan;
  }

  async completeOriginalCurrentCaptureEffect(
    effect: CurrentCaptureEffect,
    outputSha256: string
  ): Promise<RecoveryRecordReference> {
    const original = currentCaptureEffects.get(effect);
    requireRecovery(
      original && original.catalog === this && !original.observed,
      'SAME original pending capture effect before fields'
    );
    original.observed = true;
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.assertOriginalCurrentColdCaptureCatalog(original.scope, original.control, this);
    requireDigest(outputSha256);
    const result = await this.originalColdEnrollmentClaimIo(
      original.name + '.observed',
      Buffer.from(
        JSON.stringify({
          version: 1,
          profile: 'gaia-current-composite-capture-effect-observation-v1',
          phase: original.phase,
          intent: effect.intent,
          inputSha256: original.inputSha256,
          outputSha256
        }) + '\n'
      )
    );
    await host.assertOriginalCurrentColdCaptureCatalog(original.scope, original.control, this);
    return result;
  }

  async claimOriginalCurrentSourceQ(
    loan: import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentSourceQ
  ): Promise<RecoveryRecordReference> {
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.withOriginalCurrentSourceQCatalog(loan, (catalog) => {
      requireRecovery(catalog === this, 'SAME originally publishing capture Catalog for source Q');
    });
    const original = await host.readOriginalCurrentSourceQ(loan),
      e = original.selection.enrollment,
      i = original.selection.instruction;
    requireRecovery(i.inspection, 'Explicit source-Q instruction');
    const body = {
      version: 1,
      profile: 'gaia-current-source-q-original-claim-v1',
      operationId: i.operationId,
      instructionSha256: original.selection.instructionSha256,
      parent: e.trustedObserver.originalParent,
      physicalClaim: original.claim,
      physicalManifestSha256: recoveryCaptureDigest(original.manifest),
      sourceCutSha256: original.manifest.bindingSha256
    };
    const claim = await this.originalColdEnrollmentClaimIo(
      'current-source-q-' + i.operationId + '.claim',
      Buffer.from(JSON.stringify(body) + '\n')
    );
    const key = recoveryCaptureDigest(e.trustedObserver.originalParent);
    await this.originalColdEnrollmentClaimIo(
      'current-source-q-parent-' + key + '.hold',
      Buffer.from(
        JSON.stringify({
          version: 1,
          profile: 'gaia-current-source-q-original-parent-hold-v1',
          parent: e.trustedObserver.originalParent,
          claim
        }) + '\n'
      )
    );
    await host.assertOriginalCurrentSourceQ(loan);
    return claim;
  }

  async publishOriginalCurrentCaptureResult(
    scope: RecoveryOriginalCurrentColdCapture,
    control: RecoveryAzureColdControl,
    result: import('../deployment/RecoveryDeploymentHost.js').RecoveryCurrentPhysicalCaptureResult
  ): Promise<RecoveryRecordReference> {
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.assertOriginalCurrentColdCaptureCatalog(scope, control, this);
    await host.assertOriginalCurrentPhysicalCaptureResult(result, scope, control);
    const selected = await host.readOriginalCurrentColdCapture(scope, control);
    requireRecovery(
      (selected.instruction.inspection
        ? result.phase === 'source-inspected-unadmitted' &&
          result.semanticInspection === 'performed' &&
          result.sourceInspection !== undefined
        : result.phase === 'physical-captured-unadmitted' &&
          result.semanticInspection === 'not-performed' &&
          result.sourceInspection === undefined) &&
        result.operationId === selected.instruction.operationId &&
        result.instructionSha256 === selected.instructionSha256,
      'Only same fully consumed unadmitted physical/source result may be published'
    );
    requireRecovery(
      Boolean(selected.instruction.transformation) === Boolean(result.wholePreparation) &&
        (!result.wholePreparation ||
          (result.wholePreparation.operationId === result.operationId &&
            result.wholePreparation.finalMapReady === false &&
            result.wholePreparation.phase === 'deterministic-bytes-prepared-unadmitted')) &&
        (!result.restoreInputStaging ||
          (selected.instruction.restoreInputStaging === true &&
            result.wholePreparation &&
            result.restoreInputStaging.phase === 'authenticated-restore-inputs-staged-unadmitted' &&
            result.restoreInputStaging.manifestSha256 === result.manifestSha256 &&
            result.restoreInputStaging.preparationArtifactSha256 === result.wholePreparation.artifact.sha256 &&
            result.restoreInputStaging.recipientImport === 'not-performed' &&
            result.restoreInputStaging.admissionGranted === false)),
      'A preparation result never substitutes for a final executable transformation'
    );
    const reference = await this.originalColdEnrollmentClaimIo(
      'current-capture-' + result.operationId + '.physical-result',
      Buffer.from(JSON.stringify(result) + '\n')
    );
    await host.assertOriginalCurrentColdCaptureCatalog(scope, control, this);
    return reference;
  }

  async publishOriginalCurrentWholeDeploymentPreparation(
    loan: import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentSourceQ,
    value: import('../deployment/RecoveryDeploymentReconciliation.js').RecoveryCurrentWholeDeploymentPreparation
  ): Promise<RecoveryCurrentWholePreparationResult> {
    const host = await import('../deployment/RecoveryDeploymentHost.js'),
      producer = await import('../deployment/RecoveryDeploymentReconciliation.js');
    await producer.assertOriginalCurrentWholeDeploymentPreparation(value, loan);
    await host.withOriginalCurrentSourceQCatalog(loan, (catalog) => {
      requireRecovery(catalog === this, 'SAME original publishing Catalog');
    });
    const bytes = Buffer.from(JSON.stringify(value) + '\n');
    requireRecovery(
      bytes.length <= producer.CURRENT_WHOLE_PREPARATION_MAX_BYTES,
      'Bounded complete private preparation artifact'
    );
    const inputSha256 = recoveryCaptureDigest({
        sourceStreamSha256: value.sourceStreamSha256,
        physicalManifestSha256: value.physicalManifestSha256,
        recipient: value.recipient,
        sourceAuthority: value.backend.sourceAuthority
      }),
      name = 'current-whole-preparation-' + value.operationId;
    await this.originalColdEnrollmentClaimIo(
      name + '.intent',
      Buffer.from(
        JSON.stringify({
          version: 1,
          kind: 'original-current-whole-preparation-intent',
          operationId: value.operationId,
          inputSha256,
          artifactSha256: digestBytes(bytes),
          admissionGranted: false
        }) + '\n'
      )
    );
    await producer.assertOriginalCurrentWholeDeploymentPreparation(value, loan);
    const artifact = await this.originalColdEnrollmentClaimIo(name + '.private', bytes, 67108864);
    await producer.assertOriginalCurrentWholeDeploymentPreparation(value, loan);
    const result = Object.freeze({
      version: 1 as const,
      profile: 'gaia-current-whole-deployment-preparation-result-v1' as const,
      operationId: value.operationId,
      phase: 'deterministic-bytes-prepared-unadmitted' as const,
      finalMapReady: false as const,
      artifact: Object.freeze({ ...artifact, bytes: bytes.length }),
      inputSha256
    });
    await this.originalColdEnrollmentClaimIo(name + '.result', Buffer.from(JSON.stringify(result) + '\n'));
    await producer.assertOriginalCurrentWholeDeploymentPreparation(value, loan);
    originalWholePreparationResults.set(result, { catalog: this, loan, artifact: result.artifact });
    return result;
  }

  /** First consumer of the actual published private artifact. The same Catalog,
   * source loan, held directory and original inode remain owned through work. */
  async withOriginalCurrentWholePreparation<T>(
    loan: import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentSourceQ,
    result: RecoveryCurrentWholePreparationResult,
    use: (
      input: Readonly<{ file: FileHandle; binding: RecoveryBoundFile; assertCurrent: () => Promise<void> }>
    ) => Promise<T>
  ): Promise<T> {
    const original = originalWholePreparationResults.get(result);
    requireRecovery(
      original && original.catalog === this && original.loan === loan,
      'SAME originally published preparation before caller getters'
    );
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.assertOriginalCurrentSourceQ(loan);

    return this.withOriginalHeldDirectory(async (directory) => {
      const artifact = original.artifact;
      requireRecovery(
        artifact.path === join(directory.path, 'current-whole-preparation-' + result.operationId + '.private.json'),
        'Fixed original preparation artifact name differs'
      );
      const work: ColdCatalogWork = {
        path: artifact.path,
        pendingPath: join(directory.path, 'current-whole-preparation-' + result.operationId + '.private.pending'),
        directoryPath: directory.path,
        mode: 'read',
        actuals: new Set(),
        directory: { entered: false, closeEntered: false, closed: false },
        file: { entered: false, closeEntered: false, closed: false },
        keeper: undefined!
      };
      work.keeper = setInterval(() => {
        void work.file.file;
      }, 100);
      retainedColdCatalogWork.add(work);
      let returned: { value: T } | undefined;
      try {
        await openOriginalColdCatalogDirectory(work);
        requireRecovery(
          work.directory.original && sameIdentity(directory.original, work.directory.original),
          'SAME held publishing Catalog directory required'
        );
        await openOriginalColdCatalogRecord(
          work,
          join(recoveryDirectoryPath(directory), 'current-whole-preparation-' + result.operationId + '.private.json')
        );
        const raw = await readOriginalColdCatalogBytes(work, 67108864);
        requireRecovery(
          raw.length === artifact.bytes && digestBytes(raw) === artifact.sha256,
          'Exact original preparation artifact readback differs'
        );
        const assertCurrent = async () => {
          await assertRecoveryDirectory(directory);
          await assertOriginalColdCatalogDirectory(work);
          requireRecovery(
            work.file.file && work.file.original && !work.file.closeEntered,
            'Original preparation FD loan ended'
          );
          await requireFile(work.file.file, artifact.path, work.file.original);
          await host.assertOriginalCurrentSourceQ(loan);
        };
        await assertCurrent();
        requireRecovery(work.file.file && work.file.original, 'Actual preparation reader required');
        returned = {
          value: await use(
            Object.freeze({
              file: work.file.file,
              binding: Object.freeze({
                stat: Object.freeze(work.file.original),
                bytes: raw.length,
                sha256: artifact.sha256
              }),
              assertCurrent
            })
          )
        };
        await assertCurrent();
      } catch (error_) {
        work.first ??= { actual: error_ };
      }
      if (work.directory.unreturned || work.file.unreturned) return new Promise<never>(() => {});
      if (!work.file.closeEntered) await closeOriginalColdCatalogFile(work, work.file);
      await closeOriginalColdCatalogFile(work, work.directory);
      if ((!work.file.closed && work.file.file) || (!work.directory.closed && work.directory.file))
        return new Promise<never>(() => {});
      clearInterval(work.keeper);
      retainedColdCatalogWork.delete(work);
      if (work.first) throw work.first.actual;
      requireRecovery(returned, 'Original preparation consumer did not positively return');
      return returned.value;
    });
  }
}

function isBackup(value: unknown): value is RecoveryBackupRecord {
  if (typeof value !== 'object' || value === null) return false;
  // Full plan/manifest validation follows before any platform effect.
  return 'version' in value && value.version === 1 && 'plan' in value && 'manifest' in value && 'bundleSha256' in value;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.uid === right.uid &&
    left.gid === right.gid
  );
}

async function requireFile(file: FileHandle, path: string, before: BigIntStats): Promise<void> {
  const after = await file.stat({ bigint: true }),
    named = await lstat(path, { bigint: true });
  const fields = ['dev', 'ino', 'mode', 'uid', 'gid', 'nlink', 'size', 'mtimeNs', 'ctimeNs'] as const;
  requireRecovery(
    after.isFile() &&
      !named.isSymbolicLink() &&
      after.nlink === 1n &&
      after.uid === BigInt(process.getuid!()) &&
      (after.mode & 0o077n) === 0n &&
      fields.every((field) => before[field] === after[field] && after[field] === named[field]) &&
      (await realpath(path)) === path,
    'Recovery catalog file changed'
  );
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

function digestBytes(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function readBounded(file: FileHandle, size: number): Promise<Buffer> {
  const bytes = Buffer.alloc(size + 1);
  let offset = 0;
  while (offset < bytes.length) {
    const result = await file.read(bytes, offset, bytes.length - offset, offset);
    if (result.bytesRead === 0) break;
    offset += result.bytesRead;
  }
  requireRecovery(offset === size, 'Recovery catalog record size changed');

  return bytes.subarray(0, offset);
}

interface ColdCatalogOriginalFile {
  entered: boolean;
  opening?: Promise<FileHandle>;
  file?: FileHandle;
  original?: BigIntStats;
  unreturned?: boolean;
  closeEntered: boolean;
  closePromise?: Promise<void>;
  closed: boolean;
}

export interface RecoveryColdConfigurationUploadCustody {
  readonly reference: Readonly<RecoveryRecordReference>;
  readonly deploymentId: string;
  readonly enrollmentId: string;
  readonly sourceVmId: string;
  readonly peerCertificateSha256: string;
  readonly nonce: string;
  readonly requestBodySha256: string;
  readonly configurationRecordSha256: string;
  readonly recordBytes: number;
  readonly admissionGranted: false;
}

class ColdConfigurationUploadRefusal extends Error {
  readonly #original: unknown;

  constructor(actual: unknown) {
    super('Original private source configuration upload refused');
    this.#original = actual;
  }

  get originalErrorRetained(): boolean {
    return this.#original !== undefined;
  }
}

interface ColdCatalogWork {
  readonly path: string;
  readonly pendingPath: string;
  readonly directoryPath: string;
  readonly mode: 'append' | 'read';
  readonly actuals: Set<Promise<unknown>>;
  verified?: BigIntStats;
  publicationUnknown?: boolean;
  readonly requestBytes?: Buffer;
  readonly directory: ColdCatalogOriginalFile;
  readonly file: ColdCatalogOriginalFile;
  first?: { actual: unknown };
  keeper: ReturnType<typeof setInterval>;
}

const retainedColdCatalogWork = new Set<ColdCatalogWork>();

function coldCatalogFingerprint(stat: BigIntStats): string {
  return JSON.stringify(
    ['dev', 'ino', 'mode', 'uid', 'gid', 'nlink', 'size', 'mtimeNs', 'ctimeNs'].map((key) =>
      stat[key as keyof BigIntStats]?.toString()
    )
  );
}

async function assertOriginalColdCatalogDirectory(work: ColdCatalogWork): Promise<void> {
  const file = work.directory.file,
    original = work.directory.original;
  requireRecovery(file && original && !work.directory.closeEntered, 'Original held cold Catalog directory required');
  const held = await file.stat({ bigint: true }),
    named = await lstat(work.directoryPath, { bigint: true });
  requireRecovery(
    held.isDirectory() &&
      named.isDirectory() &&
      !named.isSymbolicLink() &&
      held.dev === original.dev &&
      held.ino === original.ino &&
      held.uid === original.uid &&
      held.gid === original.gid &&
      held.mode === original.mode &&
      held.dev === named.dev &&
      held.ino === named.ino &&
      held.uid === named.uid &&
      held.gid === named.gid &&
      held.mode === named.mode &&
      (await realpath(work.directoryPath)) === work.directoryPath,
    'Original private cold Catalog directory changed'
  );
}

async function openOriginalColdCatalogDirectory(work: ColdCatalogWork): Promise<void> {
  let ancestor = work.directoryPath;
  for (;;) {
    const actual = await lstat(ancestor, { bigint: true });
    requireRecovery(
      actual.isDirectory() &&
        !actual.isSymbolicLink() &&
        (actual.mode & 0o022n) === 0n &&
        (actual.uid === 0n || actual.uid === BigInt(process.getuid!())) &&
        (await realpath(ancestor)) === ancestor,
      'Cold Catalog ancestor is aliased or writable outside its independent owner'
    );
    const parent = dirname(ancestor);
    if (parent === ancestor) {
      break;
    }
    ancestor = parent;
  }
  const slot = work.directory;
  slot.entered = true;
  slot.opening = coldFs.open(
    work.directoryPath,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  try {
    slot.file = await slot.opening;
  } catch (error) {
    slot.unreturned = true;
    throw error;
  }
  const original = await slot.file.stat({ bigint: true });
  slot.original = original;
  requireRecovery(
    original.isDirectory() && original.uid === BigInt(process.getuid!()) && (original.mode & 0o077n) === 0n,
    'Independent Catalog requires its actual original private directory'
  );
  await assertOriginalColdCatalogDirectory(work);
}

async function openOriginalColdCatalogRecord(work: ColdCatalogWork, anchoredReadPath?: string): Promise<void> {
  await assertOriginalColdCatalogDirectory(work);
  const slot = work.file;
  slot.entered = true;
  if (work.mode === 'append') {
    try {
      await lstat(work.path);
      throw Object.assign(new Error('Original acknowledgement already published'), { code: 'EEXIST' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (work.mode === 'read') await assertColdCatalogPendingAbsent(work);
  const flags = work.mode === 'append' ? constants.O_RDWR | constants.O_CREAT | constants.O_EXCL : constants.O_RDONLY;
  const path = work.mode === 'append' ? work.pendingPath : work.path;
  requireRecovery(anchoredReadPath === undefined || work.mode === 'read', 'Anchored read path cannot select a writer');
  slot.opening = coldFs.open(anchoredReadPath ?? path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    slot.file = await slot.opening;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    slot.unreturned = !((work.mode === 'append' && code === 'EEXIST') || (work.mode === 'read' && code === 'ENOENT'));
    throw error;
  }
  const original = await slot.file.stat({ bigint: true });
  slot.original = original;
  requireRecovery(
    original.isFile() &&
      original.nlink === 1n &&
      original.uid === BigInt(process.getuid!()) &&
      (original.mode & 0o7777n) === 0o600n &&
      (work.mode !== 'append' || original.size === 0n),
    'Original exclusive/observed private acknowledgement record required'
  );
  await requireFile(slot.file, path, original);
  await assertOriginalColdCatalogDirectory(work);
}

async function readOriginalColdCatalogBytes(
  work: ColdCatalogWork,
  maximum: 65536 | 262144 | 67108864 = 65536
): Promise<Buffer> {
  const file = work.file.file;
  requireRecovery(file && work.file.original, 'Original actual acknowledgement FD required');
  const current = await file.stat({ bigint: true });
  requireRecovery(
    current.size > 0n &&
      current.size <= BigInt(maximum) &&
      current.dev === work.file.original.dev &&
      current.ino === work.file.original.ino,
    'Bounded original acknowledgement bytes required'
  );
  const path = work.mode === 'append' ? work.pendingPath : work.path;
  await requireFile(file, path, current);
  const actual = await trackColdCatalogIo(work, readBounded(file, Number(current.size)));
  requireRecovery(
    coldCatalogFingerprint(current) === coldCatalogFingerprint(await file.stat({ bigint: true })),
    'Original acknowledgement changed during read/EOF'
  );
  await requireFile(file, path, current);
  work.verified = current;
  return actual;
}

async function closeOriginalColdCatalogFile(work: ColdCatalogWork, original: ColdCatalogOriginalFile): Promise<void> {
  if (!original.file) return;
  requireRecovery(!original.closeEntered, 'Original Catalog close cannot be retried');
  original.closeEntered = true;
  try {
    original.closePromise = original.file.close();
    await trackColdCatalogIo(work, original.closePromise);
    original.closed = true;
  } catch (error_) {
    work.first ??= { actual: error_ };
  }
  if (!original.closed) await new Promise<never>(() => {});
}

async function assertColdCatalogPendingAbsent(work: ColdCatalogWork): Promise<void> {
  try {
    await lstat(work.pendingPath);
    throw new Error('Pending/ambiguous original acknowledgement cannot authorize restart');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function trackColdCatalogIo<T>(work: ColdCatalogWork, actual: Promise<T>): Promise<T> {
  work.actuals.add(actual);
  return actual; // Keep original settled and unsettled promises through final ownership settlement.
}

async function publishOriginalColdCatalogRecord(work: ColdCatalogWork): Promise<void> {
  requireRecovery(
    work.mode === 'append' && work.file.closed && work.verified,
    'Original positive file close/readback required before final publication'
  );
  const expected = work.verified,
    before = await lstat(work.pendingPath, { bigint: true });
  requireRecovery(
    coldCatalogFingerprint(before) === coldCatalogFingerprint(expected),
    'Original closed pending record changed'
  );
  await assertOriginalColdCatalogDirectory(work);
  work.publicationUnknown = true;
  await trackColdCatalogIo(work, coldFs.link(work.pendingPath, work.path)); // Exclusive: EEXIST never overwrites/adopts.
  await trackColdCatalogIo(work, coldFs.unlink(work.pendingPath)); // Same original pending name; never another unlink/retry.
  const final = await lstat(work.path, { bigint: true });
  requireRecovery(
    final.isFile() &&
      !final.isSymbolicLink() &&
      final.nlink === 1n &&
      final.dev === expected.dev &&
      final.ino === expected.ino &&
      final.uid === expected.uid &&
      final.gid === expected.gid &&
      final.mode === expected.mode &&
      final.size === expected.size &&
      final.mtimeNs === expected.mtimeNs &&
      (await realpath(work.path)) === work.path,
    'Final original acknowledgement publication identity differs'
  );
  await trackColdCatalogIo(work, work.directory.file!.sync());
  await assertOriginalColdCatalogDirectory(work);
  work.publicationUnknown = false;
}

export interface RecoveryColdBootstrapAttemptClaim {
  readonly version: 1;
  readonly kind: 'original-source-bootstrap-attempt-claim';
  readonly bootstrapEnrollmentSha256: string;
  readonly bootstrapAttemptId: string;
  readonly peerCertificateSha256: string;
  readonly requestBodySha256: string;
  readonly configurationRecordSha256: string;
  readonly requestNonce: string;
}

export function parseOriginalColdBootstrapAttemptClaim(value: unknown): Readonly<RecoveryColdBootstrapAttemptClaim> {
  const row = deploymentRecord(value, [
    'version',
    'kind',
    'bootstrapEnrollmentSha256',
    'bootstrapAttemptId',
    'peerCertificateSha256',
    'requestBodySha256',
    'configurationRecordSha256',
    'requestNonce'
  ]);
  requireRecovery(
    row.version === 1 && row.kind === 'original-source-bootstrap-attempt-claim',
    'Closed original bootstrap claim required'
  );
  return Object.freeze({
    version: 1,
    kind: 'original-source-bootstrap-attempt-claim',
    bootstrapEnrollmentSha256: deploymentDigest(row.bootstrapEnrollmentSha256),
    bootstrapAttemptId: deploymentUuid(row.bootstrapAttemptId),
    peerCertificateSha256: deploymentDigest(row.peerCertificateSha256),
    requestBodySha256: deploymentDigest(row.requestBodySha256),
    configurationRecordSha256: deploymentDigest(row.configurationRecordSha256),
    requestNonce: deploymentDigest(row.requestNonce)
  });
}

export interface RecoveryColdSourceEnrollmentAdminClaim {
  readonly version: 1;
  readonly kind: 'original-source-enrollment-administration-claim';
  readonly administrationId: string;
  readonly bootstrapEnrollmentSha256: string;
  readonly bootstrapAttemptId: string;
  readonly peerCertificateSha256: string;
  readonly requestBodySha256: string;
  readonly staticEnrollmentSha256: string;
  readonly uploadReceipt: RecoveryRecordReference;
  readonly configurationRecordSha256: string;
  readonly uploadRequestBodySha256: string;
  readonly qualificationTemplateSha256: string;
  readonly originalAttemptClaim: RecoveryRecordReference;
}

export function parseOriginalColdSourceEnrollmentAdminClaim(
  value: unknown
): Readonly<RecoveryColdSourceEnrollmentAdminClaim> {
  const row = deploymentRecord(value, [
    'version',
    'kind',
    'administrationId',
    'bootstrapEnrollmentSha256',
    'bootstrapAttemptId',
    'peerCertificateSha256',
    'requestBodySha256',
    'staticEnrollmentSha256',
    'uploadReceipt',
    'configurationRecordSha256',
    'uploadRequestBodySha256',
    'qualificationTemplateSha256',
    'originalAttemptClaim'
  ]);
  requireRecovery(
    row.version === 1 && row.kind === 'original-source-enrollment-administration-claim',
    'Closed original admin claim required'
  );
  const ref = (value: unknown): RecoveryRecordReference => {
    const r = deploymentRecord(value, ['path', 'sha256']);
    requireRecovery(
      typeof r.path === 'string' &&
        r.path.startsWith('/') &&
        r.path.length <= 4096 &&
        posix.normalize(r.path) === r.path &&
        // eslint-disable-next-line no-control-regex -- Reject control characters in catalog paths.
        !/[\x00-\x1f\x7f\\]/.test(r.path),
      'Exact protected original enrollment reference required'
    );
    return Object.freeze({ path: r.path, sha256: deploymentDigest(r.sha256) });
  };
  return Object.freeze({
    version: 1,
    kind: 'original-source-enrollment-administration-claim',
    administrationId: deploymentUuid(row.administrationId),
    bootstrapEnrollmentSha256: deploymentDigest(row.bootstrapEnrollmentSha256),
    bootstrapAttemptId: deploymentUuid(row.bootstrapAttemptId),
    peerCertificateSha256: deploymentDigest(row.peerCertificateSha256),
    requestBodySha256: deploymentDigest(row.requestBodySha256),
    staticEnrollmentSha256: deploymentDigest(row.staticEnrollmentSha256),
    uploadReceipt: ref(row.uploadReceipt),
    configurationRecordSha256: deploymentDigest(row.configurationRecordSha256),
    uploadRequestBodySha256: deploymentDigest(row.uploadRequestBodySha256),
    qualificationTemplateSha256: deploymentDigest(row.qualificationTemplateSha256),
    originalAttemptClaim: ref(row.originalAttemptClaim)
  });
}

export interface RecoveryColdSourceEnrollmentCompletion {
  readonly version: 1;
  readonly kind: 'original-source-enrollment-admin-http-completed';
  readonly administrationId: string;
  readonly bootstrapEnrollmentSha256: string;
  readonly bootstrapAttemptId: string;
  readonly adminPeerCertificateSha256: string;
  readonly adminRequestBodySha256: string;
  readonly originalClaim: RecoveryRecordReference;
  readonly uploadReceipt: RecoveryRecordReference;
  readonly configurationRecordSha256: string;
  readonly enrollmentSha256: string;
  readonly sourceRuntimeInput: RecoveryColdAuthorityProtectedInput;
  readonly pendingAuthority: Readonly<{ bodySha256: string; etag: string }>;
  readonly activeAuthority: Readonly<{ bodySha256: string; etag: string; sequence: 1 }>;
  readonly http: Readonly<{ status: 200; responseBodySha256: string; responseBytes: number }>;
}

export function parseOriginalColdSourceEnrollmentCompletion(
  value: unknown
): Readonly<RecoveryColdSourceEnrollmentCompletion> {
  const row = deploymentRecord(value, [
    'version',
    'kind',
    'administrationId',
    'bootstrapEnrollmentSha256',
    'bootstrapAttemptId',
    'adminPeerCertificateSha256',
    'adminRequestBodySha256',
    'originalClaim',
    'uploadReceipt',
    'configurationRecordSha256',
    'enrollmentSha256',
    'sourceRuntimeInput',
    'pendingAuthority',
    'activeAuthority',
    'http'
  ]);
  requireRecovery(
    row.version === 1 && row.kind === 'original-source-enrollment-admin-http-completed',
    'Original positive admin HTTP completion required'
  );
  const ref = (value: unknown) => {
    const r = deploymentRecord(value, ['path', 'sha256']);
    requireRecovery(
      typeof r.path === 'string' &&
        r.path.startsWith('/') &&
        r.path.length <= 4096 &&
        posix.normalize(r.path) === r.path &&
        // eslint-disable-next-line no-control-regex -- Reject control characters in catalog paths.
        !/[\x00-\x1f\x7f\\]/.test(r.path),
      'Exact independent source completion reference required'
    );
    return Object.freeze({ path: r.path, sha256: deploymentDigest(r.sha256) });
  };
  const pending = deploymentRecord(row.pendingAuthority, ['bodySha256', 'etag']),
    active = deploymentRecord(row.activeAuthority, ['bodySha256', 'etag', 'sequence']),
    http = deploymentRecord(row.http, ['status', 'responseBodySha256', 'responseBytes']);
  const etag = (value: unknown): string => {
    requireRecovery(
      typeof value === 'string' && /^"[^"\r\n]{1,254}"$/.test(value),
      'Actual original response ETag required'
    );
    return value;
  };
  const pendingEtag = etag(pending.etag),
    activeEtag = etag(active.etag);
  requireRecovery(
    pendingEtag !== activeEtag &&
      active.sequence === 1 &&
      http.status === 200 &&
      Number.isSafeInteger(http.responseBytes) &&
      (http.responseBytes as number) > 0 &&
      (http.responseBytes as number) <= 16384,
    'Actual initialized ACTIVE/admin HTTP outcome differs'
  );

  return Object.freeze({
    version: 1,
    kind: 'original-source-enrollment-admin-http-completed',
    administrationId: deploymentUuid(row.administrationId),
    bootstrapEnrollmentSha256: deploymentDigest(row.bootstrapEnrollmentSha256),
    bootstrapAttemptId: deploymentUuid(row.bootstrapAttemptId),
    adminPeerCertificateSha256: deploymentDigest(row.adminPeerCertificateSha256),
    adminRequestBodySha256: deploymentDigest(row.adminRequestBodySha256),
    originalClaim: ref(row.originalClaim),
    uploadReceipt: ref(row.uploadReceipt),
    configurationRecordSha256: deploymentDigest(row.configurationRecordSha256),
    enrollmentSha256: deploymentDigest(row.enrollmentSha256),
    sourceRuntimeInput: parseRecoveryColdAuthorityProtectedInput(row.sourceRuntimeInput),
    pendingAuthority: Object.freeze({ bodySha256: deploymentDigest(pending.bodySha256), etag: pendingEtag }),
    activeAuthority: Object.freeze({ bodySha256: deploymentDigest(active.bodySha256), etag: activeEtag, sequence: 1 }),
    http: Object.freeze({
      status: 200,
      responseBodySha256: deploymentDigest(http.responseBodySha256),
      responseBytes: http.responseBytes as number
    })
  });
}

/** Explicit new wire dispatch. Original V1 parser bodies and publication owners
 * above are unchanged; new DATA never substitutes for the original TLS caller. */
export function parseOriginalColdConfigurationChallenge(
  input: Readonly<{
    bootstrapEnrollmentSha256: string;
    peerCertificateSha256: string;
    requestBody: Buffer;
    payload: unknown;
  }>
) {
  requireRecovery(
    input.requestBody.length > 0 && input.requestBody.length <= 16384,
    'Bounded original challenge request required'
  );
  const text = new TextDecoder('utf-8', { fatal: true }).decode(input.requestBody),
    raw: unknown = JSON.parse(text);
  requireRecovery(
    raw !== null && typeof raw === 'object' && 'version' in raw && raw.version === 2,
    'Strict V2 original source challenge required'
  );
  const request = ColdSourceConfigurationChallengeRequestV2Schema.parse(raw),
    payload = ColdSourceConfigurationChallengeV2Schema.parse(input.payload);
  requireRecovery(
    JSON.stringify(request) + '\n' === text &&
      payload.enrollmentId === request.enrollmentId &&
      payload.sourceVmId === request.sourceVmId &&
      payload.requestNonce === request.requestNonce &&
      payload.configurationRecordSha256 === request.configurationRecordSha256 &&
      payload.executionContextSha256 === request.executionContextSha256 &&
      payload.uploadNonce !== payload.requestNonce &&
      Date.parse(payload.expiresAt) > Date.parse(payload.issuedAt) &&
      Date.parse(payload.expiresAt) - Date.parse(payload.issuedAt) <= 30000,
    'Original V2 source challenge context/request/nonce/clock differs'
  );

  return Object.freeze({
    version: 2 as const,
    profile: 'gaia-original-source-configuration-challenge-custody-v2' as const,
    bootstrapEnrollmentSha256: deploymentDigest(input.bootstrapEnrollmentSha256),
    peerCertificateSha256: deploymentDigest(input.peerCertificateSha256),
    requestBodySha256: digestBytes(input.requestBody),
    payload: Object.freeze(payload)
  });
}

export function parseOriginalColdConfigurationUpload(
  input: Readonly<{
    deploymentId: string;
    enrollmentId: string;
    sourceVmId: string;
    peerCertificateSha256: string;
    nonce: string;
    body: Buffer;
  }>
) {
  try {
    requireRecovery(
      input.body.length > 0 && input.body.length <= 262144,
      'Complete original source upload exceeds existing bound'
    );
    const text = new TextDecoder('utf-8', { fatal: true }).decode(input.body),
      raw: unknown = JSON.parse(text);
    requireRecovery(
      raw !== null && typeof raw === 'object' && 'version' in raw && raw.version === 2,
      'Strict V2 original source upload required'
    );
    const row = deploymentRecord(raw, ['version', 'profile', 'enrollmentId', 'nonce', 'record', 'executionContext']);
    ColdSourceConfigurationUploadRequestV2Schema.parse(row);
    const deploymentId = deploymentUuid(input.deploymentId),
      enrollmentId = deploymentUuid(input.enrollmentId),
      sourceVmId = deploymentUuid(input.sourceVmId),
      peerCertificateSha256 = deploymentDigest(input.peerCertificateSha256);
    requireRecovery(
      row.profile === 'gaia-original-source-configuration-upload-v2' &&
        row.enrollmentId === enrollmentId &&
        row.nonce === deploymentDigest(input.nonce) &&
        JSON.stringify(row) + '\n' === text,
      'Original V2 source upload subject/nonce/closed bytes differ'
    );
    const record = parseBackendConfigurationObservationRecord(row.record),
      recordBytes = Buffer.from(JSON.stringify(record) + '\n'),
      contextBytes = coldSourceExecutionContextBytes(row.executionContext);
    try {
      const executionContext = ColdSourceConfigurationUploadRequestV2Schema.parse(row).executionContext,
        configurationRecordSha256 = digestBytes(recordBytes),
        executionContextSha256 = digestBytes(contextBytes);
      requireRecovery(
        recordBytes.length <= 262144 &&
          JSON.stringify(record) === JSON.stringify(row.record) &&
          executionContext.backendRecordSha256 === configurationRecordSha256,
        'Original V2 context differs from complete genuine FIRST'
      );
      return Object.freeze({
        version: 2 as const,
        profile: 'gaia-original-source-configuration-custody-v2' as const,
        deploymentId,
        enrollmentId,
        sourceVmId,
        peerCertificateSha256,
        nonce: input.nonce,
        requestBodySha256: digestBytes(input.body),
        configurationRecordSha256,
        configurationRecordBytes: recordBytes.length,
        executionContextSha256,
        request: Object.freeze({
          version: 2 as const,
          profile: 'gaia-original-source-configuration-upload-v2' as const,
          enrollmentId,
          nonce: input.nonce,
          record,
          executionContext: Object.freeze(executionContext)
        })
      });
    } finally {
      recordBytes.fill(0);
      contextBytes.fill(0);
    }
  } catch (error_) {
    throw new ColdConfigurationUploadRefusal(error_);
  }
}

import {
  parseRecoveryColdAuthorityProtectedInput,
  type RecoveryColdAuthorityProtectedInput,
  deploymentRecord,
  deploymentDigest,
  deploymentUuid
} from '../deployment/RecoveryDeploymentPlan.js';
import { parseBackendConfigurationObservationRecord } from '../../../../../../config/config.js';

const currentCapturePhases = [
  'execution-exclude',
  'execution-export',
  'source-q-prepare',
  'source-q-collect',
  'source-q-close',
  'composite-seal',
  'composite-restore-input-stage'
] as const;
export type CurrentCaptureEffectPhase = (typeof currentCapturePhases)[number];
const currentCaptureEffectBrand: unique symbol = Symbol('original-current-capture-pending');
export interface CurrentCaptureEffect {
  readonly [currentCaptureEffectBrand]: true;
  readonly intent: Readonly<RecoveryRecordReference>;
}
const currentCaptureEffects = new WeakMap<
  CurrentCaptureEffect,
  {
    catalog: RecoveryCatalogFiles;
    scope: RecoveryOriginalCurrentColdCapture;
    control: RecoveryAzureColdControl;
    name: string;
    phase: CurrentCaptureEffectPhase;
    inputSha256: string;
    observed: boolean;
  }
>();
function recoveryCaptureDigest(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}
