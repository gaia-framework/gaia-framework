import { once } from 'node:events';
import { createConnection, createServer, isIP, type Socket } from 'node:net';
import {
  assertPublicAddress,
  resolvePublicAddresses,
  type AddressResolver,
  type ResolvedAddress,
} from '../../../../services/network/PublicAddress.js';

export function parseBrowserUrl(value: string): URL {
  const url = new URL(value);
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new Error('Puppeteer requires a public HTTP or HTTPS URL');
  }
  const host = validateHost(url.hostname);
  const family = isIP(host);
  if (family) assertPublicAddress(host, family);
  return url;
}

function validateHost(hostname: string): string {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host || host.includes('%') || /(^|\.)(localhost|local|internal|home\.arpa)$/.test(host)) {
    throw new Error('Puppeteer requires a public hostname');
  }
  return host;
}

// Chromium uses SOCKS5 with remote name resolution. Accept only the no-auth
// greeting and domain-form TCP CONNECT that it emits, never BIND or UDP.
async function readDestination(client: Socket): Promise<{ hostname: string; port: number }> {
  let greeting = true;
  let data = Buffer.alloc(0);
  for await (const part of client.iterator({ destroyOnReturn: false })) {
    data = Buffer.concat([data, part]);
    if (greeting) {
      if (data.length < 3) continue;
      if (!data.subarray(0, 3).equals(Buffer.from([5, 1, 0]))) break;
      client.write(Buffer.from([5, 0]));
      data = data.subarray(3);
      greeting = false;
    }
    const destination = parseConnect(data);
    if (destination) return destination;
  }
  throw new Error('Unsupported browser connection');
}

function parseConnect(data: Buffer): { hostname: string; port: number } | undefined {
  if (data.length < 5) return;
  if (!data.subarray(0, 4).equals(Buffer.from([5, 1, 0, 3]))) {
    throw new Error('Unsupported browser connection');
  }
  const end = 5 + data.readUInt8(4);
  if (data.length < end + 2) return;
  const hostname = validateHost(data.toString('utf8', 5, end));
  const port = data.readUInt16BE(end);
  if (data.length !== end + 2 || !port || !/^[a-z0-9.:-]+$/.test(hostname)) {
    throw new Error('Invalid browser destination');
  }
  return { hostname, port };
}

// Let Node try alternate IPv4/IPv6 routes within the same connection timeout.
// Its lookup must return only the already-validated answers, never query DNS.
export function connectResolved(host: string, port: number, addresses: ResolvedAddress[]): Socket {
  return createConnection({
    host,
    port,
    autoSelectFamily: true,
    lookup: (_host, _options, callback) => process.nextTick(callback, null, addresses),
  });
}

/**
 * All Chromium network contexts, including popups, workers and WebSockets,
 * use a loopback-only proxy for the lifetime of the context. Resolve on
 * every connection, check every answer, and dial the literal address so
 * Chromium and Node never perform a second DNS lookup. TLS stays end-to-end.
 */
export class BrowserEgress {
  private readonly budget = new AbortController();
  private periodStart = performance.now();

  // Short Assistant tool calls keep the original lifetime budget. Only an
  // explicitly renewable interactive browser has a per-period budget.
  private renewBudget() {
    if (this.periodMs && performance.now() - this.periodStart >= this.periodMs) {
      this.periodStart = performance.now();
      this.bytesRemaining = 128 * 1024 * 1024;
      this.connectionsRemaining = 512;
    }
  }
  private bytesRemaining = 128 * 1024 * 1024;
  private connectionsRemaining = 512;
  private readonly clients = new Set<Socket>();
  private readonly server = createServer(client => {
    this.renewBudget();
    if (--this.connectionsRemaining < 0) {
      this.budget.abort(new Error('Browser connection limit reached'));
      client.destroy();
      return;
    }
    this.clients.add(client);
    client.once('close', () => this.clients.delete(client));
    client.on('error', () => client.destroy());
    client.setTimeout(15_000, () => client.destroy());
    void this.forward(client).catch(() => client.destroy());
  });

  constructor(
    private readonly guard?: (address: string) => void,
    private readonly resolver?: AddressResolver,
    private readonly dial = connectResolved,
    private readonly periodMs?: number,
  ) {
    this.server.maxConnections = 96;
  }

  get signal(): AbortSignal {
    return this.budget.signal;
  }

  async listen(): Promise<string> {
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    const bound = this.server.address();
    if (!bound || typeof bound === 'string') throw new Error('Browser proxy unavailable');
    return `socks5://127.0.0.1:${bound.port}`;
  }

  close(): void {
    this.server.close();
    for (const client of this.clients) client.destroy();
  }

  private readonly accountForTransfer = (chunk: Buffer): void => {
    this.renewBudget();
    this.bytesRemaining -= chunk.length;
    if (this.bytesRemaining < 0 && !this.signal.aborted) {
      this.budget.abort(new Error('Browser transfer limit reached'));
      for (const client of this.clients) client.destroy();
    }
  };

  private async forward(client: Socket): Promise<void> {
    const { hostname, port } = await readDestination(client);
    const addresses = await resolvePublicAddresses(hostname, this.resolver, this.guard);
    if (client.destroyed || this.signal.aborted) return;
    const upstream = this.dial(hostname, port, addresses);
    client.once('close', () => upstream.destroy());
    upstream.once('error', () => client.destroy());
    upstream.once('close', () => {
      // On a clean EOF pipe() must finish flushing buffered response bytes.
      if (!upstream.readableEnded) client.destroy();
    });
    upstream.once('connect', () => {
      client.setTimeout(0);
      client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      upstream.on('data', this.accountForTransfer);
      client.on('data', this.accountForTransfer);
      upstream.pipe(client).pipe(upstream);
    });
  }
}
