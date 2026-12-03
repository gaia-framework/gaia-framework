import { createHash } from 'node:crypto';

/** Protected local operator policy. This is never a Run, publisher, or machine credential. */
export interface GuiRuntimePolicy {
  readonly version: 1;
  readonly architecture: 'linux/amd64' | 'linux/arm64';
  readonly supervisorImage: string;
  readonly workloadImage: string;
  readonly publicHttps?: { readonly excludedDomains: readonly string[]; readonly excludedIpv4: readonly string[] };
  readonly destinations: readonly { readonly host: string; readonly ipv4: readonly string[] }[];
}

export function guiObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function guiKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
}

export function guiHostname(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 253 && value === value.toLowerCase()
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)
    && !['localhost', 'local', 'internal', 'invalid', 'test'].some(suffix => value === suffix || value.endsWith('.' + suffix));
}

/** Deliberately conservative IPv4-only public endpoint profile; special-purpose space is denied. */
export function publicGuiIPv4(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value)) return false;
  const octets = value.split('.').map(Number);
  if (octets.some(part => part > 255)) return false;
  const [a, b, c] = octets;

  return !(a === 0 || a === 10 || a === 127 || a >= 224
    || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254
    || a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 0 || b === 168 || b === 88 && c === 99 || b === 31 && c === 196 || b === 52 && c === 193 || b === 175 && c === 48)
    || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)
    || a === 203 && b === 0 && c === 113 || value === '168.63.129.16');
}

function image(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-zA-Z0-9./:_-]+@)?sha256:[a-f0-9]{64}$/.test(value);
}

function parsePublicHttps(value: unknown): NonNullable<GuiRuntimePolicy['publicHttps']> {
  if (!guiObject(value) || !guiKeys(value, ['excludedDomains', 'excludedIpv4'])) throw new Error('Invalid public HTTPS policy');
  const { excludedDomains, excludedIpv4 } = value;
  if (!Array.isArray(excludedDomains) || excludedDomains.length > 64 || !excludedDomains.every(guiHostname)
    || !Array.isArray(excludedIpv4) || excludedIpv4.length > 64 || !excludedIpv4.every(publicGuiIPv4)) {
    throw new Error('Invalid public HTTPS exclusions');
  }
  return Object.freeze({ excludedDomains: Object.freeze([...excludedDomains]), excludedIpv4: Object.freeze([...excludedIpv4]) });
}

export function parseGuiRuntimePolicy(value: unknown): GuiRuntimePolicy {
  if (!guiObject(value)) throw new Error('Invalid GUI runtime policy');
  const fields = ['version', 'architecture', 'supervisorImage', 'workloadImage', 'destinations'];
  const publicHttps = Object.hasOwn(value, 'publicHttps') ? parsePublicHttps(value.publicHttps) : undefined;
  if (!guiKeys(value, publicHttps ? [...fields, 'publicHttps'] : fields)
    || value.version !== 1 || value.architecture !== 'linux/amd64' && value.architecture !== 'linux/arm64'
    || !image(value.supervisorImage) || !image(value.workloadImage) || !Array.isArray(value.destinations)
    || value.destinations.length > 16) throw new Error('Invalid GUI runtime policy');
  const destinations = value.destinations.map((row: unknown) => {
    if (!guiObject(row) || !guiKeys(row, ['host', 'ipv4']) || !guiHostname(row.host)
      || !Array.isArray(row.ipv4) || row.ipv4.length < 1 || row.ipv4.length > 8
      || !row.ipv4.every(publicGuiIPv4) || new Set(row.ipv4).size !== row.ipv4.length) throw new Error('Invalid GUI endpoint');
    return Object.freeze({ host: row.host, ipv4: Object.freeze([...row.ipv4]) });
  });
  if (new Set(destinations.map(row => row.host)).size !== destinations.length) throw new Error('Duplicate GUI endpoint');
  const result: GuiRuntimePolicy = Object.freeze({
    version: 1, architecture: value.architecture,
    supervisorImage: value.supervisorImage, workloadImage: value.workloadImage, destinations: Object.freeze(destinations),
    ...(publicHttps && { publicHttps })
  });
  if (Buffer.byteLength(JSON.stringify(result)) > 4096) throw new Error('GUI policy exceeds its bound');

  return result;
}

export function guiPolicyDigest(policy: GuiRuntimePolicy): string {
  return createHash('sha256').update(JSON.stringify(parseGuiRuntimePolicy(policy))).digest('hex');
}

export function assertGuiImages(policy: GuiRuntimePolicy | undefined,
  images: { supervisor: string; workload: string }, architecture?: string): GuiRuntimePolicy {
  if (!policy) throw new Error('GUI operator policy is required');
  const captured = parseGuiRuntimePolicy(policy);
  if (captured.supervisorImage !== images.supervisor || captured.workloadImage !== images.workload
    || architecture !== undefined && captured.architecture !== architecture) throw new Error('GUI image profile differs');
  return captured;
}

export const GUI_CONNECT_MS = 5000;
export const GUI_CONTROL_BYTES = 4096;
export const GUI_MAX_FLOWS = 32;
export const GUI_FLOW_BYTES = 64 * 1024 * 1024;
export interface GuiReady {
  readonly type: 'workspace.gui.ready'; readonly version: 1; readonly nonce: string; readonly connectionId: string;
  readonly workspaceId: string; readonly generation: number; readonly parentRunId: string; readonly userId: string; readonly expiresAt: string;
}
export interface GuiFlowRequest {
  readonly type: 'workspace.gui.egress.authorize'; readonly version: 1; readonly nonce: string; readonly connectionId: string;
  readonly requestId: string; readonly workspaceId: string; readonly generation: number; readonly hostname: string; readonly port: 443;
}
export interface GuiFlowReply extends Omit<GuiFlowRequest, 'type'> {
  readonly type: 'workspace.gui.egress.authorized'; readonly allowed: boolean; readonly expiresAt: string;
}

export function guiIdentity(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function guiNonce(value: unknown): value is string { return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value); }

export function guiExpiry(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function readyFields(value: Record<string, unknown>): boolean {
  return value.version === 1 && guiNonce(value.nonce) && guiIdentity(value.connectionId) && guiIdentity(value.workspaceId)
    && typeof value.generation === 'number' && Number.isSafeInteger(value.generation) && value.generation >= 1;
}

export function parseGuiReady(value: unknown): GuiReady {
  if (!guiObject(value) || !guiKeys(value, ['type', 'version', 'nonce', 'connectionId', 'workspaceId', 'generation', 'parentRunId', 'userId', 'expiresAt'])
    || value.type !== 'workspace.gui.ready' || !readyFields(value) || !guiIdentity(value.parentRunId)
    || !guiIdentity(value.userId) || !guiExpiry(value.expiresAt)) throw new Error('Invalid GUI ready frame');
  return {
    type: 'workspace.gui.ready', version: 1, nonce: String(value.nonce), connectionId: String(value.connectionId),
    workspaceId: String(value.workspaceId), generation: Number(value.generation), parentRunId: value.parentRunId,
    userId: value.userId, expiresAt: value.expiresAt
  };
}

export function parseGuiFlowReply(value: unknown): GuiFlowReply {
  if (!guiObject(value) || !guiKeys(value, ['type', 'version', 'nonce', 'connectionId', 'requestId', 'workspaceId', 'generation', 'hostname', 'port', 'allowed', 'expiresAt'])
    || value.type !== 'workspace.gui.egress.authorized' || !readyFields(value) || !guiIdentity(value.requestId)
    || !guiHostname(value.hostname) || value.port !== 443 || typeof value.allowed !== 'boolean' || !guiExpiry(value.expiresAt)) {
    throw new Error('Invalid GUI authorization reply');
  }
  return {
    type: 'workspace.gui.egress.authorized', version: 1, nonce: String(value.nonce), connectionId: String(value.connectionId),
    requestId: value.requestId, workspaceId: String(value.workspaceId), generation: Number(value.generation), hostname: value.hostname,
    port: 443, allowed: value.allowed, expiresAt: value.expiresAt
  };
}

/** Browser-facing CONNECT grammar, also used by the trusted Unix reader. */
export function guiConnectHeader(raw: Buffer): string {
  if (raw.length > 8192 || raw.some(byte => byte > 127 || byte === 0)) throw new Error('Invalid GUI CONNECT header');
  const text = raw.toString('ascii'), lines = text.split('\r\n');
  const match = /^CONNECT ([a-z0-9.-]+):443 HTTP\/1\.1$/.exec(lines[0]);
  if (!match || !guiHostname(match[1]) || lines.at(-1) !== '' || lines.at(-2) !== '') throw new Error('Invalid GUI CONNECT request');
  const headers = lines.slice(1, -2), seen = new Set<string>();
  if (headers.length < 1 || headers.length > 4) throw new Error('Unsupported GUI CONNECT headers');
  for (const line of headers) {
    const field = /^([A-Za-z-]+):[ \t]*([!-~][ -~]*)$/.exec(line);
    if (!field) throw new Error('Invalid GUI CONNECT field');
    const name = field[1].toLowerCase(), value = field[2].trim();
    if (seen.has(name)) throw new Error('Duplicate GUI CONNECT field');
    seen.add(name);
    assertConnectField(name, value, match[1]);
  }
  if (!seen.has('host')) throw new Error('GUI CONNECT Host is required');

  return match[1];
}

function assertConnectField(name: string, value: string, hostname: string): void {
  switch (name) {
    case 'host':
      if (value !== hostname + ':443') throw new Error('GUI CONNECT Host differs');
      break;
    case 'connection':
    case 'proxy-connection':
      if (value.toLowerCase() !== 'keep-alive') throw new Error('Unsupported GUI connection option');
      break;
    case 'user-agent':
      if (!value || value.length > 512) throw new Error('Unsupported GUI CONNECT field');
      break;
    default:
      throw new Error('Unsupported GUI CONNECT field');
  }
}

/** Read exactly one pre-tunnel header; bytes after it cannot become an unobserved second request. */
export function readGuiHeader(socket: import('node:net').Socket, delimiter: string, maximum: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let bytes = Buffer.alloc(0);
    const finish = (error?: Error) => {
      socket.pause();
      socket.off('data', data);
      socket.off('error', failed);
      socket.off('end', ended);
      socket.off('close', ended);
      if (error) reject(error); else resolve(bytes);
    };
    const failed = (error: Error) => finish(error), ended = () => finish(new Error('GUI header ended early'));
    const data = (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > maximum) return finish(new Error('GUI header limit exceeded'));
      const end = bytes.indexOf(delimiter);
      if (end < 0) return;
      if (end + Buffer.byteLength(delimiter) !== bytes.length) return finish(new Error('GUI pipelining is refused'));
      finish();
    };
    if (socket.destroyed || socket.readableEnded) return reject(new Error('GUI socket is already closed'));
    socket.on('data', data);
    socket.once('error', failed);
    socket.once('end', ended);
    socket.once('close', ended);
    socket.resume();
  });
}

export function writeGuiBytes(socket: import('node:net').Socket, bytes: string | Buffer): Promise<void> {
  return new Promise((resolve, reject) => { socket.write(bytes, error => error ? reject(error) : resolve()); });
}

/** Cancellation requests original socket closure; only the close event settles closed. */
export class GuiSocketLifetime {
  readonly closed: Promise<void>;

  constructor(readonly socket: import('node:net').Socket, failed: (error: Error) => void) {
    this.closed = new Promise<void>(resolve => socket.once('close', () => resolve()));
    socket.on('error', failed);
  }

  cancel(): void { this.socket.destroy(); }
}

/** Accepted stream writes keep their own callback promises; a rejected chunk is never forwarded. */
export function forwardGuiTunnel(left: import('node:net').Socket, right: import('node:net').Socket,
  assertCurrent: () => void, failed: (error: unknown) => void): () => Promise<void> {
  let bytes = 0;
  const writes = new Set<Promise<void>>();
  const copy = (source: import('node:net').Socket, target: import('node:net').Socket, chunk: Buffer) => {
    try {
      assertCurrent();
      if (bytes + chunk.length > GUI_FLOW_BYTES) throw new Error('GUI flow byte limit exceeded');
      bytes += chunk.length;
      const accepted = new Promise<void>((resolve, reject) => {
        if (!target.write(chunk, error => error ? reject(error) : resolve())) source.pause();
      });
      writes.add(accepted);
      void accepted.catch(error => failed(error))
        .finally(() => writes.delete(accepted));
    } catch (error) { failed(error); }
  };
  left.on('data', (chunk: Buffer) => copy(left, right, chunk));
  right.on('data', (chunk: Buffer) => copy(right, left, chunk));
  left.on('drain', () => right.resume());
  right.on('drain', () => left.resume());
  left.once('end', () => right.end());
  right.once('end', () => left.end());
  // Full closure ends the opposite original socket after its already accepted writes flush.
  // A half-close alone still permits the response direction.
  left.once('close', () => right.destroySoon());
  right.once('close', () => left.destroySoon());
  left.resume();
  right.resume();

  return async () => { await Promise.allSettled(writes); };
}
