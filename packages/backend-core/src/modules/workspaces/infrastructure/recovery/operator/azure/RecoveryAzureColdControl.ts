import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { randomUUID, sign, createPrivateKey, createPublicKey, X509Certificate, createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import {
  sameFile,
  privateFile,
  assertRecoveryDirectory,
  recoveryDirectoryPath,
  type RecoveryHeldDirectory,
  assertBoundPrivateFile,
  type RecoveryBoundFile
} from '../bundle/RecoveryPrivateFiles.js';
import type { TcpNetConnectOpts } from 'node:net';
import type { RequestOptions } from 'node:https';
import {
  ColdCurrentNativeCompletionQuerySchema,
  coldCurrentNativeCompletionQueryBytes,
  coldCurrentNativeCompletionSigningBytes,
  coldCurrentNativeCompletionReplySigningBytes,
  coldCurrentNativeCompletionReplyBytes,
  coldCurrentNativeDigest,
  coldCurrentNativeSignedCompletionBytes,
  assertColdCurrentNativeCompletion,
  ColdCurrentNativeAuthorityReadbackSchema,
  type ColdCurrentNativeCompletionQuery,
  ColdSourceActiveMachinePrincipalSchema,
  ColdCurrentNativeCompletionSchema,
  coldCurrentNativeAcceptedRecordBytes,
  type ColdCurrentNativeCompletion
} from '@gaia-framework/workspace-machine-protocol';

import https from 'node:https';
import type { IncomingMessage, ClientRequest } from 'node:http';
import type { FileHandle } from 'node:fs/promises';
import type { TLSSocket } from 'node:tls';
import { posix, resolve } from 'node:path';
import { ClientCertificateCredential, type ClientCertificateCredentialOptions } from '@azure/identity';
import {
  parseRecoveryColdEnrollment,
  parseRecoveryColdEnrollmentStatic,
  parseRecoveryColdAuthorityProtectedInput,
  recoveryDeploymentDigest,
  deploymentUuid,
  type RecoveryColdEnrollment,
  type RecoveryColdEnrollmentStatic,
  type RecoveryColdAuthorityProtectedInput
} from '../deployment/RecoveryDeploymentPlan.js';
import { RecoveryCatalogFiles } from '../catalog/RecoveryCatalogFiles.js';
import {
  type RecoveryOriginalCurrentColdCapture,
  type RecoveryCurrentColdCaptureSelection,
  type RecoveryOriginalCurrentColdBase,
  type RecoveryOriginalCurrentColdInputs,
  assertOriginalRecoveryColdSourceRuntimeEffect,
  claimOriginalRecoveryColdSourceRuntimeOwner,
  claimOriginalRecoveryColdSourceRuntimeEffect,
  assertOriginalRecoveryColdSourceRuntimeMaterializationInputForEffect,
  type RecoveryHeldColdMaterializedSourceRuntime,
  type RecoveryHeldColdSourceRuntimeMaterializationInput
} from '../deployment/RecoveryDeploymentHost.js';

export const COLD_STORAGE_API_VERSION = '2023-11-03';
export const COLD_COMPUTE_API_VERSION = '2025-01-02',
  COLD_VM_API_VERSION = '2025-04-01',
  COLD_NETWORK_API_VERSION = '2025-05-01',
  COLD_STORAGE_MANAGEMENT_API_VERSION = '2025-06-01',
  COLD_STACK_API_VERSION = '2025-07-01';
export type ColdPrincipalPurpose = 'fence' | 'snapshotCapture' | 'snapshotRead' | 'authority';
export interface ColdOriginalCertificate {
  readonly tenantId: string;
  readonly principalId: string;
  readonly clientId: string;
  readonly certificateSha256: string;
  readonly file: FileHandle;
  readonly binding: RecoveryBoundFile;
}
export interface ColdOriginalSourceRuntimeInput {
  readonly file: FileHandle;
  readonly binding: RecoveryBoundFile;
}
type CertificateHttpClient = NonNullable<ClientCertificateCredentialOptions['httpClient']>;
type CertificateHttpRequest = Parameters<CertificateHttpClient['sendRequest']>[0];
type CertificateHttpResponse = Awaited<ReturnType<CertificateHttpClient['sendRequest']>>;
interface OriginalCertificateOwner {
  readonly original: ColdOriginalCertificate;
  readonly active: Set<Promise<unknown>>;
  credential?: ClientCertificateCredential;
  publicKeySha256?: string;
  acquiring: boolean;
  tokenPostEntered: boolean;
}
import { requireRecovery } from '../catalog/RecoveryCoordinator.js';
import { deploymentDigest, deploymentRecord } from '../deployment/RecoveryDeploymentPlan.js';

const ORIGINAL_AUTHORITY_BYTES = 524288,
  CURRENT_AUTHORITY_BYTES = 1048576;
const originalKeys = [
  'version',
  'enrollmentSha256',
  'enrollmentRevision',
  'sequence',
  'generation',
  'sourcePhase',
  'databaseTrust',
  'pendingBlob',
  'completedBlobSha256',
  'approvedPlans',
  'campaign',
  'providerPending',
  'snapshots',
  'admitted',
  'machineRegistry'
] as const;
export interface RecoveryCurrentNativeAuthorityDocument {
  readonly version: 6;
  readonly profile: 'gaia-current-native-cold-accepted-authority-v1';
  readonly sequence: number;
  readonly original: Readonly<{
    bytes: string;
    sha256: string;
    etag: string;
    enrollmentSha256: string;
    sequence: number;
  }>;
  readonly currentNative: Readonly<{
    operationId: string;
    planSha256: string;
    offlineIntentSha256: string;
    acceptedRecord: Readonly<Record<string, unknown>>;
  }>;
}

function sha(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function strongEtag(value: unknown): string {
  requireRecovery(
    // eslint-disable-next-line no-control-regex -- Reject NUL in protected input.
    typeof value === 'string' && /^"[^"\x00-\x20\x7f]{1,255}"$/.test(value),
    'Exact original strong Azure ETag required'
  );
  return value;
}

function canonicalObject(raw: Uint8Array, maximum: number): Record<string, unknown> {
  requireRecovery(raw.byteLength > 0 && raw.byteLength <= maximum, 'Bounded original authority bytes required');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw),
    value: unknown = JSON.parse(text);
  requireRecovery(
    value && typeof value === 'object' && !Array.isArray(value) && JSON.stringify(value) + '\n' === text,
    'Exact canonical original authority object required'
  );
  return value as Record<string, unknown>;
}

/** DATA preservation only. No parsed document is an actual cloud/current-A capability. */
export function originalCurrentColdAuthorityRecord(raw: Uint8Array, originalEnrollmentSha256: string) {
  const value = canonicalObject(raw, ORIGINAL_AUTHORITY_BYTES),
    version = value.version;
  requireRecovery(
    typeof version === 'number' && Number.isSafeInteger(version) && version >= 1 && version <= 5,
    'Only a complete nonrecursive original source authority may precede current native'
  );
  const extra =
    version === 1
      ? []
      : [
          'profile',
          'sourceConfigurationEnrollment',
          ...(version === 3 || version === 5 ? ['initialPublisher'] : []),
          ...(version === 4 ? ['initialPublisher', 'originalIdentityRestoration'] : []),
          ...(version === 5 ? ['originalIdentityRestoration', 'recipientProgress'] : [])
        ];
  deploymentRecord(value, [...originalKeys, ...extra]);
  const profiles = [
    '',
    '',
    'gaia-source-configuration-enrolled-authority-v2',
    'gaia-cold-initial-publisher-authority-v1',
    'gaia-original-identity-restoration-authority-v1',
    'gaia-original-cold-complete-campaign-authority-v1'
  ];
  requireRecovery(
    (version === 1 || value.profile === profiles[version]) &&
      value.enrollmentSha256 === deploymentDigest(originalEnrollmentSha256) &&
      Number.isSafeInteger(value.sequence) &&
      Number(value.sequence) >= 1 &&
      Number.isSafeInteger(value.enrollmentRevision) &&
      Number(value.enrollmentRevision) >= 1 &&
      Number.isSafeInteger(value.generation) &&
      Number(value.generation) >= 1 &&
      ['open', 'sealing', 'sealed', 'excluded', 'captured', 'retired'].includes(String(value.sourcePhase)) &&
      Array.isArray(value.pendingBlob) &&
      Array.isArray(value.approvedPlans) &&
      Array.isArray(value.snapshots) &&
      value.databaseTrust &&
      typeof value.databaseTrust === 'object' &&
      !Array.isArray(value.databaseTrust) &&
      value.machineRegistry &&
      typeof value.machineRegistry === 'object' &&
      !Array.isArray(value.machineRegistry),
    'Original complete source authority header differs'
  );
  deploymentDigest(value.completedBlobSha256);

  return Object.freeze({
    raw: Buffer.from(raw),
    value,
    sha256: sha(raw),
    sequence: Number(value.sequence),
    enrollmentSha256: originalEnrollmentSha256
  });
}

/** A durable-state record, never a historical HTTP/process/stdio closure receipt. */
export function currentNativeAuthorityRecordBytes(
  original: Uint8Array,
  originalEtag: string,
  originalEnrollmentSha256: string,
  input: ColdCurrentNativeCompletion,
  offlineIntentSha256: string
): Buffer {
  const prior = originalCurrentColdAuthorityRecord(original, originalEnrollmentSha256),
    completion = ColdCurrentNativeCompletionSchema.parse(input);
  requireRecovery(
    prior.value.sourcePhase === 'retired' &&
      (prior.value.pendingBlob as unknown[]).length === 0 &&
      prior.value.providerPending === null &&
      completion.priorCatalog.etag === strongEtag(originalEtag) &&
      completion.priorCatalog.revision === prior.sequence &&
      completion.priorCatalog.entrySha256 === prior.sha256 &&
      completion.acceptedCatalog.revision === prior.sequence + 1,
    'Current native acceptance requires the exact retired original zero-pending source head'
  );
  const bytes = Buffer.from(
    JSON.stringify({
      version: 6,
      profile: 'gaia-current-native-cold-accepted-authority-v1',
      sequence: prior.sequence + 1,
      original: {
        bytes: prior.raw.toString('base64url'),
        sha256: prior.sha256,
        etag: originalEtag,
        enrollmentSha256: prior.enrollmentSha256,
        sequence: prior.sequence
      },
      currentNative: {
        operationId: completion.operationId,
        planSha256: completion.planSha256,
        offlineIntentSha256: deploymentDigest(offlineIntentSha256),
        acceptedRecord: JSON.parse(coldCurrentNativeAcceptedRecordBytes(completion).toString('utf8'))
      }
    }) + '\n'
  );
  requireRecovery(
    bytes.length <= CURRENT_AUTHORITY_BYTES,
    'Current native source-preserving authority exceeds fixed bound'
  );
  return bytes;
}

/** Restore the SAME historical accepted body using only the genuinely current head ETag.
 * Original transport uncertainty remains independent; this parser creates no receipt/custody. */
export function readCurrentNativeAuthorityRecord(
  raw: Uint8Array,
  currentEtag: string,
  originalEnrollmentSha256: string
): Readonly<{ document: RecoveryCurrentNativeAuthorityDocument; completion: ColdCurrentNativeCompletion }> {
  const value = canonicalObject(raw, CURRENT_AUTHORITY_BYTES);
  deploymentRecord(value, ['version', 'profile', 'sequence', 'original', 'currentNative']);
  requireRecovery(
    value.version === 6 && value.profile === 'gaia-current-native-cold-accepted-authority-v1',
    'Explicit current native authority required'
  );
  const original = deploymentRecord(value.original, ['bytes', 'sha256', 'etag', 'enrollmentSha256', 'sequence']),
    current = deploymentRecord(value.currentNative, [
      'operationId',
      'planSha256',
      'offlineIntentSha256',
      'acceptedRecord'
    ]);
  requireRecovery(
    typeof original.bytes === 'string' && /^[A-Za-z0-9_-]+$/.test(original.bytes),
    'Canonical original authority base64url required'
  );
  const originalRaw = Buffer.from(original.bytes, 'base64url');
  requireRecovery(
    originalRaw.toString('base64url') === original.bytes && sha(originalRaw) === deploymentDigest(original.sha256),
    'Complete original authority raw bytes changed'
  );
  const prior = originalCurrentColdAuthorityRecord(originalRaw, originalEnrollmentSha256);
  requireRecovery(
    prior.value.sourcePhase === 'retired' &&
      (prior.value.pendingBlob as unknown[]).length === 0 &&
      prior.value.providerPending === null,
    'Current accepted head must preserve the retired zero-pending original authority'
  );
  requireRecovery(
    original.enrollmentSha256 === prior.enrollmentSha256 &&
      original.sequence === prior.sequence &&
      value.sequence === prior.sequence + 1,
    'Original authority sequence/enrollment cannot be replaced'
  );
  const accepted = current.acceptedRecord;
  requireRecovery(
    accepted && typeof accepted === 'object' && !Array.isArray(accepted),
    'Original accepted record required'
  );
  const { catalogRevision, ...body } = accepted as Record<string, unknown>,
    entry = Buffer.from(JSON.stringify(accepted) + '\n');
  const completion = ColdCurrentNativeCompletionSchema.parse({
    ...body,
    acceptedCatalog: { revision: catalogRevision, etag: strongEtag(currentEtag), entrySha256: sha(entry) }
  });
  requireRecovery(
    completion.operationId === current.operationId &&
      completion.planSha256 === deploymentDigest(current.planSha256) &&
      completion.priorCatalog.etag === strongEtag(original.etag) &&
      completion.priorCatalog.revision === prior.sequence &&
      completion.priorCatalog.entrySha256 === prior.sha256 &&
      completion.acceptedCatalog.revision === value.sequence &&
      coldCurrentNativeAcceptedRecordBytes(completion).equals(entry),
    'Accepted original record/current head binding differs'
  );
  deploymentDigest(current.offlineIntentSha256);

  return Object.freeze({ document: value as unknown as RecoveryCurrentNativeAuthorityDocument, completion });
}

export interface ColdSourceConfigurationEnrollmentLineage {
  readonly version: 1;
  readonly profile: 'gaia-source-configuration-enrollment-lineage-v1';
  readonly bootstrapEnrollmentSha256: string;
  readonly bootstrapAttemptId: string;
  readonly administrationId: string;
  readonly adminPeerCertificateSha256: string;
  readonly adminRequestBodySha256: string;
  readonly originalClaim: Readonly<{ path: string; sha256: string }>;
  readonly uploadReceipt: Readonly<{ path: string; sha256: string }>;
  readonly configurationRecordSha256: string;
  readonly qualificationTemplate: Readonly<RecoveryColdAuthorityProtectedInput>;
  readonly sourceRuntimeInput: Readonly<RecoveryColdAuthorityProtectedInput>;
  readonly pendingAuthority: Readonly<{ bodySha256: string; etag: string }>;
}

interface OriginalColdHttpCall {
  readonly requestBodySha256: string;
  readonly requestBytes: number;
  readonly requestId?: string;
  readonly priorEtag?: string;
  readonly keeper: ReturnType<typeof setInterval>;
  writeAcknowledged?: boolean;
  writeFinished?: boolean;
  writeActual?: Promise<void>;
  readonly method: string;
  readonly url: URL;
  entered: boolean;
  request?: ClientRequest;
  response?: IncomingMessage;
  socket?: TLSSocket;
  requestClosed: boolean;
  socketClosed: boolean;
  responseEnded: boolean;
  responseClosed: boolean;
  first?: { actual: unknown };
  chunks: Buffer[];
  bytes: number;
  changed?: () => void;
}
interface ColdHttpResult {
  status: number;
  headers: Readonly<Record<string, string>>;
  bytes: Buffer;
  original: OriginalColdHttpCall;
}

interface SourceEnrollmentHttpCall extends OriginalColdHttpCall {
  readonly requestBody?: Buffer;
  readonly requestHeaders: Readonly<Record<string, string>>;
  writeFinished: boolean;
  writeAcknowledged: boolean;
  writeActual?: Promise<void>;
}
interface SourceEnrollmentHttpResult extends ColdHttpResult {
  original: SourceEnrollmentHttpCall;
}
export interface RecoveryOriginalColdSourceEnrollmentPending {
  readonly kind: 'original-nonadmitting-source-enrollment-pending';
  readonly administrationId: string;
  readonly bootstrapAttemptId: string;
  readonly originalClaim: Readonly<{ path: string; sha256: string }>;
  readonly bodySha256: string;
  readonly etag: string;
}
interface OriginalSourceEnrollmentPending {
  readonly owner: RecoveryColdNonadmittingSourceEnrollment;
  readonly input: RecoveryHeldColdSourceRuntimeMaterializationInput;
  readonly loan: RecoveryOriginalColdSourceEnrollmentPending;
  readonly body: Buffer;
  readonly result: SourceEnrollmentHttpResult;
  readonly assertCurrent: () => void;
}
const originalSourceEnrollmentPending = new WeakMap<
  RecoveryOriginalColdSourceEnrollmentPending,
  OriginalSourceEnrollmentPending
>();
const retainedSourceEnrollmentOwners = new Set<RecoveryColdNonadmittingSourceEnrollment>();
const originalSourceAdminClaimAppend = RecoveryCatalogFiles.prototype.appendOriginalColdSourceEnrollmentAdminClaim;
/** Separate authority-certificate owner. It has no source Blob/SQL/cut/snapshot/fence/recipient/Run
 * method and never opens the mandatory ACTIVE Control with a missing/dummy runtime file. */
export class RecoveryColdNonadmittingSourceEnrollment {
  readonly enrollment: Readonly<RecoveryColdEnrollmentStatic>;
  private readonly certificate: OriginalCertificateOwner;
  private readonly requests = new Set<SourceEnrollmentHttpCall>();
  private readonly keeper: ReturnType<typeof setInterval>;
  private first?: { actual: unknown };
  private pendingEntered = false;
  private pendingActual?: Promise<RecoveryOriginalColdSourceEnrollmentPending>;
  private pending?: OriginalSourceEnrollmentPending;
  private activationEntered = false;
  private activationActual?: Promise<RecoveryOriginalColdSourceEnrollmentResult>;
  private activated?: OriginalColdSourceEnrollmentResult;
  private handoverEntered = false;
  private handoverActual?: Promise<void>;
  private handoverSettled = false;

  private constructor(
    private readonly input: RecoveryHeldColdSourceRuntimeMaterializationInput,
    original: ColdOriginalCertificate,
    private readonly catalog: RecoveryCatalogFiles
  ) {
    this.enrollment = parseRecoveryColdEnrollmentStatic(input.enrollment);
    requireRecovery(catalog instanceof RecoveryCatalogFiles, 'Original independent enrollment Catalog required');
    const expected = this.enrollment.principalCertificates.authority,
      selected = Object.freeze({ ...original });
    requireRecovery(
      selected.tenantId === this.enrollment.tenantId &&
        selected.principalId === this.enrollment.authority.principalId &&
        selected.clientId === expected.clientId &&
        selected.certificateSha256 === expected.certificateSha256 &&
        selected.binding.sha256 === expected.materialSha256,
      'Actual authority certificate/tenant/principal enrollment differs'
    );
    this.certificate = { original: selected, active: new Set(), acquiring: false, tokenPostEntered: false };
    this.keeper = setInterval(() => {
      void this.pendingActual;
      void this.requests.size;
    }, 250);
    retainedSourceEnrollmentOwners.add(this);
  }

  static async open(
    input: RecoveryHeldColdSourceRuntimeMaterializationInput,
    certificate: ColdOriginalCertificate,
    catalog: RecoveryCatalogFiles
  ): Promise<RecoveryColdNonadmittingSourceEnrollment> {
    claimOriginalRecoveryColdSourceRuntimeOwner(input); // Private membership/one-use/effect check BEFORE first await or allocation.
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.assertOriginalRecoveryColdSourceRuntimeMaterializationInputForEffect(input);
    const owner = new RecoveryColdNonadmittingSourceEnrollment(input, certificate, catalog);
    try {
      await owner.initializeOriginalCertificate(owner.certificate);
      await host.assertOriginalRecoveryColdSourceRuntimeMaterializationInputForEffect(input);
      return owner;
    } catch (error_) {
      return owner.retainFailure(error_);
    }
  }

  private usable(): void {
    requireRecovery(!this.first, 'Original NONADMITTING source-enrollment operation is permanently held');
  }

  private retainFailure(actual: unknown): Promise<never> {
    this.first ??= { actual };
    return new Promise<never>(() => {});
  }

  createOriginalPending(): Promise<RecoveryOriginalColdSourceEnrollmentPending> {
    this.usable();
    requireRecovery(!this.pendingEntered, 'Original source enrollment pending create cannot replay');
    this.pendingEntered = true;
    claimOriginalRecoveryColdSourceRuntimeEffect(this.input, 'pending');
    const actual = (async () => {
      try {
        const host = await import('../deployment/RecoveryDeploymentHost.js');
        await host.assertOriginalRecoveryColdSourceRuntimeMaterializationInput(this.input);
        const administration = this.input.administration,
          request = administration.request,
          bootstrapEnrollmentSha256 = recoveryDeploymentDigest(administration.bootstrap);
        const originalClaim = await originalSourceAdminClaimAppend.call(this.catalog, {
          version: 1,
          kind: 'original-source-enrollment-administration-claim',
          administrationId: request.administrationId,
          bootstrapEnrollmentSha256,
          bootstrapAttemptId: request.bootstrapAttemptId,
          peerCertificateSha256: administration.peerCertificateSha256,
          requestBodySha256: administration.requestBodySha256,
          staticEnrollmentSha256: request.staticEnrollmentSha256,
          uploadReceipt: request.uploadReceipt,
          configurationRecordSha256: request.configurationRecordSha256,
          uploadRequestBodySha256: request.uploadRequestBodySha256,
          qualificationTemplateSha256: request.qualificationTemplate.reference.sha256,
          originalAttemptClaim: administration.originalAttemptClaim
        });
        await host.assertOriginalRecoveryColdSourceRuntimeMaterializationInput(this.input);
        const body = Buffer.from(
          JSON.stringify({
            version: 1,
            profile: 'gaia-independent-source-enrollment-pending-v1',
            state: 'nonadmitting',
            staticEnrollmentSha256: request.staticEnrollmentSha256,
            bootstrapEnrollmentSha256,
            bootstrapAttemptId: request.bootstrapAttemptId,
            administrationId: request.administrationId,
            adminPeerCertificateSha256: administration.peerCertificateSha256,
            adminRequestBodySha256: administration.requestBodySha256,
            originalClaim,
            uploadReceipt: request.uploadReceipt,
            configurationRecordSha256: request.configurationRecordSha256,
            qualificationTemplate: request.qualificationTemplate
          }) + '\n'
        );
        requireRecovery(body.length > 0 && body.length <= 262144, 'Closed pending authority document exceeds256KiB');
        await assertOriginalRecoveryColdSourceRuntimeMaterializationInputForEffect(this.input);
        const url = this.authorityUrl(),
          result = await this.useOriginalCertificate(this.certificate, 'https://storage.azure.com/', async (token) => {
            await assertOriginalRecoveryColdSourceRuntimeMaterializationInputForEffect(this.input);
            assertOriginalRecoveryColdSourceRuntimeEffect(this.input);
            return this.originalRequest(
              'PUT',
              url,
              {
                authorization: 'Bearer ' + token,
                'x-ms-version': COLD_STORAGE_API_VERSION,
                'x-ms-date': new Date().toUTCString(),
                'x-ms-blob-type': 'BlockBlob',
                'content-type': 'application/json',
                'if-none-match': '*'
              },
              body
            );
          });
        requireRecovery(
          result.status === 201 && result.bytes.length === 0,
          'Only SAME original successful exclusive pending create is supported; existing/uncertain authority refuses'
        );
        const etag = originalStrongEtag(result.headers.etag),
          loan: RecoveryOriginalColdSourceEnrollmentPending = Object.freeze({
            kind: 'original-nonadmitting-source-enrollment-pending',
            administrationId: request.administrationId,
            bootstrapAttemptId: request.bootstrapAttemptId,
            originalClaim,
            bodySha256: createHash('sha256').update(body).digest('hex'),
            etag
          });
        const pending: OriginalSourceEnrollmentPending = {
          owner: this,
          input: this.input,
          loan,
          body,
          result,
          assertCurrent: () => {
            this.usable();
            requireRecovery(this.pending === pending, 'Original pending owner changed');
          }
        };
        this.pending = pending;
        originalSourceEnrollmentPending.set(loan, pending);
        await host.assertOriginalRecoveryColdSourceRuntimeMaterializationInput(this.input);
        return loan;
      } catch (error_) {
        return this.retainFailure(error_);
      }
    })();
    this.pendingActual = actual;
    return actual;
  }

  activateOriginal(
    sourceRuntime: RecoveryHeldColdMaterializedSourceRuntime
  ): Promise<RecoveryOriginalColdSourceEnrollmentResult> {
    this.usable();
    requireRecovery(
      this.pending && !this.activationEntered,
      'SAME original positive pending create is required exactly once'
    );
    this.activationEntered = true;
    claimOriginalRecoveryColdSourceRuntimeEffect(this.input, 'activation');
    const actual: Promise<RecoveryOriginalColdSourceEnrollmentResult> = Promise.resolve().then(async () => {
      try {
        const pending = this.pending!,
          host = await import('../deployment/RecoveryDeploymentHost.js');
        await assertOriginalColdSourceEnrollmentPending(pending.loan, this.input);
        await host.assertOriginalRecoveryColdMaterializedSourceRuntime(sourceRuntime, pending.loan, this.input);
        const admin = this.input.administration,
          request = admin.request,
          subject = admin.bootstrap.sourceSubject,
          enrollment = parseRecoveryColdEnrollment({ ...this.enrollment, sourceRuntimeInput: sourceRuntime.input }),
          enrollmentSha256 = recoveryDeploymentDigest(enrollment);
        const validated = providerObject(this.input.record.backend.record.validated),
          storage = providerObject(validated.objectStorage),
          azure = providerObject(storage.azure),
          normal = providerObject(azure.recoveryOwned);
        requireRecovery(
          storage.provider === 'azure' &&
            azure.mode === 'recovery-owned' &&
            normal.role === 'source' &&
            typeof normal.generation === 'string' &&
            /^[1-9]\d{0,14}$/.test(normal.generation) &&
            Number.isSafeInteger(Number(normal.generation)),
          'Actual genuine source normal-I/O generation/profile required; application assignment generation is not a substitute'
        );
        const principal = ColdSourceActiveMachinePrincipalSchema.parse({
          computerId: subject.computerId,
          userId: subject.userId,
          machinePublicKeySha256: subject.publicKeySha256,
          assignmentGeneration: subject.assignmentGeneration,
          currentPrincipalRevision: 1,
          state: 'source-active',
          binding: null,
          admission: null
        });
        const base = {
          version: 1,
          enrollmentSha256,
          enrollmentRevision: enrollment.revision,
          sequence: 1,
          generation: Number(normal.generation),
          sourcePhase: 'open',
          databaseTrust: {
            version: 1,
            profile: 'trusted-source-authenticated-backup-v1',
            enrollmentSha256,
            sourceVmId: enrollment.sourceVm.vmId,
            operatorApprovalSha256: enrollment.operatorApprovalSha256,
            toolProfileSha256: enrollment.trustedObserver.toolProfileSha256,
            schemaProfileSha256: enrollment.trustedObserver.schemaProfileSha256,
            approvedRevision: 1,
            state: 'trusted'
          },
          pendingBlob: [],
          completedBlobSha256: recoveryDeploymentDigest([]),
          approvedPlans: [],
          campaign: null,
          providerPending: null,
          snapshots: [],
          admitted: null,
          machineRegistry: {
            principals: [{ machineId: subject.machineId, principal }],
            administrationIds: [request.administrationId]
          }
        };
        const lineage = parseColdSourceConfigurationEnrollmentLineage({
          version: 1,
          profile: 'gaia-source-configuration-enrollment-lineage-v1',
          bootstrapEnrollmentSha256: recoveryDeploymentDigest(admin.bootstrap),
          bootstrapAttemptId: request.bootstrapAttemptId,
          administrationId: request.administrationId,
          adminPeerCertificateSha256: admin.peerCertificateSha256,
          adminRequestBodySha256: admin.requestBodySha256,
          originalClaim: pending.loan.originalClaim,
          uploadReceipt: request.uploadReceipt,
          configurationRecordSha256: request.configurationRecordSha256,
          qualificationTemplate: request.qualificationTemplate,
          sourceRuntimeInput: sourceRuntime.input,
          pendingAuthority: { bodySha256: pending.loan.bodySha256, etag: pending.loan.etag }
        });
        const document = {
            ...base,
            version: 2,
            profile: 'gaia-source-configuration-enrolled-authority-v2',
            sourceConfigurationEnrollment: lineage
          },
          body = Buffer.from(JSON.stringify(document) + '\n');
        originalCurrentColdAuthorityRecord(body, enrollmentSha256);
        await host.assertOriginalRecoveryColdMaterializedSourceRuntime(sourceRuntime, pending.loan, this.input);
        await assertOriginalRecoveryColdSourceRuntimeMaterializationInputForEffect(this.input);
        const response = await this.useOriginalCertificate(
          this.certificate,
          'https://storage.azure.com/',
          async (token) => {
            await assertOriginalRecoveryColdSourceRuntimeMaterializationInputForEffect(this.input);
            assertOriginalRecoveryColdSourceRuntimeEffect(this.input);
            return this.originalRequest(
              'PUT',
              this.authorityUrl(),
              {
                authorization: 'Bearer ' + token,
                'x-ms-version': COLD_STORAGE_API_VERSION,
                'x-ms-date': new Date().toUTCString(),
                'x-ms-blob-type': 'BlockBlob',
                'content-type': 'application/json',
                'if-match': pending.loan.etag
              },
              body
            );
          }
        );
        requireRecovery(
          response.status === 201 && response.bytes.length === 0,
          'SAME original conditional ACTIVE update acknowledgement required'
        );
        const etag = originalStrongEtag(response.headers.etag);
        requireRecovery(etag !== pending.loan.etag, 'Successful ACTIVE write needs actual new ETag');
        const result: RecoveryOriginalColdSourceEnrollmentResult = Object.freeze({
          kind: 'original-source-enrollment-active-write-ack',
          enrollment,
          sourceRuntime,
          sequence: 1,
          etag,
          bodySha256: createHash('sha256').update(body).digest('hex'),
          pending: pending.loan,
          lineage
        });
        const held: OriginalColdSourceEnrollmentResult = {
          input: this.input,
          result,
          body,
          response,
          actual,
          assertCurrent: () => {
            this.usable();
            requireRecovery(this.activated === held, 'Original acknowledged ACTIVE operation changed');
          }
        };
        this.activated = held;
        originalColdSourceEnrollmentResults.set(result, held);
        await assertOriginalColdSourceEnrollmentResult(result, this.input);
        return result;
      } catch (error_) {
        return this.retainFailure(error_);
      }
    });
    this.activationActual = actual;
    return actual;
  }

  private authorityUrl(): URL {
    const a = this.enrollment.authority;
    return new URL(
      'https://' +
        a.account +
        '.blob.core.windows.net/' +
        a.container +
        '/' +
        a.blob.split('/').map(encodeURIComponent).join('/')
    );
  }

  settleOriginalHandover(
    completion: import('../authority/RecoveryColdMachineAuthority.js').RecoveryOriginalColdSourceEnrollmentCompletion,
    control: RecoveryAzureColdControl
  ): Promise<void> {
    requireRecovery(
      retainedSourceEnrollmentOwners.has(this) &&
        this.activated &&
        !this.first &&
        !this.handoverEntered &&
        !this.handoverActual &&
        !this.handoverSettled,
      'SAME actual positive source-enrollment owner handover required exactly once'
    );
    this.handoverEntered = true;
    const actual = (async () => {
      try {
        const issuer = await import('../authority/RecoveryColdMachineAuthority.js');
        await issuer.assertOriginalColdSourceEnrollmentHandover(completion, control);
        requireRecovery(
          completion.result === this.activated!.result && completion.administration === this.input.administration,
          'Original source-enrollment handover belongs to another private result/input'
        );
        await assertOriginalColdSourceEnrollmentResult(this.activated!.result, this.input);
        requireRecovery(
          this.pendingActual && this.activationActual,
          'Original pending and ACTIVE tasks must remain retained'
        );
        await this.pendingActual;
        await this.activationActual;
        const original = await assertOriginalColdSourceRuntimeInput(control);
        requireRecovery(
          original.original.file === this.activated!.result.sourceRuntime.file &&
            original.original.binding === this.activated!.result.sourceRuntime.binding &&
            !this.first &&
            this.requests.size === 0 &&
            !this.certificate.acquiring &&
            this.certificate.active.size === 0,
          'Original nonadmitting provider/FD tasks are still outstanding'
        );
        const replies = [this.pending!.result, this.activated!.response];
        for (const reply of replies)
          requireRecovery(
            reply.status === 201 &&
              reply.bytes.length === 0 &&
              reply.original.writeAcknowledged &&
              reply.original.writeFinished &&
              reply.original.requestClosed &&
              reply.original.responseEnded &&
              reply.original.responseClosed &&
              reply.original.socketClosed &&
              !reply.original.first,
            'Actual original pending/ACTIVE conditional acknowledgement is not positively closed'
          );
        // Immutable original pending/result WeakMap custody remains valid for held-runtime reads.
        this.handoverSettled = true;
        clearInterval(this.keeper);
        retainedSourceEnrollmentOwners.delete(this);
      } catch (error_) {
        return this.retainFailure(error_);
      }
    })();
    this.handoverActual = actual;
    void actual.then(
      () => {},
      (actual) => {
        this.first ??= { actual };
      }
    );
    return actual;
  }

  private async initializeOriginalCertificate(state: OriginalCertificateOwner): Promise<void> {
    const original = state.original;
    await assertBoundPrivateFile(original.file, original.binding);
    requireRecovery(
      original.binding.bytes > 0 && original.binding.bytes <= 65536,
      'Bounded original certificate/key PEM required'
    );
    const bytes = Buffer.alloc(original.binding.bytes);
    let position = 0;
    try {
      while (position < bytes.length) {
        const read = await original.file.read(bytes, position, bytes.length - position, position);
        requireRecovery(read.bytesRead > 0, 'Original certificate/key file is truncated');
        position += read.bytesRead;
      }
      requireRecovery(
        (await original.file.read(Buffer.alloc(1), 0, 1, position)).bytesRead === 0,
        'Extra original certificate bytes'
      );
      await assertBoundPrivateFile(original.file, original.binding);
      const pem = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const certificates = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
      requireRecovery(
        certificates && certificates.length > 0 && certificates.length <= 8,
        'Actual PEM public certificate chain required'
      );
      const certificate = new X509Certificate(certificates[0]),
        key = createPrivateKey(pem);
      requireRecovery(
        createHash('sha256').update(certificate.raw).digest('hex') === original.certificateSha256 &&
          key.asymmetricKeyType === 'rsa' &&
          (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 &&
          createPublicKey(key)
            .export({ format: 'der', type: 'spki' })
            .equals(certificate.publicKey.export({ format: 'der', type: 'spki' })),
        'Actual original public certificate/private key differs from the independently approved credential'
      );
      state.publicKeySha256 = createHash('sha256')
        .update(certificate.publicKey.export({ format: 'der', type: 'spki' }))
        .digest('hex');
      state.credential = new ClientCertificateCredential(
        original.tenantId,
        original.clientId,
        { certificate: pem },
        {
          authorityHost: 'https://login.microsoftonline.com',
          additionallyAllowedTenants: [],
          disableInstanceDiscovery: false,
          tokenCachePersistenceOptions: { enabled: false, unsafeAllowUnencryptedStorage: false },
          retryOptions: { maxRetries: 0 },
          sendCertificateChain: false,
          loggingOptions: { allowLoggingAccountIdentifiers: false, enableUnsafeSupportLogging: false },
          httpClient: { sendRequest: (request) => this.originalCertificateHttp(state, request) }
        }
      );
    } finally {
      bytes.fill(0);
    }
  }

  private useOriginalCertificate<T>(
    state: OriginalCertificateOwner,
    audience: 'https://management.azure.com/' | 'https://storage.azure.com/',
    work: (token: string, expiresOnTimestamp: number) => Promise<T>
  ): Promise<T> {
    this.usable();
    requireRecovery(
      state.credential && !state.acquiring && state.active.size === 0 && audience === 'https://storage.azure.com/',
      'The same original explicit credential has unresolved work'
    );
    state.acquiring = true;
    state.tokenPostEntered = false;
    const actual = this.performOriginalCertificateUse(state, audience, work);
    state.active.add(actual);
    return actual.then(
      (value) => {
        state.active.delete(actual);
        return value;
      },
      (error) => this.retainFailure(error)
    );
  }

  private async performOriginalCertificateUse<T>(
    state: OriginalCertificateOwner,
    audience: string,
    work: (token: string, expiresOnTimestamp: number) => Promise<T>
  ): Promise<T> {
    await assertBoundPrivateFile(state.original.file, state.original.binding);
    requireRecovery(state.credential, 'Actual certificate credential is missing');
    const originalToken = state.credential.getToken(audience + '.default');
    state.active.add(originalToken);
    const token = await originalToken;
    state.active.delete(originalToken);
    state.acquiring = false;
    requireRecovery(
      typeof token.token === 'string' &&
        token.token.length > 0 &&
        token.token.length <= 65536 &&
        Number.isSafeInteger(token.expiresOnTimestamp) &&
        token.expiresOnTimestamp > Date.now() + 30000,
      'Actual finite Microsoft Entra access token required'
    );
    await assertBoundPrivateFile(state.original.file, state.original.binding);

    // Azure validates the bearer token and effective scoped role. Input OID/client/certificate enrollment is separately qualified;
    // an access token is not parsed as a machine credential, copied SQL authority, or locally invented JWT admission.
    return work(token.token, token.expiresOnTimestamp);
  }

  private async originalCertificateHttp(
    state: OriginalCertificateOwner,
    request: CertificateHttpRequest
  ): Promise<CertificateHttpResponse> {
    this.usable();
    requireRecovery(state.acquiring && state.credential, 'Original SDK token acquisition required');
    const url = new URL(request.url),
      tenant = state.original.tenantId;
    const metadata =
      request.method === 'GET' &&
      (url.pathname === '/common/discovery/instance' ||
        url.pathname === '/' + tenant + '/v2.0/.well-known/openid-configuration');
    const token = request.method === 'POST' && url.pathname === '/' + tenant + '/oauth2/v2.0/token';
    requireRecovery(
      url.origin === 'https://login.microsoftonline.com' &&
        !url.username &&
        !url.password &&
        !url.hash &&
        (metadata || token) &&
        request.timeout === 0 &&
        !request.abortSignal &&
        !request.proxySettings &&
        !request.requestOverrides &&
        request.allowInsecureConnection !== true &&
        !request.multipartBody &&
        !request.formData,
      'Only original fixed Microsoft Entra metadata/token requests are supported'
    );
    requireRecovery(
      request.body === undefined || typeof request.body === 'string' || request.body instanceof Uint8Array,
      'Fixed nonstreaming credential assertion body required'
    );
    const body = request.body === undefined ? undefined : Buffer.from(request.body);
    requireRecovery(
      (body?.length ?? 0) <= 65536 && (!metadata || body === undefined || body.length === 0),
      'Original credential request body exceeds its closed profile'
    );
    if (token) {
      requireRecovery(!state.tokenPostEntered && body && body.length > 0, 'No transparent token mutation replay');
      state.tokenPostEntered = true;
    }
    const headers = request.headers.toJSON();
    requireRecovery(headers.authorization === undefined, 'No ambient authorization or alternate credential path');
    const result = await this.originalRequest(request.method, url, headers, body, true);

    return {
      request,
      status: result.status,
      headers: certificateResponseHeaders(result.headers),
      bodyAsText: new TextDecoder('utf-8', { fatal: true }).decode(result.bytes)
    };
  }

  private originalRequest(
    method: string,
    url: URL,
    headers: Readonly<Record<string, string>>,
    body?: Buffer,
    ignoreCredentialCookies = false
  ): Promise<SourceEnrollmentHttpResult> {
    const owner: SourceEnrollmentHttpCall = {
      method,
      url: new URL(url.href),
      requestBody: body ? Buffer.from(body) : undefined,
      requestBodySha256: createHash('sha256')
        .update(body ?? Buffer.alloc(0))
        .digest('hex'),
      requestBytes: body?.length ?? 0,
      requestHeaders: Object.freeze({ ...headers }),
      writeFinished: false,
      writeAcknowledged: false,
      keeper: setInterval(() => {
        void owner.request;
      }, 250),
      entered: false,
      requestClosed: false,
      socketClosed: false,
      responseEnded: false,
      responseClosed: false,
      chunks: [],
      bytes: 0
    };
    this.requests.add(owner);
    return new Promise<SourceEnrollmentHttpResult>((resolve) => {
      let positivelySettled = false;
      const fail = (error: unknown) => {
        owner.first ??= { actual: error };
        this.first ??= { actual: error };
      };
      owner.changed = () => {
        if (
          positivelySettled ||
          owner.first ||
          !owner.writeFinished ||
          !owner.writeAcknowledged ||
          !owner.requestClosed ||
          !owner.socketClosed ||
          !owner.responseEnded ||
          !owner.responseClosed
        )
          return;
        try {
          const response = owner.response!;
          requireRecovery(response.complete && Number.isInteger(response.statusCode), 'Original HTTP status required');
          const originalHeaders: Record<string, string> = {};
          for (const [name, value] of Object.entries(response.headers)) {
            if (ignoreCredentialCookies && name === 'set-cookie') continue; // Client-certificate flow has no cookie/session adoption.
            requireRecovery(
              value === undefined || typeof value === 'string',
              'Ambiguous original Azure response header'
            );
            if (value !== undefined) originalHeaders[name] = value;
          }
          const result = {
            status: response.statusCode!,
            headers: Object.freeze(originalHeaders),
            bytes: Buffer.concat(owner.chunks, owner.bytes),
            original: owner
          };
          requireRecovery(this.requests.has(owner), 'SAME original active source-enrollment HTTP call required');
          positivelySettled = true;
          // Retire ONLY active resource membership after every original positive close. The SAME
          // actual call remains retained by result.original and original pending/ACTIVE evidence.
          clearInterval(owner.keeper);
          this.requests.delete(owner);
          resolve(result);
        } catch (error) {
          fail(error);
        }
      };
      try {
        owner.entered = true;
        owner.request = https.request(url, {
          method,
          headers: {
            ...owner.requestHeaders,
            'content-length': String(owner.requestBody?.length ?? 0),
            connection: 'close'
          },
          agent: false,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true
        });
        owner.request.on('error', fail);
        owner.request.once('finish', () => {
          owner.writeFinished = true;
          owner.changed?.();
        });
        owner.request.once('close', () => {
          owner.requestClosed = true;
          owner.changed?.();
        });
        owner.request.once('socket', (socket) => {
          owner.socket = socket as TLSSocket;
          socket.on('error', fail);
          socket.once('close', () => {
            owner.socketClosed = true;
            owner.changed?.();
          });
        });
        owner.request.once('response', (response) => {
          owner.response = response;
          response.on('error', fail);
          response.on('data', (chunk: Buffer) => {
            owner.bytes += chunk.length;
            if (owner.bytes > 1024 * 1024) fail(new Error('Fixed Azure metadata response exceeds 1MiB'));
            else owner.chunks.push(Buffer.from(chunk));
          });
          response.once('end', () => {
            owner.responseEnded = true;
            owner.changed?.();
          });
          response.once('close', () => {
            owner.responseClosed = true;
            owner.changed?.();
          });
        });
        owner.writeActual = new Promise<void>((acknowledge) =>
          owner.request!.end(owner.requestBody, () => {
            owner.writeAcknowledged = true;
            acknowledge();
            owner.changed?.();
          })
        );
      } catch (error) {
        fail(error);
      }
      // Transport/creation uncertainty stays held. No timeout, destroy or second request.
    });
  }
}

/** Synchronous captured entry binds actual pending/input before Host claims materialization. */
export function claimOriginalColdSourceEnrollmentMaterialization(
  pending: RecoveryOriginalColdSourceEnrollmentPending,
  input: RecoveryHeldColdSourceRuntimeMaterializationInput
): void {
  const state = originalSourceEnrollmentPending.get(pending);
  requireRecovery(
    state?.loan === pending && state.input === input,
    'Same original pending/input required before materialization effect'
  );
  state.assertCurrent();
  claimOriginalRecoveryColdSourceRuntimeEffect(input, 'materialization');
}
const originalSourceEnrollmentHandover = RecoveryColdNonadmittingSourceEnrollment.prototype.settleOriginalHandover;
export function settleOriginalColdSourceEnrollmentHandover(
  owner: RecoveryColdNonadmittingSourceEnrollment,
  completion: import('../authority/RecoveryColdMachineAuthority.js').RecoveryOriginalColdSourceEnrollmentCompletion,
  control: RecoveryAzureColdControl
): Promise<void> {
  requireRecovery(
    retainedSourceEnrollmentOwners.has(owner),
    'SAME original retained nonadmitting handover owner required'
  );
  return originalSourceEnrollmentHandover.call(owner, completion, control);
}

export async function assertOriginalColdSourceEnrollmentPending(
  loan: RecoveryOriginalColdSourceEnrollmentPending,
  input: RecoveryHeldColdSourceRuntimeMaterializationInput
): Promise<void> {
  const state = originalSourceEnrollmentPending.get(loan);
  requireRecovery(
    state &&
      state.loan === loan &&
      state.input === input &&
      state.result.status === 201 &&
      state.result.original.requestClosed &&
      state.result.original.socketClosed &&
      state.result.original.responseEnded &&
      state.result.original.responseClosed &&
      !state.result.original.first &&
      state.result.bytes.length === 0 &&
      state.result.headers.etag === loan.etag &&
      state.result.original.writeAcknowledged &&
      state.result.original.writeFinished &&
      state.result.original.requestBody?.equals(state.body) &&
      createHash('sha256').update(state.body).digest('hex') === loan.bodySha256,
    'Same original acknowledged NONADMITTING pending create/response/input required'
  );
  state.assertCurrent();
  const host = await import('../deployment/RecoveryDeploymentHost.js');
  await host.assertOriginalRecoveryColdSourceRuntimeMaterializationInput(input);
}

export function parseColdSourceConfigurationEnrollmentLineage(
  value: unknown
): Readonly<ColdSourceConfigurationEnrollmentLineage> {
  const row = deploymentRecord(value, [
    'version',
    'profile',
    'bootstrapEnrollmentSha256',
    'bootstrapAttemptId',
    'administrationId',
    'adminPeerCertificateSha256',
    'adminRequestBodySha256',
    'originalClaim',
    'uploadReceipt',
    'configurationRecordSha256',
    'qualificationTemplate',
    'sourceRuntimeInput',
    'pendingAuthority'
  ]);
  requireRecovery(
    row.version === 1 && row.profile === 'gaia-source-configuration-enrollment-lineage-v1',
    'Closed actual source enrollment lineage required'
  );
  const reference = (value: unknown) => {
    const ref = deploymentRecord(value, ['path', 'sha256']);
    requireRecovery(
      typeof ref.path === 'string' &&
        ref.path.startsWith('/') &&
        ref.path.length <= 4096 &&
        // eslint-disable-next-line no-control-regex -- Reject control characters in protected input.
        !/[\x00-\x1f\x7f\\]/.test(ref.path) &&
        posix.normalize(ref.path) === ref.path,
      'Canonical protected original source enrollment reference required'
    );
    return Object.freeze({ path: ref.path, sha256: deploymentDigest(ref.sha256) });
  };
  const pending = deploymentRecord(row.pendingAuthority, ['bodySha256', 'etag']);

  return Object.freeze({
    version: 1,
    profile: 'gaia-source-configuration-enrollment-lineage-v1',
    bootstrapEnrollmentSha256: deploymentDigest(row.bootstrapEnrollmentSha256),
    bootstrapAttemptId: deploymentUuid(row.bootstrapAttemptId),
    administrationId: deploymentUuid(row.administrationId),
    adminPeerCertificateSha256: deploymentDigest(row.adminPeerCertificateSha256),
    adminRequestBodySha256: deploymentDigest(row.adminRequestBodySha256),
    originalClaim: reference(row.originalClaim),
    uploadReceipt: reference(row.uploadReceipt),
    configurationRecordSha256: deploymentDigest(row.configurationRecordSha256),
    qualificationTemplate: parseRecoveryColdAuthorityProtectedInput(row.qualificationTemplate),
    sourceRuntimeInput: parseRecoveryColdAuthorityProtectedInput(row.sourceRuntimeInput),
    pendingAuthority: Object.freeze({
      bodySha256: deploymentDigest(pending.bodySha256),
      etag: originalStrongEtag(pending.etag)
    })
  });
}

export interface RecoveryOriginalColdSourceEnrollmentResult {
  readonly kind: 'original-source-enrollment-active-write-ack';
  readonly enrollment: Readonly<RecoveryColdEnrollment>;
  readonly sourceRuntime: RecoveryHeldColdMaterializedSourceRuntime;
  readonly sequence: 1;
  readonly etag: string;
  readonly bodySha256: string;
  readonly pending: RecoveryOriginalColdSourceEnrollmentPending;
  readonly lineage: Readonly<ColdSourceConfigurationEnrollmentLineage>;
}
interface OriginalColdSourceEnrollmentResult {
  readonly input: RecoveryHeldColdSourceRuntimeMaterializationInput;
  readonly result: RecoveryOriginalColdSourceEnrollmentResult;
  readonly body: Buffer;
  readonly response: SourceEnrollmentHttpResult;
  readonly actual: Promise<RecoveryOriginalColdSourceEnrollmentResult>;
  readonly assertCurrent: () => void;
}
const originalColdSourceEnrollmentResults = new WeakMap<
  RecoveryOriginalColdSourceEnrollmentResult,
  OriginalColdSourceEnrollmentResult
>();
export async function assertOriginalColdSourceEnrollmentResult(
  result: RecoveryOriginalColdSourceEnrollmentResult,
  input: RecoveryHeldColdSourceRuntimeMaterializationInput
): Promise<void> {
  const state = originalColdSourceEnrollmentResults.get(result);
  requireRecovery(
    state &&
      state.result === result &&
      state.input === input &&
      state.response.status === 201 &&
      state.response.bytes.length === 0 &&
      state.response.original.requestClosed &&
      state.response.original.socketClosed &&
      state.response.original.responseEnded &&
      state.response.original.responseClosed &&
      !state.response.original.first &&
      state.response.headers.etag === result.etag &&
      state.response.original.writeAcknowledged &&
      state.response.original.writeFinished &&
      state.response.original.requestBody?.equals(state.body) &&
      createHash('sha256').update(state.body).digest('hex') === result.bodySha256,
    'Same original conditional ACTIVE write acknowledgement required'
  );
  state.assertCurrent();
  const host = await import('../deployment/RecoveryDeploymentHost.js');
  await host.assertOriginalRecoveryColdMaterializedSourceRuntime(result.sourceRuntime, result.pending, input);
  requireRecovery(
    JSON.stringify(result.enrollment.sourceRuntimeInput) === JSON.stringify(result.sourceRuntime.input),
    'Actual ACTIVE enrollment and genuine newly published source-runtime file differ'
  );
}

/** SAME genuine FIRST materialization input only. This borrows its original
 * still-active owner; it never reopens qualifications from serialized paths. */
export async function withOriginalColdSourceEnrollmentQualification<T>(
  result: RecoveryOriginalColdSourceEnrollmentResult,
  work: (input: RecoveryHeldColdSourceRuntimeMaterializationInput) => Promise<T>
): Promise<T> {
  const state = originalColdSourceEnrollmentResults.get(result);
  requireRecovery(state && state.result === result, 'Original ACTIVE source result membership before any input getter');
  await assertOriginalColdSourceEnrollmentResult(result, state.input);
  const value = await work(state.input);
  await assertOriginalColdSourceEnrollmentResult(result, state.input);
  return value;
}

/** Returns the retained original acknowledged mutation promise; never dispatches a new request. */
export function originalColdSourceEnrollmentAcknowledgement(
  result: RecoveryOriginalColdSourceEnrollmentResult,
  input: RecoveryHeldColdSourceRuntimeMaterializationInput
): Promise<RecoveryOriginalColdSourceEnrollmentResult> {
  const state = originalColdSourceEnrollmentResults.get(result);
  requireRecovery(
    state && state.result === result && state.input === input,
    'Same original conditional source-enrollment acknowledgement required'
  );
  state.assertCurrent();
  return state.actual;
}

function providerObject(input: unknown): Record<string, unknown> {
  requireRecovery(input !== null && typeof input === 'object' && !Array.isArray(input), 'Provider object required');
  return input as Record<string, unknown>;
}

/** The supported public HttpHeaders shape over this original closed token response, with no extra SDK runtime dependency. */
function certificateResponseHeaders(input: Readonly<Record<string, string>>): CertificateHttpResponse['headers'] {
  const values = new Map(Object.entries(input).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    get: (name) => values.get(name.toLowerCase()),
    has: (name) => values.has(name.toLowerCase()),
    set(name, value) {
      values.set(name.toLowerCase(), String(value));
    },
    delete(name) {
      values.delete(name.toLowerCase());
    },
    toJSON() {
      return Object.fromEntries(values);
    },
    *[Symbol.iterator]() {
      yield* values;
    }
  };
}

function originalStrongEtag(input: unknown): string {
  return strongEtag(input);
}

const retainedColdControls = new WeakSet<RecoveryAzureColdControl>();
type CurrentControlInput = Readonly<
  | { kind: 'base'; loan: RecoveryOriginalCurrentColdBase }
  | { kind: 'current-read'; loan: RecoveryOriginalCurrentColdInputs }
>;
/** Actual independent A setup/readonly owner. Public plans and parsed V6 records never construct it. */
export class RecoveryAzureColdControl {
  readonly enrollment: Readonly<RecoveryColdEnrollment>;
  readonly enrollmentSha256: string;
  private readonly requests = new Set<OriginalColdHttpCall>();
  private readonly certificate: OriginalCertificateOwner;
  private readonly keeper: ReturnType<typeof setInterval>;
  private first?: { actual: unknown };

  private constructor(
    private readonly input: CurrentControlInput,
    enrollment: RecoveryColdEnrollment,
    private readonly runtime: Readonly<ColdOriginalSourceRuntimeInput>,
    certificate: ColdOriginalCertificate
  ) {
    this.enrollment = parseRecoveryColdEnrollment(enrollment);
    this.enrollmentSha256 = recoveryDeploymentDigest(this.enrollment);
    const expected = this.enrollment.principalCertificates.authority;
    requireRecovery(
      certificate.tenantId === this.enrollment.tenantId &&
        certificate.principalId === this.enrollment.authority.principalId &&
        certificate.clientId === expected.clientId &&
        certificate.certificateSha256 === expected.certificateSha256 &&
        certificate.binding.sha256 === expected.materialSha256,
      'SAME independent authority certificate required'
    );
    this.certificate = {
      original: Object.freeze({ ...certificate }),
      active: new Set(),
      acquiring: false,
      tokenPostEntered: false
    };
    this.keeper = setInterval(() => {
      // The timer retains the original owner and its handles until cleanup.
      return this.runtime.file;
    }, 250);
    retainedColdControls.add(this);
  }

  static async openOriginalCurrentBase(base: RecoveryOriginalCurrentColdBase): Promise<RecoveryAzureColdControl> {
    const host = await import('../deployment/RecoveryDeploymentHost.js'),
      facts = await host.readOriginalCurrentColdBaseForHandover(base);
    return host.withOriginalCurrentColdBaseInput(base, 'source-runtime', (runtime) =>
      host.withOriginalCurrentColdBaseInput(base, 'certificate-authority', async (certificate) => {
        const e = facts.originalEnrollment,
          approved = e.principalCertificates.authority;
        const owner = new RecoveryAzureColdControl({ kind: 'base', loan: base }, e, runtime, {
          tenantId: e.tenantId,
          principalId: e.authority.principalId,
          clientId: approved.clientId,
          certificateSha256: approved.certificateSha256,
          ...certificate
        });
        try {
          await owner.initializeOriginalCertificate(owner.certificate);
          await owner.assertOriginalSetup();
          return owner;
        } catch (error_) {
          return owner.retainFailure(error_);
        }
      })
    );
  }

  static async openOriginalCurrentRead(loan: RecoveryOriginalCurrentColdInputs): Promise<RecoveryAzureColdControl> {
    const host = await import('../deployment/RecoveryDeploymentHost.js'),
      facts = await host.readOriginalCurrentColdSelection(loan);
    return host.withOriginalCurrentColdInput(loan, 'source-runtime', (runtime) =>
      host.withOriginalCurrentColdInput(loan, 'certificate-authority', async (certificate) => {
        const e = facts.originalEnrollment,
          approved = e.principalCertificates.authority;
        const owner = new RecoveryAzureColdControl({ kind: 'current-read', loan }, e, runtime, {
          tenantId: e.tenantId,
          principalId: e.authority.principalId,
          clientId: approved.clientId,
          certificateSha256: approved.certificateSha256,
          ...certificate
        });
        try {
          await owner.initializeOriginalCertificate(owner.certificate);
          await owner.assertOriginalSetup();
          return owner;
        } catch (error_) {
          return owner.retainFailure(error_);
        }
      })
    );
  }

  async assertOriginalCurrentReadInputs(loan: RecoveryOriginalCurrentColdInputs): Promise<void> {
    requireRecovery(
      this.input.kind === 'current-read' && this.input.loan === loan,
      'SAME actual current-read input lifetime required'
    );
    await this.assertOriginalSetup();
  }

  private usable(): void {
    requireRecovery(retainedColdControls.has(this) && !this.first, 'SAME original A control remains required');
  }

  private retainFailure(actual: unknown): Promise<never> {
    this.first ??= { actual };
    return new Promise<never>(() => {});
  }

  private async assertOriginalSetup(): Promise<void> {
    this.usable();
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    if (this.input.kind === 'base') await host.readOriginalCurrentColdBaseForHandover(this.input.loan);
    else await host.assertOriginalCurrentColdInputs(this.input.loan);
    await assertBoundPrivateFile(this.runtime.file, this.runtime.binding);
    await assertBoundPrivateFile(this.certificate.original.file, this.certificate.original.binding);
    this.usable();
  }

  async assertOriginalSourceRuntimeInput(): Promise<
    Readonly<{
      original: Readonly<ColdOriginalSourceRuntimeInput>;
      input: Readonly<RecoveryColdAuthorityProtectedInput>;
    }>
  > {
    await this.assertOriginalSetup();
    const expected = this.enrollment.sourceRuntimeInput;
    requireRecovery(
      this.runtime.binding.bytes === expected.bytes && this.runtime.binding.sha256 === expected.reference.sha256,
      'Actual original runtime does not bind protected enrollment'
    );
    return Object.freeze({ original: this.runtime, input: expected });
  }

  private authorityUrl(): URL {
    const a = this.enrollment.authority;
    return new URL(
      'https://' +
        a.account +
        '.blob.core.windows.net/' +
        a.container +
        '/' +
        a.blob.split('/').map(encodeURIComponent).join('/')
    );
  }

  private async readOriginalAuthority(
    expected?: Readonly<{ etag: string; bytes: Buffer }>
  ): Promise<Readonly<{ etag: string; bytes: Buffer }>> {
    await this.assertOriginalSetup();
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    const work = async (original: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>) => {
      requireRecovery(
        original.file === this.certificate.original.file && original.binding === this.certificate.original.binding,
        'SAME actual scoped authority-certificate FD required'
      );
      const result = await this.useOriginalCertificate(
        this.certificate,
        'https://storage.azure.com/',
        async (token) => {
          await this.assertOriginalSetup();
          return this.originalRequest('GET', this.authorityUrl(), {
            authorization: 'Bearer ' + token,
            'x-ms-version': COLD_STORAGE_API_VERSION,
            'x-ms-date': new Date().toUTCString(),
            ...(expected ? { 'if-match': expected.etag } : {})
          });
        }
      );
      requireRecovery(result.status === 200 && result.bytes.length > 0, 'Actual original Azure authority GET required');
      const etag = strongEtag(result.headers.etag);
      if (expected)
        requireRecovery(
          etag === expected.etag && result.bytes.equals(expected.bytes),
          'SAME current authority head changed'
        );
      await this.assertOriginalSetup();
      return Object.freeze({ etag, bytes: Buffer.from(result.bytes) });
    };
    // Host tracks this SAME actual request promise; a returned DTO never substitutes for unsettled work.
    return this.input.kind === 'base'
      ? host.withOriginalCurrentColdBaseInput(this.input.loan, 'certificate-authority', work)
      : host.withOriginalCurrentColdInput(this.input.loan, 'certificate-authority', work);
  }

  /** Pending handover allows this exact source-principal READ only, never normal object I/O or capture. */
  async classifyOriginalMachine(machineId: string, nonce: string) {
    requireRecovery(
      this.input.kind === 'base' && deploymentUuid(machineId) === machineId && /^[a-f0-9]{64}$/.test(nonce),
      'Exact original source classification request required'
    );
    const host = await import('../deployment/RecoveryDeploymentHost.js'),
      facts = await host.readOriginalCurrentColdBaseForHandover(this.input.loan);
    requireRecovery(machineId === facts.sourceService.machineId, 'Only actual original source machine');
    if (!this.sourceOpening) return this.readOriginalMachinePrincipal(machineId, nonce);
    await this.sourceOpening;
    const result = await this.serialize(async () => {
      await this.reobserveOriginalAuthority();
      if (this.document?.sourcePhase !== 'open') return undefined;
      return this.readOriginalMachinePrincipal(machineId, nonce);
    });
    // A known source-ingress denial is outside the serialized cloud mutation
    // owner; it cannot erase/poison otherwise genuine source-capture custody.
    requireRecovery(result, 'Original source authority is no longer open');
    return result;
  }

  private async readOriginalMachinePrincipal(machineId: string, nonce: string) {
    requireRecovery(
      this.input.kind === 'base' && deploymentUuid(machineId) === machineId && /^[a-f0-9]{64}$/.test(nonce),
      'Original source handover read only'
    );
    const host = await import('../deployment/RecoveryDeploymentHost.js'),
      facts = await host.readOriginalCurrentColdBaseForHandover(this.input.loan);
    requireRecovery(
      machineId === facts.sourceService.machineId,
      'Only SAME original source machine may be read during handover'
    );
    const head = await this.readOriginalAuthority(),
      document = originalCurrentColdAuthorityRecord(head.bytes, this.enrollmentSha256);
    requireRecovery(document.value.sourcePhase === 'open', 'Genuine initial source authority must remain open');
    const registry = deploymentRecord(document.value.machineRegistry, ['principals', 'administrationIds']);
    requireRecovery(
      Array.isArray(registry.principals) && registry.principals.length <= 64,
      'Complete bounded source principal registry required'
    );
    const rows = registry.principals
      .map((value) => deploymentRecord(value, ['machineId', 'principal']))
      .filter((value) => value.machineId === machineId);
    requireRecovery(rows.length === 1, 'Exactly one original source principal required');
    const principal = ColdSourceActiveMachinePrincipalSchema.parse(rows[0].principal);
    await this.assertOriginalSetup();
    return Object.freeze({
      deploymentId: this.enrollment.deploymentId,
      enrollmentId: this.enrollment.normalIo.enrollmentId,
      machineId,
      nonce,
      authorityRevision: document.sequence,
      authorityEtag: head.etag,
      principal
    });
  }

  /** Read-only durable accepted state. Never repeats a CAS or settles any old HTTP/process outcome. */
  async readOriginalCurrentNativeCompletion(input: ColdCurrentNativeCompletionQuery): Promise<Buffer> {
    requireRecovery(this.input.kind === 'current-read', 'Only explicit current-read inputs may attest accepted state');
    const loan = this.input.loan,
      query = ColdCurrentNativeCompletionQuerySchema.parse(input),
      host = await import('../deployment/RecoveryDeploymentHost.js'),
      facts = await host.readOriginalCurrentColdSelection(loan),
      plan = facts.plan;
    requireRecovery(
      query.enrollmentId === plan.authority.enrollmentId &&
        query.operationId === plan.operationId &&
        query.recipientId === plan.target.recipientId &&
        query.recipientPublicKeySha256 === sha(Buffer.from(plan.target.publicKey, 'base64url')),
      'Exact enrolled recipient/operation query required'
    );
    const head = await this.readOriginalAuthority(),
      accepted = readCurrentNativeAuthorityRecord(head.bytes, head.etag, this.enrollmentSha256),
      c = accepted.completion;
    requireRecovery(
      accepted.document.currentNative.planSha256 === coldCurrentNativeDigest(plan),
      'Current V6 plan differs'
    );

    return host.withOriginalCurrentColdInput(loan, 'issuer-key', async (original) => {
      await assertBoundPrivateFile(original.file, original.binding);
      requireRecovery(original.binding.bytes > 0 && original.binding.bytes <= 16384, 'Original issuer key cap differs');
      const bytes = Buffer.alloc(original.binding.bytes);
      let used = 0;
      try {
        while (used < bytes.length) {
          const part = await original.file.read(bytes, used, bytes.length - used, used);
          requireRecovery(part.bytesRead > 0, 'Original issuer key truncated');
          used += part.bytesRead;
        }
        requireRecovery(
          (await original.file.read(Buffer.alloc(1), 0, 1, used)).bytesRead === 0,
          'Original issuer key has extra bytes'
        );
        await assertBoundPrivateFile(original.file, original.binding);
        const key = createPrivateKey(bytes),
          pub = createPublicKey(key).export({ format: 'jwk' });
        requireRecovery(
          key.asymmetricKeyType === 'ed25519' && pub.x === facts.wrapper.issuerPublicKey,
          'SAME independently protected issuer key required'
        );
        const signedCompletion = {
            completion: c,
            signature: sign(null, coldCurrentNativeCompletionSigningBytes(c), key).toString('base64url')
          },
          currentA = ColdCurrentNativeAuthorityReadbackSchema.parse({
            deploymentId: plan.authority.deploymentId,
            enrollmentId: plan.authority.enrollmentId,
            enrollmentSha256: plan.authority.enrollmentSha256,
            issuerPublicKey: facts.wrapper.issuerPublicKey,
            operationId: plan.operationId,
            recipientId: plan.target.recipientId,
            principalCertificateSha256: plan.target.principalCertificateSha256,
            currentCatalog: c.acceptedCatalog,
            signedCompletionSha256: coldCurrentNativeDigest(signedCompletion)
          });
        assertColdCurrentNativeCompletion(plan, signedCompletion, currentA, c.targetReadbackSha256);
        await host.withOriginalCurrentColdCatalog(loan, async (directory) => {
          const catalog = new RecoveryCatalogFiles(directory.path, directory);
          try {
            const historical = await catalog.readCurrentNativeAcceptedCompletion(plan);
            requireRecovery(
              coldCurrentNativeSignedCompletionBytes(historical).equals(
                coldCurrentNativeSignedCompletionBytes(signedCompletion)
              ),
              'Existing historical completion cannot be rewritten to a later ETag/body/signature'
            );
          } catch (error) {
            // ONLY known absence of the accepted leaf permits reconstruction from authentic same-head V6.
            // A missing plan, malformed catalog or failed read/closure remains a refusal.
            const absent =
              error instanceof Error &&
              'code' in error &&
              error.code === 'ENOENT' &&
              'path' in error &&
              typeof error.path === 'string' &&
              posix.basename(error.path) === 'current-native-' + plan.operationId + '.accepted.json';
            if (!absent) throw error;
          }
        });
        // Reobserve the SAME head after signing preparation; no new head/adoption/retry.
        await this.readOriginalAuthority(head);
        await assertBoundPrivateFile(original.file, original.binding);
        const now = Date.now(),
          deadline = Date.parse(facts.startup.originalTaskDeadlineUtc),
          expires = Math.min(now + 30000, deadline);
        requireRecovery(expires > now, 'Original current-read deadline elapsed');
        const payload = {
            version: 1 as const,
            profile: 'gaia-cold-current-native-completion-readback-v1' as const,
            nonce: query.nonce,
            requestSha256: sha(coldCurrentNativeCompletionQueryBytes(query)),
            signedCompletion,
            currentA,
            issuedAt: new Date(now).toISOString(),
            expiresAt: new Date(expires).toISOString()
          },
          reply = {
            payload,
            signature: sign(null, coldCurrentNativeCompletionReplySigningBytes(payload), key).toString('base64url')
          };
        await this.assertOriginalSetup();
        await assertBoundPrivateFile(original.file, original.binding);
        return coldCurrentNativeCompletionReplyBytes(reply);
      } finally {
        bytes.fill(0);
      }
    });
  }

  private async initializeOriginalCertificate(state: OriginalCertificateOwner): Promise<void> {
    const original = state.original;
    await assertBoundPrivateFile(original.file, original.binding);
    requireRecovery(
      original.binding.bytes > 0 && original.binding.bytes <= 65536,
      'Bounded original certificate/key PEM required'
    );
    const bytes = Buffer.alloc(original.binding.bytes);
    let position = 0;
    try {
      while (position < bytes.length) {
        const read = await original.file.read(bytes, position, bytes.length - position, position);
        requireRecovery(read.bytesRead > 0, 'Original certificate/key file is truncated');
        position += read.bytesRead;
      }
      requireRecovery(
        (await original.file.read(Buffer.alloc(1), 0, 1, position)).bytesRead === 0,
        'Extra original certificate bytes'
      );
      await assertBoundPrivateFile(original.file, original.binding);
      const pem = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const certificates = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
      requireRecovery(
        certificates && certificates.length > 0 && certificates.length <= 8,
        'Actual PEM public certificate chain required'
      );
      const certificate = new X509Certificate(certificates[0]),
        key = createPrivateKey(pem);
      requireRecovery(
        createHash('sha256').update(certificate.raw).digest('hex') === original.certificateSha256 &&
          key.asymmetricKeyType === 'rsa' &&
          (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 &&
          createPublicKey(key)
            .export({ format: 'der', type: 'spki' })
            .equals(certificate.publicKey.export({ format: 'der', type: 'spki' })),
        'Actual original public certificate/private key differs from the independently approved credential'
      );
      state.publicKeySha256 = createHash('sha256')
        .update(certificate.publicKey.export({ format: 'der', type: 'spki' }))
        .digest('hex');
      state.credential = new ClientCertificateCredential(
        original.tenantId,
        original.clientId,
        { certificate: pem },
        {
          authorityHost: 'https://login.microsoftonline.com',
          additionallyAllowedTenants: [],
          disableInstanceDiscovery: false,
          tokenCachePersistenceOptions: { enabled: false, unsafeAllowUnencryptedStorage: false },
          retryOptions: { maxRetries: 0 },
          sendCertificateChain: false,
          loggingOptions: { allowLoggingAccountIdentifiers: false, enableUnsafeSupportLogging: false },
          httpClient: { sendRequest: (request) => this.originalCertificateHttp(state, request) }
        }
      );
    } finally {
      bytes.fill(0);
    }
  }

  private useOriginalCertificate<T>(
    state: OriginalCertificateOwner,
    audience: 'https://management.azure.com/' | 'https://storage.azure.com/',
    work: (token: string, expiresOnTimestamp: number) => T | Promise<T>
  ): Promise<T> {
    this.usable();
    requireRecovery(
      state.credential &&
        !state.acquiring &&
        state.active.size === 0 &&
        (audience === 'https://storage.azure.com/' ||
          (audience === 'https://management.azure.com/' &&
            this.input.kind === 'base' &&
            this.document !== undefined &&
            [...this.sourceCertificates.values()].includes(state))),
      'The same original explicit credential has unresolved work'
    );
    state.acquiring = true;
    state.tokenPostEntered = false;
    const actual = this.performOriginalCertificateUse(state, audience, work);
    state.active.add(actual);

    return actual.then(
      (value) => {
        state.active.delete(actual);
        return value;
      },
      (error) => this.retainFailure(error)
    );
  }

  private async performOriginalCertificateUse<T>(
    state: OriginalCertificateOwner,
    audience: string,
    work: (token: string, expiresOnTimestamp: number) => T | Promise<T>
  ): Promise<T> {
    await assertBoundPrivateFile(state.original.file, state.original.binding);
    requireRecovery(state.credential, 'Actual certificate credential is missing');
    const originalToken = state.credential.getToken(audience + '.default');
    state.active.add(originalToken);
    const token = await originalToken;
    state.active.delete(originalToken);
    state.acquiring = false;
    requireRecovery(
      typeof token.token === 'string' &&
        token.token.length > 0 &&
        token.token.length <= 65536 &&
        Number.isSafeInteger(token.expiresOnTimestamp) &&
        token.expiresOnTimestamp > Date.now() + 30000,
      'Actual finite Microsoft Entra access token required'
    );
    await assertBoundPrivateFile(state.original.file, state.original.binding);

    // Azure validates the bearer token and effective scoped role. Input OID/client/certificate enrollment is separately qualified;
    // an access token is not parsed as a machine credential, copied SQL authority, or locally invented JWT admission.
    return work(token.token, token.expiresOnTimestamp);
  }

  private async originalCertificateHttp(
    state: OriginalCertificateOwner,
    request: CertificateHttpRequest
  ): Promise<CertificateHttpResponse> {
    this.usable();
    requireRecovery(state.acquiring && state.credential, 'Original SDK token acquisition required');
    const url = new URL(request.url),
      tenant = state.original.tenantId;
    const metadata =
      request.method === 'GET' &&
      (url.pathname === '/common/discovery/instance' ||
        url.pathname === '/' + tenant + '/v2.0/.well-known/openid-configuration');
    const token = request.method === 'POST' && url.pathname === '/' + tenant + '/oauth2/v2.0/token';
    requireRecovery(
      url.origin === 'https://login.microsoftonline.com' &&
        !url.username &&
        !url.password &&
        !url.hash &&
        (metadata || token) &&
        request.timeout === 0 &&
        !request.abortSignal &&
        !request.proxySettings &&
        !request.requestOverrides &&
        request.allowInsecureConnection !== true &&
        !request.multipartBody &&
        !request.formData,
      'Only original fixed Microsoft Entra metadata/token requests are supported'
    );
    requireRecovery(
      request.body === undefined || typeof request.body === 'string' || request.body instanceof Uint8Array,
      'Fixed nonstreaming credential assertion body required'
    );
    const body = request.body === undefined ? undefined : Buffer.from(request.body);
    requireRecovery(
      (body?.length ?? 0) <= 65536 && (!metadata || body === undefined || body.length === 0),
      'Original credential request body exceeds its closed profile'
    );
    if (token) {
      requireRecovery(!state.tokenPostEntered && body && body.length > 0, 'No transparent token mutation replay');
      state.tokenPostEntered = true;
    }
    const headers = request.headers.toJSON();
    requireRecovery(headers.authorization === undefined, 'No ambient authorization or alternate credential path');
    const result = await this.originalRequest(request.method, url, headers, body, true);

    return {
      request,
      status: result.status,
      headers: certificateResponseHeaders(result.headers),
      bodyAsText: new TextDecoder('utf-8', { fatal: true }).decode(result.bytes)
    };
  }

  private originalRequest(
    method: string,
    url: URL,
    headers: Readonly<Record<string, string>>,
    body?: Buffer,
    ignoreCredentialCookies = false
  ): Promise<SourceEnrollmentHttpResult> {
    const owner: SourceEnrollmentHttpCall = {
      method,
      url: new URL(url.href),
      requestBody: body ? Buffer.from(body) : undefined,
      requestBodySha256: createHash('sha256')
        .update(body ?? Buffer.alloc(0))
        .digest('hex'),
      requestBytes: body?.length ?? 0,
      requestHeaders: Object.freeze({ ...headers }),
      writeFinished: false,
      writeAcknowledged: false,
      keeper: setInterval(() => {
        void owner.request;
      }, 250),
      entered: false,
      requestClosed: false,
      socketClosed: false,
      responseEnded: false,
      responseClosed: false,
      chunks: [],
      bytes: 0
    };
    this.requests.add(owner);
    return new Promise<SourceEnrollmentHttpResult>((resolve) => {
      let positivelySettled = false;
      const fail = (error: unknown) => {
        owner.first ??= { actual: error };
        this.first ??= { actual: error };
      };
      owner.changed = () => {
        if (
          positivelySettled ||
          owner.first ||
          !owner.writeFinished ||
          !owner.writeAcknowledged ||
          !owner.requestClosed ||
          !owner.socketClosed ||
          !owner.responseEnded ||
          !owner.responseClosed
        )
          return;
        try {
          const response = owner.response!;
          requireRecovery(response.complete && Number.isInteger(response.statusCode), 'Original HTTP status required');
          const originalHeaders: Record<string, string> = {};
          for (const [name, value] of Object.entries(response.headers)) {
            if (ignoreCredentialCookies && name === 'set-cookie') continue; // Client-certificate flow has no cookie/session adoption.
            requireRecovery(
              value === undefined || typeof value === 'string',
              'Ambiguous original Azure response header'
            );
            if (value !== undefined) originalHeaders[name] = value;
          }
          const result = {
            status: response.statusCode!,
            headers: Object.freeze(originalHeaders),
            bytes: Buffer.concat(owner.chunks, owner.bytes),
            original: owner
          };
          requireRecovery(this.requests.has(owner), 'SAME original active source-enrollment HTTP call required');
          positivelySettled = true;
          // Retire ONLY active resource membership after every original positive close. The SAME
          // actual call remains retained by result.original and original pending/ACTIVE evidence.
          clearInterval(owner.keeper);
          this.requests.delete(owner);
          resolve(result);
        } catch (error) {
          fail(error);
        }
      };
      try {
        owner.entered = true;
        owner.request = https.request(url, {
          method,
          headers: {
            ...owner.requestHeaders,
            'content-length': String(owner.requestBody?.length ?? 0),
            connection: 'close'
          },
          agent: false,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true
        });
        owner.request.on('error', fail);
        owner.request.once('finish', () => {
          owner.writeFinished = true;
          owner.changed?.();
        });
        owner.request.once('close', () => {
          owner.requestClosed = true;
          owner.changed?.();
        });
        owner.request.once('socket', (socket) => {
          owner.socket = socket as TLSSocket;
          socket.on('error', fail);
          socket.once('close', () => {
            owner.socketClosed = true;
            owner.changed?.();
          });
        });
        owner.request.once('response', (response) => {
          owner.response = response;
          response.on('error', fail);
          response.on('data', (chunk: Buffer) => {
            owner.bytes += chunk.length;
            if (owner.bytes > 1024 * 1024) fail(new Error('Fixed Azure metadata response exceeds 1MiB'));
            else owner.chunks.push(Buffer.from(chunk));
          });
          response.once('end', () => {
            owner.responseEnded = true;
            owner.changed?.();
          });
          response.once('close', () => {
            owner.responseClosed = true;
            owner.changed?.();
          });
        });
        owner.writeActual = new Promise<void>((acknowledge) =>
          owner.request!.end(owner.requestBody, () => {
            owner.writeAcknowledged = true;
            acknowledge();
            owner.changed?.();
          })
        );
      } catch (error) {
        fail(error);
      }
      // Transport/creation uncertainty stays held. No timeout, destroy or second request.
    });
  }

  private document?: CurrentCaptureAuthorityDocument;
  private etag?: string;
  private queue: Promise<void> = Promise.resolve();
  private readonly active = new Set<Promise<unknown>>();
  private readonly originalBlob = new Set<ColdPendingBlobOperation>();
  private readonly blobAddresses = new Map<string, readonly string[]>();
  private sealRequested = false;
  private routeIdentity?: string;
  private sourceProtectionIdentity?: string;
  private snapshotProtectionIdentity?: string;
  private readonly sourceDiskGeometry = new Map<string, number>();
  private originalSnapshots?: ColdOriginalSnapshots;
  private originalBlobSeal?: ColdOriginalSourceCut['blobSeal'];
  private sourceImageEntered = false;
  private readonly originalImages: OriginalColdImage[] = [];
  private readonly sourceCuts = new Set<ColdOriginalSourceCut>();
  private sourceScope?: RecoveryOriginalCurrentColdCapture;
  private captureSelection?: RecoveryCurrentColdCaptureSelection;
  private readonly sourceCertificates = new Map<ColdPrincipalPurpose, OriginalCertificateOwner>();
  private sourceOpening?: Promise<void>;

  async openOriginalCurrentSourceRole(): Promise<void> {
    requireRecovery(this.input.kind === 'base' && !this.sourceOpening, 'Original active source role opens once');
    const actual = (async () => {
      const host = await import('../deployment/RecoveryDeploymentHost.js');
      requireRecovery(this.input.kind === 'base', 'Original base required');
      await host.assertOriginalCurrentColdBase(this.input.loan);
      const facts = await host.readOriginalCurrentColdBaseForHandover(this.input.loan),
        head = await this.readOriginalAuthority();
      const record = parseCurrentCaptureAuthority(head.bytes, this.enrollment);
      requireRecovery(
        record.sequence === 1 &&
          record.sourcePhase === 'open' &&
          record.pendingBlob.length === 0 &&
          record.campaign === null &&
          record.providerPending === null &&
          record.snapshots.length === 0 &&
          record.approvedPlans.length === 0,
        'SAME newly completed original FIRST source head; no old journal adoption'
      );
      requireRecovery(
        recoveryDeploymentDigest(record.sourceConfigurationEnrollment) ===
          recoveryDeploymentDigest(facts.sourceConfigurationEnrollment),
        'Source authority differs from original FIRST lineage'
      );
      this.document = record;
      this.etag = head.etag;
      this.sourceCertificates.set('authority', this.certificate);
      for (const role of ['fence', 'snapshotCapture', 'snapshotRead'] as const) {
        await host.withOriginalCurrentColdBaseInput(
          this.input.loan,
          ('certificate-' + role) as `certificate-${ColdPrincipalPurpose}`,
          async (original) => {
            const e = this.enrollment,
              expected = e.principalCertificates[role],
              state: OriginalCertificateOwner = {
                original: Object.freeze({
                  tenantId: e.tenantId,
                  principalId: e.principals[role],
                  clientId: expected.clientId,
                  certificateSha256: expected.certificateSha256,
                  ...original
                }),
                active: new Set(),
                acquiring: false,
                tokenPostEntered: false
              };
            this.sourceCertificates.set(role, state);
            await this.initializeOriginalCertificate(state);
          }
        );
      }
      await this.assertOriginalBlobRoutes(this.enrollment);
      await this.assertOriginalSourceProtection(false);
      await this.reobserveOriginalAuthority();
    })();
    this.sourceOpening = actual;
    this.active.add(actual);
    try {
      await actual;
      this.active.delete(actual);
    } catch (error) {
      return this.retainFailure(error);
    }
  }

  async bindOriginalCurrentCapture(scope: RecoveryOriginalCurrentColdCapture): Promise<void> {
    requireRecovery(this.sourceOpening && !this.sourceScope, 'Original source role and unused capture required');
    await this.sourceOpening;
    const host = await import('../deployment/RecoveryDeploymentHost.js'),
      selection = await host.readOriginalCurrentColdCapture(scope, this);
    requireRecovery(
      this.input.kind === 'base' && selection.enrollmentSha256 === this.enrollmentSha256,
      'Same original source enrollment'
    );
    this.sourceScope = scope;
    this.captureSelection = selection;
    await this.serialize(async () => {
      await this.reobserveOriginalAuthority();
      requireRecovery(
        this.document?.sourcePhase === 'open' &&
          this.document.approvedPlans.length === 0 &&
          this.document.campaign === null,
        'Original source has no earlier campaign'
      );
      const next = structuredClone(this.document);
      next.approvedPlans.push({
        operationId: selection.plan.operationId,
        purpose: 'capture',
        planSha256: selection.planSha256
      });
      await this.writeAuthority(next);
    });
  }

  async assertOriginalCurrentCaptureSourceInputs(scope: RecoveryOriginalCurrentColdCapture): Promise<void> {
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.assertOriginalCurrentColdCapture(scope, this);
    requireRecovery(
      this.sourceScope === scope && this.document?.admitted === null,
      'Same genuine original capture source role'
    );
    await this.assertSourceRole();
  }

  async assertOriginalCurrentBackendExcluded(scope: RecoveryOriginalCurrentColdCapture): Promise<void> {
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.assertOriginalCurrentColdCapture(scope, this);
    requireRecovery(
      this.sourceScope === scope &&
        this.document &&
        ['excluded', 'captured'].includes(this.document.sourcePhase) &&
        this.originalBlobSeal &&
        this.document.pendingBlob.length === 0 &&
        this.originalBlob.size === 0,
      'Same genuine backend/Blob source exclusion before execution-host activity'
    );
    await this.serialize(async () => {
      await this.reobserveOriginalAuthority();
      await this.assertOriginalSourceProtection(true);
      await this.assertOriginalBlobRoutes(this.enrollment);
    });
  }

  async qualifyOriginalWholeTransformMaterials(
    loan: import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentSourceQ,
    input: Readonly<{
      machinePublicKeySha256: string;
      machinePrivateKey: string;
      sourceBlobGeneration: number;
      tlsCertificate: string;
      tlsPrivateKey: string;
      blobKeyMaterialSha256: string;
      sourceKeys: readonly Readonly<{ publicKeySha256: string | null; secretMaterialSha256: string | null }>[];
      sourceAssignmentGeneration: number;
    }>
  ) {
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.assertOriginalCurrentWholeTransformController(loan, this);
    requireRecovery(this.sourceScope && this.captureSelection, 'Original excluded source must remain held');
    await this.assertOriginalCurrentBackendExcluded(this.sourceScope);
    const certificate = new X509Certificate(input.tlsCertificate),
      key = createPrivateKey(input.tlsPrivateKey),
      publicKey = createPublicKey(key),
      certificateSha256 = sha(certificate.raw),
      publicKeySha256 = sha(publicKey.export({ format: 'der', type: 'spki' })),
      keySha256 = sha(key.export({ format: 'der', type: 'pkcs8' }));
    requireRecovery(
      certificate.checkPrivateKey(key) &&
        certificate.publicKey.equals(publicKey) &&
        certificateSha256 === this.enrollment.currentIssuer.recipientBackendCertificateSha256 &&
        Date.parse(certificate.validFrom) <= Date.now() &&
        Date.now() < Date.parse(certificate.validTo) &&
        key.asymmetricKeyType === 'rsa' &&
        (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048,
      'Actual independently enrolled recipient TLS certificate/key pair required'
    );
    requireRecovery(
      input.sourceAssignmentGeneration ===
        this.captureSelection.instruction.execution.source.assignment.assignmentGeneration &&
        Number.isSafeInteger(input.sourceAssignmentGeneration + 1) &&
        input.sourceAssignmentGeneration + 1 > input.sourceAssignmentGeneration,
      'Exact next intended assignment generation required'
    );
    const machineKey = createPrivateKey(input.machinePrivateKey),
      machinePublic = createPublicKey(machineKey),
      machineRaw = machinePublic.export({ format: 'jwk' }).x;
    requireRecovery(
      machineKey.asymmetricKeyType === 'ed25519' &&
        typeof machineRaw === 'string' &&
        sha(Buffer.from(machineRaw, 'base64url')) === input.machinePublicKeySha256,
      'Same protected recipient machine key domains required'
    );
    const newPublic = [
        input.machinePublicKeySha256,
        sha(machinePublic.export({ format: 'der', type: 'spki' })),
        publicKeySha256
      ],
      newPrivate = [sha(machineKey.export({ format: 'der', type: 'pkcs8' })), input.blobKeyMaterialSha256, keySha256];
    requireRecovery(
      newPublic.every((value) => /^[a-f0-9]{64}$/.test(value)) &&
        newPrivate.every((value) => /^[a-f0-9]{64}$/.test(value)) &&
        new Set([...newPublic, ...newPrivate]).size === 6 &&
        input.sourceKeys.every(
          (source) =>
            !newPublic.includes(source.publicKeySha256 ?? '') && !newPrivate.includes(source.secretMaterialSha256 ?? '')
        ) &&
        input.machinePublicKeySha256 !== sha(Buffer.from(this.enrollment.currentIssuer.signingPublicKey, 'base64url')),
      'New recipient materials must differ from every complete original source key domain'
    );
    await this.serialize(async () => {
      await this.reobserveOriginalAuthority();
      await this.assertOriginalSourceProtection(true);
      await this.assertOriginalBlobRoutes(this.enrollment);
    });
    await host.assertOriginalCurrentWholeTransformController(loan, this);
    requireRecovery(this.document && this.etag, 'Actual unchanged original authority head required');
    requireRecovery(
      Number.isSafeInteger(input.sourceBlobGeneration) &&
        input.sourceBlobGeneration === this.document.generation &&
        input.sourceBlobGeneration > 0 &&
        Number.isSafeInteger(input.sourceBlobGeneration + 1),
      'Original A/source Blob generation must agree independently of machine assignment'
    );

    return Object.freeze({
      recipientAccount: this.enrollment.blob.recipientAccount,
      recipientReadOrigin: this.enrollment.normalIo.recipientReadOrigin,
      recipientCertificateSha256: certificateSha256,
      recipientGeneration: input.sourceBlobGeneration + 1,
      authority: Object.freeze({
        revision: this.document.sequence,
        etag: this.etag,
        entrySha256: sha(Buffer.from(JSON.stringify(this.document) + '\n'))
      })
    });
  }

  private requireOriginalCaptureSelection(
    input: RecoveryCurrentColdCaptureSelection
  ): RecoveryCurrentColdCaptureSelection {
    requireRecovery(
      this.captureSelection === input && this.sourceScope,
      'Same privately held current capture selection before getters'
    );
    return input;
  }

  private async assertSourceRole(): Promise<void> {
    requireRecovery(this.input.kind === 'base' && this.document && this.etag, 'Same source authority role');
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await host.assertOriginalCurrentColdBase(this.input.loan);
    if (this.sourceScope) {
      await host.assertOriginalCurrentColdCapture(this.sourceScope, this);
    }
    await this.assertOriginalSetup();
  }

  private serialize<T>(use: () => Promise<T>): Promise<T> {
    const actual = this.queue.then(async () => {
      this.usable();
      await this.assertSourceRole();
      return use();
    });
    this.active.add(actual);
    const observed = actual.then(
      (value) => {
        this.active.delete(actual);
        return value;
      },
      (error) => this.retainFailure(error)
    );
    this.queue = observed.then(() => undefined);
    return observed;
  }

  private originalDatabaseTrustSha256(): string {
    requireRecovery(this.document, 'Original trust document');
    return requireColdDatabaseTrustApproval(this.document.databaseTrust, {
      enrollmentSha256: this.enrollmentSha256,
      sourceVmId: this.enrollment.sourceVm.vmId,
      operatorApprovalSha256: this.enrollment.operatorApprovalSha256,
      toolProfileSha256: this.enrollment.trustedObserver.toolProfileSha256,
      schemaProfileSha256: this.enrollment.trustedObserver.schemaProfileSha256,
      currentRevision: this.document.sequence
    });
  }

  private async reobserveOriginalAuthority(): Promise<void> {
    requireRecovery(this.document && this.etag, 'Original source authority unavailable');
    const head = await this.readOriginalAuthority({
        etag: this.etag,
        bytes: Buffer.from(JSON.stringify(this.document) + '\n')
      }),
      actual = parseCurrentCaptureAuthority(head.bytes, this.enrollment);
    requireRecovery(
      JSON.stringify(actual) === JSON.stringify(this.document),
      'Original source authority changed; no adoption'
    );
    this.originalDatabaseTrustSha256();
  }

  private async writeAuthority(input: CurrentCaptureAuthorityDocument): Promise<SourceEnrollmentHttpResult> {
    await this.assertSourceRole();
    requireRecovery(this.document && this.etag, 'Same original source head');
    requireRecovery(
      JSON.stringify(input.sourceConfigurationEnrollment) ===
        JSON.stringify(this.document.sourceConfigurationEnrollment) &&
        JSON.stringify(input.machineRegistry) === JSON.stringify(this.document.machineRegistry) &&
        input.admitted === null,
      'Source FIRST/registry/history remains immutable and nonadmitting'
    );
    const next = structuredClone(input);
    next.sequence = this.document.sequence + 1;
    requireRecovery(Number.isSafeInteger(next.sequence), 'Source revision exhausted');
    const raw = Buffer.from(JSON.stringify(next) + '\n');
    parseCurrentCaptureAuthority(raw, this.enrollment);
    const prior = this.etag;
    const result = await this.authorizedRequest('authority', 'PUT', this.authorityUrl(), raw, {
      'if-match': prior,
      'x-ms-blob-type': 'BlockBlob',
      'content-type': 'application/json'
    });
    requireRecovery(
      result.status === 201 && result.bytes.length === 0,
      'Original source CAS not acknowledged; no retry'
    );
    const etag = strongEtag(result.headers.etag);
    requireRecovery(etag !== prior, 'Actual new source authority ETag');
    this.document = next;
    this.etag = etag;
    return result;
  }

  private async authorizedRequest(
    purpose: ColdPrincipalPurpose,
    method: 'GET' | 'PUT' | 'POST',
    url: URL,
    bytes?: Buffer,
    extra: Readonly<Record<string, string>> = {}
  ): Promise<SourceEnrollmentHttpResult> {
    await this.assertSourceRole();
    const original = this.sourceCertificates.get(purpose);
    requireRecovery(original, 'Exact source certificate purpose');
    const management = url.origin === 'https://management.azure.com';
    requireRecovery(
      management || url.origin === 'https://' + this.enrollment.authority.account + '.blob.core.windows.net',
      'Only exact ARM/A endpoint'
    );
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    requireRecovery(this.input.kind === 'base', 'Same source base');

    return host.withOriginalCurrentColdBaseInput(
      this.input.loan,
      ('certificate-' + purpose) as `certificate-${ColdPrincipalPurpose}`,
      async (loan) => {
        requireRecovery(
          loan.file === original.original.file && loan.binding === original.original.binding,
          'Same scoped certificate FD'
        );
        return this.useOriginalCertificate(
          original,
          management ? 'https://management.azure.com/' : 'https://storage.azure.com/',
          async (token) => {
            await this.assertSourceRole();
            return this.originalRequest(
              method,
              url,
              {
                authorization: 'Bearer ' + token,
                ...(management
                  ? {}
                  : { 'x-ms-version': COLD_STORAGE_API_VERSION, 'x-ms-date': new Date().toUTCString() }),
                ...extra
              },
              bytes
            );
          }
        );
      }
    );
  }

  originalNormalIoBinding(role: 'source' | 'recipient') {
    this.usable();
    requireRecovery(
      role === 'source' && this.document && !this.sealRequested && this.document.sourcePhase === 'open',
      'Only unsealed source ingress; recipient unsupported'
    );
    return Object.freeze({
      enrollmentId: this.enrollment.normalIo.enrollmentId,
      generation: this.document.generation,
      account: this.enrollment.blob.sourceAccount,
      clientCertificateSha256: this.enrollment.normalIo.clientCertificateSha256
    });
  }

  originalBlobAddresses(account: string): readonly string[] {
    this.usable();
    const addresses = this.blobAddresses.get(account);
    requireRecovery(addresses && addresses.length > 0, 'Actual original private Blob route');
    return addresses;
  }

  observeOriginalColdWriterSourceIngress(): Promise<
    Readonly<{ sourceIngress: 'open' | 'denied'; generation: number; authorityEtag: string; enrollmentSha256: string }>
  > {
    return this.serialize(async () => {
      await this.reobserveOriginalAuthority();
      requireRecovery(this.document && this.etag, 'Original source head');
      const open = this.document.sourcePhase === 'open';
      requireRecovery(open ? !this.sealRequested : this.sealRequested, 'Source seal disagrees');
      return Object.freeze({
        sourceIngress: open ? ('open' as const) : ('denied' as const),
        generation: this.document.generation,
        authorityEtag: this.etag,
        enrollmentSha256: this.enrollmentSha256
      });
    });
  }

  async assertOriginalBlobRoutes(enrollment: Readonly<RecoveryColdEnrollment>): Promise<void> {
    this.usable();
    requireRecovery(
      recoveryDeploymentDigest(enrollment) === this.enrollmentSha256,
      'Original route enrollment changed'
    );
    const actual = this.inspectBlobRoutes();
    this.active.add(actual);
    try {
      const observation = await actual;
      if (this.routeIdentity === undefined) this.routeIdentity = observation.identity;
      else requireRecovery(this.routeIdentity === observation.identity, 'Original independent data route changed');
      for (const [account, addresses] of observation.addresses)
        this.blobAddresses.set(account, Object.freeze(addresses));
    } catch (error) {
      return this.retainFailure(error);
    } finally {
      this.active.delete(actual);
    }
  }

  /** The original higher control-plane denial and disk/VM model are actually reread, never caller attestations. */

  async assertOriginalSourceProtection(
    requireDeallocated: boolean
  ): Promise<Readonly<{ identity: string; observationsSha256: string }>> {
    this.usable();
    const actual = this.inspectSourceProtection(requireDeallocated);
    this.active.add(actual);
    try {
      return Object.freeze(await actual);
    } catch (error) {
      return this.retainFailure(error);
    } finally {
      this.active.delete(actual);
    }
  }

  /** Fresh physical H exclusion, actual conditional A response and protected retirement
   * publication are one permanent attempt. Neither old all11 hashes nor a closed
   * control parent can enter this method. The same fixed R control stays alive. */

  private async inspectSourceProtection(
    requireDeallocated: boolean
  ): Promise<{ identity: string; observationsSha256: string }> {
    const enrollment = this.enrollment,
      trusted = [...enrollment.protection.trustedPrincipalIds].sort(compareOrdinalStrings);
    const stack = await this.armGet(enrollment.protection.stackResourceId, COLD_STACK_API_VERSION);
    requireRecovery(stack.id === enrollment.protection.stackResourceId, 'Original source protection stack differs');
    const stackProperties = providerObject(stack.properties),
      deny = providerObject(stackProperties.denySettings);
    requireRecovery(
      stackProperties.provisioningState === 'succeeded' || stackProperties.provisioningState === 'Succeeded',
      'Original source protection stack is not terminal successful'
    );
    requireRecovery(
      deny.mode === 'denyWriteAndDelete' && deny.applyToChildScopes === true,
      'Source protection must deny all non-read operations through child scopes'
    );
    const excluded = providerArray(deny.excludedPrincipals, 5)
      .map((value) => deploymentUuid(value))
      .sort(compareOrdinalStrings);
    requireRecovery(
      JSON.stringify(excluded) === JSON.stringify(trusted),
      'Source stack has foreign or missing privileged exclusions'
    );
    requireRecovery(
      providerArray(deny.excludedActions ?? [], 200).every(
        (value) => value === '*/read' || value === 'Microsoft.Authorization/locks/delete'
      ),
      'Source stack exempts a writer/boot/export operation'
    );
    const managed = [
      ...providerArray(stackProperties.resourceGroups ?? [], 128),
      ...providerArray(stackProperties.resources ?? [], 256)
    ].map(providerObject);
    requireRecovery(
      managed.some(
        (row) =>
          row.id === enrollment.protection.sourceResourceGroup &&
          row.status === 'managed' &&
          row.denyStatus === 'denyWriteAndDelete'
      ),
      'The complete source group, including future attachments/writers, must be managed by the original denial'
    );
    const denial = await this.armGet(
      enrollment.protection.sourceResourceGroup + '/providers/Microsoft.Authorization/denyAssignments',
      '2022-04-01&$filter=atScope()'
    );
    requireRecovery(!denial.nextLink, 'Complete original source denial inventory required');
    const matched = providerArray(denial.value, 128)
      .map(providerObject)
      .filter((row) => {
        const p = providerObject(row.properties);
        if (
          p.scope !== enrollment.protection.sourceResourceGroup ||
          p.isSystemProtected !== true ||
          p.doNotApplyToChildScopes !== false ||
          p.condition ||
          p.conditionVersion
        )
          return false;
        const principals = providerArray(p.principals, 32).map(providerObject);
        const exceptions = providerArray(p.excludePrincipals ?? [], 32).map(providerObject);
        if (
          principals.length !== 1 ||
          principals[0].id !== '00000000-0000-0000-0000-000000000000' ||
          JSON.stringify(exceptions.map((row) => String(row.id)).sort(compareOrdinalStrings)) !==
            JSON.stringify(trusted)
        )
          return false;
        const permissions = providerArray(p.permissions, 8).map(providerObject);
        return permissions.some((permission) => {
          const actions = providerArray(permission.actions, 200),
            not = providerArray(permission.notActions ?? [], 200);
          return (
            actions.length === 1 &&
            actions[0] === '*' &&
            not.every((action) => action === '*/read' || action === 'Microsoft.Authorization/locks/delete') &&
            !permission.condition
          );
        });
      });
    requireRecovery(
      matched.length === 1,
      'Exact actual system-protected all-principal source deny assignment required'
    );
    // A source Reader plus an unrelated snapshot-writer grant could otherwise copy the original disk elsewhere.
    // No source control credential/group outside the explicit independent trust set is accepted by this profile.
    const grants: unknown[] = [];
    for (const scope of [
      enrollment.protection.sourceResourceGroup,
      enrollment.protection.stackResourceId,
      enrollment.sourceVm.resourceId,
      ...enrollment.sourceDisks.map((row) => row.resourceId)
    ]) {
      const list = await this.armGet(
        scope + '/providers/Microsoft.Authorization/roleAssignments',
        '2022-04-01&$filter=atScope()'
      );
      requireRecovery(!list.nextLink, 'Complete source/stack role-assignment inventory required');
      const rows = providerArray(list.value, 256)
        .map(providerObject)
        .sort((left, right) => String(left.id).localeCompare(String(right.id), 'en'));
      for (const row of rows) {
        const p = providerObject(row.properties);
        requireRecovery(
          typeof p.principalId === 'string' &&
            trusted.includes(p.principalId) &&
            (p.principalType === 'ServicePrincipal' || p.principalType === 'User'),
          'Source/stack control or read authority is held outside the independent trust boundary'
        );
      }
      grants.push({ scope, rows });
    }
    const vm = await this.armGet(enrollment.sourceVm.resourceId, COLD_VM_API_VERSION + '&$expand=instanceView');
    const properties = providerObject(vm.properties),
      storage = providerObject(properties.storageProfile);
    requireRecovery(
      vm.id === enrollment.sourceVm.resourceId &&
        vm.location === enrollment.location &&
        properties.vmId === enrollment.sourceVm.vmId &&
        properties.provisioningState === 'Succeeded' &&
        (vm.identity === undefined || providerObject(vm.identity).type === 'None'),
      'Original outer source VM identity/profile differs'
    );
    const os = providerObject(storage.osDisk),
      osManaged = providerObject(os.managedDisk);
    const data = providerArray(storage.dataDisks ?? [], 64).map(providerObject);
    const attached = [
      { resourceId: osManaged.id, lun: -1 },
      ...data.map((row) => ({ resourceId: providerObject(row.managedDisk).id, lun: row.lun }))
    ];
    requireRecovery(
      os.diffDiskSettings === undefined &&
        attached.length === enrollment.sourceDisks.length &&
        attached.every((row) =>
          enrollment.sourceDisks.some((expected) => expected.resourceId === row.resourceId && expected.lun === row.lun)
        ),
      'Original complete non-ephemeral source disk attachment set differs'
    );
    const statuses = providerArray(providerObject(properties.instanceView).statuses, 32).map(providerObject);
    if (requireDeallocated)
      requireRecovery(
        statuses.filter((row) => typeof row.code === 'string' && row.code.startsWith('PowerState/')).length === 1 &&
          statuses.some((row) => row.code === 'PowerState/deallocated'),
        'Original source is not positively deallocated'
      );
    const disks: unknown[] = [];
    for (const expected of enrollment.sourceDisks) {
      const disk = await this.armGet(expected.resourceId, COLD_COMPUTE_API_VERSION),
        p = providerObject(disk.properties);
      requireRecovery(
        disk.id === expected.resourceId &&
          disk.location === enrollment.location &&
          p.uniqueId === expected.uniqueId &&
          p.provisioningState === 'Succeeded' &&
          p.networkAccessPolicy === 'DenyAll' &&
          p.publicNetworkAccess === 'Disabled' &&
          (p.maxShares === undefined || p.maxShares === 1) &&
          disk.managedBy === enrollment.sourceVm.resourceId &&
          emptyProviderArray(disk.managedByExtended) &&
          p.diskState === 'Attached',
        'Original source disk is aliased, exported, upload-enabled, writable elsewhere or outside the protected profile'
      );
      const encryption = providerObject(p.encryption);
      requireRecovery(
        encryption.type === 'EncryptionAtRestWithPlatformKey' && !encryption.diskEncryptionSetId,
        'Source disk requires an unsupported external encryption-key profile'
      );
      requireColdOriginalImageCapacity([p.diskSizeBytes]);
      const geometry = p.diskSizeBytes as number,
        priorGeometry = this.sourceDiskGeometry.get(expected.resourceId);
      requireRecovery(
        priorGeometry === undefined || priorGeometry === geometry,
        'Original source disk geometry changed'
      );
      this.sourceDiskGeometry.set(expected.resourceId, geometry);
      disks.push({
        id: disk.id,
        uniqueId: p.uniqueId,
        diskSizeBytes: p.diskSizeBytes,
        hyperVGeneration: p.hyperVGeneration,
        creationData: p.creationData,
        managedBy: disk.managedBy,
        encryption
      });
    }
    const stableProperties: Record<string, unknown> = {
      ...properties,
      storageProfile: { ...storage, dataDisks: [...data].sort((left, right) => Number(left.lun) - Number(right.lun)) }
    };
    delete stableProperties.instanceView;
    const identity = recoveryDeploymentDigest({
      stack: stack.id,
      deny,
      denial: matched,
      grants,
      vm: { id: vm.id, location: vm.location, properties: stableProperties },
      disks
    });
    if (this.sourceProtectionIdentity === undefined) this.sourceProtectionIdentity = identity;
    else requireRecovery(this.sourceProtectionIdentity === identity, 'Original source protection/model changed');

    return { identity, observationsSha256: recoveryDeploymentDigest({ identity, statuses }) };
  }

  private assertOriginalImageCapacity(): void {
    requireRecovery(
      this.sourceDiskGeometry.size === this.enrollment.sourceDisks.length,
      'Complete original disk geometry observations required before effects'
    );
    requireColdOriginalImageCapacity(
      this.enrollment.sourceDisks.map((row) => this.sourceDiskGeometry.get(row.resourceId))
    );
  }

  private async inspectBlobRoutes(): Promise<{ identity: string; addresses: Map<string, string[]> }> {
    const e = this.enrollment,
      observations: unknown[] = [],
      observedEndpoints = new Set<string>();
    const addresses = new Map<string, string[]>();
    for (const [resourceId, account] of [
      [e.blob.sourceResourceId, e.blob.sourceAccount],
      [e.blob.recipientResourceId, e.blob.recipientAccount]
    ]) {
      const value = await this.armGet(resourceId, COLD_STORAGE_MANAGEMENT_API_VERSION);
      requireRecovery(
        value.id === resourceId && value.name === account && value.kind === 'StorageV2',
        'Original canonical account differs'
      );
      const p = providerObject(value.properties),
        sku = providerObject(value.sku),
        rules = providerObject(p.networkAcls);
      requireRecovery(
        sku.name === 'Standard_LRS' &&
          p.publicNetworkAccess === 'Disabled' &&
          p.allowBlobPublicAccess === false &&
          p.isHnsEnabled !== true &&
          p.isSftpEnabled !== true &&
          p.isNfsV3Enabled !== true &&
          p.allowCrossTenantReplication === false,
        'Unsupported account routes/features'
      );
      requireRecovery(
        rules.defaultAction === 'Deny' &&
          rules.bypass === 'None' &&
          emptyProviderArray(rules.ipRules) &&
          emptyProviderArray(rules.virtualNetworkRules) &&
          emptyProviderArray(rules.resourceAccessRules),
        'Alternate canonical account ingress is not excluded'
      );
      requireRecovery(
        p.secondaryEndpoints === undefined || Object.keys(providerObject(p.secondaryEndpoints)).length === 0,
        'Secondary account endpoints are outside the supported profile'
      );
      const service = await this.armGet(resourceId + '/blobServices/default', COLD_STORAGE_MANAGEMENT_API_VERSION);
      const sp = providerObject(service.properties);
      requireRecovery(
        sp.isVersioningEnabled !== true &&
          !enabledPolicy(sp.deleteRetentionPolicy) &&
          !enabledPolicy(sp.containerDeleteRetentionPolicy) &&
          !enabledPolicy(sp.restorePolicy) &&
          !enabledPolicy(sp.changeFeed),
        'Historical/deleted/versioned Blob state is unsupported'
      );
      const replication = await this.armGet(
        resourceId + '/objectReplicationPolicies',
        COLD_STORAGE_MANAGEMENT_API_VERSION
      );
      requireRecovery(
        Array.isArray(replication.value) && replication.value.length === 0 && replication.nextLink === undefined,
        'Replication writer paths are unsupported'
      );
      const connections = providerArray(p.privateEndpointConnections, 16);
      requireRecovery(connections.length > 0, 'Original private Blob endpoint required');
      for (const raw of connections) {
        const connection = providerObject(raw),
          cp = providerObject(connection.properties),
          pe = providerObject(cp.privateEndpoint);
        requireRecovery(
          typeof pe.id === 'string' &&
            e.blob.privateEndpointIds.includes(pe.id) &&
            providerObject(cp.privateLinkServiceConnectionState).status === 'Approved',
          'Unenrolled private Blob ingress'
        );
        requireRecovery(!observedEndpoints.has(pe.id), 'A private endpoint cannot alias two canonical accounts');
        observedEndpoints.add(pe.id);
        const endpoint = await this.verifyPrivateEndpoint(pe.id, resourceId, 'blob');
        observations.push(endpoint);
        addresses.set(account, [...(addresses.get(account) ?? []), ...endpoint.addresses]);
      }
      observations.push({
        resourceId,
        account,
        sku: sku.name,
        rules,
        service: sp,
        endpoints: p.primaryEndpoints,
        privateEndpointConnections: connections
      });
    }
    requireRecovery(
      observedEndpoints.size === e.blob.privateEndpointIds.length,
      'Declared private Blob routes are not the exact observed set'
    );
    observations.push(await this.verifyIndependentNetwork());

    return { identity: recoveryDeploymentDigest(observations), addresses };
  }

  private async verifyPrivateEndpoint(id: string, serviceId: string, group: 'blob' | 'disks') {
    const value = await this.armGet(id, COLD_NETWORK_API_VERSION),
      p = providerObject(value.properties);
    requireRecovery(
      value.id === id &&
        p.provisioningState === 'Succeeded' &&
        providerObject(p.subnet).id === this.enrollment.independentNetwork.subnetId &&
        emptyProviderArray(p.manualPrivateLinkServiceConnections),
      'Original private endpoint network differs'
    );
    const links = providerArray(p.privateLinkServiceConnections, 1);
    requireRecovery(links.length === 1, 'Exactly one original private service connection required');
    const link = providerObject(providerObject(links[0]).properties),
      groups = providerArray(link.groupIds, 1);
    requireRecovery(
      link.privateLinkServiceId === serviceId &&
        groups.length === 1 &&
        groups[0] === group &&
        providerObject(link.privateLinkServiceConnectionState).status === 'Approved',
      'Private endpoint service binding differs'
    );
    const originals: unknown[] = [],
      addresses: string[] = [];
    for (const nic of providerArray(p.networkInterfaces, 4)) {
      const nicId = String(providerObject(nic).id);
      requireRecovery(
        this.enrollment.independentNetwork.originalNicIds.includes(nicId),
        'Unenrolled private endpoint NIC'
      );
      const actual = await this.armGet(nicId, COLD_NETWORK_API_VERSION),
        np = providerObject(actual.properties);
      requireRecovery(
        actual.id === nicId && np.provisioningState === 'Succeeded' && np.enableIPForwarding !== true,
        'Original private endpoint NIC differs'
      );
      for (const configuration of providerArray(np.ipConfigurations, 8)) {
        const ip = providerObject(providerObject(configuration).properties),
          address = String(ip.privateIPAddress);
        requireRecovery(
          providerObject(ip.subnet).id === this.enrollment.independentNetwork.subnetId && privateIpv4(address),
          'Actual original private endpoint IPv4 route required'
        );
        addresses.push(address);
      }
      originals.push(actual);
    }
    requireRecovery(
      addresses.length > 0 && new Set(addresses).size === addresses.length,
      'Ambiguous private endpoint address inventory'
    );

    return { resource: value, interfaces: originals, addresses };
  }

  private async verifyIndependentNetwork(): Promise<unknown> {
    const e = this.enrollment.independentNetwork,
      value = await this.armGet(e.virtualNetworkId, COLD_NETWORK_API_VERSION);
    const p = providerObject(value.properties);
    requireRecovery(
      value.id === e.virtualNetworkId &&
        p.provisioningState === 'Succeeded' &&
        emptyProviderArray(p.virtualNetworkPeerings),
      'Independent network has an alternate peering route'
    );
    const subnets = providerArray(p.subnets, 32);
    requireRecovery(
      subnets.some((raw) => providerObject(raw).id === e.subnetId),
      'Original independent subnet missing'
    );
    for (const raw of subnets) {
      const subnet = providerObject(raw),
        sp = providerObject(subnet.properties);
      requireRecovery(
        subnet.name !== 'GatewaySubnet' &&
          sp.routeTable === undefined &&
          sp.natGateway === undefined &&
          emptyProviderArray(sp.delegations) &&
          emptyProviderArray(sp.serviceEndpoints),
        'Independent network has an unsupported gateway/delegation route'
      );
      for (const entry of providerArray(sp.ipConfigurations, 64)) {
        const id = String(providerObject(entry).id),
          nicId = id.split('/ipConfigurations/')[0];
        requireRecovery(e.originalNicIds.includes(nicId), 'Unenrolled writer NIC in the private authority network');
      }
    }

    return value;
  }

  private async assertOriginalSnapshotProtection(): Promise<void> {
    const e = this.enrollment,
      trusted = [...e.protection.trustedPrincipalIds].sort(compareOrdinalStrings);
    const denial = await this.armGet(
      e.captureResourceGroup + '/providers/Microsoft.Authorization/denyAssignments',
      '2022-04-01&$filter=atScope()'
    );
    requireRecovery(!denial.nextLink, 'Complete capture-scope denial inventory required');
    const matched = providerArray(denial.value, 128)
      .map(providerObject)
      .filter((row) => {
        const p = providerObject(row.properties);
        if (
          p.scope !== e.captureResourceGroup ||
          p.isSystemProtected !== true ||
          p.doNotApplyToChildScopes !== false ||
          p.condition ||
          p.conditionVersion
        )
          return false;
        const principals = providerArray(p.principals, 32).map(providerObject);
        const excluded = providerArray(p.excludePrincipals ?? [], 32)
          .map(providerObject)
          .map((row) => String(row.id))
          .sort(compareOrdinalStrings);
        if (
          principals.length !== 1 ||
          principals[0].id !== '00000000-0000-0000-0000-000000000000' ||
          JSON.stringify(excluded) !== JSON.stringify(trusted)
        )
          return false;
        return providerArray(p.permissions, 8)
          .map(providerObject)
          .some(
            (permission) =>
              JSON.stringify(permission.actions) === '["*"]' &&
              !permission.condition &&
              providerArray(permission.notActions ?? [], 200).every(
                (value) => value === '*/read' || value === 'Microsoft.Authorization/locks/delete'
              )
          );
      });
    requireRecovery(matched.length === 1, 'Protected independent capture scope required before a new Copy');
    const grants = await this.armGet(
      e.captureResourceGroup + '/providers/Microsoft.Authorization/roleAssignments',
      '2022-04-01&$filter=atScope()'
    );
    requireRecovery(
      !grants.nextLink &&
        providerArray(grants.value, 256)
          .map(providerObject)
          .every((row) => {
            const p = providerObject(row.properties);
            return (
              trusted.includes(String(p.principalId)) &&
              (p.principalType === 'ServicePrincipal' || p.principalType === 'User')
            );
          }),
      'Snapshot scope has authority outside independent A/security administration'
    );
    const diskAccess = await this.armGet(e.diskAccess, COLD_COMPUTE_API_VERSION);
    requireRecovery(
      diskAccess.id === e.diskAccess &&
        diskAccess.location === e.location &&
        providerObject(diskAccess.properties).provisioningState === 'Succeeded',
      'Original private DiskAccess differs'
    );
    const connections = providerArray(providerObject(diskAccess.properties).privateEndpointConnections, 4).map(
      providerObject
    );
    requireRecovery(
      connections.length === 1 &&
        connections.every((row) => {
          const p = providerObject(row.properties);
          return (
            providerObject(p.privateEndpoint).id === e.diskPrivateEndpoint &&
            providerObject(p.privateLinkServiceConnectionState).status === 'Approved'
          );
        }),
      'Snapshot export has an extra, missing or unapproved route'
    );
    const endpoint = await this.verifyPrivateEndpoint(e.diskPrivateEndpoint, e.diskAccess, 'disks');
    const network = await this.verifyIndependentNetwork();
    const stable = recoveryDeploymentDigest({ denial: matched, grants, diskAccess, endpoint, network });
    if (this.snapshotProtectionIdentity === undefined) this.snapshotProtectionIdentity = stable;
    else
      requireRecovery(stable === this.snapshotProtectionIdentity, 'Original snapshot authority/private route changed');
  }

  /** The original files exist only during this same-owner loan; escaped/copy-constructed cuts are refused. */

  private async originalProviderMutation(
    action: 'deallocate' | 'revoke-original-access',
    resourceId: string,
    suffix: 'deallocate' | 'endGetAccess',
    apiVersion: string
  ): Promise<void> {
    requireRecovery(
      this.document?.providerPending === null && this.document.campaign?.phase === 'fencing',
      'Original source fencing phase required'
    );
    requireRecovery(
      action === 'deallocate'
        ? resourceId === this.enrollment.sourceVm.resourceId && suffix === 'deallocate'
        : this.enrollment.sourceDisks.some((row) => row.resourceId === resourceId) && suffix === 'endGetAccess',
      'Only the exact original outer VM and its original disks may be fenced'
    );
    const requestId = randomUUID(),
      entered = structuredClone(this.document);
    entered.providerPending = { action, resourceId, requestId, operationUrl: null };
    await this.writeAuthority(entered);
    const accepted = await this.authorizedRequest(
      'fence',
      'POST',
      new URL('https://management.azure.com' + resourceId + '/' + suffix + '?api-version=' + apiVersion),
      undefined,
      { 'x-ms-client-request-id': requestId, 'x-ms-return-client-request-id': 'true' }
    );
    requireRecovery(
      accepted.status === 200 || accepted.status === 202,
      'Original provider mutation refused; no retry or replacement operation'
    );
    if (accepted.status === 202) {
      const asynchronous = accepted.headers['azure-asyncoperation'],
        location = accepted.headers.location;
      const operationUrl = asynchronous ?? location;
      requireRecovery(operationUrl, 'Original accepted operation status URL is missing');
      const originalUrl = this.providerOperationUrl(operationUrl);
      const observed = structuredClone(this.document!);
      requireRecovery(observed.providerPending?.requestId === requestId, 'Original pending provider request changed');
      observed.providerPending.operationUrl = originalUrl.href;
      await this.writeAuthority(observed);
      let reply = accepted;
      for (;;) {
        const rawDelay = reply.headers['retry-after'];
        requireRecovery(
          rawDelay === undefined || /^[1-9]\d{0,6}$/.test(rawDelay),
          'Invalid actual provider polling cadence'
        );
        const seconds = rawDelay === undefined ? 1 : Number(rawDelay);
        requireRecovery(seconds <= 2147483, 'Original provider cadence exceeds supported timer');
        await new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));
        const currentPending = this.#originalProviderPending();
        requireRecovery(
          currentPending?.requestId === requestId && currentPending.operationUrl === originalUrl.href,
          'Original accepted operation was substituted'
        );
        // No POST retry, discovery, alternate endpoint, redirect or adopted operation.
        reply = await this.authorizedRequest('fence', 'GET', originalUrl, undefined);
        requireRecovery(reply.status === 200 || reply.status === 202, 'Original operation status read refused');
        let status: unknown;
        if (reply.bytes.length > 0) {
          const body = providerObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(reply.bytes)));
          status = body.status;
        }
        requireRecovery(
          status === undefined || status === 'InProgress' || status === 'Running' || status === 'Succeeded',
          'Original provider operation failed or has an unsupported terminal state'
        );
        if (status === 'Succeeded' || (asynchronous === undefined && reply.status === 200 && status === undefined))
          break;
        requireRecovery(
          status === 'InProgress' || status === 'Running' || reply.status === 202,
          'No positive original provider operation success acknowledgement'
        );
      }
    }
    // Original request/response/socket EOF and close were already required by authorizedRequest.
    const currentPending = this.#originalProviderPending();
    requireRecovery(currentPending?.requestId === requestId, 'Original pending provider request disappeared');
    await this.assertOriginalSourceProtection(true);
    const settled = structuredClone(this.document);
    settled.providerPending = null;
    await this.writeAuthority(settled);
  }

  #originalProviderPending(): CurrentCaptureAuthorityDocument['providerPending'] | undefined {
    return this.document?.providerPending;
  }

  /** The sole mutation request is durably entered before dispatch. Only reads of its actual returned LRO follow. */

  private providerOperationUrl(input: string): URL {
    const url = new URL(input);
    requireRecovery(
      url.origin === 'https://management.azure.com' &&
        !url.username &&
        !url.password &&
        !url.hash &&
        url.pathname.startsWith('/subscriptions/' + this.enrollment.subscriptionId + '/') &&
        /\/providers\/Microsoft\.Compute\//.test(url.pathname) &&
        /\/(operations|operationResults|operationStatuses)\//.test(url.pathname),
      'Foreign original Compute operation status URL'
    );
    return url;
  }

  private async createOriginalSnapshot(
    selection: RecoveryCurrentColdCaptureSelection,
    source: RecoveryColdEnrollment['sourceDisks'][number],
    index: number
  ): Promise<ColdSnapshotObservation> {
    requireRecovery(
      this.document?.providerPending === null && this.document.campaign?.phase === 'capturing',
      'Original capture phase required'
    );
    await this.assertOriginalSourceProtection(true);
    await this.assertOriginalSnapshotProtection();
    const id =
      this.enrollment.captureResourceGroup +
      '/providers/Microsoft.Compute/snapshots/gaia-' +
      selection.plan.operationId.replaceAll('-', '') +
      '-' +
      index.toString().padStart(2, '0');
    const requestId = randomUUID(),
      entered = structuredClone(this.document);
    entered.providerPending = { action: 'snapshot', resourceId: id, requestId, operationUrl: null };
    await this.writeAuthority(entered); // Also reserves the new name before its first discovery/read.
    const prior = await this.authorizedRequest('snapshotCapture', 'GET', this.snapshotUrl(id));
    requireRecovery(prior.status === 404, 'Existing snapshot name cannot be overwritten or adopted');
    // Snapshot CreateOrUpdate declares no create-only conditional header. The independent protected
    // capture scope and this sole A campaign/name claim are mandatory, not an imagined If-None-Match CAS.
    const body = Buffer.from(
      JSON.stringify({
        location: this.enrollment.location,
        tags: { gaiaEnrollmentSha256: this.enrollmentSha256, gaiaOperationId: selection.plan.operationId },
        sku: { name: 'Standard_LRS' },
        properties: {
          creationData: { createOption: 'Copy', sourceResourceId: source.resourceId },
          incremental: false,
          networkAccessPolicy: 'AllowPrivate',
          publicNetworkAccess: 'Disabled',
          diskAccessId: this.enrollment.diskAccess,
          dataAccessAuthMode: 'None',
          encryption: { type: 'EncryptionAtRestWithPlatformKey' }
        }
      })
    );
    const reply = await this.authorizedRequest('snapshotCapture', 'PUT', this.snapshotUrl(id), body, {
      'content-type': 'application/json',
      'x-ms-client-request-id': requestId,
      'x-ms-return-client-request-id': 'true'
    });
    requireRecovery(
      reply.status === 200 || reply.status === 201 || reply.status === 202,
      'Original snapshot create refused; no repeat PUT'
    );
    await this.waitOriginalSnapshotOperation('snapshotCapture', requestId, reply);
    let observed: { result: ColdHttpResult; body: Record<string, unknown> };
    for (;;) {
      observed = await this.snapshotGet('snapshotCapture', id);
      const state = providerObject(observed.body.properties).provisioningState;
      if (state === 'Succeeded') break;
      requireRecovery(state === 'Creating' || state === 'Updating', 'Original snapshot did not complete successfully');
      await this.providerReadCadence(observed.result);
    }
    requireRecovery(
      providerObject(observed.body.properties).diskState === 'Unattached',
      'A newly created snapshot already has an unowned export/attachment'
    );
    const original = readColdSnapshotObservation(observed, this.enrollment, selection, source, id);
    const currentPending = this.#originalProviderPending();
    requireRecovery(currentPending?.requestId === requestId, 'Original snapshot request was replaced');
    await this.assertOriginalSourceProtection(true);
    await this.assertOriginalSnapshotProtection();
    const settled = structuredClone(this.document);
    settled.providerPending = null;
    settled.snapshots.push(original);
    await this.writeAuthority(settled);
    return original;
  }

  private async providerReadCadence(reply: ColdHttpResult): Promise<void> {
    const raw = reply.headers['retry-after'];
    requireRecovery(raw === undefined || /^[1-9]\d{0,6}$/.test(raw), 'Invalid original provider read cadence');
    const seconds = raw === undefined ? 1 : Number(raw);
    requireRecovery(seconds <= 2147483, 'Original provider read delay exceeds supported timer');
    await new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));
  }

  private async waitOriginalSnapshotOperation(
    purpose: 'snapshotCapture' | 'snapshotRead',
    requestId: string,
    accepted: ColdHttpResult
  ): Promise<void> {
    const asynchronous = accepted.headers['azure-asyncoperation'];
    if (accepted.status !== 202 && asynchronous === undefined) return;
    const location = asynchronous ?? accepted.headers.location;
    if (!location) {
      requireRecovery(accepted.status !== 202, 'Accepted snapshot operation lacks its original status URL');
      return;
    }
    const originalUrl = this.providerOperationUrl(location);
    requireRecovery(
      this.document?.providerPending?.requestId === requestId,
      'Original accepted snapshot operation changed'
    );
    const pending = structuredClone(this.document);
    pending.providerPending!.operationUrl = originalUrl.href;
    await this.writeAuthority(pending);
    let reply = accepted;
    for (;;) {
      await this.providerReadCadence(reply);
      requireRecovery(
        this.document?.providerPending?.requestId === requestId &&
          this.document.providerPending.operationUrl === originalUrl.href,
        'Original snapshot operation was substituted'
      );
      reply = await this.authorizedRequest(purpose, 'GET', originalUrl);
      requireRecovery(reply.status === 200 || reply.status === 202, 'Original snapshot operation status refused');
      const body =
        reply.bytes.length === 0
          ? {}
          : providerObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(reply.bytes)));
      const state = body.status;
      requireRecovery(
        state === undefined || state === 'InProgress' || state === 'Running' || state === 'Succeeded',
        'Original snapshot operation failed'
      );
      if (state === 'Succeeded' || (asynchronous === undefined && reply.status === 200 && state === undefined)) return;
      requireRecovery(
        reply.status === 202 || state === 'InProgress' || state === 'Running',
        'Snapshot success is unobserved'
      );
    }
  }

  private snapshotUrl(id: string): URL {
    requireRecovery(
      id.startsWith(this.enrollment.captureResourceGroup + '/providers/Microsoft.Compute/snapshots/') &&
        /^gaia-[a-f0-9]{32}-\d{2}$/.test(id.slice(id.lastIndexOf('/') + 1)) &&
        !/[?#\\]/.test(id),
      'Exact new campaign snapshot resource required'
    );
    return new URL('https://management.azure.com' + id + '?api-version=' + COLD_COMPUTE_API_VERSION);
  }

  private async snapshotGet(purpose: 'snapshotCapture' | 'snapshotRead', id: string) {
    const result = await this.authorizedRequest(purpose, 'GET', this.snapshotUrl(id));
    requireRecovery(result.status === 200, 'Original snapshot read refused');
    return { result, body: providerObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.bytes))) };
  }

  private async armGet(resourceId: string, apiVersion: string): Promise<Record<string, unknown>> {
    requireRecovery(
      resourceId.startsWith('/subscriptions/' + this.enrollment.subscriptionId + '/') && !/[?#\\]/.test(resourceId),
      'Foreign fixed ARM resource'
    );
    const result = await this.authorizedRequest(
      'fence',
      'GET',
      new URL('https://management.azure.com' + resourceId + '?api-version=' + apiVersion)
    );
    requireRecovery(result.status === 200, 'Original ARM resource read refused');
    return providerObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.bytes)));
  }

  /** Concrete readonly qualification of the source's higher control plane, not an enrollment success flag. */

  private async openOriginalImage(state: OriginalColdImage): Promise<void> {
    await assertRecoveryDirectory(state.directory);
    state.opening = open(
      resolve(recoveryDirectoryPath(state.directory), state.name),
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600
    );
    const file = await state.opening;
    state.file = file; // Assignment precedes every post-return check.
    const original = await privateFile(file);
    state.original = original;
    requireRecovery(original.size === 0n, 'New exclusive empty image required');
    await assertRecoveryDirectory(state.directory);
  }

  private async materializeOriginalImage(
    state: OriginalColdImage,
    original: ColdOriginalSnapshots,
    index: number
  ): Promise<ColdSourceImage> {
    const before = await this.snapshotGet('snapshotRead', state.snapshot.resourceId);
    requireRecovery(
      providerObject(before.body.properties).diskState === 'Unattached' &&
        sameColdSnapshot(
          state.snapshot,
          readColdSnapshotObservation(
            before,
            this.enrollment,
            original.selection,
            this.enrollment.sourceDisks[index],
            state.snapshot.resourceId
          )
        ),
      'Original snapshot changed before read access'
    );
    const access = await this.beginOriginalSnapshotRead(state.snapshot);
    const endpoint = await this.verifyPrivateEndpoint(
      this.enrollment.diskPrivateEndpoint,
      this.enrollment.diskAccess,
      'disks'
    );
    const bytes = await this.downloadOriginalSnapshot(state, access, endpoint.addresses);
    requireRecovery(state.file && state.original, 'Original completed image file required');
    await state.file.sync();
    const observed = await privateFile(state.file);
    for (const field of ['dev', 'ino', 'mode', 'uid', 'gid'] as const)
      requireRecovery(
        observed[field] === state.original[field],
        'Original image file identity changed during download'
      );
    requireRecovery(observed.size === BigInt(bytes), 'Original image file length differs from closed response');
    const footer = Buffer.alloc(512);
    let footerRead = 0;
    while (footerRead < footer.length) {
      const actual = await state.file.read(
        footer,
        footerRead,
        footer.length - footerRead,
        bytes - footer.length + footerRead
      );
      requireRecovery(actual.bytesRead > 0, 'Original VHD footer is incomplete');
      footerRead += actual.bytesRead;
    }
    assertColdFixedVhdFooter(footer, state.snapshot.bytes, bytes);
    const sha256 = await hashColdOriginalImage(state.file, observed);
    await this.finishOriginalSnapshotRead(state.snapshot);
    for (;;) {
      const after = await this.snapshotGet('snapshotRead', state.snapshot.resourceId);
      requireRecovery(
        sameColdSnapshot(
          state.snapshot,
          readColdSnapshotObservation(
            after,
            this.enrollment,
            original.selection,
            this.enrollment.sourceDisks[index],
            state.snapshot.resourceId
          )
        ),
        'Original snapshot changed during its sole completed read'
      );
      if (providerObject(after.body.properties).diskState === 'Unattached') break;
      await this.providerReadCadence(after.result); // Read-only wait on the same completed original revoke; never another POST.
    }
    await assertRecoveryDirectory(state.directory);
    await sameFile(state.file, observed);
    state.original = observed;

    return Object.freeze({ snapshot: state.snapshot, file: state.file, original: observed, bytes, sha256 });
  }

  private async beginOriginalSnapshotRead(snapshot: Readonly<ColdSnapshotObservation>): Promise<URL> {
    requireRecovery(
      this.document?.providerPending === null && this.document.campaign?.phase === 'captured',
      'Original captured snapshot phase required'
    );
    await this.assertOriginalSourceProtection(true);
    await this.assertOriginalSnapshotProtection();
    const requestId = randomUUID(),
      entered = structuredClone(this.document);
    entered.providerPending = {
      action: 'snapshot-read',
      resourceId: snapshot.resourceId,
      requestId,
      operationUrl: null
    };
    await this.writeAuthority(entered);
    const url = this.snapshotUrl(snapshot.resourceId);
    url.pathname += '/beginGetAccess';
    const accepted = await this.authorizedRequest(
      'snapshotRead',
      'POST',
      url,
      Buffer.from(JSON.stringify({ access: 'Read', durationInSeconds: 86400, fileFormat: 'VHD' })),
      { 'content-type': 'application/json', 'x-ms-client-request-id': requestId }
    );
    requireRecovery(accepted.status === 200 || accepted.status === 202, 'Original snapshot Read grant refused');
    // A 202 Location response contains the original result (AccessUri) at that same Location.
    const result = await this.originalSnapshotAccessResult(requestId, accepted);
    const body = deploymentRecord(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.bytes)), [
      'accessSAS'
    ]);
    requireRecovery(typeof body.accessSAS === 'string', 'Actual original read-only access response required');

    return originalSnapshotReadUrl(body.accessSAS);
  }

  private async originalSnapshotAccessResult(requestId: string, accepted: ColdHttpResult): Promise<ColdHttpResult> {
    if (accepted.status === 200) return accepted;
    requireRecovery(
      accepted.headers.location && !accepted.headers['azure-asyncoperation'],
      'Supported original snapshot access result Location required'
    );
    const location = this.providerOperationUrl(accepted.headers.location),
      pending = structuredClone(this.document!);
    requireRecovery(pending.providerPending?.requestId === requestId, 'Original read grant request changed');
    pending.providerPending.operationUrl = location.href;
    await this.writeAuthority(pending);
    let result = accepted;
    do {
      await this.providerReadCadence(result);
      requireRecovery(
        this.document?.providerPending?.requestId === requestId &&
          this.document.providerPending.operationUrl === location.href,
        'Original snapshot grant was replaced'
      );
      result = await this.authorizedRequest('snapshotRead', 'GET', location);
      requireRecovery(result.status === 200 || result.status === 202, 'Original grant result refused');
    } while (result.status === 202);

    return result;
  }

  private async finishOriginalSnapshotRead(snapshot: Readonly<ColdSnapshotObservation>): Promise<void> {
    requireRecovery(
      this.document?.providerPending?.action === 'snapshot-read' &&
        this.document.providerPending.resourceId === snapshot.resourceId,
      'Original read grant custody required'
    );
    const requestId = randomUUID(),
      entered = structuredClone(this.document);
    entered.providerPending = {
      action: 'snapshot-revoke',
      resourceId: snapshot.resourceId,
      requestId,
      operationUrl: null
    };
    await this.writeAuthority(entered);
    const url = this.snapshotUrl(snapshot.resourceId);
    url.pathname += '/endGetAccess';
    const accepted = await this.authorizedRequest('snapshotRead', 'POST', url, undefined, {
      'x-ms-client-request-id': requestId
    });
    requireRecovery(accepted.status === 200 || accepted.status === 202, 'Original snapshot revoke refused; no retry');
    await this.waitOriginalSnapshotOperation('snapshotRead', requestId, accepted);
    requireRecovery(this.document?.providerPending?.requestId === requestId, 'Original revoke acknowledgement changed');
    const settled = structuredClone(this.document);
    settled.providerPending = null;
    await this.writeAuthority(settled);
  }

  private async closeOriginalImage(state: OriginalColdImage): Promise<void> {
    requireRecovery(
      state.file && state.image && !state.closeEntered && !state.first && !state.pendingWrite,
      'Original positively materialized file required before sole close'
    );
    state.closeEntered = true;
    state.closePromise = state.file.close();
    await state.closePromise;
    state.closeReturned = true;
  }

  private downloadOriginalSnapshot(state: OriginalColdImage, url: URL, addresses: readonly string[]): Promise<number> {
    requireRecovery(
      state.file && !state.download && addresses.length > 0 && addresses.every(privateIpv4),
      'Original exclusive image and actual private endpoint addresses required'
    );
    const file = state.file;
    const owner: OriginalColdHttpCall = {
      method: 'GET',
      url,
      requestBodySha256: createHash('sha256').update(Buffer.alloc(0)).digest('hex'),
      requestBytes: 0,
      keeper: setInterval(() => {
        void state.file;
      }, 250),
      entered: false,
      requestClosed: false,
      socketClosed: false,
      responseEnded: false,
      responseClosed: false,
      chunks: [],
      bytes: 0
    };
    state.download = owner;
    this.requests.add(owner);

    return new Promise<number>((resolveDownload) => {
      let expected: number | undefined;
      const fail = (error: unknown) => {
        state.first ??= { actual: error };
        owner.first ??= { actual: error };
        this.first ??= { actual: error };
      };
      owner.changed = () => {
        if (
          owner.first ||
          state.pendingWrite ||
          expected === undefined ||
          !owner.requestClosed ||
          !owner.socketClosed ||
          !owner.responseEnded ||
          !owner.responseClosed
        )
          return;
        try {
          requireRecovery(owner.bytes === expected, 'Original snapshot response ended at the wrong byte count');
          clearInterval(owner.keeper);
          this.requests.delete(owner);
          resolveDownload(expected);
        } catch (error) {
          fail(error);
        }
      };
      try {
        owner.entered = true;
        const options: RequestOptions & Pick<TcpNetConnectOpts, 'autoSelectFamily'> = {
          method: 'GET',
          agent: false,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
          family: 4,
          autoSelectFamily: false,
          headers: { connection: 'close', 'accept-encoding': 'identity', 'x-ms-version': COLD_STORAGE_API_VERSION },
          lookup: (_hostname, _options, callback) => callback(null, addresses[0], 4)
        };
        owner.request = https.request(url, options);
        owner.request.on('error', fail);
        owner.request.once('close', () => {
          owner.requestClosed = true;
          owner.changed?.();
        });
        owner.request.once('socket', (socket) => {
          owner.socket = socket as TLSSocket;
          socket.on('error', fail);
          (socket as TLSSocket).once('secureConnect', () => {
            try {
              requireRecovery(
                (socket as TLSSocket).authorized &&
                  addresses.includes(socket.remoteAddress ?? '') &&
                  socket.remotePort === 443,
                'Snapshot response did not use the original approved private endpoint'
              );
            } catch (error) {
              fail(error);
            }
          });
          socket.once('close', () => {
            owner.socketClosed = true;
            owner.changed?.();
          });
        });
        owner.request.once('response', (response) => {
          owner.response = response;
          response.on('error', fail);
          response.once('end', () => {
            owner.responseEnded = true;
            owner.changed?.();
          });
          response.once('close', () => {
            owner.responseClosed = true;
            owner.changed?.();
          });
          try {
            const length = response.headers['content-length'];
            requireRecovery(
              response.statusCode === 200 &&
                typeof length === 'string' &&
                /^[1-9]\d{0,15}$/.test(length) &&
                response.headers['content-range'] === undefined &&
                response.headers['transfer-encoding'] === undefined &&
                (response.headers['content-encoding'] === undefined ||
                  response.headers['content-encoding'] === 'identity'),
              'Original complete, uncompressed VHD response required; no range/redirect/retry'
            );
            expected = Number(length);
            requireRecovery(
              Number.isSafeInteger(expected) && expected > 512 && expected <= 2 ** 40 + 512,
              'Original fixed VHD export exceeds its admitted capacity'
            );
            response.on('data', (chunk: Buffer) => {
              response.pause();
              try {
                requireRecovery(
                  !owner.first &&
                    !state.pendingWrite &&
                    Buffer.isBuffer(chunk) &&
                    owner.bytes + chunk.length <= expected!,
                  'Original snapshot data overflow/concurrent write'
                );
                const position = owner.bytes,
                  bytes = Buffer.from(chunk);
                const writing = (async () => {
                  let offset = 0;
                  while (offset < bytes.length) {
                    const result = await file.write(bytes, offset, bytes.length - offset, position + offset);
                    requireRecovery(
                      Number.isInteger(result.bytesWritten) &&
                        result.bytesWritten > 0 &&
                        result.bytesWritten <= bytes.length - offset,
                      'Original image write did not acknowledge its bytes'
                    );
                    offset += result.bytesWritten;
                  }
                  owner.bytes += bytes.length;
                })();
                state.pendingWrite = writing;
                void writing.then(() => {
                  state.pendingWrite = undefined;
                  owner.changed?.();
                  if (!owner.first) response.resume();
                }, fail);
              } catch (error) {
                fail(error);
              }
            });
          } catch (error) {
            fail(error);
          }
        });
        owner.request.end();
      } catch (error) {
        fail(error);
      }
      // Any transport/write/creation uncertainty keeps the SAME request, stream, FD and referenced keeper.
    });
  }

  withFrozenOriginalSource<T>(
    original: ColdOriginalSnapshots,
    directory: RecoveryHeldDirectory,
    use: (cut: ColdOriginalSourceCut) => Promise<T>
  ): Promise<T> {
    this.usable();
    requireRecovery(
      this.sourceScope && original === this.originalSnapshots && !this.sourceImageEntered && this.originalBlobSeal,
      'Original completed snapshots, original Blob seal and unused source-image loan required'
    );
    this.sourceImageEntered = true;
    const preparation = this.serialize(async () => {
      await assertRecoveryDirectory(directory);
      await this.reobserveOriginalAuthority();
      requireRecovery(
        this.document?.sourcePhase === 'captured' && this.document.providerPending === null,
        'Original complete snapshot campaign required'
      );
      await this.assertOriginalSourceProtection(true);
      await this.assertOriginalSnapshotProtection();
      const images: ColdSourceImage[] = [];
      for (let index = 0; index < original.snapshots.length; index++) {
        const state: OriginalColdImage = {
          directory,
          name: 'source-' + original.selection.plan.operationId + '-' + index.toString().padStart(2, '0') + '.vhd',
          snapshot: original.snapshots[index],
          closeEntered: false,
          closeReturned: false
        };
        this.originalImages.push(state); // Retain the acquisition owner BEFORE open can return or fail.
        await this.openOriginalImage(state);
        const image = await this.materializeOriginalImage(state, original, index);
        state.image = image;
        images.push(image);
      }
      await this.assertOriginalSourceProtection(true);
      await this.assertOriginalSnapshotProtection();
      const next = structuredClone(this.document!);
      requireRecovery(
        next.campaign?.operationId === original.selection.plan.operationId && next.providerPending === null,
        'Original image campaign changed'
      );
      next.campaign.sourceImagesSha256 = recoveryDeploymentDigest(
        images.map((image) => ({
          snapshot: image.snapshot,
          bytes: image.bytes,
          sha256: image.sha256,
          original: coldImageStatRecord(image.original)
        }))
      );
      await this.writeAuthority(next);
      requireRecovery(this.etag && this.originalBlobSeal, 'Actual source-image CAS/seal required');
      const sourceImagesSha256 = next.campaign.sourceImagesSha256;
      requireRecovery(
        typeof sourceImagesSha256 === 'string' &&
          this.sourceProtectionIdentity &&
          this.snapshotProtectionIdentity &&
          this.routeIdentity,
        'Original completed images and independent protection identities required'
      );
      const databaseTrustSha256 = this.originalDatabaseTrustSha256();
      const sourceCutAuthorityEtag = this.etag;
      const sourceCutSha256 = recoveryDeploymentDigest({
        domain: 'GAIA-CURRENT-COLD-BACKEND-SOURCE-CUT-V1',
        enrollmentSha256: this.enrollmentSha256,
        planSha256: original.selection.planSha256,
        authorityEtag: sourceCutAuthorityEtag,
        sourceProtectionIdentity: this.sourceProtectionIdentity,
        snapshotProtectionIdentity: this.snapshotProtectionIdentity,
        blobRouteIdentity: this.routeIdentity,
        sourceImagesSha256,
        databaseTrustSha256,
        blobSeal: this.originalBlobSeal
      });
      const publishedCut = structuredClone(this.document!);
      publishedCut.campaign!.sourceCutSha256 = sourceCutSha256;
      publishedCut.campaign!.sourceCutAuthorityEtag = sourceCutAuthorityEtag;
      await this.writeAuthority(publishedCut); // Contains the ALREADY observed image-root ETag, never its own future ETag.
      const cut: ColdOriginalSourceCut = Object.freeze({
        participant: 'azure-backend' as const,
        [coldSourceBrand]: true as const,
        selection: original.selection,
        authorityEtag: sourceCutAuthorityEtag,
        sourceImagesSha256,
        sourceCutSha256,
        databaseTrustSha256,
        images: Object.freeze(images),
        blobSeal: this.originalBlobSeal
      });
      this.sourceCuts.add(cut);
      return cut;
    });
    const actual = preparation.then(async (cut) => {
      try {
        await this.assertOriginalSource(cut);
        const result = await use(cut);
        await this.assertOriginalSource(cut);
        requireRecovery(
          this.active.size === 1 && this.requests.size === 0,
          'An original source borrower is still pending'
        );
        this.sourceCuts.delete(cut);
        for (const state of this.originalImages) await this.closeOriginalImage(state);
        return result;
      } catch (error) {
        return this.retainFailure(error);
      }
    });
    this.active.add(actual);

    return actual.then(
      (value) => {
        this.active.delete(actual);
        return value;
      },
      (error) => this.retainFailure(error)
    );
  }

  assertOriginalSource(cut: ColdOriginalSourceCut): Promise<void> {
    this.usable();
    requireRecovery(
      this.sourceScope &&
        this.sourceCuts.has(cut) &&
        this.originalSnapshots &&
        cut.selection === this.originalSnapshots.selection &&
        cut.blobSeal === this.originalBlobSeal,
      'Original active source loan required'
    );
    return this.serialize(async () => {
      requireRecovery(this.sourceCuts.has(cut), 'Original source loan has ended');
      requireRecovery(
        this.document?.campaign?.sourceCutSha256 === cut.sourceCutSha256 &&
          this.document.campaign.sourceCutAuthorityEtag === cut.authorityEtag &&
          this.document.campaign.sourceImagesSha256 === cut.sourceImagesSha256,
        'Original durable source cut changed'
      );
      await this.reobserveOriginalAuthority();
      requireRecovery(
        this.originalDatabaseTrustSha256() === cut.databaseTrustSha256,
        'Original cut database trust approval changed'
      );
      await this.assertOriginalSourceProtection(true);
      await this.assertOriginalSnapshotProtection();
      await this.assertOriginalBlobRoutes(this.enrollment);
      for (let index = 0; index < cut.images.length; index++) {
        const image = cut.images[index],
          state = this.originalImages[index];
        requireRecovery(
          state.image === image && state.file === image.file && !state.closeEntered && !state.first,
          'Original source image handle was replaced or closed'
        );
        await assertRecoveryDirectory(state.directory);
        await sameFile(image.file, state.original!);
        const reply = await this.snapshotGet('snapshotRead', image.snapshot.resourceId);
        const observed = readColdSnapshotObservation(
          reply,
          this.enrollment,
          cut.selection,
          this.enrollment.sourceDisks[index],
          image.snapshot.resourceId
        );
        requireRecovery(
          providerObject(reply.body.properties).diskState === 'Unattached' &&
            sameColdSnapshot(image.snapshot, observed),
          'Original source snapshot model changed after materialization'
        );
      }
    });
  }

  /** Independent A's actual local wall-clock observation, inside the same current approved source loan.
   * Clock synchronization/UTC accuracy is a separate operator/runtime qualification, never inferred from this hash. */

  captureOriginalSnapshots(input: RecoveryCurrentColdCaptureSelection): Promise<ColdOriginalSnapshots> {
    this.usable();
    requireRecovery(this.sourceScope, 'Archived/restore-only A cannot enter source snapshot capture');
    const selection = this.requireOriginalCaptureSelection(input);
    requireRecovery(
      selection.enrollmentSha256 === this.enrollmentSha256 &&
        selection.plan.purpose === 'capture' &&
        selection.planSha256 === input.planSha256,
      'Exact approved source capture selection required'
    );

    return this.serialize(async () => {
      requireRecovery(
        !this.originalSnapshots &&
          this.document?.sourcePhase === 'excluded' &&
          this.document.providerPending === null &&
          this.document.snapshots.length === 0 &&
          this.document.campaign?.operationId === selection.plan.operationId &&
          this.document.campaign.planSha256 === selection.planSha256 &&
          this.document.campaign.phase === 'excluded',
        'Original unused, fully excluded snapshot campaign required; no adoption or second capture'
      );
      await this.reobserveOriginalAuthority();
      await this.assertOriginalSourceProtection(true);
      this.assertOriginalImageCapacity();
      await this.assertOriginalSnapshotProtection();
      const entered = structuredClone(this.document);
      entered.campaign!.phase = 'capturing';
      await this.writeAuthority(entered);
      const originals: Readonly<ColdSnapshotObservation>[] = [];
      for (let index = 0; index < this.enrollment.sourceDisks.length; index++) {
        const disk = this.enrollment.sourceDisks[index];
        const original = await this.createOriginalSnapshot(selection, disk, index);
        requireRecovery(
          !originals.some(
            (row) => row.resourceId === original.resourceId || row.snapshotUniqueId === original.snapshotUniqueId
          ),
          'Born snapshots alias one another'
        );
        originals.push(Object.freeze(original));
      }
      requireColdOriginalImageCapacity(originals.map((row) => row.bytes));
      requireRecovery(
        originals.every(
          (row, index) => row.bytes === this.sourceDiskGeometry.get(this.enrollment.sourceDisks[index].resourceId)
        ),
        'Born snapshot geometry differs from the complete original pre-effect disk admission'
      );
      await this.assertOriginalSourceProtection(true);
      await this.assertOriginalSnapshotProtection();
      await this.reobserveOriginalAuthority();
      const completed = structuredClone(this.document!);
      requireRecovery(
        completed.providerPending === null &&
          completed.snapshots.length === originals.length &&
          recoveryDeploymentDigest(completed.snapshots) === recoveryDeploymentDigest(originals),
        'Original completed snapshot set changed'
      );
      completed.campaign!.phase = 'captured';
      completed.sourcePhase = 'captured';
      await this.writeAuthority(completed);
      const actual: ColdOriginalSnapshots = Object.freeze({
        [coldSnapshotsBrand]: true as const,
        selection,
        snapshots: Object.freeze(originals)
      });
      this.originalSnapshots = actual;
      return actual;
    });
  }

  /** A receipt with the same values cannot substitute for the same original owning campaign. */

  assertOriginalSnapshots(original: ColdOriginalSnapshots): Promise<void> {
    this.usable();
    requireRecovery(original === this.originalSnapshots, 'Original held snapshot campaign required');
    return this.serialize(async () => {
      await this.reobserveOriginalAuthority();
      await this.assertOriginalSourceProtection(true);
      await this.assertOriginalSnapshotProtection();
      for (let index = 0; index < original.snapshots.length; index++) {
        const expected = original.snapshots[index];
        const reply = await this.snapshotGet('snapshotRead', expected.resourceId);
        const observed = readColdSnapshotObservation(
          reply,
          this.enrollment,
          original.selection,
          this.enrollment.sourceDisks[index],
          expected.resourceId
        );
        requireRecovery(
          providerObject(reply.body.properties).diskState === 'Unattached' && sameColdSnapshot(expected, observed),
          'Original immutable snapshot identity/model changed'
        );
      }
    });
  }

  excludeOriginalSource(input: RecoveryCurrentColdCaptureSelection): Promise<
    Readonly<{
      operationId: string;
      planSha256: string;
      authorityEtag: string;
      protectionSha256: string;
    }>
  > {
    this.usable();
    requireRecovery(this.sourceScope, 'Archived/restore-only A cannot enter source capture exclusion');
    const selection = this.requireOriginalCaptureSelection(input);
    requireRecovery(
      selection.enrollmentSha256 === this.enrollmentSha256 &&
        selection.plan.purpose === 'capture' &&
        selection.planSha256 === input.planSha256 &&
        selection.enrollmentSha256 === input.enrollmentSha256,
      'Exact independent capture selection required before source exclusion'
    );

    return this.serialize(async () => {
      const document = this.document;
      requireRecovery(
        document &&
          this.etag &&
          document.campaign === null &&
          document.providerPending === null &&
          document.sourcePhase === 'sealed' &&
          document.pendingBlob.length === 0 &&
          this.originalBlob.size === 0 &&
          document.approvedPlans.some(
            (row) =>
              row.operationId === selection.plan.operationId &&
              row.purpose === 'capture' &&
              row.planSha256 === selection.planSha256
          ),
        'Original independently approved unused campaign and completed Blob seal required'
      );
      await this.reobserveOriginalAuthority();
      await this.assertOriginalBlobRoutes(this.enrollment);
      await this.assertOriginalSourceProtection(false);
      this.assertOriginalImageCapacity(); // Admit the complete footer-inclusive payload before deallocation/copy.
      const claimed = structuredClone(document);
      claimed.campaign = {
        operationId: selection.plan.operationId,
        planSha256: selection.planSha256,
        phase: 'fencing',
        sourceImagesSha256: null,
        sourceCutSha256: null,
        sourceCutAuthorityEtag: null
      };
      await this.writeAuthority(claimed); // Claim is permanent even if no subsequent provider object returns.
      await this.originalProviderMutation(
        'deallocate',
        this.enrollment.sourceVm.resourceId,
        'deallocate',
        COLD_VM_API_VERSION
      );
      await this.assertOriginalSourceProtection(true);
      for (const disk of this.enrollment.sourceDisks) {
        // Revoke any original source-disk read grant; never grant/export the mutable original.
        await this.originalProviderMutation(
          'revoke-original-access',
          disk.resourceId,
          'endGetAccess',
          COLD_COMPUTE_API_VERSION
        );
        await this.assertOriginalSourceProtection(true);
      }
      await this.assertOriginalBlobRoutes(this.enrollment);
      await this.reobserveOriginalAuthority();
      const excluded = structuredClone(this.document!);
      excluded.sourcePhase = 'excluded';
      requireRecovery(
        excluded.campaign?.operationId === selection.plan.operationId &&
          excluded.campaign.planSha256 === selection.planSha256,
        'Original campaign changed during exclusion'
      );
      excluded.campaign.phase = 'excluded';
      await this.writeAuthority(excluded);
      const observation = await this.assertOriginalSourceProtection(true);
      requireRecovery(this.etag, 'Positive original exclusion CAS response required');
      return Object.freeze({
        operationId: selection.plan.operationId,
        planSha256: selection.planSha256,
        authorityEtag: this.etag,
        protectionSha256: observation.observationsSha256
      });
    });
  }

  /** One permanent capture claim, followed only by the originally entered mutations and their reads. */

  beginOriginalBlobRequest(
    enrollmentId: string,
    generation: number,
    requestSha256: string,
    role: 'source' | 'recipient'
  ): Promise<ColdPendingBlobOperation> {
    this.usable();
    requireRecovery(role === 'source', 'Current capture supports only original SOURCE Blob requests');
    if (role === 'source') requireRecovery(!this.sealRequested, 'Original source Blob ingress is sealed');
    requireRecovery(enrollmentId === this.enrollment.normalIo.enrollmentId, 'Foreign normal-I/O enrollment');
    deploymentDigest(requestSha256);
    const original = Object.freeze({ id: randomUUID(), enrollmentId, generation, requestSha256, role });
    this.originalBlob.add(original); // Accepted operation identity before the first CAS await.
    return this.serialize(async () => {
      requireRecovery(
        this.document?.sourcePhase === 'open' && this.document.generation === generation,
        'Original account/generation no longer admits writes'
      );

      requireRecovery(this.document.pendingBlob.length < 32, 'Fixed pending Azure operations exhausted');
      const next = structuredClone(this.document);
      next.pendingBlob.push(original);
      await this.writeAuthority(next);
      return original;
    });
  }

  completeOriginalBlobRequest(original: ColdPendingBlobOperation, responseSha256: string): Promise<void> {
    this.usable();
    requireRecovery(this.originalBlob.has(original), 'Actual original accepted Blob operation required');
    deploymentDigest(responseSha256);
    return this.serialize(async () => {
      requireRecovery(this.document, 'Original authority is unavailable');
      const found = this.document.pendingBlob.find((row) => row.id === original.id);
      requireRecovery(
        found && recoveryDeploymentDigest(found) === recoveryDeploymentDigest(original),
        'Accepted Blob operation was replaced'
      );
      const next = structuredClone(this.document);
      next.pendingBlob = next.pendingBlob.filter((row) => row.id !== original.id);
      next.completedBlobSha256 = recoveryDeploymentDigest({
        previous: next.completedBlobSha256,
        original,
        responseSha256
      });
      await this.writeAuthority(next);
      this.originalBlob.delete(original);
    });
  }

  /** Current original A observation used only to preserve/derive SOURCE DENIAL at Writer startup.
   * This is not a new source/recipient write capability, enrollment or seal mutation. */

  sealOriginalBlobGeneration(enrollmentId: string, generation: number): Promise<ColdOriginalSourceCut['blobSeal']> {
    this.usable();
    requireRecovery(enrollmentId === this.enrollment.normalIo.enrollmentId, 'Foreign Blob seal');
    this.sealRequested = true; // Synchronous, before queued completion or any metadata await.
    return this.serialize(async () => {
      requireRecovery(
        this.document &&
          this.document.generation === generation &&
          this.document.pendingBlob.length === 0 &&
          this.originalBlob.size === 0 &&
          ['open', 'sealing'].includes(this.document.sourcePhase),
        'Actual accepted Blob operations remain pending'
      );
      const next = structuredClone(this.document);
      next.sourcePhase = 'sealed';
      await this.writeAuthority(next);
      requireRecovery(this.etag, 'Original seal acknowledgement required');
      const actual = Object.freeze({
        account: this.enrollment.blob.sourceAccount,
        generation,
        authorityEtag: this.etag,
        pendingCount: 0 as const
      });
      requireRecovery(this.originalBlobSeal === undefined, 'An original seal cannot be replaced');
      this.originalBlobSeal = actual;
      return actual;
    });
  }

  assertOriginalSourceDataLoan(cut: ColdOriginalSourceCut): void {
    this.usable();
    requireRecovery(
      this.sourceScope &&
        this.sourceCertificates.has('authority') &&
        this.sourceCuts.has(cut) &&
        cut.selection === this.originalSnapshots?.selection &&
        cut.blobSeal === this.originalBlobSeal &&
        this.document?.sourcePhase === 'captured' &&
        this.document.campaign?.sourceImagesSha256 === cut.sourceImagesSha256,
      'Original concrete certificate/source-image loan required for sealed-source data I/O'
    );
  }

  /** Only the actual explicitly enrolled A certificate is used. ARM grants are not Blob data grants:
   * the real List/Tags/conditional-Read responses must still satisfy the independent data-plane role. */

  originalSourceDataToken(
    cut: ColdOriginalSourceCut
  ): Promise<Readonly<{ token: string; expiresOnTimestamp: number }>> {
    this.assertOriginalSourceDataLoan(cut);
    return this.serialize(async () => {
      this.assertOriginalSourceDataLoan(cut);
      const actual = await this.useOriginalCertificate(
        this.certificate,
        'https://storage.azure.com/',
        (token, expiresOnTimestamp) => {
          requireRecovery(
            Number.isSafeInteger(expiresOnTimestamp) && expiresOnTimestamp > Date.now() + 30000,
            'Original actual source data token expiry required'
          );
          return Object.freeze({ token, expiresOnTimestamp });
        }
      );
      this.assertOriginalSourceDataLoan(cut);
      return actual;
    });
  }

  originalSourceDataCredentialSha256(cut: ColdOriginalSourceCut): string {
    this.assertOriginalSourceDataLoan(cut);
    const owner = this.certificate.original;
    return recoveryDeploymentDigest({
      tenantId: owner.tenantId,
      principalId: owner.principalId,
      clientId: owner.clientId,
      certificateSha256: owner.certificateSha256,
      originalFileSha256: owner.binding.sha256,
      dev: owner.binding.stat.dev.toString(),
      ino: owner.binding.stat.ino.toString(),
      size: owner.binding.stat.size.toString(),
      ctimeNs: owner.binding.stat.ctimeNs.toString()
    });
  }
  /** Read-only precondition for later cold restore work. This is NOT recipient admission or a target capability. */
}
const originalSourceRuntimeAssertion = RecoveryAzureColdControl.prototype.assertOriginalSourceRuntimeInput;
export function assertOriginalColdSourceRuntimeInput(control: RecoveryAzureColdControl) {
  requireRecovery(retainedColdControls.has(control), 'Actual original A Control required');
  return originalSourceRuntimeAssertion.call(control);
}
const originalSourceClassification = RecoveryAzureColdControl.prototype.classifyOriginalMachine;
export function classifyOriginalColdMachine(control: RecoveryAzureColdControl, machineId: string, nonce: string) {
  requireRecovery(retainedColdControls.has(control), 'Actual original A Control required');
  return originalSourceClassification.call(control, machineId, nonce);
}

export interface ColdSnapshotObservation {
  resourceId: string;
  sourceDiskResourceId: string;
  sourceDiskUniqueId: string;
  snapshotUniqueId: string;
  /** Compute Snapshot does not declare an ETag. Retain a returned header only, never invent one. */
  etag: string | null;
  created: string;
  immutableMetadataSha256: string;
  modelSha256: string;
  /** Virtual disk geometry, NOT the length of the exported VHD file. */
  bytes: number;
  generation: 'V1' | 'V2' | null;
  diskAccessId: string;
}

const coldSnapshotsBrand: unique symbol = Symbol('original-current-backend-snapshots');
export interface ColdOriginalSnapshots {
  readonly [coldSnapshotsBrand]: true;
  readonly selection: RecoveryCurrentColdCaptureSelection;
  readonly snapshots: readonly Readonly<ColdSnapshotObservation>[];
}

export interface ColdSourceImage {
  readonly snapshot: Readonly<ColdSnapshotObservation>;
  readonly file: FileHandle;
  readonly original: {
    dev: bigint;
    ino: bigint;
    size: bigint;
    ctimeNs: bigint;
    mtimeNs: bigint;
    mode: bigint;
    nlink: bigint;
    uid: bigint;
    gid: bigint;
  };
  readonly sha256: string;
  readonly bytes: number;
}

const coldSourceBrand: unique symbol = Symbol('original-current-backend-source-cut');
export interface ColdOriginalSourceCut {
  readonly participant: 'azure-backend';
  readonly [coldSourceBrand]: true;
  readonly selection: RecoveryCurrentColdCaptureSelection;
  readonly authorityEtag: string;
  readonly sourceImagesSha256: string;
  readonly sourceCutSha256: string;
  readonly databaseTrustSha256: string;
  readonly images: readonly ColdSourceImage[];
  readonly blobSeal: { account: string; generation: number; authorityEtag: string; pendingCount: 0 };
}

export interface ColdPendingBlobOperation {
  readonly id: string;
  readonly enrollmentId: string;
  readonly generation: number;
  readonly requestSha256: string;
  readonly role: 'source' | 'recipient';
}

export interface ColdBlobJournal {
  originalNormalIoBinding(role: 'source' | 'recipient'): {
    enrollmentId: string;
    generation: number;
    account: string;
    clientCertificateSha256: string;
  };
  originalBlobAddresses(account: string): readonly string[];
  /** Called before dispatch. A lost/rejected write acknowledgement is never permission to retry the request. */
  beginOriginalBlobRequest(
    enrollmentId: string,
    generation: number,
    requestSha256: string,
    role: 'source' | 'recipient'
  ): Promise<ColdPendingBlobOperation>;
  completeOriginalBlobRequest(original: ColdPendingBlobOperation, responseSha256: string): Promise<void>;
  sealOriginalBlobGeneration(
    enrollmentId: string,
    generation: number
  ): Promise<{
    account: string;
    generation: number;
    authorityEtag: string;
    pendingCount: 0;
  }>;
  assertOriginalBlobRoutes(enrollment: Readonly<RecoveryColdEnrollment>): Promise<void>;
}

export interface ColdDatabaseTrustApproval {
  version: 1;
  profile: 'trusted-source-authenticated-backup-v1';
  enrollmentSha256: string;
  sourceVmId: string;
  operatorApprovalSha256: string;
  toolProfileSha256: string;
  schemaProfileSha256: string;
  approvedRevision: number;
  state: 'trusted' | 'suspected-compromise' | 'revoked';
}
/** Shape/binding guard only. The actual protected document and current TLS/ETag are owned by Control. */

interface OriginalColdImage {
  readonly directory: RecoveryHeldDirectory;
  readonly name: string;
  readonly snapshot: Readonly<ColdSnapshotObservation>;
  opening?: Promise<FileHandle>;
  file?: FileHandle;
  original?: BigIntStats;
  closeEntered: boolean;
  closePromise?: Promise<void>;
  closeReturned: boolean;
  first?: { actual: unknown };
  download?: OriginalColdHttpCall;
  pendingWrite?: Promise<void>;
  image?: ColdSourceImage;
}

interface CurrentCaptureAuthorityDocument {
  version: 2;
  profile: 'gaia-source-configuration-enrolled-authority-v2';
  sourceConfigurationEnrollment: Readonly<ColdSourceConfigurationEnrollmentLineage>;
  enrollmentSha256: string;
  enrollmentRevision: number;
  sequence: number;
  generation: number;
  sourcePhase: 'open' | 'sealing' | 'sealed' | 'excluded' | 'captured' | 'retired';
  databaseTrust: ColdDatabaseTrustApproval;
  pendingBlob: ColdPendingBlobOperation[];
  completedBlobSha256: string;
  approvedPlans: { operationId: string; purpose: 'capture'; planSha256: string }[];
  campaign: null | {
    operationId: string;
    planSha256: string;
    phase: string;
    sourceImagesSha256: string | null;
    sourceCutSha256: string | null;
    sourceCutAuthorityEtag: string | null;
  };
  providerPending: null | {
    action: 'deallocate' | 'revoke-original-access' | 'snapshot' | 'snapshot-read' | 'snapshot-revoke';
    resourceId: string;
    requestId: string;
    operationUrl: string | null;
  };
  snapshots: ColdSnapshotObservation[];
  admitted: null;
  machineRegistry: {
    principals: { machineId: string; principal: ReturnType<typeof ColdSourceActiveMachinePrincipalSchema.parse> }[];
    administrationIds: string[];
  };
}

function parseCurrentCaptureAuthority(
  raw: Buffer,
  enrollment: Readonly<RecoveryColdEnrollment>
): CurrentCaptureAuthorityDocument {
  const parsed = originalCurrentColdAuthorityRecord(raw, recoveryDeploymentDigest(enrollment)),
    v = parsed.value;
  requireRecovery(
    v.version === 2 && v.enrollmentRevision === enrollment.revision && v.admitted === null,
    'Only original FIRST source-v2 is mutable in current capture'
  );
  parseColdSourceConfigurationEnrollmentLineage(v.sourceConfigurationEnrollment);
  requireColdDatabaseTrustApproval(v.databaseTrust, {
    enrollmentSha256: parsed.enrollmentSha256,
    sourceVmId: enrollment.sourceVm.vmId,
    operatorApprovalSha256: enrollment.operatorApprovalSha256,
    toolProfileSha256: enrollment.trustedObserver.toolProfileSha256,
    schemaProfileSha256: enrollment.trustedObserver.schemaProfileSha256,
    currentRevision: parsed.sequence
  });
  const principals = deploymentRecord(v.machineRegistry, ['principals', 'administrationIds']);
  const ids = new Set<string>(),
    keys = new Set<string>();
  for (const input of providerArray(principals.principals, 64)) {
    const row = deploymentRecord(input, ['machineId', 'principal']),
      id = deploymentUuid(row.machineId),
      principal = ColdSourceActiveMachinePrincipalSchema.parse(row.principal);
    requireRecovery(
      !ids.has(id) &&
        !keys.has(principal.machinePublicKeySha256) &&
        principal.currentPrincipalRevision <= parsed.sequence &&
        JSON.stringify(principal) === JSON.stringify(row.principal),
      'Complete unique unchanged source registry required'
    );
    ids.add(id);
    keys.add(principal.machinePublicKeySha256);
  }
  const admin = providerArray(principals.administrationIds, 256).map(deploymentUuid);
  requireRecovery(new Set(admin).size === admin.length, 'Duplicate original administrator');
  const pending = providerArray(v.pendingBlob, 32),
    pendingIds = new Set<string>();
  for (const input of pending) {
    const row = deploymentRecord(input, ['id', 'enrollmentId', 'generation', 'requestSha256', 'role']);
    const id = deploymentUuid(row.id);
    requireRecovery(
      !pendingIds.has(id) &&
        row.role === 'source' &&
        row.enrollmentId === enrollment.normalIo.enrollmentId &&
        Number.isSafeInteger(row.generation) &&
        row.generation === v.generation,
      'Only unique original source pending calls'
    );
    deploymentDigest(row.requestSha256);
    pendingIds.add(id);
  }
  const approved = providerArray(v.approvedPlans, 1);
  for (const input of approved) {
    const row = deploymentRecord(input, ['operationId', 'purpose', 'planSha256']);
    deploymentUuid(row.operationId);
    deploymentDigest(row.planSha256);
    requireRecovery(row.purpose === 'capture', 'Current capture cannot approve or adopt a restore');
  }
  const snapshots = providerArray(v.snapshots, 64),
    snapshotIds = new Set<string>();
  for (const input of snapshots) {
    const row = deploymentRecord(input, [
      'resourceId',
      'sourceDiskResourceId',
      'sourceDiskUniqueId',
      'snapshotUniqueId',
      'etag',
      'created',
      'immutableMetadataSha256',
      'modelSha256',
      'bytes',
      'generation',
      'diskAccessId'
    ]);
    requireRecovery(
      typeof row.resourceId === 'string' &&
        !snapshotIds.has(row.resourceId) &&
        enrollment.sourceDisks.some(
          (d) => d.resourceId === row.sourceDiskResourceId && d.uniqueId === row.sourceDiskUniqueId
        ) &&
        row.diskAccessId === enrollment.diskAccess,
      'Original complete snapshot association differs'
    );
    snapshotIds.add(row.resourceId);
    deploymentUuid(row.snapshotUniqueId);
    deploymentDigest(row.immutableMetadataSha256);
    deploymentDigest(row.modelSha256);
    if (row.etag !== null) strongEtag(row.etag);
    requireRecovery(
      (row.generation === null || row.generation === 'V1' || row.generation === 'V2') &&
        Number.isSafeInteger(row.bytes) &&
        Number(row.bytes) > 0 &&
        Number(row.bytes) <= 2 ** 40 &&
        typeof row.created === 'string' &&
        Number.isFinite(Date.parse(row.created)),
      'Original snapshot identity/geometry differs'
    );
  }
  if (v.campaign !== null) {
    const row = deploymentRecord(v.campaign, [
      'operationId',
      'planSha256',
      'phase',
      'sourceImagesSha256',
      'sourceCutSha256',
      'sourceCutAuthorityEtag'
    ]);
    deploymentUuid(row.operationId);
    deploymentDigest(row.planSha256);
    requireRecovery(
      ['fencing', 'excluded', 'capturing', 'captured'].includes(String(row.phase)),
      'Only original capture phases are available'
    );
    if (row.sourceImagesSha256 !== null) deploymentDigest(row.sourceImagesSha256);
    requireRecovery(
      (row.sourceCutSha256 === null) === (row.sourceCutAuthorityEtag === null),
      'Incomplete original source cut'
    );
    if (row.sourceCutSha256 !== null) {
      deploymentDigest(row.sourceCutSha256);
      strongEtag(row.sourceCutAuthorityEtag);
    }
  }
  if (v.providerPending !== null) {
    const row = deploymentRecord(v.providerPending, ['action', 'resourceId', 'requestId', 'operationUrl']);
    deploymentUuid(row.requestId);
    requireRecovery(
      ['deallocate', 'revoke-original-access', 'snapshot', 'snapshot-read', 'snapshot-revoke'].includes(
        String(row.action)
      ) &&
        typeof row.resourceId === 'string' &&
        row.resourceId.startsWith('/subscriptions/') &&
        !/[?#\\]/.test(row.resourceId),
      'Exact original pending provider mutation'
    );
    if (row.operationUrl !== null) {
      requireRecovery(typeof row.operationUrl === 'string', 'Original provider URL required');
      const url = new URL(row.operationUrl);
      requireRecovery(
        url.origin === 'https://management.azure.com' && !url.username && !url.password && !url.hash,
        'Foreign provider operation'
      );
    }
  }

  return structuredClone(v) as unknown as CurrentCaptureAuthorityDocument;
}

export function requireColdDatabaseTrustApproval(
  input: unknown,
  expected: Readonly<{
    enrollmentSha256: string;
    sourceVmId: string;
    operatorApprovalSha256: string;
    toolProfileSha256: string;
    schemaProfileSha256: string;
    currentRevision: number;
  }>
): string {
  const row = deploymentRecord(input, [
    'version',
    'profile',
    'enrollmentSha256',
    'sourceVmId',
    'operatorApprovalSha256',
    'toolProfileSha256',
    'schemaProfileSha256',
    'approvedRevision',
    'state'
  ]);
  requireRecovery(
    row.version === 1 &&
      row.profile === 'trusted-source-authenticated-backup-v1' &&
      row.state === 'trusted' &&
      row.enrollmentSha256 === expected.enrollmentSha256 &&
      row.sourceVmId === expected.sourceVmId &&
      row.operatorApprovalSha256 === expected.operatorApprovalSha256 &&
      row.toolProfileSha256 === expected.toolProfileSha256 &&
      row.schemaProfileSha256 === expected.schemaProfileSha256 &&
      Number.isSafeInteger(row.approvedRevision) &&
      (row.approvedRevision as number) > 0 &&
      (row.approvedRevision as number) <= expected.currentRevision,
    'Current independent operator/A database trust approval differs or source is suspected/revoked'
  );
  for (const name of ['enrollmentSha256', 'operatorApprovalSha256', 'toolProfileSha256', 'schemaProfileSha256'])
    deploymentDigest(row[name]);
  deploymentUuid(row.sourceVmId);

  return recoveryDeploymentDigest(row);
}

function providerArray(input: unknown, maximum: number): unknown[] {
  requireRecovery(Array.isArray(input) && input.length <= maximum, 'Complete bounded provider array required');
  return input;
}

function emptyProviderArray(input: unknown): boolean {
  return input === undefined || (Array.isArray(input) && input.length === 0);
}

function enabledPolicy(input: unknown): boolean {
  return input !== undefined && providerObject(input).enabled === true;
}

function privateIpv4(input: string): boolean {
  const parts = input.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function sameColdSnapshot(
  original: Readonly<ColdSnapshotObservation>,
  actual: Readonly<ColdSnapshotObservation>
): boolean {
  // Each raw model has its own actual SHA. JSON whitespace/order and the documented read-grant state
  // are not immutable disk identities. Every other provider model field enters this complete hash.
  return (
    original.immutableMetadataSha256 === actual.immutableMetadataSha256 &&
    original.resourceId === actual.resourceId &&
    original.snapshotUniqueId === actual.snapshotUniqueId &&
    original.sourceDiskResourceId === actual.sourceDiskResourceId &&
    original.sourceDiskUniqueId === actual.sourceDiskUniqueId &&
    original.created === actual.created &&
    original.bytes === actual.bytes &&
    original.generation === actual.generation &&
    original.diskAccessId === actual.diskAccessId
  );
}

/** Decode only an original returned Read SAS. This function alone grants no network/campaign authority. */

export function readColdSnapshotObservation(
  input: {
    body: Readonly<Record<string, unknown>>;
    result: { headers: Readonly<Record<string, string>>; bytes: Buffer };
  },
  enrollment: Readonly<
    Pick<RecoveryColdEnrollment, 'sourceDisks' | 'captureResourceGroup' | 'location' | 'diskAccess'>
  >,
  selection: Pick<RecoveryCurrentColdCaptureSelection, 'enrollmentSha256'> & {
    readonly plan: Pick<RecoveryCurrentColdCaptureSelection['plan'], 'operationId'>;
  },
  source: RecoveryColdEnrollment['sourceDisks'][number],
  id: string
): ColdSnapshotObservation {
  const ordinal = enrollment.sourceDisks.findIndex(
    (row) => row.resourceId === source.resourceId && row.uniqueId === source.uniqueId
  );
  requireRecovery(
    ordinal >= 0 &&
      id ===
        enrollment.captureResourceGroup +
          '/providers/Microsoft.Compute/snapshots/gaia-' +
          selection.plan.operationId.replaceAll('-', '') +
          '-' +
          ordinal.toString().padStart(2, '0'),
    'Snapshot is outside its exact original source/campaign slot'
  );
  const value = input.body,
    p = providerObject(value.properties),
    creation = providerObject(p.creationData);
  const tags = deploymentRecord(value.tags, ['gaiaEnrollmentSha256', 'gaiaOperationId']);
  requireRecovery(
    value.id === id &&
      value.type === 'Microsoft.Compute/snapshots' &&
      value.location === enrollment.location &&
      tags.gaiaEnrollmentSha256 === selection.enrollmentSha256 &&
      tags.gaiaOperationId === selection.plan.operationId,
    'Born snapshot scope/campaign differs'
  );
  requireRecovery(
    p.provisioningState === 'Succeeded' &&
      p.incremental === false &&
      creation.createOption === 'Copy' &&
      creation.sourceResourceId === source.resourceId &&
      creation.sourceUniqueId === source.uniqueId &&
      p.networkAccessPolicy === 'AllowPrivate' &&
      p.publicNetworkAccess === 'Disabled' &&
      p.diskAccessId === enrollment.diskAccess &&
      p.dataAccessAuthMode === 'None' &&
      (value.managedBy === undefined || value.managedBy === null) &&
      emptyProviderArray(value.managedByExtended) &&
      p.securityProfile === undefined &&
      (p.diskState === 'Unattached' || p.diskState === 'ActiveSAS'),
    'Original immutable snapshot Copy/profile differs'
  );
  const encryption = providerObject(p.encryption);
  requireRecovery(
    encryption.type === 'EncryptionAtRestWithPlatformKey' &&
      !encryption.diskEncryptionSetId &&
      (p.encryptionSettingsCollection === undefined ||
        providerObject(p.encryptionSettingsCollection).enabled === false) &&
      providerObject(value.sku).name === 'Standard_LRS',
    'Unsupported snapshot encryption/storage profile'
  );
  const snapshotUniqueId = deploymentUuid(p.uniqueId);
  requireRecovery(
    snapshotUniqueId !== source.uniqueId &&
      Number.isSafeInteger(p.diskSizeBytes) &&
      (p.diskSizeBytes as number) > 0 &&
      (p.diskSizeBytes as number) <= 2 ** 40 &&
      (p.diskSizeBytes as number) % 512 === 0,
    'Actual snapshot birth identity/geometry required'
  );
  requireRecovery(
    typeof p.timeCreated === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/.test(p.timeCreated) &&
      Number.isFinite(Date.parse(p.timeCreated)),
    'Actual snapshot creation time required'
  );
  requireRecovery(
    source.os
      ? (p.osType === 'Windows' || p.osType === 'Linux') && (p.hyperVGeneration === 'V1' || p.hyperVGeneration === 'V2')
      : p.osType === undefined && p.hyperVGeneration === undefined,
    'Original OS/data snapshot association differs'
  );
  const generation = (p.hyperVGeneration ?? null) as ColdSnapshotObservation['generation'];
  const etag = input.result.headers.etag === undefined ? null : originalStrongEtag(input.result.headers.etag);
  requireRecovery(
    input.result.bytes.length > 0 &&
      input.result.bytes.length <= 1024 * 1024 &&
      recoveryDeploymentDigest(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input.result.bytes))) ===
        recoveryDeploymentDigest(value),
    'Original complete response bytes/model disagree'
  );
  // Preserve ALL provider model fields. Only the documented read-export state changes while
  // the same snapshot is granted/revoked; it never supplies birth or content authority.
  const immutableModel = structuredClone(value);
  delete (immutableModel.properties as Record<string, unknown>).diskState;
  const immutableMetadataSha256 = recoveryDeploymentDigest(immutableModel);
  const modelSha256 = createHash('sha256').update(input.result.bytes).digest('hex');

  return {
    resourceId: id,
    sourceDiskResourceId: source.resourceId,
    sourceDiskUniqueId: source.uniqueId,
    snapshotUniqueId,
    etag,
    created: p.timeCreated,
    immutableMetadataSha256,
    modelSha256,
    bytes: p.diskSizeBytes as number,
    generation,
    diskAccessId: enrollment.diskAccess
  };
}

export function requireColdOriginalImageCapacity(geometries: readonly unknown[]): number {
  requireRecovery(geometries.length > 0 && geometries.length <= 64, 'Complete bounded original disk set required');
  let total = 0;
  for (const geometry of geometries) {
    requireRecovery(
      typeof geometry === 'number' &&
        Number.isSafeInteger(geometry) &&
        geometry > 0 &&
        geometry <= 2 ** 40 &&
        geometry % 512 === 0,
      'Actual fixed-VHD source geometry required'
    );
    total += geometry + 512;
    requireRecovery(
      Number.isSafeInteger(total) && total <= 2 ** 40,
      'Complete original footer-inclusive native payload exceeds one TiB'
    );
  }
  return total;
}

/** Closed data matching only. Authority callers must independently own the current A read and protected original
 * acknowledgement. No receipt/parser return value alone grants admission or repairs an uncertain old call. */

export function assertColdFixedVhdFooter(footer: Buffer, diskBytes: number, fileBytes: number): void {
  requireRecovery(
    Buffer.isBuffer(footer) &&
      footer.length === 512 &&
      footer.subarray(0, 8).toString('ascii') === 'conectix' &&
      footer.readUInt32BE(8) === 2 &&
      footer.readUInt32BE(12) === 0x00010000 &&
      footer.readBigUInt64BE(16) === 0xffffffffffffffffn &&
      footer.readUInt32BE(60) === 2,
    'Supported actual fixed VHD footer required; no invented disk/file identity equality'
  );
  requireRecovery(
    Number.isSafeInteger(diskBytes) &&
      diskBytes > 0 &&
      diskBytes <= 2 ** 40 &&
      diskBytes % 512 === 0 &&
      footer.readBigUInt64BE(48) === BigInt(diskBytes) &&
      fileBytes === diskBytes + footer.length &&
      footer.subarray(68, 84).some((value) => value !== 0),
    'Original provider geometry and actual VHD length/birth disagree'
  );
  let sum = 0;
  for (let index = 0; index < footer.length; index++) if (index < 64 || index >= 68) sum = (sum + footer[index]) >>> 0;
  requireRecovery(footer.readUInt32BE(64) === ~sum >>> 0, 'Original VHD footer checksum refused');
}

function coldImageStatRecord(original: ColdSourceImage['original']) {
  return Object.fromEntries(
    (['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'nlink', 'uid', 'gid'] as const).map((field) => [
      field,
      original[field].toString()
    ])
  );
}

async function hashColdOriginalImage(file: FileHandle, original: BigIntStats): Promise<string> {
  requireRecovery(
    original.size > 512n && original.size <= BigInt(2 ** 40 + 512),
    'Bounded original fixed VHD required'
  );
  await sameFile(file, original);
  const hash = createHash('sha256'),
    bytes = Buffer.alloc(32768);
  let position = 0;
  while (position < Number(original.size)) {
    const result = await file.read(bytes, 0, Math.min(bytes.length, Number(original.size) - position), position);
    requireRecovery(result.bytesRead > 0, 'Original image readback ended early');
    hash.update(bytes.subarray(0, result.bytesRead));
    position += result.bytesRead;
  }
  const eof = await file.read(bytes, 0, 1, position);
  requireRecovery(eof.bytesRead === 0, 'Original image readback exceeds its closed length');
  await sameFile(file, original);
  return hash.digest('hex');
}

/** Exact immutable Copy lineage. The Snapshot API's geometry is independent of export length. */

export function originalSnapshotReadUrl(input: string, now = Date.now()): URL {
  requireRecovery(
    typeof input === 'string' && input.length > 0 && input.length <= 8192,
    'Bounded original snapshot URI required'
  );
  const url = new URL(input);
  requireRecovery(
    url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.blob\.storage\.azure\.net$/.test(url.hostname) &&
      url.pathname.length > 1 &&
      url.pathname.length <= 4096 &&
      !/%(?:2f|5c|00)/i.test(url.pathname),
    'Unsupported original private snapshot endpoint; no public/caller fallback'
  );
  const seen = new Set<string>();
  for (const [key] of url.searchParams) {
    requireRecovery(!seen.has(key), 'Duplicate original SAS parameter');
    seen.add(key);
  }
  requireRecovery(
    url.searchParams.get('sp') === 'r' &&
      url.searchParams.get('sr') === 'b' &&
      (url.searchParams.get('spr') === null || url.searchParams.get('spr') === 'https') &&
      /^[A-Za-z0-9+/=]{16,512}$/.test(url.searchParams.get('sig') ?? '') &&
      /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('sv') ?? '') &&
      !['comp', 'restype', 'snapshot', 'versionid', 'blockid', 'rsce', 'rsct', 'rscc', 'rscd', 'rscl'].some((key) =>
        seen.has(key)
      ),
    'Actual read-only original Blob SAS required'
  );
  const expires = Date.parse(url.searchParams.get('se') ?? '');
  requireRecovery(
    Number.isFinite(now) && Number.isFinite(expires) && expires > now && expires <= now + 86500000,
    'Original bounded read grant is expired or outside its admitted lifetime'
  );

  return url;
}

const originalSourceAssertion = RecoveryAzureColdControl.prototype.assertOriginalSource;
export async function assertOriginalColdSourceControl(
  control: RecoveryAzureColdControl,
  cut: ColdOriginalSourceCut
): Promise<void> {
  requireRecovery(retainedColdControls.has(control), 'Same genuine original A source owner required before methods');
  await originalSourceAssertion.call(control, cut);
}
const originalSourceIngress = RecoveryAzureColdControl.prototype.observeOriginalColdWriterSourceIngress;
export function readOriginalColdWriterSourceIngress(control: RecoveryAzureColdControl) {
  requireRecovery(retainedColdControls.has(control), 'Same genuine original A writer owner required before methods');
  return originalSourceIngress.call(control);
}
