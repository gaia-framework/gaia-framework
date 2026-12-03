import {
  AudioFrame, AudioSource, AudioStream, LocalAudioTrack, Room, RoomEvent, TrackKind, TrackPublishOptions, TrackSource,
  type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication
} from '@livekit/rtc-node';
import type { ReadableStreamDefaultReader } from 'node:stream/web';
import { createHash } from 'node:crypto';

export interface LiveKitVoiceRoomOptions {
  url: string;
  token: string;
  room: string;
  identity: string;
  microphoneIdentity: string;
  microphoneTrack: string;
  assistantTrack: string;
}

export interface LiveKitVoiceRoomEvents {
  audio(pcm: Uint8Array): void;
  state(state: 'connected' | 'reconnecting' | 'disconnected'): void;
  dropped(samples: number): void;
  diagnostic?(value: LiveKitVoiceRoomDiagnostic): void;
}

export interface LiveKitVoiceRoomDiagnostic {
  reason: 'transport_reconnecting' | 'transport_reconnected' | 'transport_disconnected'
  | 'microphone_subscribed' | 'microphone_unsubscribed' | 'input_readiness';
  status: 'closed' | 'transport' | 'microphone' | 'reader' | 'subscription' | 'ready';
  transportConnected: boolean;
  microphonePresent: boolean;
  readerPresent: boolean;
  participantPresent: boolean;
  expectedPublicationPresent: boolean;
  expectedSubscription: boolean;
  disconnectCode?: number;
  expectedRoomHash?: string;
  actualRoomHash?: string;
  expectedMicrophoneIdentityHash?: string;
  microphoneTrackHash?: string;
  expectedLocalParticipantIdentityHash?: string;
  actualLocalParticipantIdentityHash?: string;
}

/** Media only: one admitted microphone and one assistant publication per generation. */
export class LiveKitVoiceRoom {
  private readonly room = new Room();
  private readonly source = new AudioSource(24000, 1, 100);
  private readonly output: LocalAudioTrack;
  private reader?: ReadableStreamDefaultReader<AudioFrame>;
  private microphoneSid?: string;
  private microphoneMuted = true;
  private outputMuted = false;
  private outputQueue: Uint8Array[] = [];
  private queuedBytes = 0;
  private pumping = false;
  private closed = false;
  private transportConnected = false;
  private diagnosticCount = 0;
  private lastReadinessDiagnostic?: LiveKitVoiceRoomDiagnostic['status'];

  constructor(private readonly options: LiveKitVoiceRoomOptions, private readonly events: LiveKitVoiceRoomEvents) {
    this.output = LocalAudioTrack.createAudioTrack(options.assistantTrack, this.source);
    this.room.on(RoomEvent.TrackPublished, (publication, participant) => this.subscribe(publication, participant));
    this.room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
      this.onTrackSubscribed(track, publication, participant);
    });
    this.room.on(RoomEvent.TrackUnsubscribed, (_track, publication) => {
      this.onTrackUnsubscribed(publication);
    });
    this.room.on(RoomEvent.Reconnecting, () => this.onTransportReconnecting());
    this.room.on(RoomEvent.Reconnected, () => this.onTransportReconnected());
    this.room.on(RoomEvent.Disconnected, reason => this.onTransportDisconnected(reason));
  }

  private onTransportReconnecting(): void {
    this.transportConnected = false;
    this.clearOutput();
    this.observeRoom('transport_reconnecting', 'transport');
    this.events.state('reconnecting');
  }

  private onTransportReconnected(): void {
    this.transportConnected = true;
    this.observeRoom('transport_reconnected', 'microphone');
    this.reportInputReady();
  }

  private onTransportDisconnected(reason?: number): void {
    this.transportConnected = false;
    this.clearOutput();
    this.observeRoom('transport_disconnected', this.closed ? 'closed' : 'transport', reason);

    if (!this.closed)
      this.events.state('disconnected');
  }

  async connect(signal: AbortSignal): Promise<{ roomSid: string; trackSid: string }> {
    signal.throwIfAborted();

    const abort = () => {
      void this.close();
    };

    signal.addEventListener('abort', abort, { once: true });

    try {
      await this.room.connect(this.options.url, this.options.token, { autoSubscribe: false, dynacast: false, dataStream: { maxPayloadByteLength: 1024 } });

      if (this.closed || signal.aborted)
        throw new Error('Voice room startup cancelled');
      if (this.room.name !== this.options.room || this.room.localParticipant?.identity !== this.options.identity)
        throw new Error('Voice room grant mismatch');

      this.transportConnected = true;
      const publish = new TrackPublishOptions();
      publish.source = TrackSource.SOURCE_MICROPHONE;
      const publication = await this.room.localParticipant.publishTrack(this.output, publish);

      if (!publication.sid)
        throw new Error('Voice assistant publication failed');

      for (const participant of this.room.remoteParticipants.values()) {
        for (const track of participant.trackPublications.values())
          this.subscribe(track, participant);
      }

      this.reportInputReady();

      return { roomSid: await this.room.getSid(), trackSid: publication.sid };
    } catch (error) {
      await this.close();

      throw error;
    }
    finally {
      signal.removeEventListener('abort', abort);
    }
  }

  private onTrackSubscribed(track: RemoteTrack, publication: RemoteTrackPublication, participant: RemoteParticipant): void {
    if (!this.admitted(publication, participant) || this.closed) {
      publication.setSubscribed(false);

      return;
    }

    if (this.microphoneSid) {
      // Duplicate notification must not unsubscribe the microphone already being consumed.
      if (publication.sid !== this.microphoneSid)
        publication.setSubscribed(false);

      return;
    }

    void this.consume(track, publication).catch(() => {
      if (!this.closed)
        this.events.state('disconnected');
    });
    this.observeRoom('microphone_subscribed', 'subscription');
    this.reportInputReady();
  }

  private onTrackUnsubscribed(publication: RemoteTrackPublication): void {
    if (publication.sid !== this.microphoneSid)
      return;

    const reader = this.reader;
    this.reader = undefined;
    this.microphoneSid = undefined;
    void reader?.cancel().catch(() => undefined);
    this.observeRoom('microphone_unsubscribed', 'microphone');

    if (!this.closed)
      this.events.state('reconnecting');
  }

  private reportInputReady(): void {
    // Joining a room is not proof that the receiving microphone path exists.
    // The browser keeps capture muted until the complete media path is admitted.
    if (this.closed || !this.transportConnected || !this.microphoneSid || !this.reader) {
      this.observeReadiness(this.closed ? 'closed' : !this.transportConnected ? 'transport'
        : !this.microphoneSid ? 'microphone' : 'reader');

      return;
    }

    const participant = this.room.remoteParticipants.get(this.options.microphoneIdentity);
    const publication = participant?.trackPublications.get(this.microphoneSid);

    if (publication?.subscribed) {
      this.observeReadiness('ready');
      this.events.state('connected');
    }
    else
      this.observeReadiness('subscription');
  }

  private observeReadiness(status: LiveKitVoiceRoomDiagnostic['status']): void {
    if (this.lastReadinessDiagnostic === status)
      return;

    this.lastReadinessDiagnostic = status;
    this.observeRoom('input_readiness', status);
  }

  private observeRoom(reason: LiveKitVoiceRoomDiagnostic['reason'], status: LiveKitVoiceRoomDiagnostic['status'], disconnectCode?: number): void {
    try {
      if (!this.events.diagnostic || this.diagnosticCount >= 64)
        return;

      this.diagnosticCount++;

      const participant = this.room.remoteParticipants.get(this.options.microphoneIdentity);
      const publication = this.microphoneSid ? participant?.trackPublications.get(this.microphoneSid) : undefined;
      const expectedPublicationPresent = !!participant && [...participant.trackPublications.values()]
        .some(item => this.admitted(item, participant));
      const hash = (value: unknown): string | undefined => typeof value === 'string' && value.length > 0
        ? createHash('sha256').update(value).digest('hex') : undefined;

      this.events.diagnostic({
        reason,
        status,
        transportConnected: this.transportConnected,
        microphonePresent: !!this.microphoneSid,
        readerPresent: !!this.reader,
        participantPresent: !!participant,
        expectedPublicationPresent,
        expectedSubscription: publication?.subscribed === true,
        expectedRoomHash: hash(this.options.room),
        actualRoomHash: hash(this.room.name),
        expectedMicrophoneIdentityHash: hash(this.options.microphoneIdentity),
        microphoneTrackHash: hash(this.options.microphoneTrack),
        expectedLocalParticipantIdentityHash: hash(this.options.identity),
        actualLocalParticipantIdentityHash: hash(this.room.localParticipant?.identity),
        ...(Number.isSafeInteger(disconnectCode) && disconnectCode! >= 0 && disconnectCode! <= 65535 ? { disconnectCode } : {})
      });
    } catch { /* Optional diagnostics must not change media state or readiness. */ }
  }

  private admitted(publication: RemoteTrackPublication, participant: RemoteParticipant): boolean {
    return participant.identity === this.options.microphoneIdentity && publication.name === this.options.microphoneTrack
      && publication.kind === TrackKind.KIND_AUDIO && publication.source === TrackSource.SOURCE_MICROPHONE;
  }

  private subscribe(publication: RemoteTrackPublication, participant: RemoteParticipant): void {
    if (!this.closed && this.admitted(publication, participant))
      publication.setSubscribed(true);
  }

  private async consume(track: RemoteTrack, publication: RemoteTrackPublication): Promise<void> {
    const stream = new AudioStream(track, { sampleRate: 24000, numChannels: 1, frameSizeMs: 10 });
    const reader = this.reader = stream.getReader();
    this.microphoneSid = publication.sid;

    try {
      while (!this.closed) {
        const { value: frame, done } = await reader.read();

        if (done)
          break;
        if (this.microphoneMuted || this.closed || this.reader !== reader)
          continue;

        const pcm = new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
        this.events.audio(pcm.slice());
      }
    } finally {
      await reader.cancel().catch(() => undefined);

      reader.releaseLock();

      if (this.reader === reader) {
        this.reader = undefined;
        this.microphoneSid = undefined;

        if (!this.closed)
          this.events.state('disconnected');
      }
    }
  }

  setMicrophoneMuted(muted: boolean): void {
    this.microphoneMuted = muted;
  }

  setOutputMuted(muted: boolean): void {
    this.outputMuted = muted;
    this.clearOutput();
  }

  appendOutput(pcm: Uint8Array): void {
    if (this.closed || this.outputMuted)
      return;
    if (!pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > 24000)
      throw new Error('Invalid assistant PCM');
    // Retain valid frames and short delivery bursts without delaying the first frame.
    // Bound backlog to two seconds; sustained overload still clears stale queued speech.
    if (this.queuedBytes + pcm.byteLength > 96_000)
      this.clearOutput();

    this.outputQueue.push(pcm.slice());
    this.queuedBytes += pcm.byteLength;

    if (!this.pumping)
      void this.pump().catch(() => {
        this.clearOutput();
        this.events.state('disconnected');
      });
  }

  private async pump(): Promise<void> {
    this.pumping = true;

    try {
      while (!this.closed && !this.outputMuted && this.outputQueue.length) {
        const pcm = this.outputQueue.shift()!;
        this.queuedBytes -= pcm.byteLength;
        const copied = Uint8Array.from(pcm);

        await this.source.captureFrame(new AudioFrame(new Int16Array(copied.buffer), 24000, 1, pcm.byteLength / 2));
      }
    } finally {
      this.pumping = false;
    }
  }

  clearOutput(): void {
    if (this.queuedBytes)
      this.events.dropped(this.queuedBytes / 2);

    this.outputQueue = [];
    this.queuedBytes = 0;
    this.source.clearQueue();
  }

  stats(): ReturnType<Room['getRtcStats']> {
    return this.room.getRtcStats();
  }

  private closing?: Promise<void>;

  close(): Promise<void> {
    return this.closing ??= this.stop();
  }

  private async stop(): Promise<void> {
    this.closed = true;
    this.transportConnected = false;
    this.microphoneMuted = true;
    this.clearOutput();

    await this.reader?.cancel().catch(() => undefined);

    try {
      await this.room.disconnect();
    }
    finally {
      this.room.removeAllListeners();

      try {
        await this.output.close();
      } finally {
        await this.source.close();
      }
    }
  }
}
