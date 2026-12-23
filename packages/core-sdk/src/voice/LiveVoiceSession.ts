import { encodeVoiceAudioFrame } from './VoiceAudioFrame.js';
import type { VoiceDelegationMode, VoiceH264Frame, VoiceModel, VoiceSessionEvent, VoiceSessionIdentity, VoiceMediaGrant, VoiceRtcPlaybackReport } from './VoiceModels.js';

export interface VoiceSessionTransport {
  send(data: string | Uint8Array): void;
  readonly bufferedAmount: number;
  close(): void;
}

/** Platform-neutral protocol state. Capture/playback and authenticated reconnect belong to the host. */
export class LiveVoiceSession {
  private identity?: VoiceSessionIdentity;
  private established = false;
  private mediaGeneration?: number;
  private eventSequence = 0;
  private audioSequence = 0;
  private sampleOffset = 0;
  private commandSequence = 0;
  private muted = false;
  private jpegSupported = false;
  private videoStreamFps = 0;
  private nextFrame = 0;
  private lastVideo = -Infinity;
  private videoAllowanceUntil = -Infinity;
  private videoBytes = 0;
  private closing = false;
  private configured = false;
  private requested?: { conversationId: string; modelId: string; voice?: string };
  private readonly pending = new Map<string, { resolve(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    private readonly transport: VoiceSessionTransport,
    private readonly receive: (event: VoiceSessionEvent) => void,
    private readonly options: { commandTimeoutMs?: number } = {}
  ) {}

  get ready(): boolean {
    return this.established && Boolean(this.identity) && !this.closing;
  }

  get sessionIdentity(): VoiceSessionIdentity | undefined {
    return this.identity;
  }

  configure(payload: {
    conversationId: string;
    modelId: string;
    voice?: string;
    recoverSessionId?: string;
    tools?: Array<{ name: string }>;
    voiceInstructions?: string;
    delegationMode?: VoiceDelegationMode;
    clientCapabilities?: { transports: Array<'websocket' | 'webrtc'>; subagents?: boolean; agentTeams?: boolean }
  }): void {
    if (this.configured || this.closing)
      throw new Error('Voice connection is already configured');

    this.configured = true;
    this.requested = payload;
    this.transport.send(JSON.stringify({
      version: 1,
      id: 'configure',
      type: 'voice.session.configure',
      payload
    }));
  }

  accept(raw: string): void {
    if (new TextEncoder().encode(raw).byteLength > 524_288)
      throw new Error('Voice event exceeds the connection limit');

    const event = JSON.parse(raw) as VoiceSessionEvent;

    if (!event || event.version !== 1 || typeof event.type !== 'string' || !event.payload
      || Array.isArray(event.payload))
      return;
    if (this.closing && ['voice.session.ready', 'voice.audio.delta', 'voice.session.media', 'voice.session.media.state'].includes(event.type))
      return;

    if (!this.identity && event.type === 'voice.error') {
      this.receive(event);

      return;
    }

    if (!this.configured || !this.identity && !['voice.session.ready', 'voice.session.media'].includes(event.type))
      return;
    if (!Number.isSafeInteger(event.sequence) || event.sequence < 1)
      throw new Error('Invalid voice event sequence');

    if (event.type === 'voice.session.media') {
      const grant = event.payload.grant as VoiceMediaGrant | undefined;

      if (event.conversationId !== this.requested?.conversationId || typeof event.sessionId !== 'string'
        || !event.sessionId
        || !Number.isSafeInteger(event.epoch) || event.epoch < 1 || !Number.isSafeInteger(event.generation) || event.generation < 1
        || !grant || grant.transport !== 'webrtc' || !Number.isSafeInteger(grant.mediaGeneration) || grant.mediaGeneration < 1
        || [
          grant.url,
          grant.token,
          grant.room,
          grant.identity,
          grant.assistantIdentity,
          grant.assistantTrack,
          grant.microphoneTrack
        ].some(value => typeof value !== 'string'
          || !value))
        throw new Error('Invalid voice media grant');
      if (this.identity
        && (event.sessionId !== this.identity.sessionId || event.epoch !== this.identity.epoch
          || event.generation !== this.identity.generation))
        return;
      if (this.mediaGeneration !== undefined && grant.mediaGeneration <= this.mediaGeneration)
        return;

      this.identity = { sessionId: event.sessionId, epoch: event.epoch, generation: event.generation };
      this.mediaGeneration = grant.mediaGeneration;
    }
    if (event.type === 'voice.session.ready') {
      if (this.established)
        return;
      if (this.identity
        && (event.sessionId !== this.identity.sessionId || event.epoch !== this.identity.epoch
          || event.generation !== this.identity.generation))
        return;

      const model = event.payload.model as VoiceModel | undefined;

      if (typeof event.sessionId !== 'string' || !event.sessionId || !Number.isSafeInteger(event.epoch)
        || event.epoch < 1
        || !Number.isSafeInteger(event.generation) || event.generation < 1 || event.conversationId !== this.requested?.conversationId
        || !model || model.id !== this.requested?.modelId || model.runtime !== 'live' || model.protocolVersion !== 1
        || model.websocketRoute !== '/live' || model.audio?.encoding !== 'pcm16le' || model.audio.sampleRate !== 24_000
        || model.audio.channels !== 1 || !model.voices?.some(voice => voice.id === event.payload.voice)
        || this.requested?.voice !== undefined && event.payload.voice !== this.requested.voice)
        throw new Error('Invalid voice readiness');

      this.identity = { sessionId: event.sessionId, epoch: event.epoch, generation: event.generation };
      this.established = true;
      const video = model.capabilities?.continuousVideo === true;
      const fps = model.capabilities?.videoStreamFps ?? 0;
      this.videoStreamFps = video && Number.isInteger(fps) && fps > 0 && fps <= 60 ? fps : 0;
      this.jpegSupported = video && model.capabilities.videoStreamFps === undefined && model.provider !== 'openai';
    }

    if (this.identity && (event.sessionId !== this.identity.sessionId || event.epoch !== this.identity.epoch
      || event.generation !== this.identity.generation))
      return;

    if (event.sequence !== undefined) {
      if (event.sequence <= this.eventSequence)
        return;

      this.eventSequence = event.sequence;
    }

    if (event.type === 'voice.command.accepted' && event.commandId)
      this.settle(event.commandId);
    if (event.type === 'voice.error' && event.commandId)
      this.settle(event.commandId, new Error('The voice command was rejected.'));
    if (event.type === 'voice.session.closed')
      this.transportClosed();

    this.receive(event);
  }

  /** Best-effort camera input. Never queue or replay a frame after reconnect. */
  video(jpeg: string): boolean {
    const now = performance.now();
    if (!this.ready || !this.jpegSupported || this.transport.bufferedAmount > 4800 || now - this.lastVideo < 1000)
      return false;

    if (jpeg.length > 174_764 || (jpeg.length === 174_764 && !jpeg.endsWith('='))
      || !jpeg.startsWith('/9j/') || jpeg.length % 4 !== 0)
      throw new Error('Invalid JPEG camera frame');

    this.sendCamera({ jpeg }, jpeg.length, now);
    this.lastVideo = now;
    return true;
  }

  /** Best-effort Annex B stream. After a drop, resume with a fresh key frame. */
  videoFrame({ h264, timestampMs, sequence }: VoiceH264Frame): boolean {
    const now = performance.now();
    if (!this.ready || !this.videoStreamFps || this.transport.bufferedAmount > 4800)
      return false;

    const interval = 1000 / this.videoStreamFps;
    if (this.nextFrame - now > 3 * interval)
      return false;

    if (!Number.isSafeInteger(timestampMs) || timestampMs < 0 || !Number.isInteger(sequence)
      || sequence < 0 || sequence > 0x7fffffff || h264.length < 8 || h264.length % 4 || h264.length > 174_764
      || (h264.length === 174_764 && !h264.endsWith('=')) || !/^(?:AAAB|AAAAA[Q-Za-f])/.test(h264))
      throw new Error('Invalid H.264 camera frame');

    this.sendCamera({ h264, timestampMs, sequence }, h264.length, now);
    this.nextFrame = Math.max(now, this.nextFrame) + interval;
    return true;
  }

  private sendCamera(payload: Record<string, unknown>, length: number, now: number): void {
    this.command('voice.input.video', payload);
    this.videoAllowanceUntil = now + 250;
    this.videoBytes = length + 512;
  }

  audio(pcm: Uint8Array, capturedAtMs: number): void {
    if (!this.ready)
      return;

    // One in-flight video frame may briefly exceed the normal microphone backlog.
    const allowance = performance.now() < this.videoAllowanceUntil ? this.videoBytes : 0;
    if (this.transport.bufferedAmount > 24_000 + allowance) {
      this.closing = true;
      this.transport.close();

      throw new Error('Microphone transport could not keep up');
    }

    if (!pcm.byteLength || pcm.byteLength > 4800 || pcm.byteLength % 2 !== 0)
      throw new Error('PCM requires complete, paced samples');

    // Host capture batches may exceed 40 ms; preserve complete samples in bounded frames.
    for (let offset = 0; offset < pcm.byteLength; offset += 1_920) {
      const chunk = pcm.subarray(offset, Math.min(pcm.byteLength, offset + 1_920));
      this.transport.send(encodeVoiceAudioFrame({
        sequence: this.audioSequence++,
        sampleOffset: this.sampleOffset,
        capturedAtMs: capturedAtMs + offset / 48,
        pcm: this.muted ? new Uint8Array(chunk.length) : chunk
      }));
      this.sampleOffset += chunk.length / 2;
    }
  }

  muteMicrophone(muted: boolean): void {
    this.muted = muted;
    this.command('voice.microphone.mute', { muted });
  }

  output(muted: boolean, clear = true): void {
    this.command('voice.output.control', { muted, clear });
  }

  record(enabled: boolean): void {
    this.command('voice.recording.set', { enabled });
  }

  mediaReady(mediaGeneration: number): void {
    if (this.closing || !this.identity || mediaGeneration !== this.mediaGeneration)
      return;

    this.transport.send(JSON.stringify({
      version: 1,
      id: this.nextCommandId(),
      ...this.identity,
      type: 'voice.media.ready',
      payload: { mediaGeneration }
    }));
  }

  text(text: string, imageMediaIds?: string[]): Promise<void> {
    if ((!text.trim() && !imageMediaIds?.length) || !this.ready || this.pending.size >= 16)
      return Promise.reject(new Error('Voice input is not ready.'));

    const id = this.nextCommandId();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.settle(id, new Error('Voice input delivery was not confirmed. Check the conversation before sending again.')),
        this.options.commandTimeoutMs ?? 10_000);
      this.pending.set(id, { resolve, reject, timer });

      try {
        this.command('voice.input.text', { text, ...(imageMediaIds?.length ? { imageMediaIds } : {}) }, id);
      }
      catch (error) {
        this.settle(id, error instanceof Error ? error : new Error('Voice input failed.'));
      }
    });
  }

  reportPlayback(payload: {
    receivedSequence: number;
    playedSamples: number;
    queuedSamples: number;
    discardedSamples: number
  }): void {
    this.command('voice.playback.report', payload);
  }

  reportRtcPlayback(payload: VoiceRtcPlaybackReport): void {
    if (payload.mediaGeneration === this.mediaGeneration)
      this.command('voice.media.report', { ...payload });
  }

  close(): void {
    if (this.closing)
      return;

    try {
      // RTC admission supplies identity before provider readiness. Cancellation
      // must reach that admitted session even while microphone input is gated.
      if (this.identity)
        this.transport.send(JSON.stringify({
          version: 1,
          id: this.nextCommandId(),
          ...this.identity,
          type: 'voice.session.close',
          payload: {}
        }));
      else
        this.transport.close();
    } catch {
      this.transport.close();
    }
    finally {
      this.closing = true;
      this.rejectPending();
    }
  }

  transportClosed(): void {
    this.closing = true;
    this.rejectPending();
  }

  private rejectPending(): void {
    for (const id of this.pending.keys())
      this.settle(id, new Error('Voice input delivery was not confirmed before disconnect.'));
  }

  private settle(id: string, error?: Error): void {
    const command = this.pending.get(id);

    if (!command)
      return;

    this.pending.delete(id);
    clearTimeout(command.timer);

    if (error)
      command.reject(error); else
      command.resolve();
  }

  private nextCommandId(): string {
    return `command-${++this.commandSequence}-${crypto.randomUUID()}`;
  }

  private command(type: string, payload: Record<string, unknown>, id = this.nextCommandId()): void {
    if (!this.ready)
      return;

    const data = JSON.stringify({
      version: 1,
      id,
      ...this.identity,
      type,
      payload
    });

    if (new TextEncoder().encode(data).byteLength > (type === 'voice.input.video' ? 180_224 : 16_384))
      throw new Error('Voice command exceeds the connection limit');

    this.transport.send(data);
  }
}
