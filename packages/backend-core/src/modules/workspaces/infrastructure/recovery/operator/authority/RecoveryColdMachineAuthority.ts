import type { RecoveryOriginalCurrentColdInputs } from '../deployment/RecoveryDeploymentHost.js';
import {
  COLD_CURRENT_NATIVE_QUERY_PATH,
  COLD_CURRENT_NATIVE_QUERY_BYTES,
  parseColdCurrentNativeCompletionQueryBytes,
  ColdCurrentNativeCompletionReplySchema
} from '@gaia-framework/workspace-machine-protocol';

import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  X509Certificate,
  randomBytes,
  type KeyObject
} from 'node:crypto';
import type { TLSSocket, SecureContextOptions } from 'node:tls';
import type { FileHandle } from 'node:fs/promises';
import { isIP } from 'node:net';
import {
  assertBoundPrivateFile,
  assertRecoveryDirectory,
  type RecoveryBoundFile,
  type RecoveryHeldDirectory
} from '../bundle/RecoveryPrivateFiles.js';
import {
  parseRecoveryColdIssuerBootstrapEnrollmentV2,
  recoveryDeploymentDigest,
  type RecoveryColdIssuerBootstrapEnrollmentV2
} from '../deployment/RecoveryDeploymentPlan.js';
import {
  RecoveryCatalogFiles,
  type RecoveryColdSourceEnrollmentCompletion,
  type RecoveryColdConfigurationUploadCustody
} from '../catalog/RecoveryCatalogFiles.js';
import {
  parseBackendConfigurationObservationRecord,
  type BackendConfigurationObservationRecord
} from '../../../../../../config/config.js';
import {
  COLD_MACHINE_FRAME_BYTES,
  parseColdSourceRuntimeEnrollmentRequest,
  type ColdSourceRuntimeEnrollmentRequest,
  ColdSourceRuntimeEnrollmentResponseSchema,
  ColdSourceConfigurationChallengeRequestV2Schema,
  ColdSourceConfigurationChallengeV2Schema,
  ColdSourceConfigurationActiveV2Schema,
  ColdSourceConfigurationUploadRequestV2Schema,
  coldSourceExecutionContextBytes,
  coldConfigurationIssuerV2Bytes,
  type ColdSourceExecutionContext,
  type ColdConfigurationIssuerPayloadV2
} from '@gaia-framework/workspace-machine-protocol';
import {
  originalColdSourceEnrollmentAcknowledgement,
  assertOriginalColdSourceEnrollmentResult,
  type RecoveryOriginalColdSourceEnrollmentResult,
  assertOriginalColdSourceRuntimeInput,
  classifyOriginalColdMachine,
  RecoveryAzureColdControl
} from '../azure/RecoveryAzureColdControl.js';

export interface ColdMachineIssuerListen {
  readonly address: string;
  readonly tls: Pick<SecureContextOptions, 'ca' | 'cert' | 'key' | 'passphrase'>;
}
export interface ColdMachineOriginalIssuerKey {
  readonly file: FileHandle;
  readonly binding: RecoveryBoundFile;
}
interface OriginalIssuerCall {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly socket: TLSSocket;
  readonly changed: Array<() => void>;
  requestEnded: boolean;
  requestClosed: boolean;
  responseFinished: boolean;
  responseClosed: boolean;
  socketClosed: boolean;
  controlEntered: boolean;
  controlReturned: boolean;
  cancelEntered: boolean;
  first?: { actual: unknown };
  cleanupError?: { actual: unknown };
  complete: Promise<void>;
}

function issuerRequire(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
const issuers = new Set<RecoveryColdMachineAuthority>();

export interface RecoveryOriginalColdConfigurationUpload {
  readonly kind: 'original-nonadmitting-source-configuration-upload';
  readonly bootstrap: Readonly<RecoveryColdIssuerBootstrapEnrollmentV2>;
  readonly record: Readonly<BackendConfigurationObservationRecord>;
  readonly custody: Readonly<RecoveryColdConfigurationUploadCustody>;
  readonly executionContext: Readonly<ColdSourceExecutionContext>;
}
interface BootstrapIssuerCall extends OriginalIssuerCall {
  readonly parts: Buffer[];
  bytes: number;
  rawBody?: Buffer;
  peerSha256?: string;
  peerRaw?: Buffer;
  actualCatalog?: Promise<unknown>;
  attemptClaim?: Readonly<{ path: string; sha256: string }>;
}
interface OriginalBootstrapUpload {
  readonly owner: RecoveryColdMachineBootstrapAuthority;
  readonly call: BootstrapIssuerCall;
  readonly loan: RecoveryOriginalColdConfigurationUpload;
  readonly rawRecordSha256: string;
  consumerEntered: boolean;
  consumerSettled: boolean;
  consumerActual?: Promise<unknown>;
  live: boolean;
}
/** Original independently authenticated admin REQUEST custody, not materialization/A mutation
 * authority or an ACTIVE result. Host must still hold/verify the actual independent qualification. */
export interface RecoveryOriginalColdSourceEnrollmentAdministration {
  readonly kind: 'original-source-enrollment-administration-request';
  readonly bootstrap: Readonly<RecoveryColdIssuerBootstrapEnrollmentV2>;
  readonly upload: RecoveryOriginalColdConfigurationUpload;
  readonly request: Readonly<ColdSourceRuntimeEnrollmentRequest>;
  readonly peerCertificateSha256: string;
  readonly requestBodySha256: string;
  readonly originalAttemptClaim: Readonly<{ path: string; sha256: string }>;
}

/** Actual one-use state used by every genuine admin below. A separately constructed owner is
 * DATA only: exported effect helpers first require the private original TLS/admin WeakMap entry. */
export class RecoveryColdSourceEnrollmentEffects {
  private readonly entered = new Set<'input' | 'pending' | 'materialization' | 'activation'>();
  private closed = false;

  assertAvailable(): void {
    issuerRequire(!this.closed, 'Original administration effects are revoked');
  }

  claim(phase: 'input' | 'pending' | 'materialization' | 'activation'): void {
    this.assertAvailable();
    const order = ['input', 'pending', 'materialization', 'activation'] as const,
      index = order.indexOf(phase);
    issuerRequire(
      index >= 0 && !this.entered.has(phase) && (index === 0 || this.entered.has(order[index - 1])),
      'Original source enrollment effect is one-use and requires its actual predecessor'
    );
    this.entered.add(phase);
  }

  closeEffects(): void {
    this.closed = true;
  }

  observation(): Readonly<{ closed: boolean; entered: readonly string[] }> {
    return Object.freeze({ closed: this.closed, entered: Object.freeze([...this.entered]) });
  }
}
interface OriginalBootstrapAdministration {
  readonly owner: RecoveryColdMachineBootstrapAuthority;
  readonly call: BootstrapIssuerCall;
  readonly upload: OriginalBootstrapUpload;
  readonly loan: RecoveryOriginalColdSourceEnrollmentAdministration;
  readonly response: Promise<Buffer>;
  readonly resolveResponse: (bytes: Buffer) => void;
  consumerEntered: boolean;
  consumerSettled: boolean;
  consumerActual?: Promise<unknown>;
  readonly effects: RecoveryColdSourceEnrollmentEffects;
  httpSettled: boolean;
  live: boolean;
  completionEntered?: boolean;
  completionActual?: Promise<RecoveryOriginalColdSourceEnrollmentCompletion>;
  completion?: RecoveryOriginalColdSourceEnrollmentCompletion;
  responseBytes?: Buffer;
}
interface OriginalBootstrapActiveCandidate {
  readonly control: RecoveryAzureColdControl;
  readonly sourceRuntimeSha256: string;
  readonly sourceRuntimeFile: FileHandle;
  readonly sourceRuntimeBinding: RecoveryBoundFile;
  originalSourceEnrollmentEntered: boolean;
  originalSourceEnrollmentSettled: boolean;
  originalSourceEnrollmentActual?: Promise<unknown>;
}
interface OriginalBootstrapTransport {
  readonly owner: RecoveryColdMachineBootstrapAuthority;
  readonly enrollment: Readonly<RecoveryColdIssuerBootstrapEnrollmentV2>;
  readonly catalog: RecoveryCatalogFiles;
  catalogDirectory?: RecoveryHeldDirectory;
  readonly originalKey: ColdMachineOriginalIssuerKey;
  readonly listen: ColdMachineIssuerListen;
  readonly calls: Set<BootstrapIssuerCall>;
  readonly accepted: Promise<RecoveryOriginalColdConfigurationUpload>;
  resolveAccepted?: (loan: RecoveryOriginalColdConfigurationUpload) => void;
  phase: 'nonadmitting' | 'activating' | 'active';
  server?: https.Server;
  key?: KeyObject;
  challenge?: ReturnType<typeof ColdSourceConfigurationChallengeV2Schema.parse>;
  challengeEntered: boolean;
  uploadEntered: boolean;
  upload?: OriginalBootstrapUpload;
  candidate?: OriginalBootstrapActiveCandidate;
  activeOwner?: RecoveryColdMachineAuthority;
  readonly acceptedAdministration: Promise<RecoveryOriginalColdSourceEnrollmentAdministration>;
  resolveAdministration?: (loan: RecoveryOriginalColdSourceEnrollmentAdministration) => void;
  administrationEntered?: boolean;
  administration?: OriginalBootstrapAdministration;
  challengeCall?: BootstrapIssuerCall;
  activeConstructionEntered?: boolean;
  activationEntered?: boolean;
  activationCommitEntered?: boolean;
  consumerEntered?: boolean;
  consumerActual?: Promise<unknown>;
  preparationActual?: Promise<void>;
  activationActual?: Promise<RecoveryColdMachineAuthority>;
  releaseKeeper?: () => void;
  activationPayload?: ReturnType<typeof ColdSourceConfigurationActiveV2Schema.parse>;
  readonly changed: Array<() => void>;
  readonly queued: Set<OriginalBootstrapQueuedIngress>;
  readonly rejectedUpgrades: Set<OriginalBootstrapRejectedUpgrade>;
  runtimeReads: Promise<unknown>[];
  runtimeBytes?: Buffer;
  closeEntered?: boolean;
  closeReturned?: boolean;
  closeActual?: Promise<void>;
  first?: { actual: unknown };
}
const originalBootstrapTransports = new WeakMap<RecoveryColdMachineBootstrapAuthority, OriginalBootstrapTransport>();
const originalBootstrapUploads = new WeakMap<RecoveryOriginalColdConfigurationUpload, OriginalBootstrapUpload>();
const originalBootstrapAdministrations = new WeakMap<
  RecoveryOriginalColdSourceEnrollmentAdministration,
  OriginalBootstrapAdministration
>();
const originalCatalogDirectoryLoan = RecoveryCatalogFiles.prototype.withOriginalHeldDirectory;
const originalAttemptClaim = RecoveryCatalogFiles.prototype.appendOriginalColdBootstrapAttemptClaim;
const originalChallengeAppend = RecoveryCatalogFiles.prototype.appendOriginalColdConfigurationChallenge;
const originalUploadAppend = RecoveryCatalogFiles.prototype.appendOriginalColdConfigurationUpload;
const originalSourceCompletionAppend = RecoveryCatalogFiles.prototype.appendOriginalColdSourceEnrollmentCompletion;

/** Distinct NON-ADMITTING owner. No Control, Blob grant, source cut, target, credential/head or
 * Run capability exists in this constructor. ACTIVE promotion requires a real approved runtime FD
 * and the actual independent current-A owner on this SAME retained listener; never a mode boolean. */
export class RecoveryColdMachineBootstrapAuthority {
  private readonly original: OriginalBootstrapTransport;
  private readonly keeper: ReturnType<typeof setInterval>;

  private constructor(
    input: unknown,
    originalKey: ColdMachineOriginalIssuerKey,
    listen: ColdMachineIssuerListen,
    private readonly catalog: RecoveryCatalogFiles
  ) {
    const enrollment = parseRecoveryColdIssuerBootstrapEnrollmentV2(input);
    issuerRequire(catalog instanceof RecoveryCatalogFiles, 'Actual independent private Catalog required');
    issuerRequire(
      isIP(listen.address) === 4 &&
        enrollment.currentIssuer.addresses.includes(listen.address) &&
        listen.tls.ca &&
        listen.tls.key &&
        (typeof listen.tls.cert === 'string' || Buffer.isBuffer(listen.tls.cert)),
      'Explicit original bootstrap TLS/interface required'
    );
    const certificate = new X509Certificate(listen.tls.cert);
    issuerRequire(
      createHash('sha256').update(certificate.raw).digest('hex') === enrollment.currentIssuer.serverCertificateSha256,
      'Actual original bootstrap server certificate differs'
    );
    if (enrollment.version === 2)
      issuerRequire(
        createHash('sha256')
          .update(certificate.publicKey.export({ format: 'der', type: 'spki' }))
          .digest('hex') === enrollment.keyDomains.server.spkiSha256,
        'Original bootstrap server key domain differs'
      );
    let resolveAccepted: ((loan: RecoveryOriginalColdConfigurationUpload) => void) | undefined;
    const accepted = new Promise<RecoveryOriginalColdConfigurationUpload>((resolve) => {
      resolveAccepted = resolve;
    });
    let resolveAdministration: ((loan: RecoveryOriginalColdSourceEnrollmentAdministration) => void) | undefined;
    const acceptedAdministration = new Promise<RecoveryOriginalColdSourceEnrollmentAdministration>((resolve) => {
      resolveAdministration = resolve;
    });
    this.original = {
      owner: this,
      enrollment,
      catalog,
      originalKey: Object.freeze({ file: originalKey.file, binding: originalKey.binding }),
      listen: Object.freeze({ address: listen.address, tls: Object.freeze({ ...listen.tls }) }),
      calls: new Set(),
      accepted,
      resolveAccepted,
      acceptedAdministration,
      resolveAdministration,
      phase: 'nonadmitting',
      challengeEntered: false,
      uploadEntered: false,
      changed: [],
      queued: new Set(),
      rejectedUpgrades: new Set(),
      runtimeReads: []
    };
    originalBootstrapTransports.set(this, this.original);
    this.keeper = setInterval(() => {
      void this.original.calls.size;
      void this.original.upload;
    }, 250);
    this.original.releaseKeeper = () => clearInterval(this.keeper);
  }

  /** Explicit v2 entry. No absent-field promotion and no grants before actual source enrollment. */
  static async openInitialSourceEnrollment(
    input: unknown,
    originalKey: ColdMachineOriginalIssuerKey,
    listen: ColdMachineIssuerListen,
    catalog: RecoveryCatalogFiles
  ): Promise<RecoveryColdMachineBootstrapAuthority> {
    const owner = new RecoveryColdMachineBootstrapAuthority(input, originalKey, listen, catalog);
    try {
      await originalCatalogDirectoryLoan.call(catalog, async (directory) => {
        await assertRecoveryDirectory(directory);
        issuerRequire(
          directory.original.uid === 0n &&
            directory.original.gid === 0n &&
            (directory.original.mode & 0o7777n) === 0o700n,
          'Actual original root0700 FIRST Catalog required'
        );
        owner.original.catalogDirectory = Object.freeze({
          path: directory.path,
          file: directory.file,
          original: directory.original
        });
      });
      await owner.loadOriginalKey();
      await owner.listenOriginal();
      return owner;
    } catch (error_) {
      owner.original.first ??= { actual: error_ };
      return new Promise(() => {});
    }
  }

  private async loadOriginalKey(): Promise<void> {
    const state = this.original,
      original = state.originalKey;
    await assertBoundPrivateFile(original.file, original.binding);
    issuerRequire(
      original.binding.bytes > 0 && original.binding.bytes <= 16384,
      'Bounded original bootstrap signing key required'
    );
    const bytes = Buffer.alloc(original.binding.bytes);
    let used = 0;
    try {
      while (used < bytes.length) {
        const read = await original.file.read(bytes, used, bytes.length - used, used);
        issuerRequire(
          read.bytesRead > 0 && read.bytesRead <= bytes.length - used,
          'Original bootstrap signing key truncated'
        );
        used += read.bytesRead;
      }
      issuerRequire(
        (await original.file.read(Buffer.alloc(1), 0, 1, used)).bytesRead === 0,
        'Original bootstrap key EOF differs'
      );
      await assertBoundPrivateFile(original.file, original.binding);
      const key = createPrivateKey(bytes),
        publicKey = createPublicKey(key).export({ format: 'jwk' });
      issuerRequire(
        key.asymmetricKeyType === 'ed25519' && publicKey.x === state.enrollment.currentIssuer.signingPublicKey,
        'Independent bootstrap signing key differs'
      );
      if (state.enrollment.version === 2)
        issuerRequire(
          createHash('sha256')
            .update(createPublicKey(key).export({ format: 'der', type: 'spki' }))
            .digest('hex') === state.enrollment.keyDomains.issuerSigning.spkiSha256,
          'Original issuer signing key domain differs'
        );
      state.key = key;
    } finally {
      bytes.fill(0);
    }
  }

  private async listenOriginal(): Promise<void> {
    const state = this.original,
      origin = new URL(state.enrollment.currentIssuer.origin);
    const server = https.createServer(
      {
        ...state.listen.tls,
        minVersion: 'TLSv1.3',
        requestCert: true,
        rejectUnauthorized: false,
        maxHeaderSize: 32768
      },
      (request, response) => this.acceptOriginal(request, response)
    );
    state.server = server;
    server.maxConnections = 32;
    server.on('error', (actual) => {
      state.first ??= { actual };
    });
    server.on('upgrade', (request, socket, head) => {
      // No management upgrade in NON-ADMITTING state. Never manufacture a challenge/grant there.
      if (state.phase !== 'active' || !state.activeOwner) {
        rejectOriginalNonadmittingUpgrade(state, request, socket as TLSSocket, head);
        return;
      }
      dispatchOriginalActivatedIssuerUpgrade(state.activeOwner, request, socket as TLSSocket, head);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: state.listen.address, port: Number(origin.port || 443), exclusive: true }, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
  }

  private acceptOriginal(request: IncomingMessage, response: ServerResponse): void {
    const state = this.original;
    if (state.phase === 'active' && state.activeOwner) {
      dispatchOriginalActivatedIssuerRequest(state.activeOwner, request, response);
      return;
    }
    const call: BootstrapIssuerCall = {
      request,
      response,
      socket: request.socket as TLSSocket,
      changed: [],
      parts: [],
      bytes: 0,
      requestEnded: false,
      requestClosed: false,
      responseFinished: false,
      responseClosed: false,
      socketClosed: false,
      controlEntered: false,
      controlReturned: false,
      cancelEntered: false,
      complete: Promise.resolve()
    };
    state.calls.add(call);
    const notify = () => {
      for (const fn of call.changed.splice(0)) {
        fn();
      }
      notifyOriginalBootstrap(state);
    };
    const fail = (actual: unknown) => {
      call.first ??= { actual };
      if (call.controlEntered && !call.controlReturned) {
        state.first ??= call.first;
      }
      notify();
    };
    request.once('end', () => {
      call.requestEnded = true;
      notify();
    });
    request.once('close', () => {
      call.requestClosed = true;
      notify();
    });
    request.on('error', fail);
    response.once('finish', () => {
      call.responseFinished = true;
      notify();
    });
    response.once('close', () => {
      call.responseClosed = true;
      notify();
    });
    response.on('error', fail);
    call.socket.once('close', () => {
      call.socketClosed = true;
      if (state.upload?.call === call && state.phase !== 'active') {
        call.first ??= { actual: new Error('Original source upload socket closed before genuine activation') };
        state.first ??= call.first;
      }
      notify();
    });
    call.socket.on('error', fail);
    call.complete = this.performOriginal(call).catch((actual) => {
      call.first ??= { actual };
      state.first ??= call.first;
      return new Promise(() => {});
    });
  }

  private actualPeer(call: BootstrapIssuerCall): string {
    const state = this.original,
      origin = new URL(state.enrollment.currentIssuer.origin),
      peer = call.socket.getPeerCertificate();
    issuerRequire(
      !state.first &&
        !state.closeEntered &&
        state.calls.size <= 32 &&
        call.socket.authorized &&
        peer.raw &&
        call.request.headers.host === origin.host &&
        call.socket.servername === origin.hostname,
      'Actual enrolled original bootstrap mTLS peer required'
    );
    call.peerRaw = Buffer.from(peer.raw);
    const fingerprint = createHash('sha256').update(peer.raw).digest('hex');
    if (state.enrollment.version === 2) {
      const spki = createHash('sha256')
          .update(new X509Certificate(peer.raw).publicKey.export({ format: 'der', type: 'spki' }))
          .digest('hex'),
        domains = state.enrollment.keyDomains;
      const expected =
        fingerprint === domains.sourceBackend.certificateSha256
          ? domains.sourceBackend
          : domains.administrators.find((value) => value.certificateSha256 === fingerprint);
      issuerRequire(
        expected && expected.spkiSha256 === spki,
        'Actual accepted bootstrap TLS key differs from independently enrolled domain'
      );
      if (fingerprint !== domains.sourceBackend.certificateSha256) {
        issuerRequire(state.upload, 'Admin requires SAME actual original source upload peer');
        const sourceRaw = state.upload.call.peerRaw;
        issuerRequire(sourceRaw, 'Actual original uploaded TLS peer missing');
        const sourceSpki = createHash('sha256')
          .update(new X509Certificate(sourceRaw).publicKey.export({ format: 'der', type: 'spki' }))
          .digest('hex');
        issuerRequire(
          sourceSpki === domains.sourceBackend.spkiSha256 && spki !== sourceSpki,
          'Distinct leaves sharing original source key cannot authorize administration'
        );
      }
    }

    return fingerprint;
  }

  private async readOriginal(call: BootstrapIssuerCall, maximum: number): Promise<unknown> {
    const length = call.request.headers['content-length'];
    issuerRequire(
      call.request.method === 'POST' &&
        call.request.headers['content-type'] === 'application/json' &&
        call.request.headers['transfer-encoding'] === undefined &&
        call.request.headers['content-encoding'] === undefined &&
        typeof length === 'string' &&
        /^[1-9]\d{0,5}$/.test(length) &&
        Number(length) <= maximum,
      'Bounded original bootstrap JSON body required'
    );
    for await (const part of call.request) {
      const bytes = Buffer.from(part);
      call.bytes += bytes.length;
      issuerRequire(call.bytes <= Number(length), 'Original bootstrap request exceeded bound');
      call.parts.push(bytes);
    }
    issuerRequire(
      call.requestEnded && call.request.complete && !call.first && call.bytes === Number(length),
      'Original bootstrap request body/EOF differs'
    );
    call.rawBody = Buffer.concat(call.parts, call.bytes);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(call.rawBody),
      value: unknown = JSON.parse(text);
    issuerRequire(
      Buffer.from(JSON.stringify(value) + '\n').equals(call.rawBody),
      'Noncanonical bootstrap body/duplicate keys'
    );
    return value;
  }

  private async signed(payload: ColdConfigurationIssuerPayloadV2): Promise<Buffer> {
    const state = this.original;
    await assertBoundPrivateFile(state.originalKey.file, state.originalKey.binding);
    issuerRequire(state.key && !state.first, 'Same original bootstrap signing owner unavailable');
    const signature = sign(null, coldConfigurationIssuerV2Bytes(payload), state.key).toString('base64url');
    const bytes = Buffer.from(JSON.stringify({ payload, signature }) + '\n');
    issuerRequire(bytes.length <= COLD_MACHINE_FRAME_BYTES, 'Signed bootstrap response exceeds fixed frame');
    return bytes;
  }

  private async closeResponse(call: BootstrapIssuerCall, bytes: Buffer): Promise<void> {
    issuerRequire(
      !call.first && !call.socketClosed && !call.response.destroyed,
      'Original bootstrap response socket is unavailable'
    );
    call.response.writeHead(200, {
      'content-type': 'application/json',
      'content-length': String(bytes.length),
      connection: 'close'
    });
    const written = new Promise<void>((resolve, reject) =>
      call.response.end(bytes, (actual?: Error) => (actual ? reject(actual) : resolve()))
    );
    await written;
    while (!call.requestClosed || !call.responseClosed || !call.socketClosed)
      await new Promise<void>((resolve) => {
        call.changed.push(resolve);
      });
    issuerRequire(
      call.responseFinished && !call.first,
      'Original bootstrap response/EOF/close was not positively observed'
    );
  }

  private async performOriginal(call: BootstrapIssuerCall): Promise<void> {
    const request = call.request,
      state = this.original;
    try {
      const peer = this.actualPeer(call);
      call.peerSha256 = peer;
      if (request.url === '/v1/cold-authority/configuration-challenge') {
        issuerRequire(
          peer === state.enrollment.currentIssuer.sourceBackendCertificateSha256 &&
            state.phase === 'nonadmitting' &&
            !state.challengeEntered,
          'Original independently enrolled source and one unused bootstrap challenge required'
        );
        const request = ColdSourceConfigurationChallengeRequestV2Schema.parse(await this.readOriginal(call, 16384));
        issuerRequire(
          request.enrollmentId === state.enrollment.enrollmentId && request.sourceVmId === state.enrollment.sourceVmId,
          'Bootstrap source identity differs'
        );
        state.challengeEntered = true;
        const now = Date.now(),
          common = {
            deploymentId: state.enrollment.deploymentId,
            enrollmentId: state.enrollment.enrollmentId,
            sourceVmId: state.enrollment.sourceVmId,
            requestNonce: request.requestNonce,
            uploadNonce: randomBytes(32).toString('hex'),
            configurationRecordSha256: request.configurationRecordSha256,
            issuedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + 30000).toISOString()
          },
          payload = ColdSourceConfigurationChallengeV2Schema.parse({
            version: 2,
            profile: 'gaia-source-configuration-challenge-v2',
            ...common,
            executionContextSha256: request.executionContextSha256
          });
        state.challenge = Object.freeze(payload);
        call.controlEntered = true;
        if (state.enrollment.version === 2) {
          const claim = originalAttemptClaim.call(this.catalog, {
            version: 1,
            kind: 'original-source-bootstrap-attempt-claim',
            bootstrapEnrollmentSha256: recoveryDeploymentDigest(state.enrollment),
            bootstrapAttemptId: state.enrollment.bootstrapAttemptId,
            peerCertificateSha256: peer,
            requestBodySha256: createHash('sha256').update(call.rawBody!).digest('hex'),
            configurationRecordSha256: request.configurationRecordSha256,
            requestNonce: request.requestNonce
          });
          call.actualCatalog = claim;
          call.attemptClaim = await claim;
          state.challengeCall = call;
        }
        call.actualCatalog = originalChallengeAppend.call(this.catalog, {
          bootstrapEnrollmentSha256: recoveryDeploymentDigest(state.enrollment),
          peerCertificateSha256: peer,
          requestBody: call.rawBody!,
          payload
        });
        await call.actualCatalog;
        await this.closeResponse(call, await this.signed(payload));
        call.controlReturned = true;
      } else if (request.url === '/v1/cold-authority/configuration-upload') {
        issuerRequire(
          peer === state.enrollment.currentIssuer.sourceBackendCertificateSha256 &&
            state.phase === 'nonadmitting' &&
            state.challenge &&
            !state.uploadEntered &&
            Date.parse(state.challenge.expiresAt) > Date.now(),
          'Original unconsumed source challenge required'
        );
        const value = await this.readOriginal(call, 262144),
          raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
        let executionContext: ColdSourceExecutionContext | undefined;
        if (state.challenge.version === 2) {
          const parsed = ColdSourceConfigurationUploadRequestV2Schema.parse(raw),
            contextBytes = coldSourceExecutionContextBytes(parsed.executionContext);
          try {
            issuerRequire(
              Object.keys(raw).join(',') === 'version,profile,enrollmentId,nonce,record,executionContext' &&
                createHash('sha256').update(contextBytes).digest('hex') === state.challenge.executionContextSha256,
              'Actual original source context differs from SAME challenge'
            );
            executionContext = parsed.executionContext;
          } finally {
            contextBytes.fill(0);
          }
        } else throw new Error('Original V2 context challenge required');
        issuerRequire(
          raw.enrollmentId === state.enrollment.enrollmentId && raw.nonce === state.challenge.uploadNonce,
          'Closed original source upload subject/nonce differs'
        );
        const record = parseBackendConfigurationObservationRecord(raw.record),
          recordBytes = Buffer.from(JSON.stringify(record) + '\n'),
          recordSha256 = createHash('sha256').update(recordBytes).digest('hex');
        issuerRequire(
          recordSha256 === state.challenge.configurationRecordSha256,
          'Original source first-load record differs from challenge'
        );
        recordBytes.fill(0);
        if (executionContext) {
          issuerRequire(
            executionContext.backendRecordSha256 === recordSha256 &&
              executionContext.unit === state.enrollment.sourceService.serviceId &&
              executionContext.nodeTask.pid === record.process.pid &&
              executionContext.systemdExecTask.pid === record.process.pid,
            'Uploaded original source context differs from static independent service/FIRST'
          );
          const env = new Map(record.environment.map((row) => [row.name, row.value]));
          issuerRequire(
            env.get('INVOCATION_ID') === executionContext.invocationId &&
              env.get('SYSTEMD_EXEC_PID') === String(executionContext.systemdExecTask.pid) &&
              (env.get('JOURNAL_STREAM') === undefined
                ? executionContext.journal === null
                : executionContext.journal !== null &&
                  env.get('JOURNAL_STREAM') === executionContext.journal.dev + ':' + executionContext.journal.ino),
            'Original context manager cells differ from SAME actual FIRST environment'
          );
          const freeze = (value: unknown): void => {
            if (value !== null && typeof value === 'object') {
              Object.values(value).forEach(freeze);
              Object.freeze(value);
            }
          };
          freeze(executionContext);
        }
        state.uploadEntered = true;
        call.controlEntered = true;
        const actual = originalUploadAppend.call(this.catalog, {
          deploymentId: state.enrollment.deploymentId,
          enrollmentId: state.enrollment.enrollmentId,
          sourceVmId: state.enrollment.sourceVmId,
          peerCertificateSha256: peer,
          nonce: state.challenge.uploadNonce,
          body: call.rawBody!
        });
        call.actualCatalog = actual;
        const custody = await actual;
        const loan: RecoveryOriginalColdConfigurationUpload = Object.freeze({
          kind: 'original-nonadmitting-source-configuration-upload',
          bootstrap: state.enrollment,
          record,
          custody,
          executionContext
        });
        const upload: OriginalBootstrapUpload = {
          owner: this,
          call,
          loan,
          rawRecordSha256: recordSha256,
          consumerEntered: false,
          consumerSettled: false,
          live: true
        };
        state.upload = upload;
        originalBootstrapUploads.set(loan, upload);
        await assertOriginalColdConfigurationUpload(loan);
        issuerRequire(state.resolveAccepted, 'Original one-use source upload delivery already consumed');
        state.resolveAccepted(loan);
        state.resolveAccepted = undefined;
        // ACTIVE is produced only by the separate actual original runtime-FD/current-A transition below.
        const payload = await this.waitOriginalActivePayload(loan);
        await assertOriginalColdConfigurationUpload(loan);
        await this.closeResponse(call, await this.signed(payload));
        call.controlReturned = true;
      } else if (request.url === '/v1/cold-authority/source-enrollment') {
        if (state.enrollment.version === 2) {
          issuerRequire(
            state.phase === 'nonadmitting' &&
              state.upload &&
              !state.administrationEntered &&
              state.enrollment.currentIssuer.adminCertificateSha256.includes(peer),
            'One actual independent admin request after SAME source upload required'
          );
          await this.readOriginal(call, 16384);
          const request = parseColdSourceRuntimeEnrollmentRequest(call.rawBody!),
            upload = state.upload,
            expected = state.enrollment.sourceSubject,
            claim = state.challengeCall?.attemptClaim;
          issuerRequire(
            claim &&
              request.bootstrapAttemptId === state.enrollment.bootstrapAttemptId &&
              request.uploadNonce === upload.loan.custody.nonce &&
              request.configurationRecordSha256 === upload.rawRecordSha256 &&
              request.uploadRequestBodySha256 === upload.loan.custody.requestBodySha256 &&
              request.uploadReceipt.path === upload.loan.custody.reference.path &&
              request.uploadReceipt.sha256 === upload.loan.custody.reference.sha256 &&
              request.sourcePrincipal.machineId === expected.machineId &&
              request.sourcePrincipal.computerId === expected.computerId &&
              request.sourcePrincipal.userId === expected.userId &&
              request.sourcePrincipal.publicKeySha256 === expected.publicKeySha256 &&
              request.sourcePrincipal.assignmentGeneration === expected.assignmentGeneration,
            'Actual admin request differs from independent original subject/attempt/upload custody'
          );
          const freeze = (value: unknown): void => {
            if (value !== null && typeof value === 'object') {
              Object.values(value).forEach(freeze);
              Object.freeze(value);
            }
          };
          freeze(request);
          state.administrationEntered = true;
          call.controlEntered = true;
          let resolveResponse: ((bytes: Buffer) => void) | undefined;
          const response = new Promise<Buffer>((resolve) => {
            resolveResponse = resolve;
          });
          issuerRequire(resolveResponse, 'Original admin response owner unavailable');
          const loan: RecoveryOriginalColdSourceEnrollmentAdministration = Object.freeze({
            kind: 'original-source-enrollment-administration-request',
            bootstrap: state.enrollment,
            upload: upload.loan,
            request,
            peerCertificateSha256: peer,
            requestBodySha256: createHash('sha256').update(call.rawBody!).digest('hex'),
            originalAttemptClaim: claim
          });
          const administration: OriginalBootstrapAdministration = {
            owner: this,
            call,
            upload,
            loan,
            response,
            resolveResponse,
            consumerEntered: false,
            consumerSettled: false,
            httpSettled: false,
            live: true,
            effects: new RecoveryColdSourceEnrollmentEffects()
          };
          state.administration = administration;
          originalBootstrapAdministrations.set(loan, administration);
          await assertOriginalColdSourceEnrollmentAdministration(loan);
          issuerRequire(state.resolveAdministration, 'Original admin request was already delivered');
          state.resolveAdministration(loan);
          state.resolveAdministration = undefined;
          // The response resolver is private. A typed request/consumer return can never produce ACTIVE.
          // The actual conditional-write result/HTTP-settlement bridge is assembled separately below.
          const bytes = await administration.response;
          await assertOriginalColdSourceEnrollmentAdministration(loan);
          await this.closeResponse(call, bytes);
          administration.httpSettled = true;
          call.controlReturned = true;
          notifyOriginalBootstrap(state);
        } else throw new Error('Original V2 source enrollment required');
      } else
        throw new Error('NON-ADMITTING bootstrap has no classification, Blob, WSS, source-cut, recipient or Run grant');
      state.calls.delete(call);
      notifyOriginalBootstrap(state);
    } catch (error_) {
      call.first ??= { actual: error_ };
      if (call.controlEntered) {
        state.first ??= call.first;
        return new Promise(() => {});
      }
      if (!call.socketClosed && !call.cancelEntered) {
        call.cancelEntered = true;
        call.socket.destroy();
      }
      while (!call.socketClosed) {
        await new Promise<void>((resolve) => {
          call.changed.push(resolve);
        });
      }
      state.calls.delete(call);
      notifyOriginalBootstrap(state);
    }
  }

  /** Explicit v2 transition: original admin response and protected completion record already
   * positively settled. This method must not run inside the still-open admin HTTP callback. */
  prepareOriginalSourceEnrollmentActivation(
    uploadLoan: RecoveryOriginalColdConfigurationUpload,
    completion: RecoveryOriginalColdSourceEnrollmentCompletion,
    control: RecoveryAzureColdControl
  ): Promise<void> {
    const state = this.original,
      upload = originalBootstrapUploads.get(uploadLoan),
      settled = originalBootstrapCompletions.get(completion);
    issuerRequire(
      state.enrollment.version === 2 &&
        upload?.owner === this &&
        state.upload === upload &&
        settled?.administration.owner === this &&
        settled.administration.upload === upload &&
        state.phase === 'nonadmitting' &&
        !state.activationEntered &&
        !state.first,
      'Same original v2 upload/positive admin HTTP/completion required'
    );
    state.activationEntered = true;
    const actual = (async () => {
      try {
        await assertOriginalColdSourceEnrollmentCompletion(completion);
        await assertOriginalColdConfigurationUpload(uploadLoan);
        issuerRequire(
          settled.administration.httpSettled &&
            settled.administration.call.socketClosed &&
            settled.administration.call.controlReturned,
          'Admin HTTP must positively settle BEFORE activation preparation/drain'
        );
        const original = await assertOriginalColdSourceRuntimeInput(control),
          result = completion.result,
          enrollment = control.enrollment;
        issuerRequire(
          control.enrollmentSha256 === recoveryDeploymentDigest(result.enrollment) &&
            JSON.stringify(enrollment) === JSON.stringify(result.enrollment) &&
            original.original.file === result.sourceRuntime.file &&
            original.original.binding === result.sourceRuntime.binding,
          'ACTIVE Control must hold SAME actually published original source runtime and acknowledged enrollment'
        );
        const bytes = Buffer.alloc(original.original.binding.bytes);
        state.runtimeBytes = bytes;
        let used = 0;
        issuerRequire(bytes.length > 0 && bytes.length <= 262144, 'Genuine source runtime exceeds fixed bound');
        while (used < bytes.length) {
          const read = original.original.file.read(bytes, used, bytes.length - used, used);
          state.runtimeReads.push(read);
          const part = await read;
          issuerRequire(
            part.bytesRead > 0 && part.bytesRead <= bytes.length - used,
            'Original active runtime truncated'
          );
          used += part.bytesRead;
        }
        const tail = original.original.file.read(Buffer.alloc(1), 0, 1, used);
        state.runtimeReads.push(tail);
        issuerRequire(
          (await tail).bytesRead === 0 &&
            createHash('sha256').update(bytes).digest('hex') === original.original.binding.sha256,
          'Original ACTIVE runtime bytes/EOF differ'
        );
        const host = await import('../deployment/RecoveryDeploymentHost.js'),
          runtime = host.parseOriginalColdSourceRuntimeInputBytes(bytes, enrollment);
        issuerRequire(
          JSON.stringify(runtime.backend.record) === JSON.stringify(uploadLoan.record) &&
            Object.keys(state.enrollment.sourceService).every(
              (key) => Reflect.get(runtime.backend.service, key) === Reflect.get(state.enrollment.sourceService, key)
            ),
          'Genuine source runtime no longer binds actual uploaded first-load/service/code'
        );
        await assertOriginalColdSourceEnrollmentCompletion(completion);
        state.candidate = {
          control,
          sourceRuntimeSha256: original.original.binding.sha256,
          sourceRuntimeFile: original.original.file,
          sourceRuntimeBinding: original.original.binding,
          originalSourceEnrollmentEntered: true,
          originalSourceEnrollmentSettled: true,
          originalSourceEnrollmentActual: originalColdSourceEnrollmentAcknowledgement(result, settled.input)
        };
        state.phase = 'activating';
        bytes.fill(0);
        notifyOriginalBootstrap(state);
      } catch (error_) {
        state.first ??= { actual: error_ };
        notifyOriginalBootstrap(state);
        return new Promise<void>(() => {});
      }
    })();
    state.preparationActual = actual;
    return actual;
  }

  /** Normal routes/management remain closed until the SAME real approved runtime owner has a
   * current independently enrolled source principal and the original upload response is settled. */
  activateOriginal(loan: RecoveryOriginalColdConfigurationUpload): Promise<RecoveryColdMachineAuthority> {
    const state = this.original,
      upload = originalBootstrapUploads.get(loan);
    issuerRequire(
      upload?.owner === this &&
        state.upload === upload &&
        state.phase === 'activating' &&
        state.candidate &&
        !state.activationCommitEntered &&
        !state.first,
      'Same original prepared source activation required'
    );
    state.activationCommitEntered = true;
    const actual = (async () => {
      try {
        await assertOriginalColdConfigurationUpload(loan);
        const candidate = state.candidate!,
          service = state.enrollment.sourceService;
        const current = await classifyOriginalColdMachine(
          candidate.control,
          service.machineId,
          randomBytes(32).toString('hex')
        );
        issuerRequire(
          current.principal?.state === 'source-active' &&
            current.principal.binding === null &&
            current.principal.admission === null &&
            current.deploymentId === state.enrollment.deploymentId &&
            current.enrollmentId === state.enrollment.enrollmentId &&
            current.principal.computerId === service.computerId &&
            current.principal.assignmentGeneration === service.assignmentGeneration,
          'Actual independent current source principal is missing/foreign/revoked'
        );
        if (state.enrollment.version === 2)
          issuerRequire(
            current.principal.userId === state.enrollment.sourceSubject.userId &&
              current.principal.machinePublicKeySha256 === state.enrollment.sourceSubject.publicKeySha256,
            'Original application user/key may not be replaced during bootstrap activation'
          );
        const original = await assertOriginalColdSourceRuntimeInput(candidate.control);
        issuerRequire(
          original.original.file === candidate.sourceRuntimeFile &&
            original.original.binding === candidate.sourceRuntimeBinding,
          'Original approved runtime input changed before ACTIVE'
        );
        await assertOriginalColdConfigurationUpload(loan);
        // Drain every other original bootstrap call; unknown body/socket/response settlement cannot be hidden by handoff.
        while ([...state.calls].some((call) => call !== upload.call) || state.rejectedUpgrades.size > 0) {
          issuerRequire(!state.first, 'Original bootstrap call unsettled');
          await new Promise<void>((resolve) => {
            state.changed.push(resolve);
          });
        }
        const fresh = await classifyOriginalColdMachine(
          candidate.control,
          service.machineId,
          randomBytes(32).toString('hex')
        );
        issuerRequire(
          JSON.stringify(fresh.principal) === JSON.stringify(current.principal) &&
            fresh.authorityRevision === current.authorityRevision &&
            fresh.authorityEtag === current.authorityEtag,
          'Original A source authority changed while draining bootstrap transport'
        );
        const owner = await RecoveryColdMachineAuthority.fromOriginalBootstrap(this, candidate.control);
        await assertOriginalColdConfigurationUpload(loan);
        const now = Date.now(),
          common = {
            deploymentId: state.enrollment.deploymentId,
            enrollmentId: state.enrollment.enrollmentId,
            sourceVmId: state.enrollment.sourceVmId,
            uploadNonce: loan.custody.nonce,
            configurationRecordSha256: loan.custody.configurationRecordSha256,
            validatedSha256: loan.record.validatedSha256,
            sourceRuntimeInputSha256: candidate.sourceRuntimeSha256,
            enrollmentSha256: candidate.control.enrollmentSha256,
            authorityRevision: fresh.authorityRevision,
            authorityEtag: fresh.authorityEtag,
            issuedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + 30000).toISOString()
          },
          payload = ColdSourceConfigurationActiveV2Schema.parse({
            version: 2,
            profile: 'gaia-source-configuration-active-v2',
            ...common,
            executionContextSha256: configurationContextSha256(loan.executionContext)
          });
        state.activeOwner = owner;
        state.activationPayload = Object.freeze(payload);
        originalActivatedBootstrapStates.add(state);
        state.phase = 'active';
        notifyOriginalBootstrap(state);
        await upload.call.complete;
        issuerRequire(
          upload.call.controlReturned && upload.call.responseFinished && upload.call.socketClosed && !state.first,
          'Original ACTIVE response/EOF/close was not positively settled'
        );
        return owner;
      } catch (error_) {
        state.first ??= { actual: error_ };
        notifyOriginalBootstrap(state);
        return new Promise<RecoveryColdMachineAuthority>(() => {});
      }
    })();
    state.activationActual = actual;
    return actual;
  }

  private async waitOriginalActivePayload(
    loan: RecoveryOriginalColdConfigurationUpload
  ): Promise<ReturnType<typeof ColdSourceConfigurationActiveV2Schema.parse>> {
    const state = this.original;
    await assertOriginalColdConfigurationUpload(loan);
    while (!state.activationPayload) {
      issuerRequire(!state.first, 'Original source activation is unknown');
      await new Promise<void>((resolve) => {
        state.changed.push(resolve);
      });
    }
    issuerRequire(state.phase === 'active' && state.activeOwner && !state.first, 'Original ACTIVE owner unavailable');
    return state.activationPayload;
  }

  /** Positively idle NON-ADMITTING observation close only. No pending upload/consumer/current-A
   * transition can be cancelled, replaced or abandoned by this method. Borrowed key FD stays with Host. */
  closeNonAdmittingObservations(): Promise<void> {
    const state = this.original;
    issuerRequire(
      originalBootstrapTransports.get(this) === state &&
        state.phase === 'nonadmitting' &&
        state.server &&
        !state.first &&
        state.calls.size === 0 &&
        state.rejectedUpgrades.size === 0 &&
        !state.uploadEntered &&
        !state.consumerEntered &&
        !state.activationEntered &&
        !state.closeEntered,
      'Only positively idle original NON-ADMITTING observations may close'
    );
    state.closeEntered = true;
    const actual = (async () => {
      try {
        const close = new Promise<void>((resolve, reject) => {
          try {
            state.server!.close((error) => (error ? reject(error) : resolve()));
          } catch (error_) {
            reject(error_);
          }
        });
        state.closeActual = close;
        await close;
        await assertBoundPrivateFile(state.originalKey.file, state.originalKey.binding);
        issuerRequire(state.calls.size === 0 && !state.first, 'Original bootstrap close raced an accepted request');
        state.closeReturned = true;
        state.releaseKeeper?.();
      } catch (error_) {
        state.first ??= { actual: error_ };
        return new Promise<void>(() => {});
      }
    })();
    return actual;
  }

  /** Same accepted admin request delivered once. Returning from this read-only callback does NOT
   * acknowledge Storage/file effects, close HTTP or enable any normal/source route. */
  withOriginalSourceEnrollmentAdministration<T>(
    uploadLoan: RecoveryOriginalColdConfigurationUpload,
    use: (loan: RecoveryOriginalColdSourceEnrollmentAdministration) => Promise<T>
  ): Promise<T> {
    const state = this.original,
      upload = originalBootstrapUploads.get(uploadLoan);
    issuerRequire(
      state.enrollment.version === 2 && upload?.owner === this && state.upload === upload && !state.first,
      'Same original v2 source upload required for administration delivery'
    );
    const actual = (async () => {
      await assertOriginalColdConfigurationUpload(uploadLoan);
      const loan = await state.acceptedAdministration,
        administration = originalBootstrapAdministrations.get(loan);
      issuerRequire(
        administration && administration.upload === upload && !administration.consumerEntered,
        'Original admin consumer already entered'
      );
      administration.consumerEntered = true;
      await assertOriginalColdSourceEnrollmentAdministration(loan);
      const callback = use(loan);
      administration.consumerActual = callback;
      const result = await callback;
      await assertOriginalColdSourceEnrollmentAdministration(loan);
      administration.consumerSettled = true;
      return result;
    })();
    void actual.catch((error) => {
      state.first ??= { actual: error };
      notifyOriginalBootstrap(state);
    });
    return actual;
  }

  completeOriginalSourceEnrollmentAdministration(
    administrationLoan: RecoveryOriginalColdSourceEnrollmentAdministration,
    input: import('../deployment/RecoveryDeploymentHost.js').RecoveryHeldColdSourceRuntimeMaterializationInput,
    result: RecoveryOriginalColdSourceEnrollmentResult
  ): Promise<RecoveryOriginalColdSourceEnrollmentCompletion> {
    const state = this.original,
      administration = originalBootstrapAdministrations.get(administrationLoan);
    issuerRequire(
      administration?.owner === this &&
        state.administration === administration &&
        !administration.completionEntered &&
        !state.first,
      'Same original source enrollment admin outcome required exactly once'
    );
    administration.completionEntered = true;
    administration.effects.closeEffects();
    const actual = (async () => {
      try {
        await assertOriginalColdSourceEnrollmentAdministration(administrationLoan);
        await assertOriginalColdSourceEnrollmentResult(result, input);
        issuerRequire(
          input.administration === administrationLoan &&
            result.lineage.administrationId === administrationLoan.request.administrationId &&
            result.lineage.adminRequestBodySha256 === administrationLoan.requestBodySha256,
          'Actual source ACTIVE acknowledgement is foreign to original admin request'
        );
        const response = Buffer.from(
          JSON.stringify(
            ColdSourceRuntimeEnrollmentResponseSchema.parse({
              version: 2,
              status: 'source-enrolled',
              administrationId: administrationLoan.request.administrationId,
              bootstrapAttemptId: administrationLoan.request.bootstrapAttemptId,
              configurationRecordSha256: administrationLoan.request.configurationRecordSha256,
              enrollmentSha256: recoveryDeploymentDigest(result.enrollment),
              sourceRuntimeInputSha256: result.sourceRuntime.input.reference.sha256,
              authorityRevision: result.sequence,
              authorityEtag: result.etag
            })
          ) + '\n'
        );
        issuerRequire(response.length > 0 && response.length <= 16384, 'Actual admin response exceeds metadata limit');
        administration.responseBytes = response;
        administration.resolveResponse(response);
        // Positive original HTTP response/socket settlement BEFORE any activation drain.
        await administration.call.complete;
        issuerRequire(
          administration.httpSettled &&
            administration.call.controlReturned &&
            administration.call.responseFinished &&
            administration.call.requestClosed &&
            administration.call.responseClosed &&
            administration.call.socketClosed &&
            !state.first,
          'Original admin HTTP response/socket closure is unknown'
        );
        await assertOriginalColdSourceEnrollmentResult(result, input);
        await assertOriginalColdSourceEnrollmentAdministration(administrationLoan);
        const lineage = result.lineage,
          record: RecoveryColdSourceEnrollmentCompletion = {
            version: 1,
            kind: 'original-source-enrollment-admin-http-completed',
            administrationId: lineage.administrationId,
            bootstrapEnrollmentSha256: lineage.bootstrapEnrollmentSha256,
            bootstrapAttemptId: lineage.bootstrapAttemptId,
            adminPeerCertificateSha256: lineage.adminPeerCertificateSha256,
            adminRequestBodySha256: lineage.adminRequestBodySha256,
            originalClaim: lineage.originalClaim,
            uploadReceipt: lineage.uploadReceipt,
            configurationRecordSha256: lineage.configurationRecordSha256,
            enrollmentSha256: recoveryDeploymentDigest(result.enrollment),
            sourceRuntimeInput: result.sourceRuntime.input,
            pendingAuthority: lineage.pendingAuthority,
            activeAuthority: { bodySha256: result.bodySha256, etag: result.etag, sequence: 1 },
            http: {
              status: 200,
              responseBodySha256: createHash('sha256').update(response).digest('hex'),
              responseBytes: response.length
            }
          };
        const publication = originalSourceCompletionAppend.call(this.catalog, record);
        administration.call.actualCatalog = publication;
        const reference = await publication;
        const loan: RecoveryOriginalColdSourceEnrollmentCompletion = Object.freeze({
          kind: 'original-source-enrollment-http-completion',
          administration: administrationLoan,
          result,
          reference: Object.freeze(reference)
        });
        administration.completion = loan;
        originalBootstrapCompletions.set(loan, { administration, input, result, record });
        return loan;
      } catch (error_) {
        state.first ??= { actual: error_ };
        notifyOriginalBootstrap(state);
        return new Promise<RecoveryOriginalColdSourceEnrollmentCompletion>(() => {});
      }
    })();
    administration.completionActual = actual;
    return actual;
  }

  /** Actual original request/receipt loan; never a caller record or an administrative approval. */
  withOriginalUploadedSourceConfiguration<T>(
    use: (loan: RecoveryOriginalColdConfigurationUpload) => Promise<T>
  ): Promise<T> {
    issuerRequire(
      !this.original.consumerEntered && !this.original.first,
      'Original bootstrap source consumer already entered'
    );
    this.original.consumerEntered = true;
    const actual = (async () => {
      const loan = await this.original.accepted,
        upload = originalBootstrapUploads.get(loan)!;
      issuerRequire(!upload.consumerEntered, 'Original source upload consumer already entered');
      upload.consumerEntered = true;
      await assertOriginalColdConfigurationUpload(loan);
      const result = await use(loan);
      await assertOriginalColdConfigurationUpload(loan);
      upload.consumerSettled = true;
      return result;
    })();
    this.original.consumerActual = actual;
    void actual.catch((error) => {
      this.original.first ??= { actual: error };
      notifyOriginalBootstrap(this.original);
    });
    return actual;
  }
}

export async function assertOriginalColdConfigurationUpload(
  loan: RecoveryOriginalColdConfigurationUpload
): Promise<void> {
  const upload = originalBootstrapUploads.get(loan),
    state = upload && originalBootstrapTransports.get(upload.owner);
  issuerRequire(
    upload?.live &&
      state?.upload === upload &&
      upload.loan === loan &&
      !state.first &&
      !upload.call.first &&
      upload.call.requestEnded &&
      upload.call.request.complete &&
      upload.call.controlEntered &&
      (!upload.call.socketClosed ||
        (state.phase === 'active' &&
          upload.call.controlReturned &&
          upload.call.responseFinished &&
          upload.call.responseClosed &&
          upload.call.requestClosed)),
    'Same live original non-admitting source upload/request/receipt required'
  );
  await assertBoundPrivateFile(state.originalKey.file, state.originalKey.binding);
  issuerRequire(
    upload.call.peerSha256 === state.enrollment.currentIssuer.sourceBackendCertificateSha256 &&
      loan.bootstrap === state.enrollment &&
      loan.custody.peerCertificateSha256 === upload.call.peerSha256 &&
      loan.custody.configurationRecordSha256 === upload.rawRecordSha256 &&
      createHash('sha256')
        .update(JSON.stringify(loan.record) + '\n')
        .digest('hex') === upload.rawRecordSha256,
    'Original source upload peer/record/custody changed'
  );
  if (loan.executionContext)
    issuerRequire(
      state.challenge?.version === 2 &&
        configurationContextSha256(loan.executionContext) === state.challenge.executionContextSha256,
      'Original context upload custody changed'
    );
  else throw new Error('V2 context cannot disappear from original upload');
}

interface OriginalBootstrapQueuedIngress {
  readonly request: IncomingMessage;
  readonly response?: ServerResponse;
  readonly socket?: TLSSocket;
  readonly head?: Buffer;
  actual?: Promise<void>;
  first?: { actual: unknown };
}
const activatedIssuerDispatchers = new WeakMap<
  RecoveryColdMachineAuthority,
  Readonly<{
    request: (request: IncomingMessage, response: ServerResponse) => void;
    upgrade: (request: IncomingMessage, socket: TLSSocket, head: Buffer) => void;
  }>
>();
function notifyOriginalBootstrap(state: OriginalBootstrapTransport): void {
  for (const fn of state.changed.splice(0)) fn();
}

function dispatchOriginalActivatedIssuerRequest(
  owner: RecoveryColdMachineAuthority,
  request: IncomingMessage,
  response: ServerResponse
): void {
  dispatchOriginalActivatedIssuerIngress(owner, { request, response });
}

function dispatchOriginalActivatedIssuerUpgrade(
  owner: RecoveryColdMachineAuthority,
  request: IncomingMessage,
  socket: TLSSocket,
  head: Buffer
): void {
  dispatchOriginalActivatedIssuerIngress(owner, { request, socket, head });
}

function dispatchOriginalActivatedIssuerIngress(
  owner: RecoveryColdMachineAuthority,
  ingress: OriginalBootstrapQueuedIngress
): void {
  const state = [...originalActivatedBootstrapStates].find((value) => value.activeOwner === owner);
  issuerRequire(
    state?.phase === 'active' && state.upload && !state.first && state.queued.size < 32,
    'Same original ACTIVE bootstrap transport required'
  );
  state.queued.add(ingress);
  const actual = (async () => {
    try {
      await state.upload!.call.complete;
      issuerRequire(
        state.upload!.call.controlReturned && !state.first && state.activeOwner === owner,
        'Original activation settlement unknown'
      );
      const invoke = activatedIssuerDispatchers.get(owner);
      issuerRequire(invoke, 'Same actual activated issuer dispatch required');
      if (ingress.response) invoke.request(ingress.request, ingress.response);
      else {
        issuerRequire(ingress.socket && ingress.head, 'Actual original upgrade objects required');
        invoke.upgrade(ingress.request, ingress.socket, ingress.head);
      }
      state.queued.delete(ingress);
    } catch (error_) {
      ingress.first ??= { actual: error_ };
      state.first ??= ingress.first;
      return new Promise<void>(() => {});
    }
  })();
  ingress.actual = actual;
}
const originalActivatedBootstrapStates = new Set<OriginalBootstrapTransport>();

const originalBootstrapUploadConsumer =
  RecoveryColdMachineBootstrapAuthority.prototype.withOriginalUploadedSourceConfiguration;
export function withOriginalColdUploadedSourceConfiguration<T>(
  owner: RecoveryColdMachineBootstrapAuthority,
  use: (loan: RecoveryOriginalColdConfigurationUpload) => Promise<T>
): Promise<T> {
  issuerRequire(originalBootstrapTransports.has(owner), 'Same original NON-ADMITTING issuer owner required');
  return originalBootstrapUploadConsumer.call(owner, use) as Promise<T>;
}
const originalBootstrapActivate = RecoveryColdMachineBootstrapAuthority.prototype.activateOriginal;
export function activateOriginalColdConfiguration(
  owner: RecoveryColdMachineBootstrapAuthority,
  loan: RecoveryOriginalColdConfigurationUpload
): Promise<RecoveryColdMachineAuthority> {
  issuerRequire(originalBootstrapTransports.has(owner), 'Same original bootstrap activation owner required');
  return originalBootstrapActivate.call(owner, loan);
}

interface OriginalBootstrapRejectedUpgrade {
  readonly request: IncomingMessage;
  readonly socket: TLSSocket;
  readonly head: Buffer;
  closeEntered: boolean;
  closed: boolean;
  first?: { actual: unknown };
}

function rejectOriginalNonadmittingUpgrade(
  state: OriginalBootstrapTransport,
  request: IncomingMessage,
  socket: TLSSocket,
  head: Buffer
): void {
  const original: OriginalBootstrapRejectedUpgrade = { request, socket, head, closeEntered: false, closed: false };
  state.rejectedUpgrades.add(original);
  socket.once('close', () => {
    original.closed = true;
    state.rejectedUpgrades.delete(original);
    notifyOriginalBootstrap(state);
  });
  socket.on('error', (actual) => {
    original.first ??= { actual };
  });
  original.closeEntered = true;
  try {
    socket.destroy();
  } catch (error_) {
    original.first ??= { actual: error_ };
    state.first ??= original.first;
    notifyOriginalBootstrap(state);
  }
  // Original object remains held until actual close; never a second destroy/replacement or implicit upgrade.
}

/** Private original request/TLS/EOF custody only. It cannot itself grant A/file mutations. */
export async function assertOriginalColdSourceEnrollmentAdministration(
  loan: RecoveryOriginalColdSourceEnrollmentAdministration
): Promise<void> {
  const administration = originalBootstrapAdministrations.get(loan),
    state = administration && originalBootstrapTransports.get(administration.owner);
  issuerRequire(
    administration?.live &&
      administration.loan === loan &&
      state?.administration === administration &&
      state.enrollment.version === 2 &&
      !state.first &&
      !administration.call.first &&
      administration.call.requestEnded &&
      administration.call.request.complete &&
      administration.call.controlEntered &&
      (!administration.call.socketClosed ||
        (administration.httpSettled &&
          administration.call.responseFinished &&
          administration.call.responseClosed &&
          administration.call.requestClosed)),
    'Same original independently authenticated admin request/body/socket required'
  );
  await assertOriginalColdConfigurationUpload(loan.upload);
  await assertBoundPrivateFile(state.originalKey.file, state.originalKey.binding);
  const peerRaw = administration.call.peerRaw;
  issuerRequire(peerRaw, 'Captured actual original admin TLS certificate required');
  if (!administration.call.socketClosed) {
    const current = administration.call.socket.getPeerCertificate();
    issuerRequire(current.raw?.equals(peerRaw), 'Original live admin TLS peer changed');
  }
  const certificate = new X509Certificate(peerRaw),
    sha = createHash('sha256').update(certificate.raw).digest('hex'),
    spki = createHash('sha256')
      .update(certificate.publicKey.export({ format: 'der', type: 'spki' }))
      .digest('hex');
  issuerRequire(
    sha === loan.peerCertificateSha256 &&
      state.enrollment.keyDomains.administrators.some(
        (value) => value.certificateSha256 === sha && value.spkiSha256 === spki
      ) &&
      createHash('sha256').update(administration.call.rawBody!).digest('hex') === loan.requestBodySha256 &&
      Buffer.from(JSON.stringify(loan.request) + '\n').equals(administration.call.rawBody!) &&
      loan.bootstrap === state.enrollment &&
      administration.upload.loan === loan.upload &&
      state.challengeCall?.attemptClaim === loan.originalAttemptClaim,
    'Original admin/public-domain/request/upload binding changed'
  );
}

/** Synchronous mutation permission, deliberately distinct from admitted-safe original custody. */
export function assertOriginalColdSourceEnrollmentAdministrationEffect(
  loan: RecoveryOriginalColdSourceEnrollmentAdministration
): void {
  const administration = originalBootstrapAdministrations.get(loan),
    state = administration && originalBootstrapTransports.get(administration.owner);
  issuerRequire(
    administration?.live &&
      administration.loan === loan &&
      state?.administration === administration &&
      state.enrollment.version === 2 &&
      !state.first &&
      !administration.call.first &&
      !administration.completionEntered &&
      !administration.httpSettled &&
      administration.call.controlEntered &&
      administration.call.requestEnded &&
      administration.call.request.complete &&
      !administration.call.socketClosed &&
      !administration.call.responseFinished,
    'SAME live original admin effect permission required; completed HTTP custody grants no new effects'
  );
  administration.effects.assertAvailable();
}

export function claimOriginalColdSourceEnrollmentAdministrationEffect(
  loan: RecoveryOriginalColdSourceEnrollmentAdministration,
  phase: 'input' | 'pending' | 'materialization' | 'activation'
): void {
  assertOriginalColdSourceEnrollmentAdministrationEffect(loan);
  originalBootstrapAdministrations.get(loan)!.effects.claim(phase);
}
const originalAdministrationWait =
  RecoveryColdMachineBootstrapAuthority.prototype.withOriginalSourceEnrollmentAdministration;
export function withOriginalColdSourceEnrollmentAdministration<T>(
  owner: RecoveryColdMachineBootstrapAuthority,
  upload: RecoveryOriginalColdConfigurationUpload,
  use: (loan: RecoveryOriginalColdSourceEnrollmentAdministration) => Promise<T>
): Promise<T> {
  issuerRequire(originalBootstrapTransports.has(owner), 'Actual original nonadmitting listener required');
  return originalAdministrationWait.call(owner, upload, use) as Promise<T>;
}

/** Positive original handover custody only. This cannot activate, close or replace a request,
 * mint an ACK, or release an uncertain owner. It awaits the actual original completion tasks. */
/** Authenticate the SAME private original bootstrap/upload/admin completion before any Host input getter. */
export async function assertOriginalColdSourceEnrollmentBootstrap(
  bootstrap: RecoveryColdMachineBootstrapAuthority,
  upload: RecoveryOriginalColdConfigurationUpload,
  completion: RecoveryOriginalColdSourceEnrollmentCompletion
): Promise<void> {
  const original = originalBootstrapCompletions.get(completion),
    state = originalBootstrapTransports.get(bootstrap),
    held = originalBootstrapUploads.get(upload);
  issuerRequire(
    original &&
      state &&
      held &&
      held.owner === bootstrap &&
      state.upload === held &&
      held.loan === upload &&
      original.administration.owner === bootstrap &&
      original.administration.upload === held &&
      original.administration.loan.upload === upload &&
      original.administration.completion === completion,
    'SAME privately authenticated original bootstrap/upload/admin completion required'
  );
  await assertOriginalColdSourceEnrollmentCompletion(completion);
  await assertOriginalColdConfigurationUpload(upload);
  issuerRequire(
    originalBootstrapTransports.get(bootstrap) === state &&
      state.upload === held &&
      original.administration.completion === completion,
    'Original bootstrap membership changed during assertion'
  );
}

/** Factual bootstrap Catalog custody only; it grants no completed FIRST or source effects. */
export async function assertOriginalColdBootstrapCatalog(
  bootstrap: RecoveryColdMachineBootstrapAuthority,
  catalog: RecoveryCatalogFiles
): Promise<void> {
  const state = originalBootstrapTransports.get(bootstrap);
  issuerRequire(
    state && state.catalog === catalog && !state.first && !state.closeEntered,
    'SAME privately captured FIRST Catalog required before original input access'
  );
  const directory = state.catalogDirectory;
  issuerRequire(directory, 'Original bootstrap Catalog directory was not positively captured');
  await originalCatalogDirectoryLoan.call(catalog, async (actual) => {
    issuerRequire(
      actual.path === directory.path && actual.file === directory.file && actual.original === directory.original,
      'SAME actual FIRST Catalog directory FD/identity required'
    );
    await assertRecoveryDirectory(directory);
  });
  issuerRequire(
    originalBootstrapTransports.get(bootstrap) === state &&
      state.catalog === catalog &&
      state.catalogDirectory === directory &&
      !state.first &&
      !state.closeEntered,
    'Original FIRST Catalog membership changed during assertion'
  );
}

/** The base must retain the concrete Catalog that published this SAME FIRST/admin history. */
export async function assertOriginalColdSourceEnrollmentCatalog(
  bootstrap: RecoveryColdMachineBootstrapAuthority,
  upload: RecoveryOriginalColdConfigurationUpload,
  completion: RecoveryOriginalColdSourceEnrollmentCompletion,
  catalog: RecoveryCatalogFiles
): Promise<void> {
  const state = originalBootstrapTransports.get(bootstrap),
    original = originalBootstrapCompletions.get(completion),
    held = originalBootstrapUploads.get(upload);
  issuerRequire(
    state &&
      original &&
      held &&
      state.catalog === catalog &&
      state.catalogDirectory &&
      held.owner === bootstrap &&
      state.upload === held &&
      held.loan === upload &&
      original.administration.owner === bootstrap &&
      original.administration.upload === held &&
      original.administration.completion === completion,
    'SAME privately captured FIRST Catalog required before original input access'
  );
  await assertOriginalColdSourceEnrollmentBootstrap(bootstrap, upload, completion);
  await assertOriginalColdBootstrapCatalog(bootstrap, catalog);
  issuerRequire(
    originalBootstrapTransports.get(bootstrap) === state &&
      state.catalog === catalog &&
      original.administration.completion === completion,
    'Original FIRST Catalog membership changed during assertion'
  );
}

export async function assertOriginalColdSourceEnrollmentHandover(
  completion: RecoveryOriginalColdSourceEnrollmentCompletion,
  control: RecoveryAzureColdControl
): Promise<void> {
  const original = originalBootstrapCompletions.get(completion),
    administration = original?.administration,
    state = administration && originalBootstrapTransports.get(administration.owner);
  issuerRequire(
    original &&
      state &&
      administration.completion === completion &&
      state.administration === administration &&
      state.candidate?.control === control &&
      state.activeOwner &&
      issuers.has(state.activeOwner) &&
      state.phase === 'active' &&
      !state.first,
    'SAME original completed admin/upload/ACTIVE owner required before handover getters'
  );
  const candidate = state.candidate,
    activeOwner = state.activeOwner;
  issuerRequire(
    administration.completionActual && state.activationActual,
    'Original completion/activation tasks must be retained'
  );
  await administration.completionActual;
  await state.activationActual;
  await assertOriginalColdSourceEnrollmentCompletion(completion);
  const runtime = await assertOriginalColdSourceRuntimeInput(control),
    upload = administration.upload;
  issuerRequire(
    state.upload === upload &&
      upload.loan === completion.administration.upload &&
      state.candidate === candidate &&
      state.activeOwner === activeOwner &&
      candidate.control === control &&
      runtime.original.file === completion.result.sourceRuntime.file &&
      runtime.original.binding === completion.result.sourceRuntime.binding &&
      candidate.sourceRuntimeFile === runtime.original.file &&
      candidate.sourceRuntimeBinding === runtime.original.binding,
    'Original ACTIVE runtime FH/accepted source upload differs at handover'
  );
  await administration.call.complete;
  await upload.call.complete;
  for (const call of [administration.call, upload.call])
    issuerRequire(
      call.requestEnded &&
        call.request.complete &&
        call.responseFinished &&
        call.requestClosed &&
        call.responseClosed &&
        call.socketClosed &&
        call.controlReturned &&
        !call.first,
      'Original admin/source response task/EOF/socket closure is not positively settled'
    );
  issuerRequire(
    administration.httpSettled &&
      administration.effects.observation().closed &&
      state.calls.size === 0 &&
      state.queued.size === 0 &&
      state.rejectedUpgrades.size === 0 &&
      !state.first,
    'Original nonadmitting handover retains unsettled work'
  );
}
export interface RecoveryOriginalColdSourceEnrollmentCompletion {
  readonly kind: 'original-source-enrollment-http-completion';
  readonly administration: RecoveryOriginalColdSourceEnrollmentAdministration;
  readonly result: RecoveryOriginalColdSourceEnrollmentResult;
  readonly reference: Readonly<{ path: string; sha256: string }>;
}
interface OriginalBootstrapCompletion {
  readonly administration: OriginalBootstrapAdministration;
  readonly input: import('../deployment/RecoveryDeploymentHost.js').RecoveryHeldColdSourceRuntimeMaterializationInput;
  readonly result: RecoveryOriginalColdSourceEnrollmentResult;
  readonly record: RecoveryColdSourceEnrollmentCompletion;
}
const originalBootstrapCompletions = new WeakMap<
  RecoveryOriginalColdSourceEnrollmentCompletion,
  OriginalBootstrapCompletion
>();
export async function assertOriginalColdSourceEnrollmentCompletion(
  loan: RecoveryOriginalColdSourceEnrollmentCompletion
): Promise<void> {
  const original = originalBootstrapCompletions.get(loan),
    state = original && originalBootstrapTransports.get(original.administration.owner);
  issuerRequire(
    original &&
      state &&
      !state.first &&
      original.administration.completion === loan &&
      original.administration.httpSettled &&
      original.administration.call.controlReturned &&
      original.administration.call.socketClosed &&
      original.result === loan.result,
    'Same original positive admin HTTP/completion publication required'
  );
  await assertOriginalColdSourceEnrollmentAdministration(loan.administration);
  await assertOriginalColdSourceEnrollmentResult(loan.result, original.input);
  issuerRequire(
    loan.administration === original.administration.loan && original.administration.completion === loan,
    'Original completion lifetime changed'
  );
}
const originalAdministrationComplete =
  RecoveryColdMachineBootstrapAuthority.prototype.completeOriginalSourceEnrollmentAdministration;
export function completeOriginalColdSourceEnrollmentAdministration(
  owner: RecoveryColdMachineBootstrapAuthority,
  administration: RecoveryOriginalColdSourceEnrollmentAdministration,
  input: import('../deployment/RecoveryDeploymentHost.js').RecoveryHeldColdSourceRuntimeMaterializationInput,
  result: RecoveryOriginalColdSourceEnrollmentResult
): Promise<RecoveryOriginalColdSourceEnrollmentCompletion> {
  issuerRequire(originalBootstrapTransports.has(owner), 'Actual original listener required for admin HTTP completion');
  return originalAdministrationComplete.call(owner, administration, input, result);
}

const originalSourceEnrollmentPreparation =
  RecoveryColdMachineBootstrapAuthority.prototype.prepareOriginalSourceEnrollmentActivation;
export function prepareOriginalColdSourceEnrollmentActivation(
  owner: RecoveryColdMachineBootstrapAuthority,
  upload: RecoveryOriginalColdConfigurationUpload,
  completion: RecoveryOriginalColdSourceEnrollmentCompletion,
  control: RecoveryAzureColdControl
): Promise<void> {
  issuerRequire(originalBootstrapTransports.has(owner), 'Same original listener required for v2 source activation');
  return originalSourceEnrollmentPreparation.call(owner, upload, completion, control);
}

function configurationContextSha256(context: Readonly<ColdSourceExecutionContext>): string {
  const bytes = coldSourceExecutionContextBytes(context);
  try {
    return createHash('sha256').update(bytes).digest('hex');
  } finally {
    bytes.fill(0);
  }
}

interface OriginalRejectedUpgrade {
  readonly request: IncomingMessage;
  readonly socket: TLSSocket;
  readonly head: Buffer;
  requestClosed: boolean;
  socketClosed: boolean;
  first?: { actual: unknown };
}

/** Same existing A listener, with only current durable-state readback after initial FIRST.
 * It has no historical native WebSocket/grant/admission implementation. */
export class RecoveryColdMachineAuthority {
  private readonly calls = new Set<OriginalIssuerCall>();
  private readonly upgrades = new Set<OriginalRejectedUpgrade>();
  private readonly usedNonces = new Set<string>();
  private readonly keeper: ReturnType<typeof setInterval>;
  private key?: KeyObject;
  private server?: https.Server;
  private first?: { actual: unknown };

  private constructor(
    private readonly control: RecoveryAzureColdControl,
    private readonly originalKey: ColdMachineOriginalIssuerKey,
    private readonly listen: ColdMachineIssuerListen,
    private readonly bootstrapTransport?: OriginalBootstrapTransport
  ) {
    issuerRequire(control instanceof RecoveryAzureColdControl, 'Actual A Control required');
    const e = control.enrollment,
      cert = listen.tls.cert;
    issuerRequire(
      isIP(listen.address) === 4 &&
        e.currentIssuer.addresses.includes(listen.address) &&
        listen.tls.ca &&
        listen.tls.key &&
        (typeof cert === 'string' || Buffer.isBuffer(cert)),
      'Exact enrolled original listener/TLS required'
    );
    issuerRequire(
      createHash('sha256').update(new X509Certificate(cert).raw).digest('hex') ===
        e.currentIssuer.serverCertificateSha256,
      'Original current issuer TLS leaf differs'
    );
    this.originalKey = Object.freeze({ ...originalKey });
    this.listen = Object.freeze({ address: listen.address, tls: Object.freeze({ ...listen.tls }) });
    this.keeper = setInterval(() => {
      void this.calls.size;
      void this.upgrades.size;
    }, 250);
    issuers.add(this);
    activatedIssuerDispatchers.set(this, {
      request: (request, response) => this.acceptOriginal(request, response),
      upgrade: (request, socket, head) => this.rejectUpgrade(request, socket, head)
    });
  }

  private get enrollment() {
    return this.control.enrollment;
  }

  private hold(): Promise<never> {
    return new Promise<never>(() => {});
  }

  static async fromOriginalBootstrap(
    bootstrap: RecoveryColdMachineBootstrapAuthority,
    control: RecoveryAzureColdControl
  ): Promise<RecoveryColdMachineAuthority> {
    const state = originalBootstrapTransports.get(bootstrap);
    issuerRequire(
      state?.phase === 'activating' &&
        state.candidate?.control === control &&
        state.server &&
        state.upload &&
        !state.first &&
        !state.activeConstructionEntered,
      'SAME prepared original listener required'
    );
    state.activeConstructionEntered = true;
    let owner: RecoveryColdMachineAuthority | undefined;
    try {
      await assertOriginalColdConfigurationUpload(state.upload.loan);
      const runtime = await assertOriginalColdSourceRuntimeInput(control);
      issuerRequire(
        runtime.original.file === state.candidate.sourceRuntimeFile &&
          runtime.original.binding === state.candidate.sourceRuntimeBinding,
        'Original active runtime FD changed'
      );
      owner = new RecoveryColdMachineAuthority(control, state.originalKey, state.listen, state);
      owner.server = state.server;
      await owner.loadOriginalSigningKey();
      await assertOriginalColdConfigurationUpload(state.upload.loan);
      return owner;
    } catch (error_) {
      state.first ??= { actual: error_ };
      if (owner) {
        owner.first ??= { actual: error_ };
      }
      return new Promise<never>(() => {});
    }
  }

  static async openOriginalCurrentRead(
    control: RecoveryAzureColdControl,
    loan: RecoveryOriginalCurrentColdInputs
  ): Promise<RecoveryColdMachineAuthority> {
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    await control.assertOriginalCurrentReadInputs(loan);
    const facts = await host.readOriginalCurrentColdSelection(loan);
    return host.withOriginalCurrentColdInput(loan, 'issuer-key', (key) =>
      host.withOriginalCurrentColdInput(loan, 'tls-ca', async (ca) =>
        host.withOriginalCurrentColdInput(loan, 'tls-server', async (server) => {
          const read = async (input: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>): Promise<Buffer> => {
            await assertBoundPrivateFile(input.file, input.binding);
            issuerRequire(input.binding.bytes > 0 && input.binding.bytes <= 65536, 'Bounded actual TLS input required');
            const raw = Buffer.alloc(input.binding.bytes);
            let at = 0;
            while (at < raw.length) {
              const part = await input.file.read(raw, at, raw.length - at, at);
              issuerRequire(part.bytesRead > 0, 'Original TLS input truncated');
              at += part.bytesRead;
            }
            issuerRequire(
              (await input.file.read(Buffer.alloc(1), 0, 1, at)).bytesRead === 0,
              'Original TLS input has extra bytes'
            );
            await assertBoundPrivateFile(input.file, input.binding);
            return raw;
          };
          const caBytes = await read(ca),
            serverBytes = await read(server);
          let owner: RecoveryColdMachineAuthority | undefined;
          try {
            owner = new RecoveryColdMachineAuthority(control, key, {
              address: facts.wrapper.issuer.addresses[0],
              tls: { ca: caBytes, cert: serverBytes, key: serverBytes }
            });
            await owner.loadOriginalSigningKey();
            await owner.listenOriginal();
            await control.assertOriginalCurrentReadInputs(loan);
            return owner;
          } catch (error_) {
            if (owner) {
              owner.first ??= { actual: error_ };
            }
            return new Promise<never>(() => {});
          }
          // TLS context retains its original material; the same Host loans remain held for the live listener.
        })
      )
    );
  }

  private async loadOriginalSigningKey(): Promise<void> {
    await assertBoundPrivateFile(this.originalKey.file, this.originalKey.binding);
    issuerRequire(
      this.originalKey.binding.bytes > 0 && this.originalKey.binding.bytes <= 16384,
      'Original bounded issuer private key required'
    );
    const bytes = Buffer.alloc(this.originalKey.binding.bytes);
    let used = 0;
    try {
      while (used < bytes.length) {
        const read = await this.originalKey.file.read(bytes, used, bytes.length - used, used);
        issuerRequire(read.bytesRead > 0, 'Original issuer key is truncated');
        used += read.bytesRead;
      }
      issuerRequire(
        (await this.originalKey.file.read(Buffer.alloc(1), 0, 1, used)).bytesRead === 0,
        'Original issuer key has extra bytes'
      );
      await assertBoundPrivateFile(this.originalKey.file, this.originalKey.binding);
      this.key = createPrivateKey(bytes);
      const publicKey = createPublicKey(this.key).export({ format: 'jwk' });
      issuerRequire(
        this.key.asymmetricKeyType === 'ed25519' && publicKey.x === this.enrollment.currentIssuer.signingPublicKey,
        'Actual independent issuer signing key differs'
      );
    } finally {
      bytes.fill(0);
    }
  }

  private async listenOriginal(): Promise<void> {
    const origin = new URL(this.enrollment.currentIssuer.origin);
    const server = https.createServer(
      { ...this.listen.tls, minVersion: 'TLSv1.3', requestCert: true, rejectUnauthorized: false, maxHeaderSize: 32768 },
      (request, response) => this.acceptOriginal(request, response)
    );
    this.server = server;
    server.maxConnections = 32;
    server.on('error', (actual) => {
      this.first ??= { actual };
    });
    server.on('upgrade', (request, socket, head) => this.rejectUpgrade(request, socket as TLSSocket, head));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: this.listen.address, port: Number(origin.port || 443), exclusive: true }, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
  }

  private rejectUpgrade(request: IncomingMessage, socket: TLSSocket, head: Buffer): void {
    const actual: OriginalRejectedUpgrade = {
      request,
      socket,
      head,
      requestClosed: request.destroyed,
      socketClosed: socket.destroyed
    };
    this.upgrades.add(actual);
    const settle = () => {
      if (actual.requestClosed && actual.socketClosed && !actual.first) this.upgrades.delete(actual);
    };
    request.once('close', () => {
      actual.requestClosed = true;
      settle();
    });
    socket.once('close', () => {
      actual.socketClosed = true;
      settle();
    });
    request.on('error', (error) => {
      actual.first ??= { actual: error };
    });
    socket.on('error', (error) => {
      actual.first ??= { actual: error };
    });
    // Fixed mode has no upgrade protocol. Retain original objects until their actual closure.
    socket.destroy();
    settle();
  }

  private acceptOriginal(request: IncomingMessage, response: ServerResponse): void {
    const call: OriginalIssuerCall = {
      request,
      response,
      socket: request.socket as TLSSocket,
      changed: [],
      requestEnded: false,
      requestClosed: false,
      responseFinished: false,
      responseClosed: false,
      socketClosed: false,
      controlEntered: false,
      controlReturned: false,
      cancelEntered: false,
      complete: Promise.resolve()
    };
    this.calls.add(call);
    const notify = () => {
        for (const fn of call.changed.splice(0)) fn();
      },
      fail = (actual: unknown) => {
        call.first ??= { actual };
        notify();
      };
    request.once('end', () => {
      call.requestEnded = true;
      notify();
    });
    request.once('close', () => {
      call.requestClosed = true;
      notify();
    });
    request.on('error', fail);
    response.once('finish', () => {
      call.responseFinished = true;
      notify();
    });
    response.once('close', () => {
      call.responseClosed = true;
      notify();
    });
    response.on('error', fail);
    call.socket.once('close', () => {
      call.socketClosed = true;
      notify();
    });
    call.socket.on('error', fail);
    call.complete = this.performOriginal(call).catch((actual) => {
      call.first ??= { actual };
      this.first ??= { actual };
      return this.hold();
    });
  }

  private async untilClosed(call: OriginalIssuerCall): Promise<void> {
    while (!call.requestClosed || !call.responseClosed || !call.socketClosed)
      await new Promise<void>((resolve) => {
        call.changed.push(resolve);
      });
  }

  private async performOriginal(call: OriginalIssuerCall): Promise<void> {
    try {
      const origin = new URL(this.enrollment.currentIssuer.origin),
        peer = call.socket.getPeerCertificate(),
        length = call.request.headers['content-length'];
      issuerRequire(
        !this.first &&
          !this.bootstrapTransport?.first &&
          this.calls.size <= 32 &&
          call.socket.authorized &&
          peer.raw &&
          call.request.headers.host === origin.host &&
          call.socket.servername === origin.hostname &&
          createHash('sha256').update(peer.raw).digest('hex') ===
            this.enrollment.currentIssuer.recipientBackendCertificateSha256,
        'Exact independently enrolled recipient mTLS peer required'
      );
      issuerRequire(
        call.request.method === 'POST' &&
          call.request.url === COLD_CURRENT_NATIVE_QUERY_PATH &&
          call.request.headers['content-type'] === 'application/json' &&
          call.request.headers['transfer-encoding'] === undefined &&
          call.request.headers['content-encoding'] === undefined &&
          typeof length === 'string' &&
          /^[1-9]\d{0,3}$/.test(length) &&
          Number(length) <= COLD_CURRENT_NATIVE_QUERY_BYTES,
        'Fixed bounded current-A completion query required'
      );
      const parts: Buffer[] = [];
      let used = 0;
      for await (const part of call.request) {
        const bytes = Buffer.from(part);
        used += bytes.length;
        issuerRequire(used <= Number(length), 'Query exceeds exact content length');
        parts.push(bytes);
      }
      issuerRequire(
        call.requestEnded && call.request.complete && !call.first && used === Number(length),
        'Original query EOF/length differs'
      );
      const query = parseColdCurrentNativeCompletionQueryBytes(Buffer.concat(parts, used));
      issuerRequire(
        this.usedNonces.size < 4096 && !this.usedNonces.has(query.nonce),
        'Fresh bounded current-read nonce required'
      );
      this.usedNonces.add(query.nonce);
      call.controlEntered = true;
      const bytes = await this.control.readOriginalCurrentNativeCompletion(query),
        reply = ColdCurrentNativeCompletionReplySchema.parse(JSON.parse(bytes.toString('utf8')));
      issuerRequire(
        !this.first && !call.first && !call.socketClosed && Date.parse(reply.payload.expiresAt) > Date.now(),
        'Original read response expired/unavailable'
      );
      call.response.writeHead(200, {
        'content-type': 'application/json',
        'content-length': String(bytes.length),
        connection: 'close'
      });
      await new Promise<void>((resolve, reject) =>
        call.response.end(bytes, (actual?: Error) => (actual ? reject(actual) : resolve()))
      );
      await this.untilClosed(call);
      issuerRequire(call.responseFinished && !call.first, 'Original read response/socket closure remains unknown');
      call.controlReturned = true;
      this.calls.delete(call);
    } catch (error_) {
      call.first ??= { actual: error_ };
      if (call.controlEntered) {
        this.first ??= { actual: error_ };
        return this.hold();
      }
      if (!call.socketClosed && !call.cancelEntered) {
        call.cancelEntered = true;
        call.socket.destroy();
      }
      await this.untilClosed(call);
      this.calls.delete(call);
    }
  }
}
