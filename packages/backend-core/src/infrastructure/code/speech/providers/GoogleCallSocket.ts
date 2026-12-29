import WebSocket from 'ws';
import { VertexLiveAuthorizationError } from '../../../../core/infrastructure/ai/llm/providers/google/realtime/GoogleLiveSocket.js';
import type { GoogleServerEnvelope } from '../../../../core/infrastructure/ai/llm/providers/google/realtime/types.js';
import type { CallFailure } from '../archive/CallEvents.js';

type Setup = { setup: { systemInstruction: { parts: Array<{ text: string }> } } };
type Call = {
  event: (event: GoogleServerEnvelope) => void;
  busy: () => boolean;
  failed: (reason?: CallFailure) => void;
};

const maxBuffer = 512_000;
const idleMs = 100_000;

function depleted(message: unknown) {
  return typeof message === 'string' && /prepayment credits are depleted/i.test(message);
}

// Google limits Bidi connections separately from context-window compression.
// Use a fresh socket at a quiet boundary, without enabling provider-side
// caching of call audio. The Code call, drafts and command gate stay alive.
export class GoogleCallSocket {
  private socket?: WebSocket;
  private ready = false;
  private started = false;
  private ended = false;
  private hasAudio = false;
  private opening?: ReturnType<typeof setTimeout>;
  private idle?: ReturnType<typeof setTimeout>;
  private rotation?: ReturnType<typeof setTimeout>;
  private recovery?: ReturnType<typeof setTimeout>;
  private recoverAfter = 0;
  private awaitingTextReply = false;
  private quietAfter = 0;
  private queue: string[] = [];
  private queuedBytes = 0;
  private rotateBy?: number;

  constructor(
    private readonly model: string,
    private readonly setup: Setup,
    private readonly connect: () => WebSocket,
    private readonly call: Call,
  ) {}

  start() {
    if (this.ended || this.socket || this.recovery) return;
    const socket = this.connect();
    this.socket = socket;
    this.opening = setTimeout(() => this.fail(), 12_000);
    socket.once('open', () => {
      if (this.socket !== socket) return;
      try {
        socket.send(JSON.stringify(this.setup));
      } catch {
        this.fail();
      }
    });
    socket.on('message', (data) => {
      if (this.socket !== socket) return;
      try {
        const event = JSON.parse(data.toString()) as GoogleServerEnvelope;
        if (event.error) {
          const error = event.error;
          const message = typeof error === 'object' && 'message' in error ? error.message : error;
          return this.fail(depleted(message) ? 'credits' : undefined);
        }
        if (event.setupComplete) this.connected();
        if (!this.ready) return;
        if (event.serverContent) {
          this.idle?.refresh();
          this.recoverAfter = Math.max(this.recoverAfter, Date.now() + 3000);
          if (event.serverContent.turnComplete) this.awaitingTextReply = false;
          this.call.event(event);
        }
        if (event.goAway) this.rotate();
      } catch {
        this.fail();
      }
    });
    socket.on('error', (error) => {
      if (this.socket === socket)
        this.fail(error instanceof VertexLiveAuthorizationError ? 'vertex-auth' : undefined);
    });
    socket.once('close', (code, reason) => {
      if (this.socket !== socket) return;
      if (code === 1011 && depleted(reason?.toString())) {
        return this.fail('credits');
      }
      if (code === 1006 && this.mayRecover()) this.recover();
      else this.fail();
    });
  }

  // Only an abnormal disconnect on an established, quiet stream is safe.
  // Handshake failures, explicit provider closes and interrupted turns end the call.
  private mayRecover() {
    return (
      this.ready &&
      !this.awaitingTextReply &&
      !this.call.busy() &&
      Date.now() >= Math.max(this.quietAfter, this.recoverAfter)
    );
  }

  private recover() {
    this.retire();
    // At most one unplanned replacement per minute. A muted call stays
    // parked until new input arrives. Nothing sent upstream is replayed.
    this.recoverAfter = Date.now() + 60_000;
    this.recovery = setTimeout(() => {
      this.recovery = undefined;
      if (!this.queue.length || this.ended) return;
      try {
        this.start();
      } catch {
        this.fail();
      }
    }, 1000);
  }

  // Leave time for the first provider caption or response.
  activity() {
    this.quietAfter = Date.now() + 3000;
  }

  send(event: object) {
    if (this.ended) throw new Error('Call disconnected');
    if (!this.acceptInput(event)) return;

    const frame = JSON.stringify(event);
    const size = Buffer.byteLength(frame);
    if (this.ready) return this.write(frame, size);

    // After an idle pause, queue only frames never written to any socket.
    if (this.queuedBytes + size > maxBuffer) throw new Error('Call backlog exceeded');
    this.queue.push(frame);
    this.queuedBytes += size;
    if (!this.socket) this.start();
  }

  private acceptInput(event: object) {
    const input = 'realtimeInput' in event && event.realtimeInput;
    if (input && typeof input === 'object') {
      if ('text' in input && input.text) this.awaitingTextReply = true;
      // A late mic-idle timer belongs to the retired stream. Never wake a
      // fresh socket just to close audio that it has not received.
      if ('audioStreamEnd' in input && input.audioStreamEnd) {
        if (!this.hasAudio) return false;
        this.hasAudio = false;
      } else if ('audio' in input) this.hasAudio = true;
    }
    return true;
  }

  private write(frame: string, size: number) {
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount + size > maxBuffer)
      throw new Error('Call disconnected');
    socket.send(frame);
    this.idle?.refresh();
  }

  private connected() {
    if (this.ready) return;
    clearTimeout(this.opening);
    this.ready = true;
    this.recoverAfter = Math.max(this.recoverAfter, Date.now() + 3000);
    // Avoid the 120s inactivity close without buying silent audio tokens.
    this.idle = setTimeout(() => {
      if (this.call.busy()) this.idle?.refresh();
      else this.retire();
    }, idleMs);
    const lifetime = this.model === 'gemini-4-live' ? 56 * 60_000 : 8.5 * 60_000;
    this.rotation = setTimeout(() => this.rotate(), lifetime);
    if (!this.started) {
      this.started = true;
      this.call.event({ setupComplete: {} });
    }

    const pending = this.queue;
    this.queue = [];
    this.queuedBytes = 0;
    for (const frame of pending) this.write(frame, Buffer.byteLength(frame));
  }

  private rotate() {
    if (this.ended || !this.ready) return;
    clearTimeout(this.rotation);
    // Background noise alone must not defer the handoff indefinitely.
    this.rotateBy ??= Date.now() + 12_000;
    if (this.call.busy() || Date.now() < Math.min(this.quietAfter, this.rotateBy)) {
      this.rotation = setTimeout(() => this.rotate(), 500);
      return;
    }
    this.retire();
  }

  private retire() {
    clearTimeout(this.opening);
    clearTimeout(this.idle);
    clearTimeout(this.rotation);
    const old = this.socket;
    this.socket = undefined;
    this.ready = false;
    this.hasAudio = false;
    this.awaitingTextReply = false;
    this.rotateBy = undefined;
    if (old?.readyState === WebSocket.OPEN) old.close();
    else if (old?.readyState === WebSocket.CONNECTING) old.terminate();
  }

  private fail(reason?: CallFailure) {
    if (this.ended) return;
    this.close();
    this.call.failed(reason);
  }

  close() {
    this.ended = true;
    clearTimeout(this.recovery);
    this.retire();
    this.queue = [];
    this.queuedBytes = 0;
  }
}
