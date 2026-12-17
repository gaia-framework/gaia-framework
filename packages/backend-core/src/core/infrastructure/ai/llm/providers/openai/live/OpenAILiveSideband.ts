import OpenAI from 'openai';
import { SidebandWS } from 'openai/resources/live/sideband/ws';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { parseReflectedAudio } from './OpenAILiveRtcEventMapper.js';

/** Archival observer and command sender. It never projects reflected captions or dispatches work. */
export class OpenAILiveSideband {
  private socket?: SidebandWS;
  private stopped = false;
  private retries = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private watchTimer?: ReturnType<typeof setInterval>;
  private lastReflectedAt = 0;
  private lastPrimarySpeechAt = 0;

  constructor(
    private readonly client: OpenAI,
    private readonly sessionId: string,
    private readonly receive: (event: VoiceProviderEvent) => void,
    private readonly acknowledge: (value: unknown) => void,
    private readonly headers?: Record<string, string>
  ) {}

  async connect(): Promise<void> {
    if (this.stopped)
      throw new Error('Sideband closed');

    const socket = this.socket = new SidebandWS(this.client, { session_id: this.sessionId }, {
      ...(this.headers && { headers: this.headers }),
      reconnect: null,
      maxQueueSize: 65536,
      maxPayload: 512000,
      perMessageDeflate: false,
      handshakeTimeout: 10000,
    });
    let connected = false;
    let reflectedEnd = -1;

    socket.on('event', (value: unknown) => {
      if (this.stopped)
        return;

      const audio = parseReflectedAudio(value);

      if (audio) {
        if (socket === this.socket && audio.endMs > reflectedEnd) {
          reflectedEnd = audio.endMs;
          this.lastReflectedAt = Date.now();

          if (!connected) {
            connected = true;
            this.receive({ type: 'archive_state', status: 'connected' });
          }
        }

        // Terminating a stalled socket can release buffered frames. They still
        // belong to this provider session; only its current socket owns health.
        this.receive(audio);
      }
      else if (socket === this.socket && value && typeof value === 'object' && 'type' in value && value.type === 'session.output_audio.delta') {
        connected = false;
        this.receive({ type: 'archive_state', status: 'interrupted', reason: 'invalid_reflected_audio' });
      }

      if (socket === this.socket)
        this.acknowledge(value);
    });
    socket.on('error', () => { /* Transport close owns reattachment; provider errors arrive as events. */ });

    await new Promise<void>((resolve, reject) => {
      socket.socket.on('open', () => {
        if (this.stopped || socket !== this.socket) {
          reject(new Error('Live sideband closed during startup'));

          return;
        }

        this.lastReflectedAt = Date.now();
        clearInterval(this.watchTimer);
        this.watchTimer = setInterval(() => this.checkProgress(), 1000);
        this.watchTimer.unref();
        resolve();
      });
      socket.socket.on('close', () => {
        reject(new Error('Live sideband connection unavailable'));

        if (!this.stopped && socket === this.socket)
          this.retry('sideband_disconnected');
      });
      socket.socket.on('error', () => reject(new Error('Live sideband connection unavailable')));
    });
  }

  get ready(): boolean {
    return !this.stopped && this.socket?.socket.readyState === 1;
  }

  send(event: object): boolean {
    if (!this.ready || !this.socket)
      return false;
    if (this.socket.socket.platformSocket.bufferedAmount > 65536)
      throw new Error('Live sideband control queue overloaded');

    this.socket.sendRaw(JSON.stringify(event));

    return true;
  }

  observePrimaryAudio(pcm: Uint8Array): void {
    if (this.stopped)
      return;

    const samples = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);

    for (let offset = 0; offset + 1 < samples.byteLength; offset += 2) {
      if (Math.abs(samples.getInt16(offset, true)) > 100) {
        this.lastPrimarySpeechAt = Date.now();

        return;
      }
    }
  }

  private checkProgress(): void {
    const now = Date.now();

    // Silence alone cannot establish a stall. Require continuing primary speech.
    if (this.lastPrimarySpeechAt > this.lastReflectedAt
      && now - this.lastPrimarySpeechAt <= 1000 && now - this.lastReflectedAt >= 5000)
      this.retry('reflected_audio_stalled');
  }

  private retry(reason: string): void {
    clearInterval(this.watchTimer);
    const socket = this.socket;
    this.socket = undefined;
    socket?.socket.platformSocket.terminate();
    this.receive({ type: 'archive_state', status: 'interrupted', reason });

    if (this.stopped || this.retries >= 2)
      return;

    const delayMs = 500 * 2 ** this.retries++;
    this.retryTimer = setTimeout(() => {
      void this.connect().catch(() => undefined);
    }, delayMs);
  }

  close(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.watchTimer);
    this.socket?.socket.platformSocket.terminate();
  }
}
