import OpenAI, { toFile } from 'openai';
import { OpenAILiveReadbackCaptions } from './OpenAILiveReadbackCaptions.js';
import { synthesizeLiveReceipt } from './OpenAILiveReceiptSpeech.js';
import { maxReceiptAudioBytes, synthesizeRealtimeReceipt } from './OpenAIRealtimeReceiptSpeech.js';
import { pcmToWav } from '../../../../../../../shared/utils/index.js';
import { matchesReceiptSpeech } from './OpenAILiveReceiptVerification.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { readVoiceToolReceipt, type VoiceToolReceipt } from '../../../../../../domain/models/voice/VoiceToolReceipt.js';

export function parseCommittedReceipt(value: string): VoiceToolReceipt {
  const receipt = readVoiceToolReceipt(JSON.parse(value));
  if (!receipt) throw new Error('Invalid committed receipt');
  return receipt;
}

type Sink = (event: VoiceProviderEvent) => void;
type Renderer = (text: string, signal: AbortSignal) => Promise<Uint8Array>;

// The isolated Realtime speech model supports a subset of Live voices.
const realtimeVoices = new Set(['alloy', 'ash', 'ballad', 'cedar', 'coral', 'echo', 'marin', 'sage', 'shimmer', 'verse']);
const bytesPerMs = 48; // 24 kHz mono PCM16
const frameMs = 20;
const maxBytes = maxReceiptAudioBytes;

/** Remove only a long, near-silent prefix before verification. Preserve 100 ms before the first signal. */
export function trimReceiptLeadIn(pcm: Buffer): Buffer {
  const minimumQuiet = 160 * bytesPerMs;
  if (pcm.length <= minimumQuiet) return pcm;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    if (Math.abs(pcm.readInt16LE(offset)) > 32) {
      return offset >= minimumQuiet ? pcm.subarray(offset - 100 * bytesPerMs) : pcm;
    }
  }

  return pcm;
}

function peakSample(pcm: Buffer): number {
  let peak = 0;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    peak = Math.max(peak, Math.abs(pcm.readInt16LE(offset)));
  }
  return peak;
}

// A quiet modifier is still speech. After a long gap, discard only a tail whose peak
// is below -54 dBFS and at least 40 dB below the preceding audio.
function hasNoiseFloorTail(first: Buffer, tail: Buffer): boolean {
  const tailPeak = peakSample(tail);
  return tailPeak <= 64 && peakSample(first) >= 100 * tailPeak;
}

/** A transcriber can collapse repeated utterances across silence. Verify each side of the
 * longest internal pause separately, bounding each attempt to two requests. */
function receiptVerificationParts(pcm: Buffer): Buffer[] {
  let previousSignal: number | undefined;
  let longestPause = 0;
  let split = 0;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    if (Math.abs(pcm.readInt16LE(offset)) <= 32) continue;
    if (previousSignal !== undefined && offset - previousSignal > longestPause) {
      longestPause = offset - previousSignal;
      split = previousSignal + 2 * Math.floor(longestPause / 4);
    }
    previousSignal = offset;
  }

  return longestPause >= 600 * bytesPerMs ? [pcm.subarray(0, split), pcm.subarray(split)] : [pcm];
}

export class ReceiptAudioError extends Error {
  constructor(readonly stage: 'receipt_synthesis' | 'receipt_transcription' | 'receipt_mismatch', cause?: unknown) {
    super(stage === 'receipt_mismatch' ? 'Unable to verify spoken receipt' : 'Receipt audio request failed', { cause });
  }

  get diagnostic() {
    return { stage: this.stage, httpStatus: this.cause instanceof OpenAI.APIError ? this.cause.status : undefined };
  }
}

export function synthesizeOpenAIReceipt(client: OpenAI, voice: string, text: string, signal: AbortSignal): Promise<Buffer> {
  const synthesize = realtimeVoices.has(voice) ? synthesizeRealtimeReceipt : synthesizeLiveReceipt;
  return synthesize(client, voice, text, signal);
}

export function renderOpenAIReceipt(client: OpenAI, voice: string, synthesize = synthesizeOpenAIReceipt): Renderer {
  // Only this Live connection can reuse its most recent verified receipt.
  let lastVerified: { text: string; pcm: Buffer } | undefined;

  return async (text, owner) => {
    owner.throwIfAborted();
    if (lastVerified?.text === text) return Buffer.from(lastVerified.pcm);

    const signal = AbortSignal.any([owner, AbortSignal.timeout(25000)]);
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      const pcm = trimReceiptLeadIn(await synthesize(client, voice, text, signal).catch(cause => {
        throw new ReceiptAudioError('receipt_synthesis', cause);
      }));
      const parts = receiptVerificationParts(pcm);
      if (parts.length === 2 && hasNoiseFloorTail(parts[0], parts[1])) parts.pop();
      const heard = await Promise.all(parts.map(async part => {
        const wav = pcmToWav(part, { numChannels: 1, sampleRate: 24000, bitDepth: 16 });
        const transcript = await client.audio.transcriptions.create({
          model: 'gpt-transcribe',
          file: await toFile(wav, 'receipt.wav', { type: 'audio/wav' })
        }, { signal, timeout: 8000, maxRetries: 1 });
        return transcript.text;
      })).catch(cause => {
        throw new ReceiptAudioError('receipt_transcription', cause);
      });
      signal.throwIfAborted();
      let verified: Buffer;
      if (heard.every(part => part.trim()) && matchesReceiptSpeech(text, heard.join(' '))) {
        verified = parts.length === 1 ? parts[0] : pcm;
      } else if (parts.length === 2 && heard.every(part => matchesReceiptSpeech(text, part))
        && receiptVerificationParts(parts[0]).length === 1) {
        // Both independent transcriptions contain the entire receipt. Play the exact first
        // verification input once, including its ending and the quiet boundary after it.
        verified = parts[0];
      } else {
        continue;
      }

      lastVerified = { text, pcm: Buffer.from(verified) };

      return verified;
    }
    throw new ReceiptAudioError('receipt_mismatch');
  };
}

/** One output owner per turn. The conversation model gets the result as context only. */
export class OpenAILiveReceiptPlayback {
  private active?: { controller: AbortController; resourceId: string };
  private readonly pending: Array<{ id: string; resourceId: string; text: string; kind: 'reply' | 'receipt'; fallback?: () => void }> = [];
  private readonly latest = new Map<string, number>();
  private mutedFrom?: number;
  private readonly mutedRanges: Array<{ start: number; end: number }> = [];
  private closed = false;
  private userEndMs = -1;
  private receiptBoundaryMs = -1;
  private readyAt = performance.now();
  private latestMediaMs = 0;
  private readonly seen = new Set<string>();

  readonly captions = new OpenAILiveReadbackCaptions(event => this.sink(event));

  constructor(private readonly render: Renderer, private readonly sink: Sink) { }

  observe(event: VoiceProviderEvent): void {
    if (this.closed) {
      if (event.type === 'closed' || event.type === 'usage' || event.type === 'error') this.sink(event);
      return;
    }
    if (event.type === 'ready') this.readyAt = performance.now();
    if (event.type === 'closed') this.close();
    if (event.type === 'transcript') {
      if (event.speaker === 'user' && event.endMs > this.userEndMs && event.text.trim()) {
        this.userEndMs = event.endMs;
        // Input captions can arrive after a receipt for that speech is already rendering.
        if (event.endMs > this.receiptBoundaryMs) this.resume();
      }
      this.latestMediaMs = Math.max(this.latestMediaMs, event.endMs);
      if (event.speaker === 'assistant' && this.withheld(event.startMs, event.endMs)) return;
      this.captions.accept(event);
      return;
    }
    if (event.type === 'archive_audio') {
      this.latestMediaMs = Math.max(this.latestMediaMs, event.endMs);
      if (this.withheld(event.startMs, event.endMs)) return;
    }
    if (this.mutedFrom !== undefined && event.type === 'audio') return;
    this.sink(event);
  }

  private clockMs(): number {
    return Math.max(this.latestMediaMs, Math.round(performance.now() - this.readyAt));
  }

  private withheld(start: number, end: number): boolean {
    // Reflected audio and provider captions may arrive after the next user turn.
    if (this.mutedFrom !== undefined) return true;
    const last = this.mutedRanges.at(-1);
    return !!last && start < last.end && this.mutedRanges.some(range => start < range.end && end > range.start);
  }

  play(
    id: string,
    receipt: VoiceToolReceipt,
    notify?: (text: string, current: boolean) => void,
    readback: 'verified' | 'active_call' = 'verified'
  ): void {
    if (this.closed || this.seen.has(id)) return;
    if (this.seen.size >= 4096) throw new Error('Live receipt limit reached');

    const { resourceId, revision } = receipt;
    const current = revision >= (this.latest.get(resourceId) ?? 0);
    notify?.(current ? receipt.confirmation : 'A newer saved revision superseded this receipt.', current);
    this.seen.add(id);
    if (!current) return;
    this.latest.set(resourceId, revision);
    // The original call owns its speech and barge-in. Only application-rendered audio mutes that stream.
    if (readback === 'active_call') return;

    this.enqueue(id, resourceId, receipt.confirmation, 'receipt');
  }

  /** Play the prepared conversation answer without inventing a tool receipt or resource revision. */
  playReply(id: string, text: string, notify: (text: string) => void, readback: 'verified' | 'active_call' = 'verified', fallback?: () => void): void {
    if (this.closed || this.seen.has(id)) return;
    if (!text.trim() || text.length > 2000 || this.seen.size >= 4096) throw new Error('Invalid live reply');
    this.seen.add(id);
    notify(text);
    if (readback !== 'active_call') this.enqueue(id, id, text, 'reply', fallback);
  }

  private enqueue(id: string, resourceId: string, text: string, kind: 'reply' | 'receipt', fallback?: () => void): void {
    this.receiptBoundaryMs = this.clockMs();
    this.mutedFrom ??= this.receiptBoundaryMs;

    const queued = this.pending.findIndex(item => item.resourceId === resourceId);
    if (queued >= 0) this.pending.splice(queued, 1);
    this.pending.push({ id, resourceId, text, kind, fallback });
    if (this.active?.resourceId === resourceId) this.stopActive();
    this.next();
  }

  private next(): void {
    if (this.active || this.closed) return;

    const item = this.pending.shift();
    if (!item) return;

    const controller = new AbortController();
    this.active = { controller, resourceId: item.resourceId };
    void this.emit(item.id, item.text, item.kind, controller).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      // No playback samples have been submitted when synthesis or verification fails.
      // Only an ordinary reply may fall back to the original call's voice.
      if (item.fallback && cause instanceof ReceiptAudioError && !this.pending.length) {
        this.releaseMute();
        try { item.fallback(); return; } catch { /* Report a recoverable audio failure. */ }
      }
      this.sink({ type: 'error', commandId: item.id, code: item.kind === 'reply' ? 'reply_audio_unavailable' : 'receipt_audio_unavailable',
        message: item.kind === 'reply' ? 'The reply could not be read aloud.' : 'The saved result could not be read aloud.', recoverable: true, fatal: false,
        diagnostic: cause instanceof ReceiptAudioError ? cause.diagnostic : undefined });
    }).finally(() => {
      if (this.active?.controller === controller) {
        this.active = undefined;
        this.next();
      }
    });
  }

  private async emit(id: string, text: string, kind: 'reply' | 'receipt', owner: AbortController): Promise<void> {
    const pcm = await this.render(text, owner.signal).catch((cause: unknown) => {
      throw cause instanceof ReceiptAudioError ? cause : new ReceiptAudioError('receipt_synthesis', cause);
    });
    owner.signal.throwIfAborted();
    if (!pcm.length || pcm.length % 2 || pcm.length > maxBytes)
      throw new Error('Invalid receipt audio');

    const started = performance.now();
    const startMs = this.clockMs();
    let frameAt = started;
    for (let offset = 0; offset < pcm.length; offset += frameMs * bytesPerMs) {
      // Pace the same frames to socket, room and recording; enqueuing a whole clip loses barge-in.
      const wait = frameAt - performance.now();
      if (wait > 0) await delay(wait, undefined, { signal: owner.signal });
      owner.signal.throwIfAborted();
      frameAt = Math.max(frameAt + frameMs, performance.now());
      const frame = pcm.subarray(offset, offset + frameMs * bytesPerMs);
      this.latestMediaMs = Math.max(this.latestMediaMs, startMs + (offset + frame.length) / bytesPerMs);
      this.sink({ type: 'audio', pcm: frame });
      this.sink({ type: 'archive_audio', pcm: frame, startMs: startMs + offset / bytesPerMs,
        endMs: startMs + (offset + frame.length) / bytesPerMs });
    }
    this.sink({ type: 'transcript', speaker: 'assistant', id, text, startMs,
      endMs: Math.ceil(startMs + pcm.length / bytesPerMs) });
    this.sink({ type: 'ack', commandId: id, commandType: kind + '.audio.submitted' });
  }

  private stopActive(): void {
    this.active?.controller.abort();
    this.active = undefined;
  }

  resume(): void {
    this.pending.length = 0;
    this.stopActive();
    this.releaseMute();
  }

  private releaseMute(): void {
    if (this.mutedFrom !== undefined) {
      this.mutedRanges.push({ start: this.mutedFrom, end: this.clockMs() });
      this.mutedFrom = undefined;
    }
  }

  close(): void {
    this.captions.flush();
    this.closed = true;
    this.resume();
  }
}
