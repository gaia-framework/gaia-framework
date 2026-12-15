import type { VoiceMediaGrant, VoiceRtcPlaybackReport } from '@gaia-framework/core-sdk';
import type { LocalAudioTrack, RemoteAudioTrack, Room } from 'livekit-client';
import { RecoverableVoiceMediaError } from './RecoverableVoiceMediaError';

function loadLiveKit() {
  return import('livekit-client').catch((cause: unknown) => {
    throw new Error('Unable to load the optional livekit-client peer required for RTC voice.', { cause });
  });
}

export interface BrowserVoiceRtcEvents {
  state(state: 'connecting' | 'ready' | 'reconnecting' | 'disconnected'): void;
  autoplayBlocked(): void;
  error(code: string): void;
}

/** One RTC audio owner below UI components. Never runs the PCM player alongside this adapter. */
export class BrowserVoiceRtcMedia {
  private room?: Room;
  private microphone?: LocalAudioTrack;
  private assistant?: RemoteAudioTrack;
  private audio?: HTMLAudioElement;
  private generation = 0;
  private granted?: VoiceMediaGrant;
  private microphoneMuted = false;
  private ready = false;
  private outputMuted = false;

  constructor(private readonly events: BrowserVoiceRtcEvents) {}

  /** Call directly from Connect so permission and autoplay remain associated with the user gesture. */
  async prepare(): Promise<void> {
    const generation = ++this.generation;
    const { createLocalAudioTrack } = await loadLiveKit();
    const microphone = await createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    microphone.mediaStreamTrack.enabled = false;

    if (generation !== this.generation) {
      microphone.stop();

      throw new Error('Voice media preparation cancelled');
    }

    this.microphone?.stop();
    this.microphone = microphone;

    await microphone.mute();

    if (generation !== this.generation) {
      microphone.stop();

      throw new Error('Voice media preparation cancelled');
    }

    this.audio = document.createElement('audio');
    this.audio.autoplay = true;
    this.audio.setAttribute('playsinline', '');
  }

  async connect(grant: VoiceMediaGrant): Promise<void> {
    if (!this.microphone || !this.audio || this.room)
      throw new Error('RTC microphone must be prepared once before joining');

    const generation = this.generation;
    this.granted = grant;
    const { Room, RoomEvent, Track, ConnectionError, ConnectionErrorReason } = await loadLiveKit();

    if (generation !== this.generation)
      throw new Error('Voice room startup cancelled');

    const room = this.room = new Room({ adaptiveStream: false, dynacast: false, disconnectOnPageLeave: true });

    const subscribe = (
      publication: import('livekit-client').RemoteTrackPublication,
      participant: import('livekit-client').RemoteParticipant
    ) => {
      publication.setSubscribed(participant.identity === grant.assistantIdentity
        && publication.trackName === grant.assistantTrack
        && publication.kind === Track.Kind.Audio);
    };

    room.on(RoomEvent.TrackPublished, subscribe);
    room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
      if (generation !== this.generation || participant.identity !== grant.assistantIdentity
        || publication.trackName !== grant.assistantTrack || track.kind !== Track.Kind.Audio) {
        publication.setSubscribed(false);

        return;
      }

      this.assistant?.detach();
      this.assistant = track as RemoteAudioTrack;

      if (this.audio) {
        this.assistant.attach(this.audio);
        this.audio.muted = this.outputMuted;
        void this.resumePlayback();
      }
    });
    room.on(RoomEvent.Reconnecting, () => {
      if (generation !== this.generation)
        return;

      this.ready = false;
      this.disableMicrophone();
      this.events.state('reconnecting');
    });
    room.on(RoomEvent.Reconnected, () => {
      if (generation === this.generation)
        this.events.state('ready');
    });
    room.on(RoomEvent.Disconnected, () => {
      if (generation !== this.generation)
        return;

      this.ready = false;
      this.disableMicrophone();
      this.events.state('disconnected');
    });
    this.events.state('connecting');

    try {
      await room.connect(grant.url, grant.token, { autoSubscribe: false });

      if (generation !== this.generation) {
        await room.disconnect();

        throw new Error('Voice room startup cancelled');
      }

      if (room.name !== grant.room || room.localParticipant.identity !== grant.identity)
        throw new Error('Voice media grant mismatch');

      await room.localParticipant.publishTrack(this.microphone, { name: grant.microphoneTrack, source: Track.Source.Microphone });

      for (const participant of room.remoteParticipants.values())
        for (const publication of participant.trackPublications.values())
          subscribe(publication, participant);
      if (generation !== this.generation) {
        await room.disconnect();

        throw new Error('Voice room startup cancelled');
      }

      this.events.state('ready');
    } catch (error) {
      await this.close();

      if (error instanceof ConnectionError && error.status !== 401 && error.status !== 403 && [
        ConnectionErrorReason.ServerUnreachable,
        ConnectionErrorReason.Timeout,
        ConnectionErrorReason.WebSocket,
        ConnectionErrorReason.InternalError
      ].includes(error.reason))
        throw new RecoverableVoiceMediaError('The voice media connection was interrupted.', { cause: error });

      throw error;
    }
  }

  async setReady(ready: boolean): Promise<void> {
    this.ready = ready;

    await this.setMicrophoneMuted(this.microphoneMuted);
  }

  async setMicrophoneMuted(muted: boolean): Promise<void> {
    this.microphoneMuted = muted;
    const microphone = this.microphone;

    if (!microphone)
      return;

    const generation = this.generation;

    if (muted || !this.ready) {
      this.disableMicrophone();

      await microphone.mute();

      return;
    }

    await microphone.unmute();

    if (generation !== this.generation || !this.ready || this.microphoneMuted) {
      microphone.mediaStreamTrack.enabled = false;

      if (generation !== this.generation)
        microphone.stop(); else
        await microphone.mute();
    } else {
      // Reconnecting disables capture immediately without waiting for SDK mute.
      // LiveKit unmute() can return early when its own isMuted flag is already false.
      microphone.mediaStreamTrack.enabled = true;
    }
  }

  private disableMicrophone(): void {
    if (this.microphone)
      this.microphone.mediaStreamTrack.enabled = false;
  }

  setOutputMuted(muted: boolean): void {
    this.outputMuted = muted;

    if (this.audio)
      this.audio.muted = muted;
  }

  async resumePlayback(): Promise<void> {
    try {
      await this.audio?.play();
    }
    catch {
      this.events.autoplayBlocked();
    }
  }

  /** Only a connected, audible room with no active speaker has an idle turn. */
  get isQuiet(): boolean {
    const room = this.room;

    return Boolean(room && this.ready && !this.microphoneMuted && !this.outputMuted
      && this.assistant && this.audio && !this.audio.paused && !this.audio.muted
      && !room.localParticipant.isSpeaking && room.activeSpeakers.length === 0);
  }

  async stats(): Promise<VoiceRtcPlaybackReport | undefined> {
    const grant = this.granted;

    if (!grant)
      return;

    const [receiver, sender] = await Promise.all([this.assistant?.getReceiverStats(), this.microphone?.getSenderStats()]);

    return {
      provenance: 'rtc_track_statistics',
      mediaGeneration: grant.mediaGeneration,
      playbackSeconds: this.audio?.currentTime ?? 0,
      playing: Boolean(this.audio && !this.audio.paused
        && !this.audio.muted),
      receivedBytes: receiver?.bytesReceived,
      sentBytes: sender?.bytesSent,
      audioEnergy: receiver?.totalAudioEnergy,
      packetsReceived: receiver?.packetsReceived,
      concealedSamples: receiver?.concealedSamples,
      jitter: receiver?.jitter,
      room: grant.room,
      assistantTrackId: this.assistant?.sid ?? '',
      microphoneTrackId: this.microphone?.sid ?? ''
    };
  }

  async close(): Promise<void> {
    ++this.generation;
    this.ready = false;
    this.disableMicrophone();
    this.microphone?.stop();
    this.microphone = undefined;
    this.assistant?.detach();
    this.assistant = undefined;

    if (this.audio) {
      this.audio.pause();
      this.audio.srcObject = null;
      this.audio.remove();
      this.audio = undefined;
    }

    const room = this.room;
    this.room = undefined;
    this.granted = undefined;

    if (room) {
      room.removeAllListeners();

      await room.disconnect(true);
    }
  }
}
