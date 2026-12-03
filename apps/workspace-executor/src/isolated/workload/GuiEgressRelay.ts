import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { createServer, Socket, type Server } from 'node:net';
import { GUI_CONNECT_MS, GUI_MAX_FLOWS, GuiSocketLifetime, guiConnectHeader, guiObject, forwardGuiTunnel, readGuiHeader, writeGuiBytes } from '../protocol/GuiDeliveryFrames.js';

const endpoint = '/run/gaia-egress/egress.sock';
export const GUI_FIREFOX_PROXY = Object.freeze({
  Mode: 'manual', Locked: true, HTTPProxy: '127.0.0.1:3128',
  SSLProxy: '127.0.0.1:3128', Passthrough: 'localhost,127.0.0.1', UseProxyForDNS: true
});

/** Observe the actual packaged policy, without reading credentials or changing browser preferences. */
export async function assertPackagedGuiProxy(): Promise<void> {
  const file = await open('/usr/lib/firefox-esr/distribution/policies.json', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== 0 || info.mode & 0o022 || info.size > 16_384) throw new Error('Packaged GUI policy is not protected');
    const value: unknown = JSON.parse(await file.readFile('utf8'));
    if (!guiObject(value) || !guiObject(value.policies) || !guiObject(value.policies.Proxy)) throw new Error('Packaged GUI proxy is absent');
    const proxy = value.policies.Proxy;
    if (Object.keys(proxy).length !== Object.keys(GUI_FIREFOX_PROXY).length
      || !Object.entries(GUI_FIREFOX_PROXY).every(([key, expected]) => proxy[key] === expected)) throw new Error('Packaged GUI proxy differs');
  } finally { await file.close(); }
}

/** Network-none workload: this component can connect only to the protected fixed Unix endpoint. */
export class GuiEgressRelay {
  private server?: Server;
  private starting?: Promise<void>;
  private stopping?: Promise<void>;
  private sealed = false;
  private readonly flows = new Set<{ cancel(): void; settled: Promise<void> }>();

  constructor(private readonly binding: { readonly workspaceId: string; readonly generation: number },
    private readonly browser: boolean, private readonly socketPath = endpoint,
    private readonly policyCheck: () => Promise<void> = assertPackagedGuiProxy) { }

  start(): Promise<void> {
    if (this.starting || this.sealed) throw new Error('GUI relay cannot be started');
    this.starting = this.startListener();
    return this.starting;
  }

  stop(): Promise<void> {
    this.sealed = true;
    for (const flow of this.flows) flow.cancel();
    this.stopping ??= this.stopListener();
    return this.stopping;
  }

  private async startListener(): Promise<void> {
    if (this.browser) await this.policyCheck();
    const parentPath = this.socketPath.slice(0, this.socketPath.lastIndexOf('/')), parent = await lstat(parentPath);
    if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid?.() || parent.mode & 0o077
      || await realpath(parentPath) !== parentPath) throw new Error('GUI relay endpoint parent is not protected');
    if (this.sealed) throw new Error('GUI relay is sealed');
    const server = createServer({ allowHalfOpen: true }, socket => this.accept(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => {
        server.off('listening', ready);
        reject(error);
      };
      const ready = () => {
        server.off('error', failed);
        resolve();
      };
      server.once('error', failed);
      server.once('listening', ready);
      server.listen(3128, '127.0.0.1');
    });
    server.on('error', () => {
      this.sealed = true;
      for (const flow of this.flows) flow.cancel();
    });
    if (this.sealed) throw new Error('GUI relay stopped while starting');
  }

  private accept(socket: Socket): void {
    const admitted = !this.sealed && this.flows.size < GUI_MAX_FLOWS, started = performance.now();
    let first: unknown, failedOnce = false, localClosed = false, tunnelling = false, upstream: GuiSocketLifetime | undefined;
    const failed = (error: unknown) => {
      if (!failedOnce) {
        failedOnce = true;
        first = error;
      }
      local.cancel();
      upstream?.cancel();
    };
    const local = new GuiSocketLifetime(socket, failed);
    socket.once('close', () => {
      localClosed = true;
      if (!tunnelling) upstream?.cancel();
    });
    socket.once('end', () => { if (!tunnelling) failed(new Error('GUI browser ended before tunnel acceptance')); });
    const premature = () => failed(new Error('GUI browser data arrived before tunnel acceptance'));
    const cancel = () => failed(new Error('Original GUI relay stopped'));
    const timeout = setTimeout(() => failed(new Error('GUI relay connect deadline exceeded')), GUI_CONNECT_MS);
    timeout.unref();
    const current = () => { if (failedOnce || localClosed || this.sealed || performance.now() - started >= GUI_CONNECT_MS) throw failedOnce ? first : new Error('GUI relay connect expired'); };
    const keeper = setInterval(() => {
      void local.socket;
      void upstream?.socket;
      void first;
    }, 1000);
    const run = async () => {
      try {
        if (!admitted || this.sealed) throw new Error('GUI relay admission is closed');
        const header = await readGuiHeader(socket, '\r\n\r\n', 8192), hostname = guiConnectHeader(header);
        socket.on('data', premature);
        socket.resume();
        current();
        const info = await lstat(this.socketPath);
        if (!info.isSocket() || info.uid !== process.getuid?.() || info.mode & 0o077) throw new Error('GUI relay endpoint is not protected');
        current();
        const remote = new Socket({ allowHalfOpen: true });
        upstream = new GuiSocketLifetime(remote, failed);
        await new Promise<void>((resolve, reject) => {
          const ready = () => {
            remote.off('error', error);
            remote.off('close', closed);
            resolve();
          };
          const error = (cause: unknown) => {
            remote.off('connect', ready);
            remote.off('close', closed);
            reject(cause);
          };
          const closed = () => error(failedOnce ? first : new Error('GUI Unix connection ended before connect'));
          remote.once('connect', ready);
          remote.once('error', error);
          remote.once('close', closed);
          try { remote.connect(this.socketPath); } catch (cause) { error(cause); }
        });
        current();
        await writeGuiBytes(remote, JSON.stringify({
          type: 'workspace.gui.tunnel', version: 1,
          workspaceId: this.binding.workspaceId, generation: this.binding.generation, hostname
        }) + '\n');
        const response = await readGuiHeader(remote, '\r\n\r\n', 128);
        current();
        if (response.toString('ascii') !== 'HTTP/1.1 200 Connection Established\r\n\r\n') throw new Error('GUI broker did not accept the tunnel');
        socket.pause();
        socket.off('data', premature);
        await writeGuiBytes(socket, response);
        current();
        clearTimeout(timeout);
        tunnelling = true;
        const drainWrites = forwardGuiTunnel(socket, remote, () => {
          if (failedOnce || this.sealed) throw failedOnce ? first : new Error('Original GUI relay is closed');
        }, failed);
        await Promise.all([local.closed, upstream.closed]);
        await drainWrites();
        if (failedOnce) throw first;
      } catch (error) {
        failed(error);
        await Promise.all([local.closed, upstream?.closed]);
        throw first;
      } finally {
        socket.off('data', premature);
        clearTimeout(timeout);
        clearInterval(keeper);
      }
    };
    const flow = { cancel, settled: Promise.resolve().then(run) };
    this.flows.add(flow);
    void flow.settled.finally(() => this.flows.delete(flow)).catch(() => undefined);
  }

  private async stopListener(): Promise<void> {
    await this.starting?.catch(() => undefined);
    let failed = false, original: unknown;
    if (this.server?.listening) {
      try { await new Promise<void>((resolve, reject) => this.server?.close(error => error ? reject(error) : resolve())); }
      catch (error) {
        failed = true;
        original = error;
      }
    }
    await Promise.allSettled([...this.flows].map(flow => flow.settled));
    if (failed) throw original;
  }
}
