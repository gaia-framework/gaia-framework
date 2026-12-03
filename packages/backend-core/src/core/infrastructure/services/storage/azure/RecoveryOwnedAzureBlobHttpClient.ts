import https from 'node:https';
import { checkServerIdentity, type SecureContextOptions, type TLSSocket } from 'node:tls';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { ClientRequest, IncomingMessage, IncomingHttpHeaders } from 'node:http';
import type { IHttpClient, WebResource, HttpOperationResponse, HttpHeaders } from '@azure/storage-blob';

export interface AzureBlobRouteProfile {
  sourceAccount: string; recipientAccount: string; containers: readonly string[]; allowedReadOrigins: readonly string[];
}

function requestCheck(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

export const COLD_BLOB_REQUEST_BYTES = 32 * 1024 * 1024;
export const COLD_BLOB_PENDING_REQUESTS = 32;
export interface AzureBlobOriginalRequest {
  readonly method: 'GET' | 'HEAD' | 'PUT' | 'DELETE';
  readonly account: string;
  /** Original escaped path/query; no target URL supplied by the requester. */
  readonly resource: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly contentLength: number;
  readonly mutating: boolean;
}
const QUERY = new Set(['comp', 'restype', 'blockid', 'blocklisttype', 'marker', 'maxresults', 'include', 'timeout']);
const SAS_QUERY = new Set(['sv', 'st', 'se', 'sr', 'sp', 'sig', 'spr', 'skn']);
const HEADERS = new Set(['authorization', 'date', 'range', 'content-type', 'content-length', 'content-md5',
  'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since', 'accept', 'user-agent', 'accept-encoding',
  'cache-control', 'x-ms-version', 'x-ms-date', 'x-ms-client-request-id', 'x-ms-blob-type',
  'x-ms-blob-content-type', 'x-ms-blob-content-encoding', 'x-ms-blob-content-language',
  'x-ms-blob-content-md5', 'x-ms-blob-cache-control', 'x-ms-blob-content-disposition',
  'x-ms-range', 'x-ms-range-get-content-md5', 'x-ms-access-tier', 'x-ms-return-client-request-id']);

/** Namespace/verb validation only. Actual TLS enrollment and current durable admission are separate owners. */
export function parseOriginalAzureBlobRequest(enrollment: Readonly<AzureBlobRouteProfile>, method: string,
  originalResource: string, inputHeaders: IncomingHttpHeaders | Readonly<Record<string, string>>,
  role: 'source' | 'recipient', readDelivery = false): AzureBlobOriginalRequest {
  requestCheck(method === 'GET' || method === 'HEAD' || method === 'PUT' || method === 'DELETE', 'Undeclared Blob method');
  requestCheck(!readDelivery || method === 'GET' || method === 'HEAD', 'Public delivery is read-only');
  const account = role === 'source' ? enrollment.sourceAccount : enrollment.recipientAccount;
  requestCheck(typeof originalResource === 'string' && originalResource.length > 0 && originalResource.length <= 16384
    && originalResource.startsWith('/') && !originalResource.startsWith('//') && !/[\r\n\x00\\#]/.test(originalResource), // eslint-disable-line no-control-regex -- Reject control characters in untrusted paths and headers.
    'Original bounded Blob path/query required');
  const url = new URL('https://' + account + '.blob.core.windows.net' + originalResource);
  requestCheck(url.pathname + url.search === originalResource && !url.username && !url.password && !url.hash,
    'Blob path must not normalize or redirect');
  const segments = url.pathname.slice(1).split('/'), container = segments.shift();
  requestCheck(container !== undefined && enrollment.containers.includes(container), 'Unenrolled canonical container');
  const key = segments.length ? decodeURIComponent(segments.join('/')) : '';
  requestCheck(Buffer.byteLength(key, 'utf8') <= 1024 && !/[\x00-\x1f\x7f\\]/.test(key) // eslint-disable-line no-control-regex -- Reject control characters in untrusted paths and headers.
    && (!key || key.split('/').every(part => part && part !== '.' && part !== '..')),
    'Ambiguous or unsupported canonical Blob key');
  const query = new Map<string, string>();
  for (const [name, value] of url.searchParams) {
    requestCheck(!query.has(name) && (readDelivery ? SAS_QUERY : QUERY).has(name), 'Unknown/duplicate Blob query field');
    query.set(name, value);
  }
  if (readDelivery) {
    requestCheck(key.length > 0 && query.get('sr') === 'b' && query.get('sp') === 'r'
      && Boolean(query.get('sig')) && Boolean(query.get('se')) && Boolean(query.get('sv'))
      && (!query.has('spr') || query.get('spr') === 'https'), 'Exact read-only Blob SAS delivery required');
  } else requireBlobOperation(method, key, query);
  const headers = parseBlobHeaders(inputHeaders, account, method, readDelivery);
  if (headers.origin) requestCheck(readDelivery && enrollment.allowedReadOrigins.includes(headers.origin),
    'Unapproved read-delivery origin');
  if (method === 'PUT' && !query.has('comp')) requestCheck(headers['x-ms-blob-type'] === 'BlockBlob',
    'Only current BlockBlob creation/overwrite is supported');
  const length = headers['content-length'] === undefined ? 0 : Number(headers['content-length']);
  requestCheck(Number.isSafeInteger(length) && length >= 0 && length <= COLD_BLOB_REQUEST_BYTES
    && (method === 'PUT' || length === 0), 'Invalid or excessive fixed Blob request body');

  return Object.freeze({
    method, account, resource: originalResource, headers: Object.freeze(headers),
    contentLength: length, mutating: method === 'PUT' || method === 'DELETE'
  });
}

/** Separate A-only SDK path. The ordinary H ingress above continues to require its exact SharedKey signer. */
export function parseOriginalColdAzureBlobDataRequest(enrollment: Readonly<AzureBlobRouteProfile>, method: string,
  originalResource: string, inputHeaders: IncomingHttpHeaders | Readonly<Record<string, string>>,
  role: 'source' | 'recipient', originalProperties?: Readonly<{ etag: string }>): AzureBlobOriginalRequest {
  // Shape only: the private A transport supplies this value ONLY from its actual successful original PUT response.
  requestCheck(role === 'source' || role === 'recipient', 'Exact A data role required');
  requestCheck(method === 'GET' || method === 'HEAD' || role === 'recipient' && method === 'PUT',
    'Cold source data is read-only; recipient has no delete/overwrite/staging API');
  const account = role === 'source' ? enrollment.sourceAccount : enrollment.recipientAccount;
  requestCheck(originalResource.length > 0 && originalResource.length <= 16384 && originalResource.startsWith('/')
    && !originalResource.startsWith('//') && !/[\r\n\x00\\#]/.test(originalResource), 'Invalid original A data path'); // eslint-disable-line no-control-regex -- Reject control characters in untrusted paths and headers.
  const url = new URL('https://' + account + '.blob.core.windows.net' + originalResource);
  requestCheck(url.pathname + url.search === originalResource && !url.username && !url.password && !url.hash,
    'A data path cannot normalize, redirect or select another account');
  const segments = url.pathname.slice(1).split('/'), container = segments.shift();
  requestCheck(container !== undefined && enrollment.containers.includes(container), 'Unenrolled A data container');
  const key = segments.length ? decodeURIComponent(segments.join('/')) : '';
  requestCheck(Buffer.byteLength(key, 'utf8') <= 1024 && !/[\x00-\x1f\x7f\\]/.test(key) // eslint-disable-line no-control-regex -- Reject control characters in untrusted paths and headers.
    && (!key || key.split('/').every(part => part && part !== '.' && part !== '..')), 'Invalid original A data key');
  const query = new Map<string, string>();
  for (const [name, value] of url.searchParams) {
    requestCheck(!query.has(name) && QUERY.has(name), 'Unknown/duplicate A data query');
    query.set(name, value);
  }
  const properties = query.get('comp') === 'properties';
  if (properties) requestCheck(role === 'recipient' && method === 'PUT' && key.length > 0 && query.size === 1
    && originalProperties && /^"[^"\r\n]{1,254}"$/.test(originalProperties.etag),
    'Only a transport-owned original born-object header transition is supported');
  else if (query.get('comp') === 'tags') requestCheck(method === 'GET' && key.length > 0 && query.size === 1,
    'Only the original object tag read is supported');
  else {
    const structural = new Map(query);
    if (query.has('include')) {
      const flags = query.get('include')!.split(',');
      requestCheck(method === 'GET' && query.get('comp') === 'list' && new Set(flags).size === flags.length
        && flags.every(flag => ['metadata', 'deleted', 'snapshots', 'versions', 'uncommittedblobs', 'tags',
          'copy', 'deletedwithversions', 'immutabilitypolicy', 'legalhold'].includes(flag)),
        'Unknown A complete-inventory feature');
      structural.delete('include');
    }
    // The fixed A SDK additionally enumerates copy/deleted-version state to REFUSE it. Its actual
    // request bytes remain unchanged; the ordinary H parser keeps its original, narrower flag list.
    requireBlobOperation(method, key, structural);
  }
  const headers: Record<string, string> = {}, seen = new Set<string>();
  let total = 0;
  for (const [original, value] of Object.entries(inputHeaders)) {
    const name = original.toLowerCase();
    requestCheck(!seen.has(name), 'Duplicate A data header');
    seen.add(name);
    requestCheck(typeof value === 'string' && value.length <= (name === 'authorization' ? 24576 : 8192)
      && !/[\r\n\x00]/.test(value), 'Invalid original A data header'); // eslint-disable-line no-control-regex -- Reject control characters in untrusted paths and headers.
    total += Buffer.byteLength(name + ':' + value);
    requestCheck(total <= 32768, 'A data headers exceed fixed bound');
    if (name === 'host' || name === 'connection') continue;
    requestCheck(HEADERS.has(name) || /^x-ms-meta-[a-z_][a-z0-9_]{0,127}$/.test(name), 'Undeclared A data header');
    headers[name] = value;
  }
  requestCheck(/^Bearer [A-Za-z0-9._~+/=-]+$/.test(headers.authorization ?? ''),
    'Explicit original A certificate TokenCredential authorization required');
  const length = headers['content-length'] === undefined ? 0 : Number(headers['content-length']);
  requestCheck(headers['content-length'] === undefined || /^(0|[1-9]\d{0,8})$/.test(headers['content-length']),
    'Original A data length required');
  requestCheck(Number.isSafeInteger(length) && length >= 0 && length <= COLD_BLOB_REQUEST_BYTES,
    'A data body exceeds fixed bound');
  requestCheck(!headers['x-ms-access-tier'] || headers['x-ms-access-tier'] === 'Hot', 'Unsupported A data tier');
  if (properties) requestCheck(length === 0 && headers['if-match'] === originalProperties!.etag
    && headers['if-none-match'] === undefined && headers['x-ms-blob-type'] === undefined
    && headers['x-ms-blob-content-md5'] === undefined && headers['x-ms-access-tier'] === undefined
    && !Object.keys(headers).some(name => name.startsWith('x-ms-meta-')),
    'Original born-object properties may clear only generated MD5 under its exact actual ETag');
  else if (method === 'PUT') requestCheck(key.length > 0 && query.size === 0 && headers['if-none-match'] === '*'
    && headers['if-match'] === undefined && headers['x-ms-blob-type'] === 'BlockBlob',
    'Recipient permits one conditional new BlockBlob PUT only');
  else requestCheck(length === 0, 'Read request cannot carry a body');
  headers.host = account + '.blob.core.windows.net';
  headers.connection = 'close';

  return Object.freeze({
    method, account, resource: originalResource, headers: Object.freeze(headers),
    contentLength: length, mutating: method === 'PUT'
  });
}

function requireBlobOperation(method: string, key: string, query: Map<string, string>): void {
  const comp = query.get('comp'), restype = query.get('restype');
  if (restype !== undefined) requestCheck(restype === 'container' && key.length === 0,
    'No account management or alternate resource route');
  if (key.length === 0) {
    requestCheck((method === 'HEAD' && restype === 'container' && comp === undefined)
      || (method === 'GET' && restype === 'container' && comp === 'list'), 'Only approved container existence/list operations');
  } else {
    requestCheck(restype === undefined, 'Blob requests cannot select container operations');
    if (method === 'PUT') requestCheck(comp === undefined || comp === 'block' || comp === 'blocklist', 'Undeclared Blob mutation');
    else if (method === 'GET') requestCheck(comp === undefined || comp === 'blocklist', 'Undeclared Blob read');
    else requestCheck(comp === undefined, 'Undeclared HEAD/delete operation');
  }
  if (comp === 'block') requestCheck(method === 'PUT' && Boolean(query.get('blockid'))
    && Buffer.from(query.get('blockid')!, 'base64').toString('base64') === query.get('blockid')
    && query.get('blockid')!.length <= 88, 'Fixed bounded original block ID required');
  else requestCheck(!query.has('blockid'), 'Block ID outside original block operation');
  if (query.has('blocklisttype')) requestCheck(method === 'GET' && comp === 'blocklist'
    && ['all', 'committed', 'uncommitted'].includes(query.get('blocklisttype')!), 'Invalid block inventory selection');
  if (query.has('maxresults')) requestCheck(method === 'GET' && comp === 'list'
    && /^[1-9]\d{0,3}$/.test(query.get('maxresults')!) && Number(query.get('maxresults')) <= 5000,
    'Invalid complete inventory page size');
  if (query.has('marker') || query.has('include')) requestCheck(method === 'GET' && comp === 'list',
    'Inventory fields outside container listing');
  if (query.has('include')) {
    const flags = query.get('include')!.split(',');
    requestCheck(new Set(flags).size === flags.length && flags.every(flag => ['metadata', 'deleted', 'snapshots', 'versions',
      'uncommittedblobs', 'tags', 'immutabilitypolicy', 'legalhold'].includes(flag)), 'Unknown Blob inventory feature');
  }
  if (query.has('timeout')) requestCheck(/^[1-9]\d{0,2}$/.test(query.get('timeout')!)
    && Number(query.get('timeout')) <= 120, 'Invalid storage-side request timeout');
}

function parseBlobHeaders(input: IncomingHttpHeaders | Readonly<Record<string, string>>, account: string,
  method: string, readDelivery: boolean): Record<string, string> {
  const result: Record<string, string> = {}, seen = new Set<string>();
  let total = 0;
  for (const [original, value] of Object.entries(input)) {
    const name = original.toLowerCase();
    requestCheck(!seen.has(name), 'Duplicate case-folded Blob header');
    seen.add(name);
    requestCheck(typeof value === 'string' && value.length <= 8192 && !/[\r\n\x00]/.test(value), 'Invalid original Blob header'); // eslint-disable-line no-control-regex -- Reject control characters in untrusted paths and headers.
    total += Buffer.byteLength(name + ':' + value);
    requestCheck(total <= 32768, 'Blob headers exceed fixed bound');
    // Browser navigation hints carry no Azure authorization and are not forwarded.
    if (readDelivery && (/^sec-(fetch|ch-ua)/.test(name)
      || ['referer', 'accept-language', 'priority', 'upgrade-insecure-requests'].includes(name))) continue;
    // Incoming Node connection framing is rebuilt for one fixed outbound request.
    if (name === 'host' || name === 'connection') continue;
    if (name === 'origin') {
      requestCheck(readDelivery && new URL(value).origin === value && value.startsWith('https:'), 'Invalid read-delivery origin');
      result.origin = value;
      continue;
    }
    requestCheck(HEADERS.has(name) || /^x-ms-meta-[a-z_][a-z0-9_]{0,127}$/.test(name), 'Unsupported Blob header');
    result[name] = value;
  }
  requestCheck(!result['x-ms-access-tier'] || result['x-ms-access-tier'] === 'Hot', 'Unsupported storage tier');
  if (result['content-length'] !== undefined) requestCheck(/^(0|[1-9]\d{0,8})$/.test(result['content-length']),
    'Original decimal content length required');
  if (readDelivery) requestCheck(result.authorization === undefined && method !== 'PUT' && method !== 'DELETE',
    'Public delivery cannot substitute writer authorization');
  else requestCheck(typeof result.authorization === 'string'
    && result.authorization.startsWith('SharedKey ' + account + ':'), 'Exact enrolled account authorization required');
  result.host = account + '.blob.core.windows.net';
  result.connection = 'close';

  return result;
}

export interface RecoveryOwnedAzureBlobConnection {
  readonly route: Readonly<AzureBlobRouteProfile>;
  readonly writerOrigin: string;
  readonly enrollmentId: string;
  readonly generation: number;
  readonly role: 'source' | 'recipient';
  readonly serverCertificateSha256: string;
  readonly tls: Pick<SecureContextOptions, 'ca' | 'cert' | 'key' | 'passphrase'>;
}
interface OriginalClientCall {
  readonly source: WebResource;
  readonly keeper: ReturnType<typeof setInterval>;
  bodyFactoryEntered: boolean;
  bodyValue?: unknown;
  bodyStream?: Readable;
  bodyEnded: boolean;
  bodyClosed: boolean;
  bodyFailed: boolean;
  creationEntered: boolean;
  dispatchAcknowledged: boolean;
  transportFailed: boolean;
  request?: ClientRequest;
  response?: IncomingMessage;
  socket?: TLSSocket;
  requestClosed: boolean;
  responseEnded: boolean;
  responseClosed: boolean;
  socketClosed: boolean;
  first?: { actual: unknown };
  finished?: () => void;
  responseBytes: Buffer[];
  responseLength: number;
}
const retainedBlobClients = new Set<RecoveryOwnedAzureBlobHttpClient>();

/** Node-only public SDK IHttpClient. Never falls back to the Azure endpoint or retries an unknown dispatch. */
export class RecoveryOwnedAzureBlobHttpClient implements IHttpClient {
  private readonly options: RecoveryOwnedAzureBlobConnection;
  private readonly calls = new Set<OriginalClientCall>();
  private refused = false;

  constructor(input: RecoveryOwnedAzureBlobConnection) {
    const origin = new URL(input.writerOrigin);
    requestCheck(origin.protocol === 'https:' && origin.origin === input.writerOrigin
      && !origin.username && !origin.password && !origin.hostname.endsWith('.blob.core.windows.net'),
      'Fixed independent writer origin required');
    requestCheck(/^[a-f0-9]{64}$/.test(input.serverCertificateSha256)
      && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.enrollmentId)
      && Number.isSafeInteger(input.generation) && input.generation > 0,
      'Explicit writer enrollment, generation and certificate required');
    requestCheck(/^[a-z0-9]{3,24}$/.test(input.route.sourceAccount) && /^[a-z0-9]{3,24}$/.test(input.route.recipientAccount)
      && input.route.sourceAccount !== input.route.recipientAccount && (input.role === 'source' || input.role === 'recipient')
      && input.route.containers.length > 0 && input.route.containers.length <= 16
      && new Set(input.route.containers).size === input.route.containers.length
      && input.route.containers.every(name => /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name) && !name.includes('--')),
      'Closed distinct canonical account/container profile required');
    requestCheck(input.route.allowedReadOrigins.length > 0 && input.route.allowedReadOrigins.length <= 16
      && new Set(input.route.allowedReadOrigins).size === input.route.allowedReadOrigins.length
      && input.route.allowedReadOrigins.every(value => {
        const origin = new URL(value);
        return origin.protocol === 'https:' && origin.origin === value && !origin.username && !origin.password;
      }), 'Exact bounded read-delivery origins required');
    requestCheck(input.tls.ca && input.tls.cert && input.tls.key, 'Explicit normal-I/O mutual TLS material required');
    this.options = Object.freeze({
      ...input, route: Object.freeze({
        ...input.route,
        containers: Object.freeze([...input.route.containers]), allowedReadOrigins: Object.freeze([...input.route.allowedReadOrigins])
      }),
      tls: Object.freeze({ ...input.tls })
    });
    retainedBlobClients.add(this);
  }

  sendRequest(source: WebResource): Promise<HttpOperationResponse> {
    requestCheck(!this.refused && this.calls.size < COLD_BLOB_PENDING_REQUESTS, 'Writer client pending/unknown capacity exhausted');
    const call: OriginalClientCall = {
      source, keeper: setInterval(() => { void call.request; }, 250),
      bodyFactoryEntered: false, bodyEnded: false, bodyClosed: false, bodyFailed: false,
      creationEntered: false, dispatchAcknowledged: false, transportFailed: false,
      requestClosed: false, responseEnded: false, responseClosed: false,
      socketClosed: false, responseBytes: [], responseLength: 0
    };
    this.calls.add(call); // Actual source request precedes body factories and every accepted await.
    return this.performOriginal(call);
  }

  custodyObservation() { return { pending: this.calls.size, refused: this.refused, directAzureFallback: false as const }; }

  assertObservationCloseable(): void { requestCheck(!this.refused && this.calls.size === 0, 'Original SDK calls remain held'); }

  closeObservations(): void {
    this.assertObservationCloseable();
    retainedBlobClients.delete(this);
  }

  private fail(call: OriginalClientCall, error: unknown): void { call.first ??= { actual: error }; }

  private async performOriginal(call: OriginalClientCall): Promise<HttpOperationResponse> {
    try {
      const source = call.source, account = this.options.role === 'source' ? this.options.route.sourceAccount : this.options.route.recipientAccount;
      const original = new URL(source.url);
      requestCheck(original.origin === 'https://' + account + '.blob.core.windows.net' && !original.hash
        && !original.username && !original.password, 'SDK request differs from the original enrolled account');
      requestCheck(!source.proxySettings && !source.agent && !source.formData
        && (!source.requestOverrides || Object.keys(source.requestOverrides).length === 0), 'SDK proxy/override/form route refused');
      requestCheck(!source.abortSignal?.aborted, 'SDK request aborted before writer dispatch');
      const bytes = await this.originalBody(call);
      const headers = { ...source.headers.rawHeaders() }; // Do not rewrite an already signed SDK header.
      const parsed = parseOriginalAzureBlobRequest(this.options.route, source.method, original.pathname + original.search,
        headers, this.options.role);
      requestCheck(parsed.contentLength === bytes.length, 'Original SDK body length differs');
      requestCheck(!source.abortSignal?.aborted, 'SDK request aborted before writer dispatch');
      const result = await this.sendOriginal(call, parsed, bytes);
      if (call.first) throw call.first.actual;
      return result;
    } catch (error) {
      this.fail(call, error);
      if ((call.creationEntered && !call.dispatchAcknowledged) || (call.bodyFactoryEntered && call.bodyValue === undefined)
        || (call.bodyStream && (!call.bodyEnded || !call.bodyClosed || call.bodyFailed))) {
        this.refused = true;
        // No replay/destroy/timeout of an original uncertain request or borrowed SDK stream.
        await new Promise<never>(() => { });
      }
      throw call.first!.actual;
    } finally {
      if (!this.refused) {
        clearInterval(call.keeper);
        this.calls.delete(call);
      }
    }
  }

  private async originalBody(call: OriginalClientCall): Promise<Buffer> {
    let value: unknown = call.source.body;
    if (typeof value === 'function') {
      call.bodyFactoryEntered = true;
      value = value();
      call.bodyValue = value;
    } else call.bodyValue = value;
    if (value === undefined || value === null) return Buffer.alloc(0);
    if (typeof value === 'string' || value instanceof Uint8Array) {
      const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
      requestCheck(bytes.length <= COLD_BLOB_REQUEST_BYTES, 'SDK body exceeds controlled profile');
      return bytes;
    }
    requestCheck(value instanceof Readable, 'Only the original Node SDK request stream is supported');
    call.bodyStream = value;
    const closed = new Promise<void>(resolve => {
      value.once('end', () => { call.bodyEnded = true; });
      value.once('close', () => {
        call.bodyClosed = true;
        resolve();
      });
      value.on('error', error => {
        call.bodyFailed = true;
        this.fail(call, error);
      });
    });
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const part of value) {
      const bytes = Buffer.isBuffer(part) ? part : Buffer.from(part);
      size += bytes.length;
      requestCheck(size <= COLD_BLOB_REQUEST_BYTES, 'SDK stream exceeds controlled profile');
      chunks.push(bytes);
    }
    await closed;
    requestCheck(call.bodyEnded && call.bodyClosed && !call.bodyFailed, 'Original SDK stream EOF/closure acknowledgement required');

    return Buffer.concat(chunks, size);
  }

  private sendOriginal(call: OriginalClientCall, original: AzureBlobOriginalRequest, bytes: Buffer): Promise<HttpOperationResponse> {
    const origin = new URL(this.options.writerOrigin), prefix = '/v1/blob/' + this.options.enrollmentId + '/' + this.options.generation;
    const headers = { ...original.headers, host: origin.host, connection: 'close' };
    return new Promise<HttpOperationResponse>((resolve, reject) => {
      call.finished = () => {
        if (!call.requestClosed || !call.responseEnded || !call.responseClosed || !call.socketClosed) return;
        call.dispatchAcknowledged = !call.transportFailed;
        try {
          if (call.first) {
            reject(call.first.actual);
            return;
          }
          const response = call.response!, body = Buffer.concat(call.responseBytes, call.responseLength), status = response.statusCode!;
          const result: HttpOperationResponse = { request: call.source, status, headers: originalResponseHeaders(response.headers) };
          if (call.source.streamResponseBody || call.source.streamResponseStatusCodes?.has(status)
            || call.source.streamResponseStatusCodes?.has(Infinity)) result.readableStreamBody = Readable.from(body);
          else result.bodyAsText = body.toString('utf8');
          resolve(result);
        } catch (error) {
          this.fail(call, error);
          reject(error);
        }
      };
      try {
        call.creationEntered = true;
        call.request = https.request({
          protocol: 'https:', hostname: origin.hostname, port: origin.port || 443,
          method: original.method, path: prefix + original.resource, headers, ...this.options.tls,
          agent: false, minVersion: 'TLSv1.3', rejectUnauthorized: true,
          checkServerIdentity: (hostname, certificate) => {
            const error = checkServerIdentity(hostname, certificate);
            if (error) return error;
            return createHash('sha256').update(certificate.raw).digest('hex') === this.options.serverCertificateSha256
              ? undefined : new Error('Original independent writer certificate differs');
          }
        }); // Store actual returned object before callbacks or body writes.
        call.request.on('error', error => {
          call.transportFailed = true;
          this.fail(call, error);
          reject(error);
        });
        call.request.once('close', () => {
          call.requestClosed = true;
          call.finished?.();
        });
        call.request.once('socket', socket => {
          call.socket = socket as TLSSocket;
          socket.on('error', error => {
            call.transportFailed = true;
            this.fail(call, error);
          });
          socket.once('close', () => {
            call.socketClosed = true;
            call.finished?.();
          });
        });
        call.request.once('response', response => {
          call.response = response;
          response.on('error', error => {
            call.transportFailed = true;
            this.fail(call, error);
            reject(error);
          });
          response.on('data', (part: Buffer) => {
            call.responseLength += part.length;
            if (call.responseLength > COLD_BLOB_REQUEST_BYTES) {
              this.fail(call, new Error('Controlled Blob response exceeds bound')); // Keep draining, never destroy the accepted stream.
            } else call.responseBytes.push(Buffer.from(part));
          });
          response.once('end', () => {
            call.responseEnded = true;
            call.finished?.();
          });
          response.once('close', () => {
            call.responseClosed = true;
            call.finished?.();
          });
        });
        call.request.end(bytes);
      } catch (error) {
        this.fail(call, error);
        reject(error);
      }
    });
  }
}

function originalResponseHeaders(input: IncomingHttpHeaders): HttpHeaders {
  const values = new Map<string, string>();
  for (const [name, value] of Object.entries(input)) {
    requestCheck(value === undefined || typeof value === 'string', 'Unexpected multi-value storage response header');
    if (value !== undefined) values.set(name.toLowerCase(), value);
  }
  const object = (): Record<string, string> => Object.fromEntries(values);
  return {
    set: (name, value) => { values.set(name.toLowerCase(), String(value)); }, get: name => values.get(name.toLowerCase()),
    contains: name => values.has(name.toLowerCase()), remove: name => values.delete(name.toLowerCase()),
    rawHeaders: object, headersArray: () => [...values].map(([name, value]) => ({ name, value })),
    headerNames: () => [...values.keys()], headerValues: () => [...values.values()], toJson: object,
    clone: () => originalResponseHeaders(object())
  };
}
/** Exact public SDK response-header adapter, shared by the separate fixed A data client. */
export { originalResponseHeaders as coldAzureResponseHeaders };
