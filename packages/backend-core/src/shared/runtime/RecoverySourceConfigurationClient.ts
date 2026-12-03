import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import https, { type RequestOptions } from 'node:https';
import { checkServerIdentity, type SecureContextOptions, type TLSSocket } from 'node:tls';
import { createHash, randomBytes } from 'node:crypto';
import type { ClientRequest, IncomingMessage } from 'node:http';
import {
  COLD_MACHINE_FRAME_BYTES, verifyColdConfigurationIssuerMessageV2, coldSourceExecutionContextBytes,
  coldSourceConfigurationUploadV2Bytes, type ColdSourceExecutionContext
} from '@gaia-framework/workspace-machine-protocol';
import fs from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { dirname } from 'node:path';
import { isIP, type TcpNetConnectOpts } from 'node:net';
import type { ConfigService } from '@gaia-framework/config';
import {
  withOriginalBackendConfigurationObservation, assertOriginalBackendConfigurationObservation, assertOriginalBackendConfigurationStartupEnvironment, assertCompletedBackendConfigurationStartup,
  serializeOriginalBackendConfigurationObservation, type OriginalBackendConfigurationObservation
} from '../../config/config.js';

export interface ColdMachineAuthorityConnection {
  readonly deploymentId: string;
  readonly enrollmentId: string;
  readonly origin: string;
  readonly addresses: readonly string[];
  readonly serverCertificateSha256: string;
  /** Canonical32-byte Ed25519 JWK x/base64url, pinned outside captured SQL. */
  readonly issuerPublicKey: string;
  readonly tls: Pick<SecureContextOptions, 'ca' | 'cert' | 'key' | 'passphrase'>;
}
interface OriginalIssuerRequest {
  readonly requestBytes: Buffer;
  readonly wall: number;
  readonly mono: number;
  readonly keeper: ReturnType<typeof setInterval>;
  entered: boolean;
  request?: ClientRequest;
  response?: IncomingMessage;
  socket?: TLSSocket;
  requestClosed: boolean;
  responseEnded: boolean;
  responseClosed: boolean;
  socketClosed: boolean;
  transportFailed: boolean;
  first?: { actual: unknown };
  bytes: number;
  chunks: Buffer[];
  changed?: () => void;
}
type ProtectedStartupInstallation = Readonly<{ role: 'source'; sourceVmId: string; version: 4 }>;
const protectedStartupInstallations = new WeakMap<RecoverySourceConfigurationClient, ProtectedStartupInstallation>();
interface OriginalConfigurationStartup {
  readonly configService: ConfigService; readonly actual: Promise<void>;
  client?: RecoverySourceConfigurationClient; loan?: OriginalBackendConfigurationObservation;
  recordSha256?: string; validatedSha256?: string; role?: 'source';
  ready: boolean; first?: { actual: unknown };
}
const originalConfigurationStartups = new WeakMap<ConfigService, OriginalConfigurationStartup>();
const clients = new Set<RecoverySourceConfigurationClient>();
interface OriginalInstallationRead {
  readonly keeper: ReturnType<typeof setInterval>;
  fd?: number;
  openEntered: boolean;
  openReturned: boolean;
  closeEntered: boolean;
  closeReturned: boolean;
  first?: { actual: unknown };
}
const installationReads = new Set<OriginalInstallationRead>();
const installationPath = '/etc/gaia/recovery-owned-machine-authority.json';
// Exact shipped apps/backend final image principal, independently qualified again at deployment.
const backendUid = 10001, backendGid = 10001;
class ProtectedIssuerConfigurationRefusal extends Error {
  readonly #original: unknown;

  constructor(actual: unknown) {
    super('Protected independent issuer configuration refused');
    this.name = 'ProtectedIssuerConfigurationRefusal';
    this.#original = actual; // Private parser errors may contain a JSON/key excerpt; never expose them through cause/message/log fields.
  }

  get originalErrorRetained(): boolean { return this.#original !== undefined; }
}

function requireAuthority(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

/** Checked source-FIRST configuration transport only; never a native classification or recipient grant. */
export class RecoverySourceConfigurationClient {
  private readonly options: Readonly<ColdMachineAuthorityConnection>;
  private readonly active = new Set<OriginalIssuerRequest>();
  private readonly originalConfigurationCalls = new Set<OriginalIssuerRequest>();
  private sourceContextAttempt?: { readonly loan: OriginalBackendConfigurationObservation; readonly sourceVmId: string; context?: ColdSourceExecutionContext; ready: boolean; first?: { actual: unknown } };
  private first?: { actual: unknown };
  private closed = false;

  /** The qualified normal backend has a concrete protected startup input, not an optional restored SQL marker.
   * Its original explicit A/TLS values are installed by the independent deployment owner before startup. */
  static fromProtectedInstallation(): RecoverySourceConfigurationClient {
    requireAuthority(process.platform === 'linux' && process.getuid && process.getgid && process.getgroups,
      'Qualified issuer installation requires the approved Linux principal APIs');
    const serviceUid = process.getuid(), serviceGid = process.getgid();
    requireAuthority(serviceUid === backendUid && serviceGid === backendGid
      && process.getgroups().every(group => group === serviceGid),
      'Qualified backend must use its explicit isolated service group');
    const owner: OriginalInstallationRead = {
      keeper: setInterval(() => { void owner.fd; }, 250),
      openEntered: false, openReturned: false, closeEntered: false, closeReturned: false
    };
    installationReads.add(owner);
    let bytes: Buffer | undefined;
    try {
      verifyInstallationParents();
      owner.openEntered = true;
      owner.fd = fs.openSync(installationPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      owner.openReturned = true;
      const before = fs.fstatSync(owner.fd, { bigint: true });
      const permittedMode = 0o440n;
      requireAuthority(before.isFile() && before.uid === 0n && before.gid === BigInt(serviceGid) && before.nlink === 1n
        && (before.mode & 0o7777n) === permittedMode && before.size > 0n && before.size <= 32768n,
        'Protected independent issuer installation is unsafe');
      bytes = Buffer.alloc(Number(before.size));
      let used = 0;
      while (used < bytes.length) {
        const count = fs.readSync(owner.fd, bytes, used, bytes.length - used, used);
        requireAuthority(count > 0, 'Original independent issuer installation is truncated');
        used += count;
      }
      requireAuthority(fs.readSync(owner.fd, Buffer.alloc(1), 0, 1, bytes.length) === 0,
        'Original independent issuer installation has trailing bytes');
      const after = fs.fstatSync(owner.fd, { bigint: true }), named = fs.lstatSync(installationPath, { bigint: true });
      sameInstallationFile(before, after);
      sameInstallationFile(after, named);
      verifyInstallationParents();
    } catch (error) { owner.first ??= { actual: error }; }
    finally {
      if (owner.fd !== undefined) {
        owner.closeEntered = true;
        try {
          fs.closeSync(owner.fd);
          owner.closeReturned = true;
        }
        catch (error) { owner.first ??= { actual: error }; }
      }
      const knownNoAcquisition = !owner.openEntered || !owner.openReturned && owner.first
        && typeof owner.first.actual === 'object' && owner.first.actual !== null && 'code' in owner.first.actual
        && ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENXIO'].includes(String(owner.first.actual.code));
      if (owner.closeReturned || knownNoAcquisition) {
        clearInterval(owner.keeper);
        installationReads.delete(owner);
      }
      // A returned fd without a positive sole close acknowledgement, or an unknown unreturned open, stays referenced.
    }
    if (owner.first) {
      bytes?.fill(0);
      throw owner.first.actual;
    }
    requireAuthority(owner.closeReturned && bytes, 'Positive original issuer input read and close required');
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes), input: unknown = JSON.parse(text);
      requireAuthority(input !== null && typeof input === 'object' && !Array.isArray(input), 'Closed issuer input required');
      const row = input as Record<string, unknown>;
      const keys = ['version', 'purpose', 'servicePrincipal', 'deploymentId', 'enrollmentId', 'origin', 'addresses', 'serverCertificateSha256', 'issuerPublicKey', 'tls',
        'startup'];
      requireAuthority(Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key))
        && row.version === 4 && row.purpose === 'qualified-deployment-independent-machine-authority'
        && JSON.stringify(row) + '\n' === text, 'Unknown, duplicate or noncanonical issuer installation fields');
      const principal = row.servicePrincipal as Record<string, unknown>;
      requireAuthority(principal !== null && typeof principal === 'object' && !Array.isArray(principal)
        && Object.keys(principal).length === 2 && principal.uid === serviceUid && principal.gid === serviceGid,
        'Actual backend principal differs from the independently approved installation binding');
      const tls = row.tls as Record<string, unknown>;
      requireAuthority(tls !== null && typeof tls === 'object' && !Array.isArray(tls)
        && Object.keys(tls).length === 3 && ['ca', 'cert', 'key'].every(key =>
          typeof tls[key] === 'string' && (tls[key] as string).length > 0), 'Explicit protected TLS material required');
      for (const key of ['deploymentId', 'enrollmentId', 'origin', 'serverCertificateSha256', 'issuerPublicKey']) {
        requireAuthority(typeof row[key] === 'string', 'Explicit issuer public field required');
      }
      const client = new RecoverySourceConfigurationClient({
        deploymentId: row.deploymentId as string,
        enrollmentId: row.enrollmentId as string, origin: row.origin as string, addresses: parseColdIssuerAddresses(row.addresses),
        serverCertificateSha256: row.serverCertificateSha256 as string, issuerPublicKey: row.issuerPublicKey as string,
        tls: { ca: tls.ca as string, cert: tls.cert as string, key: tls.key as string }
      });
      protectedStartupInstallations.set(client, parseProtectedStartupInstallation(row.startup));
      return client;
    } catch (error_) { throw new ProtectedIssuerConfigurationRefusal(error_); }
    finally { bytes.fill(0); }
  }

  constructor(input: ColdMachineAuthorityConnection) {
    const origin = new URL(input.origin), issuer = Buffer.from(input.issuerPublicKey, 'base64url');
    requireAuthority(origin.protocol === 'https:' && origin.origin === input.origin && !origin.username && !origin.password
      && isIP(origin.hostname) === 0,
      'Fixed protected independent issuer origin required');
    requireAuthority(uuid.test(input.deploymentId) && uuid.test(input.enrollmentId)
      && /^[a-f0-9]{64}$/.test(input.serverCertificateSha256) && issuer.length === 32
      && issuer.toString('base64url') === input.issuerPublicKey, 'Explicit independently approved issuer enrollment/key required');
    requireAuthority(input.tls.ca && input.tls.cert && input.tls.key, 'Explicit backend-to-A mutual TLS credentials required');
    this.options = Object.freeze({ ...input, addresses: Object.freeze(parseColdIssuerAddresses(input.addresses)), tls: Object.freeze({ ...input.tls }) });
    clients.add(this);
  }

  assertObservationCloseable(): void {
    this.usable();
    requireAuthority(this.active.size === 0, 'Original A request remains pending');
  }

  custodyObservation() { return { activeOriginalRequests: this.active.size, refused: this.first !== undefined, closed: this.closed }; }

  closeObservations(): void {
    this.assertObservationCloseable();
    this.closed = true;
    clients.delete(this);
  }

  /** Checked SOURCE V4 only. Recipient readiness/classification is a separate owner. */
  async prepareOriginalConfiguration(loan: OriginalBackendConfigurationObservation): Promise<void> {
    this.usable();
    assertOriginalBackendConfigurationObservation(loan);
    const startup = protectedStartupInstallations.get(this);
    requireAuthority(startup?.role === 'source' && startup.version === 4, 'Explicit protected SOURCE V4 startup required');
    const validated = closedStartupObject(loan.record.validated), storage = closedStartupObject(validated.objectStorage),
      azure = closedStartupObject(storage.azure), recovery = closedStartupObject(azure.recoveryOwned);
    requireAuthority(storage.enabled === true && storage.provider === 'azure' && azure.mode === 'recovery-owned'
      && recovery.role === 'source' && recovery.enrollmentId === this.options.enrollmentId,
      'Actual frozen normal configuration and separately protected source role differ');
    const raw = serializeOriginalBackendConfigurationObservation(loan);
    try { await this.prepareOriginalSourceConfigurationV2(loan, startup.sourceVmId, configurationBytesSha(raw)); }
    finally { raw.fill(0); }
  }

  /** New source profile: genuine FIRST/native context is uploaded as DATA and
   * independently rejoined by A before actual materialized/enrolled runtime. */
  private async prepareOriginalSourceConfigurationV2(loan: OriginalBackendConfigurationObservation, sourceVmId: string, recordSha: string): Promise<void> {
    requireAuthority(!this.sourceContextAttempt, 'Original source context startup cannot replay');
    const attempt: NonNullable<RecoverySourceConfigurationClient['sourceContextAttempt']> = { loan, sourceVmId, ready: false };
    this.sourceContextAttempt = attempt;
    let contextBytes: Buffer | undefined, prebudget: Buffer | undefined;
    try {
      const context = captureOriginalSourceExecutionContext(loan);
      attempt.context = context;
      contextBytes = coldSourceExecutionContextBytes(context);
      const contextSha = configurationBytesSha(contextBytes), requestNonce = randomBytes(32).toString('hex');
      // Complete wrapper is bounded BEFORE the first original HTTP request. The
      // placeholder occupies exactly the real nonce bytes and grants no future fact.
      prebudget = coldSourceConfigurationUploadV2Bytes({
        version: 2, profile: 'gaia-original-source-configuration-upload-v2',
        enrollmentId: this.options.enrollmentId, nonce: '0'.repeat(64), record: loan.record, executionContext: context
      });
      prebudget.fill(0);
      const recheck = () => {
        assertOriginalBackendConfigurationObservation(loan);
        assertOriginalBackendConfigurationStartupEnvironment(loan);
        const raw = coldSourceExecutionContextBytes(captureOriginalSourceExecutionContext(loan));
        try {
          requireAuthority(raw.equals(contextBytes!),
            'Original source task/boot/cgroup/stdio context changed during startup');
        } finally { raw.fill(0); }
        this.usable();
      };
      recheck();
      const challenge = await this.exchangeConfigurationOriginal('/v1/cold-authority/configuration-challenge', {
        version: 2, enrollmentId: this.options.enrollmentId, sourceVmId, requestNonce, configurationRecordSha256: recordSha, executionContextSha256: contextSha
      });
      const c = verifyColdConfigurationIssuerMessageV2(challenge.bytes, this.options.issuerPublicKey);
      requireAuthority(c.profile === 'gaia-source-configuration-challenge-v2' && c.deploymentId === this.options.deploymentId
        && c.enrollmentId === this.options.enrollmentId && c.sourceVmId === sourceVmId && c.requestNonce === requestNonce
        && c.configurationRecordSha256 === recordSha && c.executionContextSha256 === contextSha, 'Actual source context challenge differs');
      requireConfigurationResponseClock(c, challenge.call);
      recheck();
      const upload = await this.exchangeConfigurationOriginal('/v1/cold-authority/configuration-upload', {
        version: 2,
        profile: 'gaia-original-source-configuration-upload-v2', enrollmentId: this.options.enrollmentId, nonce: c.uploadNonce, record: loan.record, executionContext: context
      });
      recheck();
      const active = verifyColdConfigurationIssuerMessageV2(upload.bytes, this.options.issuerPublicKey);
      requireAuthority(active.profile === 'gaia-source-configuration-active-v2' && active.deploymentId === this.options.deploymentId
        && active.enrollmentId === this.options.enrollmentId && active.sourceVmId === sourceVmId && active.uploadNonce === c.uploadNonce
        && active.configurationRecordSha256 === recordSha && active.executionContextSha256 === contextSha
        && active.validatedSha256 === loan.record.validatedSha256, 'Actual source context materialization/ACTIVE differs');
      requireConfigurationResponseClock(active, upload.call);
      recheck();
      attempt.ready = true;
    } catch (error_) {
      attempt.first ??= { actual: error_ };
      this.first ??= attempt.first;
      throw attempt.first.actual;
    }
    finally {
      contextBytes?.fill(0);
      prebudget?.fill(0);
    }
  }

  assertOriginalConfigurationPrepared(): void {
    this.usable();
    const startup = protectedStartupInstallations.get(this), original = this.sourceContextAttempt;
    requireAuthority(startup?.role === 'source' && startup.version === 4 && original?.ready && !original.first && original.context,
      'SAME genuine source context ACTIVE startup required');
    assertOriginalBackendConfigurationObservation(original.loan);
    assertOriginalBackendConfigurationStartupEnvironment(original.loan);
  }

  /** The checked completed bookend never reopens the active FIRST producer loan. */
  assertOriginalCompletedConfigurationPrepared(config: ConfigService, loan: OriginalBackendConfigurationObservation): void {
    this.usable();
    assertCompletedBackendConfigurationStartup(config, loan);
    const startup = protectedStartupInstallations.get(this), original = this.sourceContextAttempt;
    requireAuthority(startup?.role === 'source' && startup.version === 4 && original?.ready && !original.first && original.context && original.loan === loan,
      'SAME genuine source context ACTIVE startup required');
  }

  private async exchangeConfigurationOriginal(path: '/v1/cold-authority/configuration-challenge' | '/v1/cold-authority/configuration-upload',
    body: unknown): Promise<Readonly<{ bytes: Buffer; call: OriginalIssuerRequest }>> {
    this.usable();
    const requestBytes = Buffer.from(JSON.stringify(body) + '\n');
    requireAuthority(requestBytes.length > 0 && requestBytes.length <= 262144 && this.active.size < 32,
      'Complete original configuration request exceeds fixed bound');
    const call: OriginalIssuerRequest = {
      requestBytes, wall: Date.now(), mono: performance.now(), keeper: setInterval(() => {
        void call.request;
      }, 250),
      entered: false, requestClosed: false, responseEnded: false, responseClosed: false, socketClosed: false,
      transportFailed: false, bytes: 0, chunks: []
    };
    this.active.add(call);
    this.originalConfigurationCalls.add(call);
    try {
      const bytes = await this.sendOriginal(call, path);
      requireAuthority(call.response?.statusCode === 200 && !call.first && call.response.complete
        && call.response.headers['content-type'] === 'application/json' && call.response.headers['content-encoding'] === undefined
        && call.response.headers['transfer-encoding'] === undefined
        && call.response.headers['content-length'] === String(bytes.length),
        'Independent configuration authority refused the original exact response framing');
      return Object.freeze({ bytes, call });
    } catch (error_) {
      call.first ??= { actual: error_ };
      if (call.entered && (call.transportFailed || !call.requestClosed || !call.responseEnded || !call.responseClosed || !call.socketClosed)) {
        this.first ??= { actual: call.first.actual };
        await new Promise<never>(() => { });
      }
      throw call.first.actual;
    } finally {
      if (!this.first) {
        clearInterval(call.keeper);
        this.active.delete(call);
      }
    }
  }

  private usable(): void { requireAuthority(!this.closed && !this.first, 'Original independent issuer is closed or permanently refused'); }

  private sendOriginal(call: OriginalIssuerRequest, path: '/v1/cold-authority/configuration-challenge' | '/v1/cold-authority/configuration-upload'): Promise<Buffer> {
    const origin = new URL(this.options.origin);
    return new Promise<Buffer>((resolve, reject) => {
      const fail = (error: unknown) => {
        call.transportFailed = true;
        call.first ??= { actual: error };
        reject(error);
      };
      call.changed = () => {
        if (!call.requestClosed || !call.responseEnded || !call.responseClosed || !call.socketClosed) return;
        if (call.first) reject(call.first.actual); else resolve(Buffer.concat(call.chunks, call.bytes));
      };
      try {
        call.entered = true;
        const options: RequestOptions & Pick<TcpNetConnectOpts, 'autoSelectFamily'> = {
          protocol: 'https:', hostname: origin.hostname, port: origin.port || 443,
          method: 'POST', path, ...this.options.tls,
          headers: { host: origin.host, connection: 'close', 'content-type': 'application/json', 'content-length': String(call.requestBytes.length) },
          agent: false, minVersion: 'TLSv1.3', rejectUnauthorized: true,
          lookup: coldAuthorityAddressLookup(origin.hostname, this.options.addresses), family: 4, autoSelectFamily: false, servername: origin.hostname,
          checkServerIdentity: (hostname, certificate) => {
            const actual = checkServerIdentity(hostname, certificate);
            if (actual) return actual;
            return createHash('sha256').update(certificate.raw).digest('hex') === this.options.serverCertificateSha256
              ? undefined : new Error('Original independent A certificate differs');
          }
        };
        call.request = https.request(options);
        call.request.on('error', fail);
        call.request.once('close', () => {
          call.requestClosed = true;
          call.changed?.();
        });
        call.request.once('socket', socket => {
          call.socket = socket as TLSSocket;
          socket.on('error', fail);
          socket.once('close', () => {
            call.socketClosed = true;
            call.changed?.();
          });
        });
        call.request.once('response', response => {
          call.response = response;
          response.on('error', fail);
          response.on('data', (part: Buffer) => {
            call.bytes += part.length;
            if (call.bytes > COLD_MACHINE_FRAME_BYTES) {
              call.first ??= { actual: new Error('Independent A response exceeds fixed bound') };
            } else call.chunks.push(Buffer.from(part));
          });
          response.once('end', () => {
            call.responseEnded = true;
            call.changed?.();
          });
          response.once('close', () => {
            call.responseClosed = true;
            call.changed?.();
          });
        });
        call.request.end(call.requestBytes);
      } catch (error) { fail(error); }
    });
  }
}

function closedStartupObject(value: unknown): Record<string, unknown> {
  requireAuthority(value !== null && typeof value === 'object' && !Array.isArray(value), 'Qualified startup object required');
  return value as Record<string, unknown>;
}

function parseProtectedStartupInstallation(value: unknown): ProtectedStartupInstallation {
  const row = closedStartupObject(value);
  requireAuthority(row.role === 'source' && Object.keys(row).length === 2 && Object.hasOwn(row, 'sourceVmId')
    && typeof row.sourceVmId === 'string' && uuid.test(row.sourceVmId), 'Closed independently enrolled SOURCE V4 startup required');
  return Object.freeze({ role: 'source', version: 4, sourceVmId: row.sourceVmId });
}

function configurationBytesSha(value: Buffer): string { return createHash('sha256').update(value).digest('hex'); }

function requireConfigurationResponseClock(value: Readonly<{ issuedAt: string; expiresAt: string }>, call: OriginalIssuerRequest): void {
  const issued = Date.parse(value.issuedAt), expires = Date.parse(value.expiresAt), wall = Date.now(), mono = performance.now();
  requireAuthority(Number.isFinite(issued) && Number.isFinite(expires) && expires > issued && expires - issued <= 30000
    && wall >= call.wall && mono >= call.mono && issued >= call.wall && issued <= wall && wall < expires
    && mono - call.mono <= 7200000 && Math.abs((wall - call.wall) - (mono - call.mono)) <= 2000,
    'Actual original configuration response clock/expiry differs');
}

/** Ordinary and inactive providers take this branch without file/network/issuer construction. */
export function configurationRequiresRecoveryAuthority(configService: ConfigService): boolean {
  return configService.getOptionalBoolean('objectStorage.enabled') === true && configService.getOptionalString('objectStorage.provider') === 'azure'
    && configService.getOptionalString('objectStorage.azure.mode') === 'recovery-owned';
}

class OriginalConfigurationStartupRefusal extends Error {
  readonly #original: unknown;

  constructor(actual: unknown) {
    super('Original recovery-owned configuration startup refused');
    this.#original = actual;
  }

  get originalErrorRetained(): boolean { return this.#original !== undefined; }
}
const originalClientConfigurationPreparation = RecoverySourceConfigurationClient.prototype.prepareOriginalConfiguration;
const originalClientConfigurationAssertion = RecoverySourceConfigurationClient.prototype.assertOriginalConfigurationPrepared;
const originalCompletedClientConfigurationAssertion = RecoverySourceConfigurationClient.prototype.assertOriginalCompletedConfigurationPrepared;
/** The sole accepted task is reserved before producer callbacks/installation I/O. A rejected/unknown task
 * remains permanently associated with this SAME ConfigService; no background cache cleanup retries it. */
export function prepareRecoveryOwnedConfigurationStartup(configService: ConfigService): Promise<void> {
  if (!configurationRequiresRecoveryAuthority(configService)) return Promise.resolve();
  const existing = originalConfigurationStartups.get(configService);
  if (existing) return existing.actual;
  let state!: OriginalConfigurationStartup;
  const actual = Promise.resolve().then(async () => {
    requireAuthority(configService.getOptionalString('objectStorage.azure.recoveryOwned.role') === 'source',
      'Current recipient recovery-owned configuration readiness is unavailable');
    await withOriginalBackendConfigurationObservation(configService, async loan => {
      state.loan = loan;
      assertOriginalBackendConfigurationObservation(loan);
      const client = RecoverySourceConfigurationClient.fromProtectedInstallation();
      state.client = client;
      const startup = protectedStartupInstallations.get(client);
      requireAuthority(startup, 'Protected startup role missing');
      state.role = startup.role;
      state.recordSha256 = loan.sha256;
      state.validatedSha256 = loan.record.validatedSha256;
      await originalClientConfigurationPreparation.call(client, loan);
      assertOriginalBackendConfigurationObservation(loan);
      originalClientConfigurationAssertion.call(client);
      state.ready = true;
    });
  }).catch(error => {
    state.first ??= { actual: error };
    throw new OriginalConfigurationStartupRefusal(state.first.actual);
  });
  state = { configService, actual, ready: false };
  originalConfigurationStartups.set(configService, state);
  return actual;
}

/** Synchronous DI consumes only the completed original private task, never a caller ready boolean/file. */
export function assertOriginalRecoveryOwnedConfigurationStartup(configService: ConfigService): void {
  if (!configurationRequiresRecoveryAuthority(configService)) return;
  const state = originalConfigurationStartups.get(configService);
  requireAuthority(state?.configService === configService && state.ready && !state.first && state.client && state.loan
    && state.validatedSha256 === state.loan.record.validatedSha256 && state.recordSha256 === state.loan.sha256,
    'The SAME genuine recovery-owned startup task must settle before synchronous DI');
  originalCompletedClientConfigurationAssertion.call(state.client, configService, state.loan);
}

export function originalRecoveryOwnedConfigurationClient(configService: ConfigService): RecoverySourceConfigurationClient {
  assertOriginalRecoveryOwnedConfigurationStartup(configService);
  const state = originalConfigurationStartups.get(configService);
  requireAuthority(state?.client, 'Same recovery-owned configuration client required');
  return state.client;
}

function verifyInstallationParents(): void {
  for (let path = dirname(installationPath); ; path = dirname(path)) {
    const info = fs.lstatSync(path, { bigint: true });
    requireAuthority(info.isDirectory() && !info.isSymbolicLink() && info.uid === 0n && (info.mode & 0o022n) === 0n,
      'Independent issuer installation ancestry is unsafe');
    if (dirname(path) === path) return;
  }
}

function sameInstallationFile(one: BigIntStats, two: BigIntStats): void {
  requireAuthority(two.isFile() && !two.isSymbolicLink(), 'Original issuer installation changed type');
  for (const key of ['dev', 'ino', 'mode', 'uid', 'gid', 'size', 'nlink', 'mtimeNs', 'ctimeNs'] as const) {
    requireAuthority(one[key] === two[key], 'Original issuer installation identity/content metadata changed');
  }
}

function parseColdIssuerAddresses(input: unknown): string[] {
  requireAuthority(Array.isArray(input) && input.length > 0 && input.length <= 4,
    'Exact protected independent issuer route list required');
  const result: string[] = [];
  for (const address of input) {
    requireAuthority(typeof address === 'string' && isIP(address) === 4 && address.split('.').every(part => String(Number(part)) === part)
      && Number(address.split('.')[0]) > 0 && Number(address.split('.')[0]) < 224 && !address.startsWith('127.')
      && !address.startsWith('169.254.'), 'Canonical original independent issuer IPv4 route required');
    result.push(address);
  }
  requireAuthority(new Set(result).size === result.length && [...result].sort(compareOrdinalStrings).every((value, index) => value === result[index]),
    'Protected independent issuer route order or membership differs');
  return result;
}

/** Original endpoint hostname/certificate stays unchanged; no ambient DNS or alternate-address retry. */
export function coldAuthorityAddressLookup(hostname: string, addresses: readonly string[]): NonNullable<https.RequestOptions['lookup']> {
  const address = parseColdIssuerAddresses(addresses)[0];
  return (requested, options, callback) => {
    if (requested !== hostname || options.family && options.family !== 4) {
      callback(new Error('Independent issuer lookup differs from original enrolled endpoint'), '', 4);
      return;
    }
    if (options.all) callback(null, [{ address, family: 4 }]); else callback(null, address, 4);
  };
}


/** Reads only fixed kernel-owned SELF context. Original fds/sole close attempts
 * remain retained on unknown acquisition/close; no caller chooses native paths. */
function readOriginalSourceContextNative(path: '/proc/self/stat' | '/proc/self/cgroup' | '/proc/sys/kernel/random/boot_id', maximum: number): string {
  const owner: OriginalInstallationRead = { keeper: setInterval(() => { void owner.fd; }, 250), openEntered: false, openReturned: false, closeEntered: false, closeReturned: false };
  installationReads.add(owner);
  const bytes = Buffer.alloc(maximum + 1);
  let used = 0, result: string | undefined;
  try {
    owner.openEntered = true;
    owner.fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    owner.openReturned = true;
    const before = fs.fstatSync(owner.fd, { bigint: true });
    requireAuthority(before.isFile(), 'Original kernel self context must be a regular proc file');
    while (used < bytes.length) {
      const count = fs.readSync(owner.fd, bytes, used, bytes.length - used, used);
      if (count === 0) break;
      requireAuthority(count > 0 && count <= bytes.length - used, 'Original kernel self context read refused');
      used += count;
    }
    requireAuthority(used > 0 && used <= maximum, 'Original kernel self context exceeds bound');
    const after = fs.fstatSync(owner.fd, { bigint: true });
    for (const key of ['dev', 'ino', 'uid', 'gid', 'mode'] as const)
      requireAuthority(before[key] === after[key], 'Original kernel self context identity changed');
    result = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used));
  } catch (error_) { owner.first ??= { actual: error_ }; }
  finally {
    if (owner.fd !== undefined) {
      owner.closeEntered = true;
      try {
        fs.closeSync(owner.fd);
        owner.closeReturned = true;
      } catch (error_) { owner.first ??= { actual: error_ }; }
    }
    const noAcquisition = !owner.openEntered || !owner.openReturned && owner.first && typeof owner.first.actual === 'object' && owner.first.actual !== null
      && 'code' in owner.first.actual && ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENXIO'].includes(String(owner.first.actual.code));
    if (owner.closeReturned || noAcquisition) {
      clearInterval(owner.keeper);
      installationReads.delete(owner);
    }
    bytes.fill(0);
  }
  if (owner.first) {
    throw owner.first.actual;
  }
  requireAuthority(owner.closeReturned && result !== undefined, 'Original kernel self context needs positive sole close');
  return result;
}

function captureOriginalSourceExecutionContext(loan: OriginalBackendConfigurationObservation): ColdSourceExecutionContext {
  assertOriginalBackendConfigurationObservation(loan);
  assertOriginalBackendConfigurationStartupEnvironment(loan);
  requireAuthority(process.platform === 'linux' && loan.record.process.platform === 'linux' && loan.record.process.pid === process.pid
    && loan.record.process.ppid === process.ppid && loan.record.process.executable === process.execPath, 'SAME genuine FIRST process required for original context');
  const stat = readOriginalSourceContextNative('/proc/self/stat', 16384), end = stat.lastIndexOf(') '),
    prefix = stat.slice(0, end), fields = stat.slice(end + 2).trimEnd().split(' ');
  requireAuthority(end > 0 && prefix.startsWith(String(process.pid) + ' (') && fields.length >= 20 && /^\d+$/.test(fields[1])
    && Number(fields[1]) === process.ppid && /^[1-9]\d{0,29}$/.test(fields[19]), 'Original SELF task identity refused');
  const boot = readOriginalSourceContextNative('/proc/sys/kernel/random/boot_id', 64), cgroup = readOriginalSourceContextNative('/proc/self/cgroup', 8192);
  requireAuthority(boot.endsWith('\n') && uuid.test(boot.slice(0, -1)) && /^0::\/[^\n]*\n$/.test(cgroup), 'Original boot/cgroup-v2 context refused');
  const controlGroup = cgroup.slice(3, -1), unit = controlGroup.split('/').at(-1);
  requireAuthority(unit, 'Original selected service cgroup required');
  const environment = new Map(loan.record.environment.map(cell => [cell.name, cell.value])), invocationId = environment.get('INVOCATION_ID'), systemdPid = environment.get('SYSTEMD_EXEC_PID');
  requireAuthority(typeof invocationId === 'string' && /^[a-f0-9]{32}$/.test(invocationId) && systemdPid === String(process.pid),
    'Original source must be the actual direct systemd Node task');
  const decimal = (value: bigint) => {
    const text = String(value);
    requireAuthority(/^(0|[1-9]\d{0,29})$/.test(text), 'Original native stdio identity exceeds bound');
    return text;
  };
  const journalStream = environment.get('JOURNAL_STREAM');
  const stream = (fd: 1 | 2): ColdSourceExecutionContext['stdout'] => {
    const before = fs.fstatSync(fd, { bigint: true }), link = fs.readlinkSync('/proc/self/fd/' + fd), after = fs.fstatSync(fd, { bigint: true });
    for (const key of ['dev', 'ino', 'uid', 'gid', 'mode'] as const) requireAuthority(before[key] === after[key], 'Original process stdio replaced during native observation');
    const dev = decimal(before.dev), ino = decimal(before.ino), socket = before.isSocket();
    if (socket) requireAuthority(link === 'socket:[' + ino + ']', 'Original socket descriptor identity differs');
    if (before.isFIFO()) requireAuthority(link === 'pipe:[' + ino + ']', 'Original pipe descriptor identity differs');
    let kind: ColdSourceExecutionContext['stdout']['kind'] = 'other';
    if (socket && journalStream === dev + ':' + ino) kind = 'journal';
    else if (before.isFIFO()) kind = 'pipe';
    return { kind, dev, ino };
  };
  const firstBytes = serializeOriginalBackendConfigurationObservation(loan);
  let backendRecordSha256: string;
  try { backendRecordSha256 = configurationBytesSha(firstBytes); } finally { firstBytes.fill(0); }
  const stdout = stream(1), stderr = stream(2);
  let descriptor: 'stderr' | 'stdout' | null = null;
  if (stderr.kind === 'journal') descriptor = 'stderr';
  else if (stdout.kind === 'journal') descriptor = 'stdout';
  requireAuthority(journalStream === undefined || descriptor !== null, 'Original JOURNAL_STREAM lacks matching actual process descriptor');
  const journal: ColdSourceExecutionContext['journal'] = descriptor === null ? null : { descriptor, dev: (descriptor === 'stderr' ? stderr : stdout).dev, ino: (descriptor === 'stderr' ? stderr : stdout).ino },
    result: ColdSourceExecutionContext = {
      version: 1, profile: 'gaia-qualified-original-backend-environment-context-v1',
      backendRecordSha256, unit, bootId: boot.slice(0, -1), invocationId, controlGroup,
      systemdExecTask: { pid: process.pid, startTimeTicks: fields[19] }, nodeTask: { pid: process.pid, startTimeTicks: fields[19] }, stdout, stderr, journal
    };
  const canonical = coldSourceExecutionContextBytes(result);
  canonical.fill(0);
  assertOriginalBackendConfigurationObservation(loan);
  assertOriginalBackendConfigurationStartupEnvironment(loan);
  return Object.freeze({
    ...result, systemdExecTask: Object.freeze(result.systemdExecTask),
    nodeTask: Object.freeze(result.nodeTask), stdout: Object.freeze(stdout), stderr: Object.freeze(stderr), journal: journal && Object.freeze(journal)
  });
}
