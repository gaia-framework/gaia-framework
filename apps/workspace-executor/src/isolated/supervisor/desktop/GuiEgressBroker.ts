import { createServer, Socket, type Server } from 'node:net';
import { lookup } from 'node:dns/promises';
import { chmod, lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import {
  GUI_CONNECT_MS, GUI_CONTROL_BYTES, GUI_MAX_FLOWS, GuiSocketLifetime, guiHostname, guiKeys,
  guiObject, forwardGuiTunnel, parseGuiRuntimePolicy, publicGuiIPv4, readGuiHeader, writeGuiBytes, type GuiRuntimePolicy
} from '../../protocol/GuiDeliveryFrames.js';
import type { GuiEgressPermit } from '../../../runtime/RunnerConnection.js';

export interface GuiBrokerPorts {
  lookup(hostname: string): Promise<readonly { address: string; family: number }[]>;
  createSocket(): Socket;
  connect(socket: Socket, address: string): void;
}
const ports: GuiBrokerPorts = {
  lookup: hostname => lookup(hostname + '.', { all: true, family: 4, verbatim: true }),
  createSocket: () => new Socket({ allowHalfOpen: true }),
  connect: (socket, address) => { socket.connect({ host: address, port: 443, family: 4, autoSelectFamily: false }); },
};
interface AcceptedFlow { cancel(): void; readonly settled: Promise<void> }

/** The only externally connected GUI component. It runs in the original trusted supervisor. */
export class GuiEgressBroker {
  private readonly policy: GuiRuntimePolicy;
  private readonly flows = new Set<AcceptedFlow>();
  private server?: Server;
  private starting?: Promise<void>;
  private stopping?: Promise<void>;
  private sealed = false;
  private bound = false;
  private readonly socketPath: string;

  constructor(private readonly binding: { readonly workspaceId: string; readonly generation: number }, policy: GuiRuntimePolicy,
    private readonly authorize: (hostname: string) => Promise<GuiEgressPermit>, private readonly controlHosts: readonly string[],
    private readonly directory = '/run/gaia-egress', private readonly io: GuiBrokerPorts = ports) {
    this.policy = parseGuiRuntimePolicy(policy);
    this.socketPath = join(directory, 'egress.sock');
  }

  start(): Promise<void> {
    if (this.starting || this.sealed) throw new Error('GUI broker cannot be started');
    this.starting = this.startListener();
    return this.starting;
  }

  revoke(): void { for (const flow of this.flows) flow.cancel(); }

  stop(): Promise<void> {
    this.sealed = true;
    this.revoke();
    this.stopping ??= this.stopListener();
    return this.stopping;
  }

  private async startListener(): Promise<void> {
    const parent = await lstat(this.directory);
    if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid?.() || parent.mode & 0o077
      || await realpath(this.directory) !== this.directory) throw new Error('GUI broker directory is not protected');
    try {
      await lstat(this.socketPath);
      throw new Error('Original GUI socket recovery is required');
    }
    catch (error) { if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error; }
    if (this.sealed) throw new Error('GUI broker is sealed');
    const server = createServer({ allowHalfOpen: true }, socket => this.accept(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => {
        server.off('listening', ready);
        reject(error);
      };
      const ready = () => {
        server.off('error', failed);
        this.bound = true;
        resolve();
      };
      server.once('error', failed);
      server.once('listening', ready);
      server.listen(this.socketPath);
    });
    server.on('error', () => {
      this.sealed = true;
      this.revoke();
    });
    await chmod(this.socketPath, 0o600);
    const info = await lstat(this.socketPath);
    if (!info.isSocket() || info.uid !== process.getuid?.() || info.mode & 0o077) throw new Error('GUI socket is not protected');
    if (this.sealed) throw new Error('GUI broker stopped while starting');
  }

  private accept(socket: Socket): void {
    const admitted = !this.sealed && this.flows.size < GUI_MAX_FLOWS;
    let first: unknown, failedOnce = false, cancelled = false, tunnelling = false, upstream: GuiSocketLifetime | undefined;
    const failed = (error: unknown) => {
      if (!failedOnce) {
        failedOnce = true;
        first = error;
      }
      cancelled = true;
      local.cancel();
      upstream?.cancel();
    };
    const local = new GuiSocketLifetime(socket, failed);
    socket.once('close', () => {
      cancelled = true;
      if (!tunnelling) upstream?.cancel();
    });
    socket.once('end', () => { if (!tunnelling) failed(new Error('GUI client ended before tunnel acceptance')); });
    const premature = () => failed(new Error('GUI data arrived before tunnel acceptance'));
    const cancel = () => failed(new Error('Original GUI flow cancelled'));
    const started = performance.now();
    let deadline: ReturnType<typeof setTimeout> | undefined = setTimeout(() => failed(new Error('GUI connect deadline exceeded')), GUI_CONNECT_MS);
    deadline.unref();
    // Keep the connection state reachable while teardown waits for both ends.
    const keeper = setInterval(() => first ?? upstream ?? local, 1000);
    const run = async () => {
      try {
        if (!admitted || this.sealed) throw new Error('GUI broker admission is closed');
        const header = await readGuiHeader(socket, '\n', GUI_CONTROL_BYTES), value: unknown = JSON.parse(header.toString('utf8'));
        if (!guiObject(value) || !guiKeys(value, ['type', 'version', 'workspaceId', 'generation', 'hostname'])
          || value.type !== 'workspace.gui.tunnel' || value.version !== 1 || value.workspaceId !== this.binding.workspaceId
          || value.generation !== this.binding.generation || !guiHostname(value.hostname)) throw new Error('GUI tunnel binding differs');
        const hostname = value.hostname, selected = this.policy.destinations.find(row => row.host === hostname);
        const publicHttps = this.policy.publicHttps;
        if ((!selected && !publicHttps) || this.controlHosts.includes(hostname)
          || publicHttps?.excludedDomains.some(domain => hostname === domain || hostname.endsWith('.' + domain))) {
          throw new Error('GUI destination is not admitted');
        }
        socket.on('data', premature);
        socket.resume();
        if (cancelled || socket.destroyed) throw new Error('Original GUI client closed before authorization');
        const permit = await this.authorize(hostname);
        const check = () => {
          permit.assertCurrent();
          if (cancelled || this.sealed || performance.now() - started >= GUI_CONNECT_MS || Date.now() >= permit.expiresAt) {
            throw new Error('Original GUI connect deadline expired');
          }
        };
        check();
        const answers = await this.io.lookup(hostname);
        check();
        if (!answers.length || answers.length > (selected ? 8 : 64) || answers.some(row => row.family !== 4 || !publicGuiIPv4(row.address)
          || (selected && !selected.ipv4.includes(row.address)) || publicHttps?.excludedIpv4.includes(row.address)
          || this.controlHosts.includes(row.address) || row.address === permit.controlPeer)) throw new Error('GUI DNS selection is not admitted');
        // Exactly one numeric connection; the OS never resolves/retries another hostname here.
        const outbound = this.io.createSocket();
        upstream = new GuiSocketLifetime(outbound, failed);
        await new Promise<void>((resolve, reject) => {
          const done = () => {
            outbound.off('error', error);
            outbound.off('close', closed);
            resolve();
          };
          const error = (cause: unknown) => {
            outbound.off('connect', done);
            outbound.off('close', closed);
            reject(cause);
          };
          const closed = () => error(failedOnce ? first : new Error('GUI upstream closed before connect'));
          outbound.once('connect', done);
          outbound.once('error', error);
          outbound.once('close', closed);
          try { this.io.connect(outbound, answers[0].address); } catch (cause) { error(cause); }
        });
        check();
        socket.pause();
        socket.off('data', premature);
        await writeGuiBytes(socket, 'HTTP/1.1 200 Connection Established\r\n\r\n');
        check();
        clearTimeout(deadline);
        deadline = setTimeout(() => failed(new Error('Original GUI credential expired')), Math.max(1, permit.expiresAt - Date.now()));
        deadline.unref();
        tunnelling = true;
        const drainWrites = forwardGuiTunnel(socket, outbound, () => {
          permit.assertCurrent();
          if (cancelled || this.sealed) throw failedOnce ? first : new Error('GUI flow is closed');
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
        clearTimeout(deadline);
        clearInterval(keeper);
      }
    };
    // Register the original accepted lifetime before its first asynchronous step.
    const flow: AcceptedFlow = { cancel, settled: Promise.resolve().then(run) };
    this.flows.add(flow);
    void flow.settled.finally(() => this.flows.delete(flow)).catch(() => undefined);
  }

  private async stopListener(): Promise<void> {
    await this.starting?.catch(() => undefined);
    const errors: unknown[] = [];
    let listenerClosed = false;
    if (this.server && this.bound) {
      try {
        await new Promise<void>((resolve, reject) => this.server?.close(error => error ? reject(error) : resolve()));
        listenerClosed = true;
      } catch (error) { errors.push(error); }
    }
    await Promise.allSettled([...this.flows].map(flow => flow.settled));
    if (listenerClosed) {
      // Node owns Unix endpoint removal on positive server.close. Never unlink a replacement pathname.
      try {
        await lstat(this.socketPath);
        errors.push(new Error('GUI endpoint remains after original listener closure'));
      }
      catch (error) { if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') errors.push(error); }
      this.bound = false;
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Original GUI listener cleanup failed', { cause: errors[0] });
  }
}
