import wrtc from '@roamhq/wrtc';
import { AudioFrame, AudioResampler } from '@livekit/rtc-node';
import { AudioPacer } from './AudioPacer.js';
import { voiceNetworkStats, type VoiceNetworkStats } from './VoiceNetworkStats.js';

export interface VoicePeerCallbacks {
  control: (event: unknown) => void;
  audio: (pcm: Uint8Array) => void;
  state: (state: 'connected' | 'disconnected' | 'failed' | 'closed') => void;
  dropped: (samples: number, reason?: string) => void;
}

/** Owns one native provider peer; there is no application, authentication, or Run state here. */
export class NativeVoicePeer {
  private handles = createHandles();

  private get peer() {
    if (!this.handles) {
      throw new Error('Voice peer closed');
    }

    return this.handles.peer;
  }

  private get source() {
    if (!this.handles) {
      throw new Error('Voice peer closed');
    }

    return this.handles.source;
  }

  private get track() {
    if (!this.handles) {
      throw new Error('Voice peer closed');
    }

    return this.handles.track;
  }

  private get channel() {
    if (!this.handles) {
      throw new Error('Voice peer closed');
    }

    return this.handles.channel;
  }

  private readonly pacer: AudioPacer;
  private inputResampler = new AudioResampler(24000, 48000, 1);
  private microphoneMuted = true;
  private outputResampler?: AudioResampler;
  private outputRate = 0;
  private sink?: InstanceType<typeof wrtc.nonstandard.RTCAudioSink>;
  private closed = false;

  constructor(private readonly callbacks: VoicePeerCallbacks) {
    this.pacer = new AudioPacer(48000, samples => this.source.onData({
      samples,
      sampleRate: 48000,
      bitsPerSample: 16,
      channelCount: 1,
      numberOfFrames: 480
    }), (samples, reason) => {
      // The native pacer is 48 kHz; the media port reports canonical 24 kHz input samples.
      callbacks.dropped(Math.round(samples / 2), reason);
    });
    this.peer.addTrack(this.track);
    this.channel.onmessage = event => {
      if (this.closed || typeof event.data !== 'string' || event.data.length > 512000)
        return;

      try {
        callbacks.control(JSON.parse(event.data));
      } catch {
        callbacks.state('failed');
      }
    };
    this.peer.onconnectionstatechange = () => {
      if (this.closed)
        return;

      const state = this.peer.connectionState;

      if (state === 'connected' || state === 'disconnected' || state === 'failed' || state === 'closed')
        callbacks.state(state);
    };
    this.peer.ontrack = event => {
      if (this.closed || event.track.kind !== 'audio') {
        event.track.stop();

        return;
      }

      this.sink?.stop();
      this.sink = new wrtc.nonstandard.RTCAudioSink(event.track);
      this.sink.ondata = (event: unknown) => this.receiveAudio(event);
    };
  }

  async createOffer(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const peer = this.peer;

    await peer.setLocalDescription(await peer.createOffer());
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(deadline);
        signal.removeEventListener('abort', abort);
        peer.removeEventListener('icegatheringstatechange', check);

        if (error)
          reject(error); else
          resolve();
      };

      const abort = () => finish(new Error('Voice media startup cancelled'));

      const check = () => {
        if (peer.iceGatheringState === 'complete')
          finish();
      };

      const deadline = setTimeout(() => finish(new Error('Voice ICE gathering timed out')), 8000);
      signal.addEventListener('abort', abort, { once: true });
      peer.addEventListener('icegatheringstatechange', check);

      if (signal.aborted)
        abort(); else
        check();
    });

    if (this.closed)
      throw new Error('Voice peer closed');

    const sdp = peer.localDescription?.sdp;

    if (!sdp)
      throw new Error('Voice peer did not produce an offer');

    return sdp;
  }

  async acceptAnswer(sdp: string): Promise<void> {
    if (this.closed)
      throw new Error('Voice peer closed');

    await this.peer.setRemoteDescription({ type: 'answer', sdp });

    if (!this.closed)
      this.pacer.start();
  }

  get controlReady(): boolean {
    return !this.closed && this.channel.readyState === 'open';
  }

  /** Best-effort snapshot. Closing a peer never waits for diagnostics. */
  async readNetworkStats(): Promise<VoiceNetworkStats | undefined> {
    if (this.closed)
      return;

    try {
      const report = await this.peer.getStats();

      return this.closed ? undefined : voiceNetworkStats(report);
    } catch {
      return undefined;
    }
  }

  sendControl(event: object): void {
    if (!this.controlReady || this.channel.bufferedAmount > 65536)
      throw new Error('Voice control channel unavailable');

    this.channel.send(JSON.stringify(event));
  }

  appendAudio(pcm: Uint8Array): void {
    if (this.closed || !pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > 9600)
      throw new Error('Invalid voice PCM frame');
    if (this.microphoneMuted)
      return;

    const copied = Uint8Array.from(pcm);
    const frame = new AudioFrame(new Int16Array(copied.buffer), 24000, 1, copied.byteLength / 2);

    for (const output of this.inputResampler.push(frame))
      this.pacer.append(output.data);
  }

  setMicrophoneMuted(muted: boolean): void {
    if (this.closed)
      return;

    this.microphoneMuted = muted;
    this.pacer.setMuted(muted);
    this.inputResampler.close();
    this.inputResampler = new AudioResampler(24000, 48000, 1);
  }

  private receiveAudio(value: unknown): void {
    if (this.closed || !isAudioFrame(value))
      return;

    const mono = toMono(value.samples, value.channelCount);

    if (this.outputRate !== value.sampleRate) {
      this.outputResampler?.close();
      this.outputRate = value.sampleRate;
      this.outputResampler = value.sampleRate === 24000 ? undefined : new AudioResampler(value.sampleRate, 24000, 1);
    }

    const frames = this.outputResampler?.push(new AudioFrame(mono, value.sampleRate, 1, mono.length))
      ?? [new AudioFrame(mono, 24000, 1, mono.length)];

    for (const frame of frames)
      this.callbacks.audio(new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength).slice());
  }

  close(): void {
    if (this.closed)
      return;

    this.closed = true;
    this.pacer.close();
    this.sink?.stop();
    this.track.stop();

    if (this.sink)
      this.sink.ondata = null;

    this.peer.ontrack = null;
    this.peer.onconnectionstatechange = null;
    this.channel.onmessage = null;

    for (const receiver of this.peer.getReceivers())
      receiver.track?.stop();

    this.channel.close();
    this.peer.close();
    this.inputResampler.close();
    this.outputResampler?.close();
    this.handles = undefined;
    this.sink = undefined;
    this.outputResampler = undefined;
  }
}

function createHandles(): {
  peer: RTCPeerConnection;
  source: InstanceType<typeof wrtc.nonstandard.RTCAudioSource>;
  track: MediaStreamTrack;
  channel: RTCDataChannel
} | undefined {
  const peer = new wrtc.RTCPeerConnection();
  const source = new wrtc.nonstandard.RTCAudioSource();

  return {
    peer,
    source,
    track: source.createTrack(),
    channel: peer.createDataChannel('oai-events')
  };
}

function isAudioFrame(value: unknown): value is { samples: Int16Array; sampleRate: number; channelCount: number } {
  if (!value || typeof value !== 'object')
    return false;

  return 'samples' in value && value.samples instanceof Int16Array && 'sampleRate' in value
    && typeof value.sampleRate === 'number' && [8000, 16000, 24000, 32000, 44100, 48000].includes(value.sampleRate)
    && 'channelCount' in value && (value.channelCount === 1 || value.channelCount === 2)
    && value.samples.length % value.channelCount === 0;
}

function toMono(samples: Int16Array, channels: number): Int16Array {
  if (channels === 1)
    return samples;

  return Int16Array.from({ length: samples.length / 2 }, (_, i) => Math.round((samples[2 * i] + samples[2 * i + 1]) / 2));
}
