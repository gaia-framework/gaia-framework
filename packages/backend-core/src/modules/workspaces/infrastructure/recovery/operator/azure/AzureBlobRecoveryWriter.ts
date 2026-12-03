import {
  RecoveryAzureColdControl,
  readOriginalColdWriterSourceIngress,
  assertOriginalColdSourceControl,
  type ColdBlobJournal,
  type ColdOriginalSourceCut,
  type ColdPendingBlobOperation
} from './RecoveryAzureColdControl.js';
import {
  parseRecoveryColdEnrollment,
  recoveryDeploymentDigest,
  type RecoveryColdEnrollment
} from '../deployment/RecoveryDeploymentPlan.js';
import {
  parseOriginalAzureBlobRequest,
  parseOriginalColdAzureBlobDataRequest,
  coldAzureResponseHeaders,
  COLD_BLOB_PENDING_REQUESTS,
  COLD_BLOB_REQUEST_BYTES,
  type AzureBlobOriginalRequest
} from '../../../../../../core/infrastructure/services/storage/azure/RecoveryOwnedAzureBlobHttpClient.js';
import https from 'node:https';
import { createHash } from 'node:crypto';
import type { ClientRequest, IncomingMessage, ServerResponse } from 'node:http';
import type { SecureContextOptions, TLSSocket } from 'node:tls';
import {
  BlobServiceClient,
  newPipeline,
  type IHttpClient,
  type WebResource,
  type HttpOperationResponse
} from '@azure/storage-blob';
import { Readable } from 'node:stream';
import { AzureBlobRecoveryStore } from './AzureBlobRecoveryStore.js';
import { azureEtag, type AzureRecoveryProfile, type AzureRecoveryStore } from './AzureBlobRecoveryProfile.js';
interface OriginalColdDataCall {
  readonly source: WebResource;
  bodyValue?: unknown;
  bodyFactoryEntered?: boolean;
  body?: Buffer;
  accepted?: ColdPendingBlobOperation;
  original?: AzureBlobOriginalRequest;
  entered: boolean;
  request?: ClientRequest;
  response?: IncomingMessage;
  socket?: TLSSocket;
  requestClosed: boolean;
  responseEnded: boolean;
  responseClosed: boolean;
  socketClosed: boolean;
  bytes: number;
  chunks: Buffer[];
  first?: { actual: unknown };
}
interface OriginalColdSourceClient {
  readonly role: 'source';
  readonly control: RecoveryAzureColdControl;
  readonly cut: ColdOriginalSourceCut;
  readonly calls: Set<OriginalColdDataCall>;
  live: boolean;
}

export interface AzureBlobWriterListen {
  /** Explicit A-owned interfaces. Neither address is accepted from an H request. */
  readonly writerAddress: string;
  readonly deliveryAddress: string;
  readonly tls: Pick<SecureContextOptions, 'ca' | 'cert' | 'key' | 'passphrase'>;
}
interface AcceptedBlobRequest {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly socket: TLSSocket;
  readonly changed: Array<() => void>;
  readonly delivery: boolean;
  role?: 'source' | 'recipient';
  original?: AzureBlobOriginalRequest;
  requestEnded: boolean;
  requestClosed: boolean;
  responseFinished: boolean;
  responseClosed: boolean;
  socketClosed: boolean;
  dispatchEntered: boolean;
  journalEntered: boolean;
  remoteRequest?: ClientRequest;
  remoteResponse?: IncomingMessage;
  remoteSocket?: TLSSocket;
  remoteRequestClosed: boolean;
  remoteResponseEnded: boolean;
  remoteResponseClosed: boolean;
  remoteSocketClosed: boolean;
  remotePeerAcknowledged: boolean;
  remoteFailed: boolean;
  journalAcknowledged: boolean;
  cancelEntered: boolean;
  first?: { actual: unknown };
  complete: Promise<void>;
}
const independentWriters = new Set<AzureBlobRecoveryWriter>();
export class AzureBlobRecoveryWriter {
  private readonly accepted = new Set<AcceptedBlobRequest>();
  private readonly servers: https.Server[] = [];
  private readonly keeper: ReturnType<typeof setInterval>;
  private readonly sealed = new Set<'source' | 'recipient'>(['recipient']);
  private first?: { actual: unknown };
  private listening = false;
  private closeEntered = false;
  private observationSealed = false;
  private readonly closeCompletions: Promise<void>[] = [];
  private readonly coldSourceClients = new Set<OriginalColdSourceClient>();
  private coldSourceEntered = false;
  private readonly enrollment: Readonly<RecoveryColdEnrollment>;

  private constructor(
    enrollment: Readonly<RecoveryColdEnrollment>,
    private readonly journal: ColdBlobJournal,
    private readonly listen: AzureBlobWriterListen
  ) {
    this.listen = Object.freeze({
      writerAddress: listen.writerAddress,
      deliveryAddress: listen.deliveryAddress,
      tls: Object.freeze({ ...listen.tls })
    });
    this.enrollment = parseRecoveryColdEnrollment(enrollment);
    writerRequire(listen.tls.ca && listen.tls.cert && listen.tls.key, 'Explicit A mutual TLS material required');
    writerRequire(
      listen.writerAddress.length > 0 && listen.deliveryAddress.length > 0,
      'Explicit independently owned listen addresses required'
    );
    const source = new URL(enrollment.normalIo.readOrigin),
      recipient = new URL(enrollment.normalIo.recipientReadOrigin);
    writerRequire(
      source.port === recipient.port && source.hostname !== recipient.hostname,
      'One fixed delivery port with distinct source and recipient host names required'
    );
    this.keeper = setInterval(() => {
      void this.accepted.size;
    }, 250);
    independentWriters.add(this);
  }

  static async open(
    enrollment: Readonly<RecoveryColdEnrollment>,
    journal: ColdBlobJournal,
    listen: AzureBlobWriterListen
  ): Promise<AzureBlobRecoveryWriter> {
    const owner = new AzureBlobRecoveryWriter(enrollment, journal, listen);
    try {
      await journal.assertOriginalBlobRoutes(enrollment);
      // A concrete recovered current-A source seal is derived before ANY listening socket.
      // Generic maintained journal ports remain useful for transport tests but never enter cold recipient scope.
      const source =
        journal instanceof RecoveryAzureColdControl ? await readOriginalColdWriterSourceIngress(journal) : undefined;
      if (source) {
        writerRequire(
          source.enrollmentSha256 === recoveryDeploymentDigest(owner.enrollment),
          'Actual current A enrollment differs'
        );
        if (source.sourceIngress === 'denied') owner.sealed.add('source');
      }
      await owner.listenOriginal(false);
      await owner.listenOriginal(true);
      if (journal instanceof RecoveryAzureColdControl) {
        const current = await readOriginalColdWriterSourceIngress(journal);
        writerRequire(
          current.sourceIngress === source?.sourceIngress &&
            current.generation === source.generation &&
            current.authorityEtag === source.authorityEtag,
          'Original current A changed while binding Writer listeners'
        );
      }
      owner.listening = true;
      return owner;
    } catch (error) {
      owner.first ??= { actual: error };
      return owner.hold();
    }
  }

  private hold(): Promise<never> {
    return new Promise<never>(() => {});
  }

  private notify(call: AcceptedBlobRequest): void {
    for (const next of call.changed.splice(0)) next();
  }

  private async until(call: AcceptedBlobRequest, predicate: () => boolean): Promise<void> {
    while (!predicate())
      await new Promise<void>((resolve) => {
        call.changed.push(resolve);
      });
  }

  private remember(call: AcceptedBlobRequest, actual: unknown): void {
    call.first ??= { actual };
  }

  private async listenOriginal(delivery: boolean): Promise<void> {
    const origin = new URL(delivery ? this.enrollment.normalIo.readOrigin : this.enrollment.normalIo.writerOrigin);
    // Register the original returned server before listening or accepting callbacks.
    const server = https.createServer(
      {
        ...this.listen.tls,
        minVersion: 'TLSv1.3',
        requestCert: !delivery,
        rejectUnauthorized: !delivery,
        maxHeaderSize: 32768
      },
      (request, response) => {
        this.acceptOriginal(request, response, delivery);
      }
    );
    this.servers.push(server);
    server.on('error', (error) => {
      this.first ??= { actual: error };
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(
        {
          host: delivery ? this.listen.deliveryAddress : this.listen.writerAddress,
          port: Number(origin.port || 443),
          exclusive: true
        },
        () => {
          server.removeListener('error', reject);
          resolve();
        }
      );
    });
  }

  private acceptOriginal(request: IncomingMessage, response: ServerResponse, delivery: boolean): void {
    const call: AcceptedBlobRequest = {
      request,
      response,
      socket: request.socket as TLSSocket,
      delivery,
      changed: [],
      requestEnded: false,
      requestClosed: false,
      responseFinished: false,
      responseClosed: false,
      socketClosed: false,
      dispatchEntered: false,
      journalEntered: false,
      remoteRequestClosed: false,
      remoteResponseEnded: false,
      remoteResponseClosed: false,
      remoteSocketClosed: false,
      remotePeerAcknowledged: false,
      remoteFailed: false,
      journalAcknowledged: false,
      cancelEntered: false,
      complete: Promise.resolve()
    };
    this.accepted.add(call); // Original H objects are retained before any request field access or await.
    request.once('end', () => {
      call.requestEnded = true;
      this.notify(call);
    });
    request.once('close', () => {
      call.requestClosed = true;
      this.notify(call);
    });
    request.on('error', (error) => {
      this.remember(call, error);
      this.notify(call);
    });
    response.once('finish', () => {
      call.responseFinished = true;
      this.notify(call);
    });
    response.once('close', () => {
      call.responseClosed = true;
      this.notify(call);
    });
    response.on('error', (error) => {
      this.remember(call, error);
      this.notify(call);
    });
    call.socket.once('close', () => {
      call.socketClosed = true;
      this.notify(call);
    });
    call.socket.on('error', (error) => {
      this.remember(call, error);
      this.notify(call);
    });
    call.complete = this.performOriginal(call).catch((error) => {
      this.remember(call, error);
      this.first ??= { actual: call.first!.actual };
      return this.hold();
    });
  }

  private originalRoute(call: AcceptedBlobRequest): { generation: number; parsed: AzureBlobOriginalRequest } {
    writerRequire(
      this.listening &&
        !this.first &&
        !this.closeEntered &&
        !this.observationSealed &&
        this.accepted.size <= COLD_BLOB_PENDING_REQUESTS,
      'Independent Blob role unavailable'
    );
    const { request } = call;
    writerRequire(
      typeof request.url === 'string' && typeof request.method === 'string',
      'Original HTTP target required'
    );
    let resource: string;
    if (call.delivery) {
      const source = new URL(this.enrollment.normalIo.readOrigin),
        recipient = new URL(this.enrollment.normalIo.recipientReadOrigin);
      const serverName = call.socket.servername;
      writerRequire(
        typeof request.headers.host === 'string' && serverName,
        'Original delivery Host and TLS server name required'
      );
      if (request.headers.host === source.host && serverName === source.hostname) call.role = 'source';
      else if (request.headers.host === recipient.host && serverName === recipient.hostname) call.role = 'recipient';
      else call.role = undefined;
      writerRequire(call.role === 'source', 'Current capture exposes only the original source delivery namespace');
      resource = request.url;
    } else {
      const peer = call.socket.getPeerCertificate();
      writerRequire(call.socket.authorized && peer.raw, 'Actual authorized mTLS peer required');
      const fingerprint = createHash('sha256').update(peer.raw).digest('hex');
      writerRequire(
        fingerprint === this.enrollment.normalIo.clientCertificateSha256,
        'Only independently enrolled original source writer'
      );
      call.role = 'source';
      const origin = new URL(this.enrollment.normalIo.writerOrigin);
      writerRequire(
        request.headers.host === origin.host && call.socket.servername === origin.hostname,
        'Writer Host/TLS name differs from independent enrollment'
      );
      const binding = this.journal.originalNormalIoBinding(call.role);
      const prefix = '/v1/blob/' + binding.enrollmentId + '/' + binding.generation;
      writerRequire(request.url.startsWith(prefix + '/'), 'Original writer generation differs');
      resource = request.url.slice(prefix.length);
    }
    writerRequire(!this.sealed.has(call.role), 'Original namespace ingress is permanently sealed');
    const binding = this.journal.originalNormalIoBinding(call.role);

    return {
      generation: binding.generation,
      parsed: parseOriginalAzureBlobRequest(
        { ...this.enrollment.blob, allowedReadOrigins: this.enrollment.normalIo.allowedReadOrigins },
        call.delivery && request.method === 'OPTIONS' ? 'GET' : request.method,
        resource,
        call.delivery && request.method === 'OPTIONS'
          ? { host: request.headers.host, origin: request.headers.origin }
          : request.headers,
        call.role,
        call.delivery
      )
    };
  }

  private async originalBody(call: AcceptedBlobRequest, expected: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    let bytes = 0;
    for await (const part of call.request) {
      const original = Buffer.isBuffer(part) ? part : Buffer.from(part);
      bytes += original.length;
      writerRequire(
        bytes <= expected && bytes <= COLD_BLOB_REQUEST_BYTES,
        'Original inbound body exceeds declared length'
      );
      parts.push(Buffer.from(original));
    }
    writerRequire(call.requestEnded && bytes === expected && !call.first, 'Original inbound body EOF/length required');

    return Buffer.concat(parts, bytes);
  }

  private async performOriginal(call: AcceptedBlobRequest): Promise<void> {
    try {
      const route = this.originalRoute(call);
      call.original = route.parsed;
      const body = await this.originalBody(call, route.parsed.contentLength);
      writerRequire(!this.sealed.has(call.role!) && !this.first, 'Seal preceded this undispatched original request');
      if (call.delivery && call.request.method === 'OPTIONS') {
        this.answerOriginalPreflight(call, route.parsed);
        await this.until(call, () => call.requestClosed && call.responseClosed && call.socketClosed);
        this.accepted.delete(call);
        return;
      }
      const requestSha256 = createHash('sha256')
        .update(JSON.stringify({ role: call.role, original: route.parsed }))
        .update('\0')
        .update(body)
        .digest('hex');
      call.journalEntered = true;
      const pending = await this.journal.beginOriginalBlobRequest(
        this.enrollment.normalIo.enrollmentId,
        route.generation,
        requestSha256,
        call.role!
      );
      // Even H loss after this point cannot cancel A's accepted operation or erase its original record.
      const result = await this.forwardOriginal(call, route.parsed, body);
      await this.journal.completeOriginalBlobRequest(
        pending,
        createHash('sha256')
          .update(JSON.stringify({ status: result.status, headers: result.headers }))
          .update('\0')
          .update(result.body)
          .digest('hex')
      );
      call.journalAcknowledged = true;
      if (!call.socketClosed && !call.response.destroyed) {
        call.response.writeHead(result.status, {
          ...result.headers,
          connection: 'close',
          'content-length':
            route.parsed.method === 'HEAD' ? (result.headers['content-length'] ?? '0') : String(result.body.length)
        });
        call.response.end(route.parsed.method === 'HEAD' ? undefined : result.body);
      }
    } catch (error) {
      this.remember(call, error);
      if (call.journalEntered && !call.journalAcknowledged) {
        this.first ??= { actual: call.first!.actual };
        return this.hold();
      }
      // No Azure call was entered, or the actual accepted outcome was durably acknowledged.
      await this.cancelOriginalIngress(call);
    }
    await this.until(call, () => call.requestClosed && call.responseClosed && call.socketClosed);
    this.accepted.delete(call);
  }

  private answerOriginalPreflight(call: AcceptedBlobRequest, original: AzureBlobOriginalRequest): void {
    const method = call.request.headers['access-control-request-method'];
    const headers = call.request.headers['access-control-request-headers'];
    writerRequire(
      original.headers.origin &&
        (method === 'GET' || method === 'HEAD') &&
        (headers === undefined ||
          (typeof headers === 'string' &&
            headers
              .toLowerCase()
              .split(',')
              .every((name) => ['range', 'x-ms-range', 'x-ms-version'].includes(name.trim())))),
      'Unapproved local read-delivery preflight'
    );
    // This local response creates no Azure request or durable accepted-operation record.
    call.response.writeHead(204, {
      connection: 'close',
      'content-length': '0',
      'access-control-allow-origin': original.headers.origin,
      'access-control-allow-methods': 'GET,HEAD',
      'access-control-allow-headers': 'range,x-ms-range,x-ms-version',
      'access-control-max-age': '0',
      vary: 'Origin,Access-Control-Request-Method,Access-Control-Request-Headers'
    });
    call.response.end();
  }

  private async cancelOriginalIngress(call: AcceptedBlobRequest): Promise<void> {
    if (!call.socketClosed && !call.cancelEntered) {
      call.cancelEntered = true;
      // This closes only the original inbound H socket. It never cancels an accepted Azure operation.
      try {
        call.socket.destroy();
      } catch (error) {
        this.remember(call, error);
        this.first ??= { actual: call.first!.actual };
        return this.hold();
      }
    }
    await this.until(call, () => call.requestClosed && call.responseClosed && call.socketClosed);
  }

  private async forwardOriginal(
    call: AcceptedBlobRequest,
    original: AzureBlobOriginalRequest,
    body: Buffer
  ): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
    const host = original.account + '.blob.core.windows.net',
      addresses = this.journal.originalBlobAddresses(original.account);
    writerRequire(addresses.length > 0, 'Actual original private endpoint address required');
    const headers = { ...original.headers };
    delete headers.origin;
    const result = await new Promise<{ status: number; headers: Record<string, string>; body: Buffer }>(
      (resolve, reject) => {
        const parts: Buffer[] = [];
        let bytes = 0;
        const changed = () => {
          if (
            !call.remoteRequestClosed ||
            !call.remoteResponseEnded ||
            !call.remoteResponseClosed ||
            !call.remoteSocketClosed
          )
            return;
          if (call.remoteFailed || !call.remotePeerAcknowledged || call.remoteResponse?.statusCode === undefined) {
            reject(call.first?.actual ?? new Error('Original private Azure peer not acknowledged'));
            return;
          }
          try {
            const status = call.remoteResponse.statusCode;
            writerRequire(
              status >= 200 && status < 500 && (!(status >= 300 && status < 400) || status === 304),
              'Azure redirect/server failure has no accepted-operation settlement permission'
            );
            const responseHeaders: Record<string, string> = {};
            for (const [name, value] of Object.entries(call.remoteResponse.headers)) {
              writerRequire(
                value === undefined || typeof value === 'string',
                'Unexpected multi-valued original storage header'
              );
              if (value !== undefined && !['connection', 'transfer-encoding', 'keep-alive'].includes(name))
                responseHeaders[name] = value;
            }
            if (call.delivery && original.headers.origin) {
              responseHeaders['access-control-allow-origin'] = original.headers.origin;
              responseHeaders.vary = 'Origin';
            }
            resolve({ status, headers: responseHeaders, body: Buffer.concat(parts, bytes) });
          } catch (error) {
            this.remember(call, error);
            reject(error);
          }
        };
        try {
          call.dispatchEntered = true;
          call.remoteRequest = https.request({
            protocol: 'https:',
            hostname: host,
            servername: host,
            port: 443,
            method: original.method,
            path: original.resource,
            headers,
            agent: false,
            minVersion: 'TLSv1.2',
            rejectUnauthorized: true,
            lookup: (_hostname, options, callback) => {
              writerRequire(_hostname === host, 'Foreign DNS lookup in fixed private Blob dispatch');
              if (typeof options === 'object' && options.all)
                callback(
                  null,
                  addresses.map((address) => ({ address, family: 4 }))
                );
              else callback(null, addresses[0], 4);
            }
          });
          call.remoteRequest.on('error', (error) => {
            call.remoteFailed = true;
            this.remember(call, error);
            reject(error);
          });
          call.remoteRequest.once('close', () => {
            call.remoteRequestClosed = true;
            changed();
          });
          call.remoteRequest.once('socket', (socket) => {
            call.remoteSocket = socket as TLSSocket;
            call.remoteSocket.once('secureConnect', () => {
              if (
                call.remoteSocket!.authorized &&
                addresses.includes(call.remoteSocket!.remoteAddress ?? '') &&
                call.remoteSocket!.remotePort === 443
              )
                call.remotePeerAcknowledged = true;
              else {
                call.remoteFailed = true;
                this.remember(call, new Error('Original Azure connection is not an approved private peer'));
              }
            });
            socket.on('error', (error) => {
              call.remoteFailed = true;
              this.remember(call, error);
              reject(error);
            });
            socket.once('close', () => {
              call.remoteSocketClosed = true;
              changed();
            });
          });
          call.remoteRequest.once('response', (response) => {
            call.remoteResponse = response;
            response.on('error', (error) => {
              call.remoteFailed = true;
              this.remember(call, error);
              reject(error);
            });
            response.on('data', (part: Buffer) => {
              bytes += part.length;
              if (bytes > COLD_BLOB_REQUEST_BYTES) {
                call.remoteFailed = true;
                this.remember(call, new Error('Original storage response exceeds controlled profile'));
              } else parts.push(Buffer.from(part));
            });
            response.once('end', () => {
              call.remoteResponseEnded = true;
              changed();
            });
            response.once('close', () => {
              call.remoteResponseClosed = true;
              changed();
            });
          });
          call.remoteRequest.end(body);
        } catch (error) {
          this.remember(call, error);
          reject(error);
        }
      }
    );

    return result;
  }

  async sealOriginalSource(): Promise<{ account: string; generation: number; authorityEtag: string; pendingCount: 0 }> {
    writerRequire(
      this.listening && !this.first && !this.sealed.has('source'),
      'Source ingress can be sealed exactly once'
    );
    this.sealed.add('source'); // Synchronous ingress fence precedes every accepted await.
    const binding = this.journal.originalNormalIoBinding('source');
    // An H sender stalled before dispatch cannot pin the cut; no Azure operation exists for this cancellation.
    for (const call of this.accepted)
      if (call.role === 'source' && !call.journalEntered) {
        void this.cancelOriginalIngress(call).catch((error) => {
          this.first ??= { actual: error };
        });
      }
    while ([...this.accepted].some((call) => call.role === 'source')) {
      await Promise.all([...this.accepted].filter((call) => call.role === 'source').map((call) => call.complete));
    }
    writerRequire(!this.first, 'An original A request remains unknown');

    return this.journal.sealOriginalBlobGeneration(binding.enrollmentId, binding.generation);
  }

  /** Reuse the actual maintained catalog/content store. Its streams are local copies only AFTER
   * the A transport has positively observed the original Azure request/response/socket closure. */

  withOriginalColdSourceStore<T>(
    control: RecoveryAzureColdControl,
    cut: ColdOriginalSourceCut,
    use: (store: AzureRecoveryStore) => Promise<T>
  ): Promise<T> {
    return this.withOriginalColdSourceClient(control, cut, async (client) => {
      const containers: AzureRecoveryProfile['containers'] = [];
      for (const name of this.enrollment.blob.containers) {
        await control.assertOriginalSource(cut);
        const actual = await client.getContainerClient(name).getProperties();
        writerRequire(
          actual.leaseStatus === 'unlocked' &&
            actual.leaseState === 'available' &&
            actual.blobPublicAccess === undefined &&
            actual.hasLegalHold !== true &&
            actual.hasImmutabilityPolicy !== true,
          'Original sealed canonical container has an unsupported lease/public/history policy'
        );
        containers.push({ name, etag: azureEtag(actual.etag) });
      }
      const profile: AzureRecoveryProfile = {
        provider: 'azure',
        mode: 'cloud',
        accountName: this.enrollment.blob.sourceAccount,
        endpoint: this.enrollment.blob.sourceEndpoint,
        containers,
        webhookBucket: this.enrollment.blob.webhookContainer,
        configurationSha256: control.enrollmentSha256,
        credentialIdentitySha256: control.originalSourceDataCredentialSha256(cut),
        endpointAuthoritySha256: cut.sourceCutSha256,
        completeWriterInventorySha256: recoveryDeploymentDigest(this.enrollment.writers),
        storageOwnershipSha256: recoveryDeploymentDigest({
          source: this.enrollment.blob.sourceResourceId,
          seal: cut.blobSeal,
          cut: cut.sourceCutSha256
        })
      };
      const store = new AzureBlobRecoveryStore(client, profile);
      return use(store);
    });
  }

  /** Sealed-source-only, concrete SDK composition. The callback cannot turn a receipt into a source loan,
   * and an escaped client cannot dispatch after this same original callback has ended. */

  withOriginalColdSourceClient<T>(
    control: RecoveryAzureColdControl,
    cut: ColdOriginalSourceCut,
    use: (client: BlobServiceClient) => Promise<T>
  ): Promise<T> {
    writerRequire(
      control instanceof RecoveryAzureColdControl &&
        control === this.journal &&
        this.sealed.has('source') &&
        this.listening &&
        !this.closeEntered &&
        !this.first &&
        !this.coldSourceEntered,
      'Original same-A sealed source/client lifetime required'
    );
    control.assertOriginalSourceDataLoan(cut);
    this.coldSourceEntered = true;
    const loan: OriginalColdSourceClient = { role: 'source', control, cut, calls: new Set(), live: true };
    this.coldSourceClients.add(loan);
    const httpClient: IHttpClient = { sendRequest: (source) => this.originalColdDataRequest(loan, source) };
    const credential = {
      getToken: async (
        scopes: string | string[],
        options?: {
          claims?: string;
          tenantId?: string;
          enableCae?: boolean;
          abortSignal?: { readonly aborted: boolean };
        }
      ) => {
        this.assertColdSourceClient(loan);
        writerRequire(
          (typeof scopes === 'string'
            ? scopes === 'https://storage.azure.com/.default'
            : scopes.length === 1 && scopes[0] === 'https://storage.azure.com/.default') &&
            !options?.claims &&
            !options?.tenantId &&
            options?.enableCae !== true &&
            !options?.abortSignal?.aborted,
          'Only explicit enrolled A tenant/certificate and storage audience are supported'
        );
        return control.originalSourceDataToken(cut);
      }
    };

    return (async () => {
      try {
        const client = new BlobServiceClient(
          this.enrollment.blob.sourceEndpoint,
          newPipeline(credential, { httpClient, retryOptions: { maxTries: 1 } })
        );
        await control.assertOriginalSource(cut);
        const result = await use(client);
        writerRequire(loan.calls.size === 0 && !this.first, 'Original source data request remains pending');
        await control.assertOriginalSource(cut);
        loan.live = false;
        this.coldSourceClients.delete(loan);
        return result;
      } catch (error) {
        this.first ??= { actual: error };
        return this.hold();
      }
    })();
  }

  /** Restores ALL authenticated objects to the independently approved empty recipient namespace.
   * The callback is preadmission measurement only; the sole later admission CAS is outside this data loan. */

  private assertColdSourceClient(loan: OriginalColdSourceClient): void {
    writerRequire(
      loan.live && this.coldSourceClients.has(loan) && !this.first && !this.closeEntered && this.sealed.has('source'),
      'Original data callback has ended or refused'
    );
    if (loan.role === 'source') loan.control.assertOriginalSourceDataLoan(loan.cut);
  }

  private originalColdBody(call: OriginalColdDataCall): Buffer {
    let value: unknown = call.source.body;
    if (typeof value === 'function') {
      writerRequire(!call.bodyFactoryEntered, 'Original body factory is once-only');
      call.bodyFactoryEntered = true;
      value = value();
    }
    call.bodyValue = value;
    if (value === undefined || value === null) return Buffer.alloc(0);
    writerRequire(
      typeof value === 'string' || value instanceof Uint8Array || value instanceof ArrayBuffer,
      'Fixed whole-object SDK PUT requires its original in-memory body, not an unowned stream'
    );
    let body: Buffer;
    if (typeof value === 'string') body = Buffer.from(value, 'utf8');
    else if (value instanceof ArrayBuffer) body = Buffer.from(value);
    else body = Buffer.copyBytesFrom(value);
    writerRequire(body.length <= COLD_BLOB_REQUEST_BYTES, 'Original cold body exceeds one-object bound');
    return body;
  }

  private sendOriginalColdData(
    loan: OriginalColdSourceClient,
    call: OriginalColdDataCall,
    original: AzureBlobOriginalRequest
  ): Promise<HttpOperationResponse> {
    const addresses = this.journal.originalBlobAddresses(original.account),
      hostname = original.account + '.blob.core.windows.net';
    return new Promise<HttpOperationResponse>((resolve) => {
      const fail = (error: unknown) => {
        call.first ??= { actual: error };
        this.first ??= { actual: error };
      };
      const changed = () => {
        if (call.first || !call.requestClosed || !call.responseEnded || !call.responseClosed || !call.socketClosed)
          return;
        try {
          this.assertColdSourceClient(loan);
          writerRequire(
            call.response && Number.isInteger(call.response.statusCode),
            'Actual original source data status required'
          );
          const body = Buffer.concat(call.chunks, call.bytes),
            status = call.response.statusCode!;
          resolve(coldOriginalSdkResponse(call.source, status, call.response.headers, body));
          // Local SDK data is delivered ONLY after original Azure EOF and all three close observations above.
        } catch (error) {
          fail(error);
        }
      };
      try {
        this.assertColdSourceClient(loan);
        call.entered = true;
        call.request = https.request({
          protocol: 'https:',
          hostname,
          servername: hostname,
          port: 443,
          method: original.method,
          path: original.resource,
          headers: { ...original.headers },
          agent: false,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
          lookup: (_hostname, options, callback) => {
            writerRequire(_hostname === hostname, 'Foreign source data lookup');
            if (typeof options === 'object' && options.all)
              callback(
                null,
                addresses.map((address) => ({ address, family: 4 }))
              );
            else callback(null, addresses[0], 4);
          }
        });
        call.request.on('error', fail);
        call.request.once('close', () => {
          call.requestClosed = true;
          changed();
        });
        call.request.once('socket', (socket) => {
          call.socket = socket as TLSSocket;
          socket.on('error', fail);
          (socket as TLSSocket).once('secureConnect', () => {
            try {
              writerRequire(
                (socket as TLSSocket).authorized &&
                  addresses.includes(socket.remoteAddress ?? '') &&
                  socket.remotePort === 443,
                'Original source data connection left its approved private endpoint'
              );
            } catch (error) {
              fail(error);
            }
          });
          socket.once('close', () => {
            call.socketClosed = true;
            changed();
          });
        });
        call.request.once('response', (response) => {
          call.response = response;
          response.on('error', fail);
          response.on('data', (chunk: Buffer) => {
            call.bytes += chunk.length;
            if (call.bytes > COLD_BLOB_REQUEST_BYTES) fail(new Error('Original bounded source data response overflow'));
            else call.chunks.push(Buffer.from(chunk));
          });
          response.once('end', () => {
            call.responseEnded = true;
            changed();
          });
          response.once('close', () => {
            call.responseClosed = true;
            changed();
          });
        });
        call.request.end(call.body);
      } catch (error) {
        fail(error);
      }
    });
  }

  assertObservationCloseable(): void {
    writerRequire(
      !this.first &&
        this.accepted.size === 0 &&
        this.coldSourceClients.size === 0 &&
        this.listening &&
        !this.closeEntered,
      'Original independent Blob work is not positively settled'
    );
  }

  sealObservationClose(): void {
    this.assertObservationCloseable();
    this.observationSealed = true;
    this.closeEntered = true;
    for (const server of this.servers) {
      // Sole original close enters synchronously, before Host awaits any other owner's drain.
      const actual = new Promise<void>((resolve) => {
        try {
          server.close((error) => {
            if (error) {
              this.first ??= { actual: error };
              return;
            }
            resolve();
          });
        } catch (error) {
          this.first ??= { actual: error };
        }
      });
      this.closeCompletions.push(actual);
    }
  }

  async closeObservations(): Promise<void> {
    if (!this.observationSealed) this.sealObservationClose();
    await Promise.all(this.closeCompletions);
    // Already accepted TLS connections may deliver a final HTTP callback after listening was sealed.
    // Its ingress is refused, and its original socket/EOF remains owned through natural settlement.
    while (this.accepted.size > 0) await Promise.all([...this.accepted].map((call) => call.complete));
    if (this.first) return this.hold();
    this.listening = false;
    clearInterval(this.keeper);
    independentWriters.delete(this);
  }

  private async assertColdDataResources(loan: OriginalColdSourceClient): Promise<void> {
    this.assertColdSourceClient(loan);
    await assertOriginalColdSourceControl(loan.control, loan.cut);
    this.assertColdSourceClient(loan);
  }

  private originalColdDataRequest(loan: OriginalColdSourceClient, source: WebResource): Promise<HttpOperationResponse> {
    this.assertColdSourceClient(loan);
    writerRequire(loan.calls.size < COLD_BLOB_PENDING_REQUESTS, 'Original source request bound');
    const call: OriginalColdDataCall = {
      source,
      entered: false,
      requestClosed: false,
      responseEnded: false,
      responseClosed: false,
      socketClosed: false,
      chunks: [],
      bytes: 0
    };
    loan.calls.add(call);

    return (async () => {
      try {
        const url = new URL(source.url);
        writerRequire(
          url.origin === this.enrollment.blob.sourceEndpoint &&
            !url.username &&
            !url.password &&
            !url.hash &&
            !source.proxySettings &&
            !source.agent &&
            !source.formData &&
            (!source.requestOverrides || Object.keys(source.requestOverrides).length === 0),
          'Original source SDK cannot select alternate account/route/proxy'
        );
        const body = this.originalColdBody(call);
        call.body = body;
        writerRequire(body.length === 0, 'Source data is readonly');
        source.headers.set('accept-encoding', 'identity');
        const original = parseOriginalColdAzureBlobDataRequest(
          { ...this.enrollment.blob, allowedReadOrigins: this.enrollment.normalIo.allowedReadOrigins },
          source.method,
          url.pathname + url.search,
          source.headers.rawHeaders(),
          'source'
        );
        writerRequire(
          !original.mutating && original.contentLength === 0,
          'Source collector can only read original sealed data'
        );
        call.original = original;
        await this.assertColdDataResources(loan);
        this.assertColdSourceClient(loan);
        const result = await this.sendOriginalColdData(loan, call, original);
        this.assertColdSourceClient(loan);
        await this.assertColdDataResources(loan);
        loan.calls.delete(call);
        return result;
      } catch (error) {
        call.first ??= { actual: error };
        this.first ??= { actual: call.first.actual };
        return this.hold();
      }
    })();
  }
}

export function coldOriginalSdkResponse(
  source: WebResource,
  status: number,
  headers: IncomingMessage['headers'],
  body: Buffer
): HttpOperationResponse {
  writerRequire(
    Number.isInteger(status) &&
      status >= 100 &&
      status <= 599 &&
      Buffer.isBuffer(body) &&
      body.length <= COLD_BLOB_REQUEST_BYTES,
    'Original bounded SDK response data required'
  );
  const result: HttpOperationResponse = { request: source, status, headers: coldAzureResponseHeaders(headers) };
  if (
    source.streamResponseBody ||
    source.streamResponseStatusCodes?.has(status) ||
    source.streamResponseStatusCodes?.has(Infinity)
  ) {
    result.readableStreamBody = Readable.from(Buffer.from(body));
  } else result.bodyAsText = new TextDecoder('utf-8', { fatal: true }).decode(body);
  return result;
}

const originalColdSourceStoreMethod = AzureBlobRecoveryWriter.prototype.withOriginalColdSourceStore;
export function withOriginalColdAzureSourceStore<T>(
  writer: AzureBlobRecoveryWriter,
  control: RecoveryAzureColdControl,
  cut: ColdOriginalSourceCut,
  use: (store: AzureRecoveryStore) => Promise<T>
): Promise<T> {
  writerRequire(independentWriters.has(writer), 'Actual original independently opened source Blob writer required');
  return originalColdSourceStoreMethod.call(writer, control, cut, use) as Promise<T>;
}

function writerRequire(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
