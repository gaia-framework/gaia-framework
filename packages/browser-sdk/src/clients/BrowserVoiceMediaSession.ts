import type { VoiceMediaGrant } from '@gaia-framework/core-sdk';
import { BrowserVoiceAudioPlayer } from './BrowserVoiceAudioPlayer';
import { BrowserVoiceRtcMedia, type BrowserVoiceRtcEvents } from './BrowserVoiceRtcMedia';

/** A single browser audio owner, selected from GAIA's advertised app transport. */
export class BrowserVoiceMediaSession {
  private pcm?: BrowserVoiceAudioPlayer;
  private rtc?: BrowserVoiceRtcMedia;
  private preparation?: Promise<void>;
  private transport?: 'websocket' | 'webrtc';
  private grant?: VoiceMediaGrant;

  constructor(private readonly events: BrowserVoiceRtcEvents) {}

  prepare(transport: 'websocket' | 'webrtc'): Promise<void> {
    if (this.preparation) {
      if (transport !== this.transport)
        throw new Error('Close the prior media transport before changing it');

      return this.preparation;
    }

    this.transport = transport;

    if (transport === 'webrtc') {
      this.rtc = new BrowserVoiceRtcMedia(this.events);
      this.preparation = this.rtc.prepare();
    }
    else {
      this.pcm = new BrowserVoiceAudioPlayer();
      this.preparation = this.pcm.start();
    }

    return this.preparation;
  }

  async connect(grant: VoiceMediaGrant): Promise<void> {
    await this.prepare('webrtc');

    this.grant = grant;

    await this.rtc!.connect(grant);
  }

  async ready(transport: 'websocket' | 'webrtc', ready = true): Promise<void> {
    await this.prepare(transport);
    await this.rtc?.setReady(ready);
  }

  get mediaGeneration(): number | undefined {
    return this.grant?.mediaGeneration;
  }

  get isRtc(): boolean {
    return this.transport === 'webrtc';
  }

  enqueue(audio: string, sequence: number, muted: boolean): void {
    if (this.isRtc)
      throw new Error('Unexpected PCM on an RTC voice session');

    this.pcm?.enqueue(audio, sequence, muted);
  }

  reset(): void {
    this.pcm?.reset();
  }

  clear(): void {
    this.pcm?.clear();
  }

  report() {
    return this.pcm?.report();
  }

  setMicrophoneMuted(muted: boolean): Promise<void> {
    return this.rtc?.setMicrophoneMuted(muted) ?? Promise.resolve();
  }

  setOutputMuted(muted: boolean): void {
    if (muted)
      this.pcm?.clear();

    this.rtc?.setOutputMuted(muted);
  }

  /** PCM input activity is tracked separately at the microphone capture boundary. */
  get playbackIdle(): boolean {
    return this.isRtc ? this.rtc?.isQuiet === true : this.pcm?.isQuiet === true;
  }

  async resumePlayback(): Promise<void> {
    await this.rtc?.resumePlayback();
  }

  async stats() {
    return this.rtc?.stats();
  }

  async close(): Promise<void> {
    const pcm = this.pcm;
    const rtc = this.rtc;
    this.pcm = undefined;
    this.rtc = undefined;
    this.preparation = undefined;
    this.transport = undefined;
    this.grant = undefined;

    await Promise.all([pcm?.close(), rtc?.close()]);
  }
}
