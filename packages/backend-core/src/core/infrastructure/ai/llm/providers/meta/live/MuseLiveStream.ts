import { randomUUID } from 'node:crypto';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { MuseCaption } from './MuseCaption.js';

const BYTES_PER_MS = 48; // Mono, signed 16-bit PCM, 24 kHz on both sides.
const FRAME_BYTES = 40 * BYTES_PER_MS;
const silence = Buffer.alloc(FRAME_BYTES).toString('base64');

type Turn = { start: number; end?: number; caption: MuseCaption };
type Response = { id?: string; caption: MuseCaption; start?: number; text?: string };
type Reply = { text: string; start: number; end: number; caption: MuseCaption };

/** Muse expects real-time input even on mute. Output, captions and recordings share one playout clock. */
export class MuseLiveStream {
  private input = Buffer.alloc(0);
  private output = Buffer.alloc(0);
  private readonly turns = new Map<string, Turn>();
  private readonly replies: Reply[] = [];
  private user?: Turn;
  private response?: Response;
  private nextInput = 0;
  private nextOutput = 0;
  private playedUntil = 0;
  private muted = false;
  private inputMs = 0;
  private userEnd?: number;

  constructor(
    private readonly receive: (event: VoiceProviderEvent) => void,
    private readonly sendAudio: (data: string) => void,
  ) {}

  get offsetMs(): number {
    return this.userEnd ?? this.inputMs;
  }

  get betweenTurns(): boolean {
    return !this.turns.size && !this.response && !this.replies.length && !this.output.length;
  }

  mute(muted: boolean): void {
    this.muted = muted;
    if (muted) this.input = Buffer.alloc(0);
  }

  append(pcm: Uint8Array): void {
    if (this.muted) return;
    if (!pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > 4800)
      throw new Error('Invalid Live PCM frame.');

    this.input = Buffer.concat([this.input, pcm]);
    if (this.input.length > BYTES_PER_MS * 500) {
      const drop = this.input.length - BYTES_PER_MS * 200;
      this.input = this.input.subarray(drop);
      this.receive({ type: 'audio_discarded', direction: 'input', samples: drop / 2, reason: 'backlog' });
    }
  }

  tick(elapsed: number): void {
    if (elapsed >= this.nextInput) {
      const bytes = Math.min(FRAME_BYTES, this.input.length);
      this.sendAudio(bytes ? this.input.toString('base64', 0, bytes) : silence);
      this.input = this.input.subarray(bytes);
      const ms = bytes ? bytes / BYTES_PER_MS : 40;
      this.nextInput = Math.max(elapsed, this.nextInput + ms);
      this.inputMs += ms;
    }

    this.user?.caption.flush(elapsed);
    // A tool result may follow a spoken acknowledgment with buffered audio.
    // Show replies in playout order, even if the next response is already arriving.
    const caption = this.replies[0]?.caption ?? this.response?.caption;
    caption?.flush(elapsed);

    if (!this.output.length || elapsed < this.nextOutput) return;

    const pcm = this.output.subarray(0, FRAME_BYTES);
    this.output = this.output.subarray(pcm.length);
    const startMs = this.playedUntil;
    this.playedUntil += pcm.length / BYTES_PER_MS;
    this.nextOutput = Math.max(elapsed, this.nextOutput + pcm.length / BYTES_PER_MS);
    this.receive({ type: 'archive_audio', pcm, startMs, endMs: this.playedUntil });
    this.receive({ type: 'audio', pcm });
    this.flushReplies();
  }

  private flushReplies(): void {
    // A final caption can precede playout. A question the caller interrupted
    // must never become evidence that the complete question was heard.
    while (this.replies.length && this.replies[0].end <= this.playedUntil) {
      const { text, start, end, caption } = this.replies.shift()!;
      caption.clear();
      this.transcript('assistant', text, start, end);
    }
  }

  private enqueue(reply: Response, data: unknown, elapsed: number): void {
    if (typeof data !== 'string' || /[^A-Za-z0-9+/=]/u.test(data))
      throw new Error('Invalid Muse audio.');

    const pcm = Buffer.from(data, 'base64');
    if (!pcm.length || pcm.length % 2 || this.output.length + pcm.length > BYTES_PER_MS * 10_000)
      throw new Error('Invalid Muse audio length.');

    if (!this.output.length) {
      // Arrival jitter must never insert uncovered samples in a single reply.
      if (reply.start === undefined) this.playedUntil = Math.max(this.playedUntil, elapsed);
      this.nextOutput = Math.max(this.playedUntil, elapsed);
    }
    reply.start ??= this.playedUntil + this.output.length / BYTES_PER_MS;
    this.output = Buffer.concat([this.output, pcm]);
  }

  private transcript(speaker: 'user' | 'assistant', text: unknown, startMs: number, endMs: number): void {
    if (typeof text !== 'string' || !text.trim()) return;
    this.receive({
      type: 'transcript', id: randomUUID(), speaker, text,
      ...(speaker === 'assistant' ? { completeReply: true } : {}),
      startMs: Math.round(startMs), endMs: Math.max(Math.round(startMs) + 1, Math.round(endMs)),
    });
  }

  private discardOutput(): void {
    this.output = Buffer.alloc(0);
    this.response?.caption.clear();
    this.response = undefined;
    for (const reply of this.replies) reply.caption.clear();
    this.replies.length = 0;
  }

  close(): void {
    this.user?.caption.clear();
    this.user = undefined;
    this.turns.clear();
    this.discardOutput();
  }

  private startTurn(id: string, start: unknown): void {
    if (this.turns.has(id)) return;
    if (this.turns.size >= 32) throw new Error('Too many unfinished turns.');

    this.discardOutput();
    this.receive({ type: 'interrupted' });
    this.userEnd = undefined;
    this.user?.caption.clear();
    this.user = {
      start: typeof start === 'number' ? start : this.inputMs,
      caption: new MuseCaption('user', this.receive),
    };
    this.turns.set(id, this.user);
  }

  private inputEvent(type: string, message: Record<string, unknown>): void {
    const id = message.item_id;
    if (typeof id !== 'string' || !id) return;
    const turn = this.turns.get(id);

    switch (type) {
      case 'input_audio_buffer.speech_started':
        this.startTurn(id, message.audio_start_ms);
        break;
      case 'input_audio_buffer.speech_stopped':
        if (!turn) return;
        turn.end = typeof message.audio_end_ms === 'number' ? message.audio_end_ms : this.inputMs;
        if (turn === this.user) this.userEnd = turn.end;
        break;
      case 'conversation.item.input_audio_transcription.delta':
        if (turn && turn === this.user) turn.caption.append(message.delta);
        break;
      case 'conversation.item.input_audio_transcription.completed':
      case 'conversation.item.input_audio_transcription.failed':
        if (!turn) return;
        this.turns.delete(id);
        if (turn === this.user) this.user = undefined;
        turn.caption.clear();
        if (type === 'conversation.item.input_audio_transcription.completed') {
          this.transcript('user', message.transcript, turn.start, turn.end ?? this.inputMs);
        } else {
          this.receive({
            type: 'error', code: 'meta_live_transcription_failed', fatal: false,
            message: 'Muse could not finish transcribing that turn. Check Activity before repeating a request.',
          });
        }
        break;
    }
  }

  private finishResponse(reply: Response, status: unknown): void {
    this.response = undefined;
    if (status !== 'completed') {
      reply.caption.clear();
      this.discardOutput();
      this.receive({ type: 'interrupted' });
      if (status === 'failed' || status === 'incomplete') {
        this.receive({
          type: 'error', code: 'meta_live_reply_' + status, fatal: false,
          message: 'Muse did not finish its reply. Check Activity before repeating a request.',
        });
      }
      return;
    }

    if (reply.start === undefined || !reply.text) {
      reply.caption.clear();
      return;
    }

    this.replies.push({
      text: reply.text, caption: reply.caption, start: reply.start,
      end: this.playedUntil + this.output.length / BYTES_PER_MS,
    });
    this.flushReplies();
  }

  handle(type: string, message: Record<string, unknown>, elapsed: number): void {
    if (!type.startsWith('response.')) return this.inputEvent(type, message);

    const detail = message.response as Record<string, unknown> | undefined;
    const responseId = message.response_id ?? detail?.id;
    const current = this.response;

    if (type === 'response.created') {
      if (current && current.id === responseId) return;
      if (current) this.discardOutput();
      this.response = {
        id: typeof responseId === 'string' ? responseId : undefined,
        caption: new MuseCaption('assistant', this.receive),
      };
      return;
    }

    // Late events from a cancelled reply cannot write into its successor.
    if (!current || (responseId && current.id && responseId !== current.id)) return;

    switch (type) {
      case 'response.output_audio.delta':
        this.enqueue(current, message.delta, elapsed);
        break;
      case 'response.output_audio_transcript.delta':
        if (current.text === undefined) current.caption.append(message.delta);
        break;
      case 'response.output_audio_transcript.done':
        if (typeof message.transcript === 'string') current.text = message.transcript;
        break;
      case 'response.done':
        this.finishResponse(current, detail?.status);
        break;
    }
  }
}
