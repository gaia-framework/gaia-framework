import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import {
  BROWSER_STARTUP_ACKNOWLEDGEMENT_LIMIT, browserStartupTitle, parseBrowserStartupAcknowledgement,
  renderBrowserStartupDocument, supportsBrowserStartupAcknowledgementEncoding,
} from './requests/BrowserStartupAcknowledgement.js';

/** One-use usable-input acknowledgement inside the workload's private loopback namespace. */
export class BrowserStartupPage {
  private server?: Server;
  private stopping = false;
  private opening?: Promise<void>;
  private closing?: Promise<void>;
  private acknowledged = false;
  private documentServed = false;
  private armed = false;
  private nonce?: string;

  get ready(): boolean { return !this.stopping && this.acknowledged; }

  get windowTitle(): string {
    if (!this.nonce) throw new Error('Browser startup page is unavailable');
    return browserStartupTitle(this.nonce);
  }

  armAcknowledgement(): void {
    if (this.stopping || !this.server?.listening || this.armed || this.acknowledged) {
      throw new Error('Browser startup page cannot be armed');
    }
    this.armed = true;
  }

  async start(): Promise<string> {
    if (this.server || this.stopping) throw new Error('Browser startup page is not startable');
    const nonce = randomBytes(18).toString('hex'), pagePath = `/session/${nonce}`, readyPath = `/ready/${nonce}`;
    this.nonce = nonce;
    const server = createServer({ maxHeaderSize: 2048, requestTimeout: 3000, headersTimeout: 3000 }, (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      if (request.method === 'POST' && request.url === readyPath) {
        this.receiveAcknowledgement(request, response);
        return;
      }
      if (this.stopping || request.method !== 'GET' || request.url !== pagePath) {
        response.writeHead(404).end();
        return;
      }
      this.documentServed = true;
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'`);
      response.end(renderBrowserStartupDocument(nonce));
    });
    server.maxConnections = 2;
    this.server = server;
    this.opening = new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    await this.opening;
    if (this.stopping) {
      await this.stop();
      throw new Error('Browser startup page stopped during preparation');
    }
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Browser startup page is unavailable');

    return `http://127.0.0.1:${address.port}${pagePath}`;
  }

  private receiveAcknowledgement(request: IncomingMessage, response: ServerResponse): void {
    // Capture eligibility at request entry: arming cannot upgrade an earlier held request.
    const enteredEligible = this.armed && this.documentServed && !this.stopping && !this.acknowledged;
    if (!enteredEligible) {
      request.resume();
      response.writeHead(409).end();
      return;
    }
    if (!supportsBrowserStartupAcknowledgementEncoding(request.headers['content-type'], request.headers['content-encoding'])) {
      request.resume();
      response.writeHead(415).end();
      return;
    }
    let bytes = 0, rejected = false;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (rejected) return;
      if (bytes > BROWSER_STARTUP_ACKNOWLEDGEMENT_LIMIT) {
        rejected = true;
        chunks.length = 0;
        response.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    });
    request.once('error', () => { rejected = true; });
    request.once('aborted', () => { rejected = true; });
    request.once('end', () => {
      if (rejected) return;
      if (this.stopping || !this.armed || this.acknowledged) {
        response.writeHead(409).end();
        return;
      }
      try { parseBrowserStartupAcknowledgement(Buffer.concat(chunks)); }
      catch {
        response.writeHead(400).end();
        return;
      }
      this.acknowledged = true;
      response.end();
    });
  }

  stop(): Promise<void> {
    this.stopping = true;
    this.armed = false;
    this.closing ??= this.close();
    return this.closing;
  }

  private async close(): Promise<void> {
    await this.opening?.catch(() => { });
    const server = this.server;
    if (!server?.listening) return;
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    this.server = undefined;
  }
}
