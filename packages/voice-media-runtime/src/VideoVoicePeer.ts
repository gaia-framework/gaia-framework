import { createDecoder, createEncoder, type OpusEncoderHandle } from 'libopus-wasm';
import {
  H264Packetizer, MediaStreamTrack, OpusPacketizer, RTCPeerConnection, type RtpPacket, useH264, useOPUS
} from 'werift';
import type { VoicePeerCallbacks } from './NativeVoicePeer.js';
import { AudioPacer } from './AudioPacer.js';
import { CameraStream, type CameraAccessUnit } from './CameraStream.js';
import { OpusPlayout } from './OpusPlayout.js';
import { voiceNetworkStats } from './VoiceNetworkStats.js';

/** The native audio peer has no H.264 codec. Video calls negotiate both tracks on this peer. */
export class VideoVoicePeer {
  private readonly peer = new RTCPeerConnection({
    codecs: { audio: [useOPUS({ payloadType: 111 })], video: [useH264({ payloadType: 108 })] },
    bundlePolicy: 'max-bundle',
    iceUseDefaultStunServer: false,
    iceServers: []
  });
  private readonly audio = new MediaStreamTrack({ kind: 'audio' });
  private readonly video = new MediaStreamTrack({ kind: 'video' });
  private readonly sender;
  private readonly channel;
  private readonly opus = new OpusPacketizer({ payloadType: 111 });
  private readonly h264 = new H264Packetizer({ inputFormat: 'annexb', payloadType: 108, maxPayloadSize: 1100 });
  private readonly pacer: AudioPacer;
  private readonly camera = new CameraStream();
  private readonly abort = new AbortController();
  private encoder?: OpusEncoderHandle;
  private playout?: OpusPlayout;
  private audioTime = 0;

  constructor(private readonly callbacks: VoicePeerCallbacks) {
    this.peer.addTransceiver(this.audio, { direction: 'sendrecv' });
    this.sender = this.peer.addTransceiver(this.video, { direction: 'sendonly' });
    this.channel = this.peer.createDataChannel('oai-events');
    this.pacer = new AudioPacer(24000, samples => this.sendAudio(samples), callbacks.dropped);
    this.peer.onTrack.subscribe(track => {
      if (track.kind === 'audio')
        track.onReceiveRtp.subscribe(packet => this.receiveAudio(packet));
    });
    this.peer.connectionStateChange.subscribe(state => {
      if (this.closed || state === 'new' || state === 'connecting')
        return;

      callbacks.state(state);
    });
    this.channel.onMessage.subscribe(value => {
      if (this.closed || typeof value !== 'string' || value.length > 512000)
        return;

      try {
        callbacks.control(JSON.parse(value));
      } catch {
        callbacks.state('failed');
      }
    });
  }

  private get closed(): boolean {
    return this.abort.signal.aborted;
  }

  async createOffer(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const encoder = await createEncoder({ channels: 1, sampleRate: 24000, frameSize: 240 });
    if (this.closed) {
      encoder.free();
      throw new Error('Voice peer closed');
    }
    this.encoder = encoder;
    const decoder = await createDecoder({ channels: 1, sampleRate: 24000 });
    if (this.closed) {
      decoder.free();
      throw new Error('Voice peer closed');
    }
    this.playout = new OpusPlayout(decoder, samples => this.callbacks.audio(samples));
    signal.throwIfAborted();
    await this.peer.setLocalDescription(await this.peer.createOffer());
    signal.throwIfAborted();
    const sdp = this.peer.localDescription?.sdp;
    if (!sdp || this.closed)
      throw new Error('Video peer did not produce an offer');

    return sdp;
  }

  async acceptAnswer(sdp: string): Promise<void> {
    await this.peer.setRemoteDescription({ type: 'answer', sdp });
    if (this.sender.currentDirection !== 'sendonly' || this.sender.stopped)
      throw new Error('The provider rejected the H.264 camera track');

    if (!this.closed)
      this.pacer.start();
  }

  get controlReady(): boolean {
    return !this.closed && this.channel.readyState === 'open';
  }

  sendControl(event: object): void {
    if (!this.controlReady || this.channel.bufferedAmount > 65536)
      throw new Error('Voice control channel unavailable');

    this.channel.send(JSON.stringify(event));
  }

  setMicrophoneMuted(muted: boolean): void {
    this.pacer.setMuted(muted);
  }

  appendAudio(pcm: Uint8Array): void {
    if (this.closed || !pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > 9600)
      throw new Error('Invalid voice PCM frame');

    this.pacer.append(new Int16Array(Uint8Array.from(pcm).buffer));
  }

  private sendAudio(samples: Int16Array): void {
    if (this.closed || !this.encoder || this.peer.connectionState !== 'connected')
      return;

    try {
      const encoded = Buffer.from(this.encoder.encode(samples));
      for (const packet of this.opus.packetize(encoded, this.audioTime))
        this.audio.writeRtp(packet);

      // Opus RTP timestamps use a 48 kHz clock, even when the input is 24 kHz.
      this.audioTime += samples.length * 2;
    } catch {
      this.callbacks.state('failed');
    }
  }

  private receiveAudio({ header, payload }: RtpPacket): void {
    if (this.closed || !this.playout || !payload.length || header.payloadType !== 111)
      return;

    try {
      this.playout.receive(header, payload);
    } catch {
      // Skip an undecodable packet rather than interrupt playback.
    }
  }

  appendH264(frame: CameraAccessUnit): boolean {
    if (this.closed || this.peer.connectionState !== 'connected')
      return false;

    try {
      const picture = this.camera.accept(frame);
      if (!picture) return false;

      for (const packet of this.h264.packetize(picture.encoded, picture.timestamp))
        this.video.writeRtp(packet);

      return true;
    } catch {
      this.camera.reset();
      return false;
    }
  }

  async readNetworkStats() {
    if (this.closed)
      return;

    try {
      const report = await this.peer.getStats();
      return voiceNetworkStats(report as unknown as RTCStatsReport);
    } catch {
      return undefined;
    }
  }

  close(): void {
    if (this.closed)
      return;

    this.abort.abort();
    this.pacer.close();
    this.encoder?.free();
    this.playout?.close();
    this.audio.stop();
    this.video.stop();
    void this.peer.close().catch(() => undefined);
  }
}
