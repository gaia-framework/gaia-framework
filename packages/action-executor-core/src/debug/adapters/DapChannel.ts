import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { hostExecutable } from '../../runtime/HostExecutable.js';
import { adapterArgs } from './DebugAdapters.js';
import { runtimeEnv } from '../Guard.js';

export interface Packet {
  seq: number;
  type: string;
  command?: string;
  event?: string;
  success?: boolean;
  request_seq?: number;
  arguments?: Record<string, unknown>;
  body?: Record<string, unknown>;
}

// All sockets live inside the networkless snapshot. Neither port nor executable comes from a client.
const bridge = `
const net = require('node:net');
const port = Number(process.argv[1]);
const go = process.argv[2] === 'go';
const server = go || process.argv[2] === 'launch' ? require('node:child_process').spawn(
  go ? 'dlv' : process.execPath, go ? ['dap','--listen=127.0.0.1:'+port] : ['/opt/dap/js-debug/src/dapDebugServer.js', String(port), '127.0.0.1'],
  { stdio: 'ignore' }
 ) : undefined;
let attempts = 0;
function connect() {
  const socket = net.connect(port, '127.0.0.1');
  socket.once('connect', () => {
    attempts = 100;
    process.stdin.pipe(socket).pipe(process.stdout);
  });
  socket.once('error', () => {
    if (++attempts < 100) setTimeout(connect, 50);
    else process.exit(1);
  });
  socket.once('end', () => process.exit());
}
process.on('exit', () => { if (server) server.kill(); });
process.stdin.once('end', () => process.exit());
connect();
`;

export class Frames {
  private readonly header = Buffer.alloc(1024 + 4);
  private headerBytes = 0;
  private body?: Buffer;
  private bodyBytes = 0;

  // A screenshot commonly spans many pipe reads. Read the bounded header
  // first, then allocate once and release the body before calling the handler.
  consume(chunk: Buffer, handle: (packet: Packet) => void) {
    let offset = 0;
    while (offset < chunk.length) {
      if (!this.body) {
        const previous = this.headerBytes;
        this.headerBytes += chunk.copy(this.header, previous, offset);
        const end = this.header.subarray(0, this.headerBytes).indexOf('\r\n\r\n', Math.max(0, previous - 3));
        if (end < 0) {
          if (this.headerBytes === this.header.length) throw new Error('Invalid header');
          return;
        }
        const header = this.header.toString('ascii', 0, end);
        const length = Number(/^Content-Length: *(\d+)$/im.exec(header)?.[1]);
        if (!Number.isSafeInteger(length) || length < 2 || length > 2097152) throw new Error('Invalid length');
        offset += end + 4 - previous;
        this.headerBytes = 0;
        this.body = Buffer.allocUnsafe(length);
      }
      const copied = chunk.copy(this.body, this.bodyBytes, offset);
      this.bodyBytes += copied;
      offset += copied;
      if (this.bodyBytes !== this.body.length) return;
      const packet = this.body;
      this.body = undefined;
      this.bodyBytes = 0;
      handle(JSON.parse(packet.toString('utf8')));
    }
  }
}

type Pending = {
  finish: (packet?: Packet) => void;
};

// A negative reply can be recoverable. Timeouts and disconnections are not replies.
export class AdapterDeclined extends Error {}

export class DapChannel {
  private next = 1;
  private readonly process: ChildProcessWithoutNullStreams;
  private readonly waiting = new Map<number, Pending>();
  private closed = false;

  constructor(
    container: string,
    port: number,
    child: boolean,
    handle: (packet: Packet) => void,
    end: () => void,
    runtime: string,
  ) {
    const args = adapterArgs(runtime, port, child, bridge);
    const proc = spawn(
      hostExecutable('docker'),
      ['exec', '-i', '-e', 'HOME=/tmp', '-e', 'PYTHONPATH=/opt/dap', '-e', 'TMPDIR=/tmp', container, ...args],
      {
        windowsHide: true,
        env: runtimeEnv(),
      },
    );
    this.process = proc;
    const decoder = new Frames();
    const stop = () => {
      if (this.closed) return;
      this.close();
      end();
    };
    proc.on('error', stop);
    proc.once('close', stop);
    proc.stdin.on('error', stop);
    proc.stderr.resume();
    proc.stdout.on('data', (chunk: Buffer) => {
      try {
        decoder.consume(chunk, (packet) => {
          if (packet.type === 'response') this.waiting.get(packet.request_seq!)?.finish(packet);
          else handle(packet);
        });
      } catch {
        stop();
      }
    });
  }

  private send(packet: object) {
    const json = JSON.stringify({ seq: this.next++, ...packet });
    this.process.stdin.write('Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json);
  }

  reply(packet: Packet, success: boolean, body?: object) {
    if (!this.closed)
      this.send({ type: 'response', command: packet.command, request_seq: packet.seq, success, body });
  }

  async request(command: string, args: object = {}, timeoutMs = 15000) {
    if (this.closed || this.waiting.size > 32) throw new Error('Adapter unavailable');
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const seq = this.next;
      const timer = setTimeout(() => this.waiting.get(seq)?.finish(), timeoutMs);
      this.waiting.set(seq, {
        finish: (packet) => {
          this.waiting.delete(seq);
          clearTimeout(timer);
          if (packet?.success) resolve(packet.body ?? {});
          else if (packet?.success === false) reject(new AdapterDeclined('Adapter declined ' + command));
          else reject(new Error('Adapter did not answer ' + command));
        },
      });
      this.send({ type: 'request', command, arguments: args });
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.process.stdin.end();
    for (const pending of this.waiting.values()) pending.finish();
  }
}
