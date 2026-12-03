import { once } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Socket } from 'node:net';

const maxFrameBytes = 256 * 1024;
const maxClients = 5;

/** One source per rate/cursor. A joining reader gets its own IVF header and a fresh prediction chain. */
export class DesktopFrameFanout {
  private readonly clients = new Map<Socket, boolean>();
  private header?: Buffer;
  private pending: Buffer = Buffer.alloc(0);

  constructor(private readonly fps: number) { }

  add(client: Socket): boolean {
    if (this.clients.size >= maxClients) return false;
    this.clients.set(client, false);
    if (this.header) client.write(this.header);
    return true;
  }

  remove(client: Socket): number {
    this.clients.delete(client);
    return this.clients.size;
  }

  consume(chunk: Buffer): void {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    if (!this.header) {
      if (this.pending.length < 32) return;
      const h = this.pending.subarray(0, 32);
      if (h.toString('ascii', 0, 4) !== 'DKIF' || h.readUInt16LE(4) !== 0 || h.readUInt16LE(6) !== 32 ||
        h.toString('ascii', 8, 12) !== 'VP80' || h.readUInt16LE(12) !== 1280 || h.readUInt16LE(14) !== 800 ||
        h.readUInt32LE(16) !== this.fps || h.readUInt32LE(20) !== 1) throw new Error('Invalid desktop capture format');
      this.header = Buffer.from(h);
      this.pending = this.pending.subarray(32);
      for (const client of this.clients.keys()) client.write(this.header);
    }
    while (this.pending.length >= 12) {
      const length = this.pending.readUInt32LE(0);
      if (length < 3 || length > maxFrameBytes) throw new Error('Invalid desktop frame length');
      if (this.pending.length < 12 + length) return;
      const frame = this.pending.subarray(0, 12 + length);
      this.pending = this.pending.subarray(frame.length);
      this.emit(frame);
    }
  }

  private emit(frame: Buffer): void {
    const key = (frame[12] & 1) === 0;
    for (const [client, synchronized] of this.clients) {
      if (client.destroyed) continue;
      // Disconnect a slow reader. Dropping a delta inside an IVF connection
      // would leave it presenting a corrupt prediction chain.
      if (client.writableLength > maxFrameBytes) {
        client.destroy();
        continue;
      }
      if (!key && !synchronized) continue;
      if (!synchronized) this.clients.set(client, true);
      client.write(frame);
    }
  }

  close(): void {
    for (const client of this.clients.keys()) client.destroy();
    this.clients.clear();
  }
}

export class DesktopCaptureServer {
  private readonly server = createServer(client => this.capture(client));
  private encoder?: ChildProcess;
  private fanout?: DesktopFrameFanout;
  private stopping = false;

  constructor(private readonly fps: 12 | 30 | 60 = 12, private readonly localCursor = false) { }

  async start(): Promise<void> {
    const rate = this.fps === 12 ? '' : '-' + this.fps;
    this.server.listen('/run/gaia-action/desktop-video' + rate + (this.localCursor ? '-local' : '') + '.sock');
    await once(this.server, 'listening');
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.fanout?.close();
    const encoder = this.encoder;
    const stopped = encoder ? once(encoder, 'close').catch(() => { }) : Promise.resolve();
    encoder?.kill('SIGKILL');
    await Promise.all([stopped, new Promise<void>(resolve => this.server.close(() => resolve()))]);
  }

  private capture(client: Socket): void {
    if (this.stopping || this.encoder?.killed) {
      client.destroy();
      return;
    }
    const fanout = this.fanout ??= new DesktopFrameFanout(this.fps);
    client.on('error', () => client.destroy());
    if (!fanout.add(client)) {
      client.destroy();
      return;
    }
    const encoder = this.encoder ??= this.startEncoder(fanout);
    client.once('close', () => { if (!fanout.remove(client)) encoder.kill('SIGKILL'); });
  }

  private startEncoder(fanout: DesktopFrameFanout): ChildProcess {
    const encoder = spawn('/usr/local/libexec/gaia-video', [String(this.fps), ...(this.localCursor ? ['local-cursor'] : [])],
      { stdio: ['ignore', 'pipe', 'ignore'] });
    encoder.stdout.on('data', (chunk: Buffer) => {
      try { fanout.consume(chunk); } catch { encoder.kill('SIGKILL'); }
    });
    encoder.once('error', () => fanout.close());
    encoder.once('close', () => {
      fanout.close();
      this.encoder = undefined;
      this.fanout = undefined;
    });

    return encoder;
  }
}
