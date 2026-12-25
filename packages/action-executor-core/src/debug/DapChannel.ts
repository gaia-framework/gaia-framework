import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { adapterArgs } from './DebugAdapters.js';
import { runtimeEnv } from './Guard.js';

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
  private pending = Buffer.alloc(0);

  consume(chunk: Buffer, handle: (packet: Packet) => void) {
    this.pending = Buffer.concat([this.pending, chunk]);
    for (;;) {
      const end = this.pending.indexOf('\r\n\r\n');
      if (end < 0 && this.pending.length <= 1024) return;
      if (end < 0 || end > 1024) throw Error('Invalid header');

      const header = this.pending.toString('ascii', 0, end);
      const length = Number(/^Content-Length: *(\d+)$/im.exec(header)?.[1]);
      if (!Number.isSafeInteger(length) || length < 2 || length > 2097152) throw Error('Invalid length');
      if (this.pending.length < end + 4 + length) return;

      const packet = JSON.parse(this.pending.toString('utf8', end + 4, end + 4 + length));
      this.pending = this.pending.subarray(end + 4 + length);
      handle(packet);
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
      'docker',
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

  async request(command: string, args: object = {}) {
    if (this.closed || this.waiting.size > 32) throw Error('Adapter unavailable');
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const seq = this.next;
      const timer = setTimeout(() => this.waiting.get(seq)?.finish(), 15000);
      this.waiting.set(seq, {
        finish: (packet) => {
          this.waiting.delete(seq);
          clearTimeout(timer);
          if (packet?.success) resolve(packet.body ?? {});
          else if (packet?.success === false) reject(new AdapterDeclined('Adapter declined ' + command));
          else reject(Error('Adapter did not answer ' + command));
        },
      });
      this.send({ type: 'request', command, arguments: args });
    });
  }

  close() {
    this.closed = true;
    this.process.stdin.end();
    for (const pending of this.waiting.values()) pending.finish();
  }
}
