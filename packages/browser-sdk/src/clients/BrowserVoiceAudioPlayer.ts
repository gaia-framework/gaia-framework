export interface VoicePlaybackReport {
  receivedSequence: number;
  playedSamples: number;
  queuedSamples: number;
  discardedSamples: number;
}

interface ScheduledVoiceAudio {
  source: AudioBufferSourceNode;
  startsAt: number;
  samples: number;
  hasSignal: boolean;
}

/** AudioContext rendering positions are playback evidence, not proof of human audibility. */
export class BrowserVoiceAudioPlayer {
  private readonly scheduled: ScheduledVoiceAudio[] = [];
  private nextAt = 0;
  private received = -1;
  private played = 0;
  private discarded = 0;
  private context?: AudioContext;

  async start(): Promise<void> {
    this.context ??= new AudioContext();

    await this.context.resume();
  }

  reset(): void {
    this.clear();
    this.received = -1;
    this.played = 0;
    this.discarded = 0;
  }

  enqueue(base64: string, sequence: number, discard = false): void {
    const context = this.context;

    if (!context || sequence <= this.received)
      return;

    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));

    if (!bytes.length || bytes.length % 2 !== 0 || bytes.length > 48_000)
      throw new Error('Invalid voice output');

    const samples = bytes.length / 2;

    if (discard) {
      this.received = sequence;
      this.discarded += samples;

      return;
    }
    // Permit short delivery bursts (including valid one-second frames) without
    // adding playout delay. Sustained backlog still has a hard two-second bound.
    const report = this.report();

    if (report.queuedSamples + samples > 48_000) {
      const audioDiagnostics = {
        ...report,
        incomingSamples: samples,
        contextTime: context.currentTime,
        contextRunning: context.state === 'running',
        contextSuspended: context.state === 'suspended'
      };
      this.clear();
      this.received = sequence;
      this.discarded += samples;

      throw Object.assign(new Error('Voice playback could not keep up'), { audioDiagnostics });
    }

    this.received = sequence;
    const pcm = new DataView(bytes.buffer);
    const buffer = context.createBuffer(1, samples, 24_000);
    const channel = buffer.getChannelData(0);

    for (let sample = 0; sample < samples; sample++)
      channel[sample] = pcm.getInt16(sample * 2, true) / 32_768;

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const startsAt = Math.max(this.nextAt, context.currentTime + (this.nextAt <= context.currentTime ? 0.15 : 0));
    const item = { source, startsAt, samples, hasSignal: channel.some(sample => Math.abs(sample) > 0.02) };
    this.scheduled.push(item);
    this.nextAt = startsAt + samples / 24_000;
    source.onended = () => {
      const index = this.scheduled.indexOf(item);

      if (index < 0)
        return;

      this.played += item.samples;
      this.scheduled.splice(index, 1);
      source.disconnect();
    };
    source.start(startsAt);
  }

  /** A managed stream can queue continuous digital silence between turns. */
  get isQuiet(): boolean {
    return this.context?.state === 'running' && !this.scheduled.some(item => item.hasSignal);
  }

  report(): VoicePlaybackReport {
    const now = this.context?.currentTime ?? 0;
    let rendered = 0;
    let pending = 0;

    for (const item of this.scheduled) {
      const played = Math.max(0, Math.min(item.samples, Math.floor((now - item.startsAt) * 24_000)));
      rendered += played;
      pending += item.samples - played;
    }

    return {
      receivedSequence: this.received,
      playedSamples: this.played + rendered,
      queuedSamples: pending,
      discardedSamples: this.discarded
    };
  }

  clear(): void {
    const report = this.report();
    this.played = report.playedSamples;
    this.discarded += report.queuedSamples;

    for (const item of this.scheduled.splice(0)) {
      item.source.onended = null;
      item.source.stop();
      item.source.disconnect();
    }

    this.nextAt = this.context?.currentTime ?? 0;
  }

  async close(): Promise<void> {
    this.clear();
    const context = this.context;
    this.context = undefined;

    await context?.close();
  }
}
