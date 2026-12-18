import { TranscriptionPcmResampler } from '../../../../speech/stt/TranscriptionPcmResampler.js';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';

const FRAME_BYTES = 960; // 20 ms of mono 24 kHz PCM16
const ZERO_FRAME = Buffer.alloc(FRAME_BYTES);
const MAX_QUEUED_BYTES = 8 * 48_000;
const APPROVAL_LEAD_BYTES = 10 * FRAME_BYTES;
const INPUT_BYTES = 3_200; // 100 ms at 16 kHz
const SILENCE = Buffer.alloc(INPUT_BYTES).toString('base64');

// Duplex produces continuous PCM, including a low noise floor while the
// model is thinking. Only trim the lead-in of a held approval, retaining
// 200 ms before the first frame above -54 dBFS for soft consonants.
function speechStart(pcm: Buffer): number {
  for (let i = 0; i < pcm.length; i += 2) {
    if (Math.abs(pcm.readInt16LE(i)) >= 64) return i - i % FRAME_BYTES;
  }
  return -1;
}

export class GoogleLiveAudioError extends Error {
  constructor(readonly reason: 'invalid_audio' | 'audio_backlog') {
    super(reason);
  }
}

/** The provider can send seconds of speech in a burst. Pace GAIA's playout and recording clocks together. */
export class GoogleLiveAudio {
  private resampler = new TranscriptionPcmResampler();
  private input = Buffer.alloc(0);
  private output = Buffer.alloc(0);
  private lastInput = performance.now();
  private nextFrame?: number;
  private sample = 0;
  private approvalStarted = false;

  get hasApprovalAudio(): boolean {
    return this.approvalStarted;
  }

  get playingApproval(): boolean {
    return this.approvalStarted && this.output.length > 0;
  }

  releaseApproval(elapsed: number): number {
    // A held question starts when it is released. Using its original
    // provider time can make overlapping caller speech look like consent
    // that came after the complete question.
    this.sample = Math.max(this.sample, Math.round(elapsed * 24));
    this.nextFrame = undefined;
    return this.sample / 24;
  }

  // Transcript and PCM timings share the provider stream's sample clock. WebSocket
  // arrival times vary wildly when a reply is delivered in a burst.
  get position(): number {
    return (this.sample + this.output.length / 2) / 24;
  }

  begin(elapsed: number): void {
    if (!this.output.length) this.sample = Math.max(this.sample, Math.round(elapsed * 24));
  }

  constructor(
    private readonly receive: (event: VoiceProviderEvent) => void,
    private readonly sendAudio: (data: string) => void,
  ) {}

  append(pcm: Uint8Array): void {
    if (!pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > 4800)
      throw new Error('Invalid Live PCM frame.');

    this.input = Buffer.concat([this.input, this.resampler.append(pcm)]);
    while (this.input.length >= INPUT_BYTES) this.flushInput();
  }

  resetInput(): void {
    this.resampler = new TranscriptionPcmResampler();
    this.input = Buffer.alloc(0);
  }

  private flushInput(): void {
    const count = Math.min(INPUT_BYTES, this.input.length);
    this.sendAudio(count ? this.input.toString('base64', 0, count) : SILENCE);
    this.lastInput = performance.now();
    this.input = this.input.subarray(count);
  }

  enqueue(data: string, provisional = false): boolean {
    if (typeof data !== 'string' || data.length % 4 === 1 || /[^A-Za-z0-9+/=]/.test(data))
      throw new GoogleLiveAudioError('invalid_audio');

    const chunk = Buffer.from(data, 'base64');
    if (!chunk.length || chunk.length % 2 || Buffer.byteLength(data, 'base64') !== chunk.length)
      throw new GoogleLiveAudioError('invalid_audio');

    let output = this.output.length ? Buffer.concat([this.output, chunk]) : chunk;
    if (provisional && !this.approvalStarted) {
      const start = speechStart(chunk);
      this.approvalStarted = start >= 0;
      const lead = this.approvalStarted ? this.output.length + start : output.length;
      output = output.subarray(Math.max(0, lead - APPROVAL_LEAD_BYTES));
    } else if (!provisional) {
      // Unrestricted playback and recordings preserve all nonzero samples.
      while (output.length > 48_000 && output.subarray(0, FRAME_BYTES).equals(ZERO_FRAME))
        output = output.subarray(FRAME_BYTES);
    }

    if (output.length > MAX_QUEUED_BYTES && provisional) return false;
    if (output.length > MAX_QUEUED_BYTES)
      throw new GoogleLiveAudioError('audio_backlog');

    this.output = output;
    return true;
  }

  clear(): void {
    this.output = Buffer.alloc(0);
    this.nextFrame = undefined;
    this.approvalStarted = false;
  }

  tick(elapsed: number, duplex: boolean, holdPlayback = false): void {
    const now = performance.now();
    // Duplex inference must continue while muted and while a tool is running.
    const waiting = now - this.lastInput;
    if ((duplex && waiting >= 100 && !this.input.length) || (this.input.length && waiting >= 140))
      this.flushInput();
    if (holdPlayback) return;
    if (!this.output.length) {
      // An idle stream has no debt. Preserve short gaps between adjacent chunks.
      if (this.nextFrame !== undefined && now - this.nextFrame > 100) this.nextFrame = undefined;
      return;
    }

    this.nextFrame ??= now;
    if (now < this.nextFrame) return;

    // A loaded worker may tick less frequently than every 20 ms. Advance the
    // sample deadline, not the timer, and send at most 60 ms in any one tick.
    const due = Math.min(3, 1 + Math.floor((now - this.nextFrame) / 20)) * FRAME_BYTES;
    const pcm = this.output.subarray(0, due);
    this.output = this.output.subarray(pcm.length);

    const duration = pcm.length / 48;
    if (!this.sample) this.begin(elapsed);
    const startMs = this.sample / 24;
    this.sample += pcm.length / 2;
    this.nextFrame += duration;

    this.receive({ type: 'archive_audio', pcm, startMs, endMs: this.sample / 24 });
    this.receive({ type: 'audio', pcm });
  }
}
