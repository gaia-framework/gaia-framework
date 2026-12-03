import { createConnection, type Socket } from 'node:net';
import type WebSocket from 'ws';

const maxFrame = 256 * 1024;
// Bits 31/30 retain the original rate encoding. Bit 29 marks video without a guest cursor.
const rateFlags = { 12: 0, 30: 0x80000000, 60: 0x40000000 } as const;

function checkStreamHeader(buffer: Buffer, fps: number) {
  if (buffer.toString('ascii', 0, 4) !== 'DKIF' || buffer.toString('ascii', 8, 12) !== 'VP80'
    || buffer.readUInt32LE(16) !== fps || buffer.readUInt32LE(20) !== 1
    || buffer.readUInt16LE(6) !== 32 || buffer.readUInt16LE(12) !== 1280 || buffer.readUInt16LE(14) !== 800) {
    throw new Error('Invalid desktop VP8 stream header');
  }
}

/** Short demand leases tie capture to this exact authenticated runner connection. */
export class DesktopVideoUplink {
  private client?: Socket;
  private expiry?: ReturnType<typeof setTimeout>;

  constructor(private readonly path: string, private readonly fps: 12 | 30 | 60 = 12, private readonly localCursor = false) { }

  demand(ws: WebSocket, assertReady: () => void): void {
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.stop(), 3000);
    if (this.client) return;
    const client = createConnection(this.path);
    this.client = client;
    let header = true, synchronized = false, pending = Buffer.alloc(0);
    const sendFrame = (frame: Buffer, length: number) => {
      if (ws.bufferedAmount > maxFrame) {
        synchronized = false;
        return;
      }
      if ((frame[12] & 1) === 0) synchronized = true;
      if (!synchronized) return;
      frame.writeUInt32LE(length + rateFlags[this.fps] + (this.localCursor ? 0x20000000 : 0), 0);
      ws.send(frame, { binary: true, compress: false });
    };
    client.on('error', () => client.destroy());
    client.once('close', () => { if (this.client === client) this.client = undefined; });
    client.on('data', (chunk: Buffer) => {
      try {
        assertReady();
        if (this.client !== client) return;
        pending = Buffer.concat([pending, chunk]);
        if (header) {
          if (pending.length < 32) return;
          checkStreamHeader(pending, this.fps);
          header = false;
          pending = pending.subarray(32);
        }
        while (pending.length >= 12) {
          const length = pending.readUInt32LE(0);
          if (length < 3 || length > maxFrame) throw new Error('Invalid desktop VP8 frame length');
          if (pending.length < length + 12) break;
          const frame = pending.subarray(0, length + 12);
          pending = pending.subarray(length + 12);
          sendFrame(frame, length);
        }
      } catch { client.destroy(); }
    });
  }

  stop(): void {
    clearTimeout(this.expiry);
    this.client?.destroy();
    this.client = undefined;
  }
}
