import type { TranscriptSegment, TranscriptionContext, TranscriptionModelCapability, TranscriptionResult } from '../../../../domain/models/speech/Transcription.js';
import type { ProviderTranscriptionEvent } from '../../../../domain/ports/speech/LiveTranscriptionProvider.js';
import { transcriptionFailure } from './TranscriptionHttp.js';
import { SpeechRecognitionError } from '../../../../domain/errors/SpeechRecognitionError.js';

export function metaProtocolFailure(reason: string): SpeechRecognitionError {
  return new SpeechRecognitionError({ code: 'speech_provider_invalid_response', category: 'invalid_response', statusCode: 502,
    retryable: false, message: `Meta transcription protocol error: ${reason}` });
}

export const metaTranscriptionModel = { id: 'meta/muse-voice-transcribe-1.0', providerModel: 'muse-voice-transcribe-1.0', displayName: 'Muse Voice Transcribe 1.0', provider: 'meta', type: 'speech_to_text' } as const;
export const metaLanguages = Object.entries({ ar: 'Arabic', bn: 'Bengali', nl: 'Dutch', en: 'English', fr: 'French', de: 'German', he: 'Hebrew', hi: 'Hindi', id: 'Indonesian', it: 'Italian', ja: 'Japanese', kn: 'Kannada', ko: 'Korean', ms: 'Malay', zh: 'Mandarin Chinese', mr: 'Marathi', pl: 'Polish', pt: 'Portuguese', es: 'Spanish', tl: 'Tagalog', ta: 'Tamil', te: 'Telugu', th: 'Thai', tr: 'Turkish', vi: 'Vietnamese' }).map(([code, name]) => ({ code, name }));

export function metaTranscriptionCapability(live: boolean): TranscriptionModelCapability {
  return { ...metaTranscriptionModel, modes: live ? ['live'] : ['file', 'file-stream'],
    settings: ['keywords', 'languages', 'diarization', 'timestamps'], languageHintMode: 'multiple', supportedLanguages: metaLanguages,
    maxKeywords: 100, timestampGranularity: 'turn', maxAudioSeconds: live ? undefined : 600,
    formats: live ? ['pcm16le-24000-mono'] : ['wav', 'mp3', 'm4a', 'mp4', 'webm', 'ogg', 'flac', 'aac', 'aiff', 'opus'],
    ...(live ? { liveBehavior: 'continuous', turnDetections: ['server_vad'] } : { maxUploadBytes: 26_214_400 }),
  };
}

export function metaTranscriptionSettings(context: TranscriptionContext) {
  return { model: metaTranscriptionModel.providerModel, mode: context.diarization ? 'DIARIZATION' : 'ENDPOINTING',
    partialMode: 'CUMULATIVE', emitAudioProgress: true,
    ...(context.keywords?.length && { keywords: context.keywords }),
    ...(context.languages?.length && { languageBias: context.languages.map(code => metaLanguages.find(language => language.code === code)!.name) }),
  };
}

export function metaRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw transcriptionFailure(502);
  return value as Record<string, unknown>;
}
function transcript(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4_194_304) throw transcriptionFailure(502);
  return value;
}
function milliseconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw transcriptionFailure(502);
  return value / 1000;
}
function turnId(value: unknown): string {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw transcriptionFailure(502);
  return 'meta-turn-' + value;
}

export function parseMetaFileResult(payload: unknown, options: TranscriptionContext): TranscriptionResult {
  const data = metaRecord(payload);
  const text = transcript(data.transcript);
  if (!Array.isArray(data.turns) || data.turns.length > 10_000) throw transcriptionFailure(502);
  const segments = data.turns.map(value => {
    const turn = metaRecord(value);
    const start = milliseconds(turn.startMs); const end = milliseconds(turn.endMs);
    if (end < start) throw transcriptionFailure(502);
    return { id: turnId(turn.turnId), text: transcript(turn.transcript),
      ...(options.timestamps && { startSeconds: start, endSeconds: end }),
      ...(options.diarization && typeof turn.speaker === 'string' && { speaker: transcript(turn.speaker) }),
    };
  });
  if (new Set(segments.map(segment => segment.id)).size !== segments.length) throw transcriptionFailure(502);
  return { text, ...((options.timestamps || options.diarization) && { segments }) };
}

interface Turn { segment: TranscriptSegment; previous: string | null; final: boolean; ended: boolean }

/** Shared file/live reducer: partial hypotheses replace, finals are keyed by turn identity. */
export class MetaTranscriptReducer {
  private readonly turns = new Map<string, Turn>();
  private active?: string;
  audioProcessedMs = 0;
  constructor(private readonly options: TranscriptionContext) {}

  receive(payload: unknown): ProviderTranscriptionEvent[] {
    const event = metaRecord(payload);
    if (event.type === 'error') {
      if (typeof event.message === 'string' && /^Ingress audio (slower|faster) than real-time/.test(event.message)) {
        throw new SpeechRecognitionError({ code: 'speech_audio_pacing_error', category: 'transport', statusCode: 400,
          retryable: false, message: 'Meta requires continuous real-time audio, including silence. Audio arrived too slowly or too quickly; check the connection and audio source.' });
      }
      throw transcriptionFailure(502);
    }
    if (event.audioProcessedMs !== undefined) this.audioProcessedMs = Math.max(this.audioProcessedMs, milliseconds(event.audioProcessedMs) * 1000);
    if (event.type === 'speechStart') return this.start(event);
    if (event.type === 'transcript') {
      const turn = this.current();
      if (turn.final) return [];
      turn.segment.text = transcript(event.transcript);
      this.checkSize();
      return [{ type: 'transcription.partial', itemId: turn.segment.id, previousItemId: turn.previous, text: turn.segment.text }];
    }
    if (event.type === 'speaker') {
      const turn = this.current();
      if (this.options.diarization) turn.segment.speaker = transcript(event.label);
    }
    if (event.type === 'speechEnd') {
      const turn = this.require(turnId(event.turnId)); turn.ended = true;
      if (this.options.timestamps) turn.segment.endSeconds = milliseconds(event.audioProcessedMs);
    }
    if (event.type === 'speechComplete') return this.complete(event);
    return [];
  }

  result(): TranscriptionResult {
    const segments = [...this.turns.values()].map(turn => ({ ...turn.segment }));
    return { text: segments.map(segment => segment.text).filter(Boolean).join('\n'),
      ...((this.options.timestamps || this.options.diarization) && { segments }) };
  }
  assertComplete(): void {
    if ([...this.turns.values()].some(turn => !turn.final)) throw transcriptionFailure(502);
  }
  private start(event: Record<string, unknown>): ProviderTranscriptionEvent[] {
    const id = turnId(event.turnId);
    if (this.turns.has(id) || this.turns.size >= 10_000) throw metaProtocolFailure('Duplicate turn start or too many turns.');
    const previous = this.active ?? null;
    this.active = id;
    this.turns.set(id, { segment: { id, text: '', ...(this.options.timestamps && { startSeconds: milliseconds(event.audioProcessedMs) }) }, previous, final: false, ended: false });
    return [{ type: 'transcription.committed', itemId: id, previousItemId: previous }];
  }
  private complete(event: Record<string, unknown>): ProviderTranscriptionEvent[] {
    const turn = this.require(turnId(event.turnId));
    if (turn.final) return [];
    turn.segment.text = transcript(event.transcript); turn.final = true;
    if (this.options.timestamps && turn.segment.endSeconds === undefined) turn.segment.endSeconds = milliseconds(event.audioProcessedMs);
    this.checkSize();
    const { id, ...annotation } = turn.segment;
    return [{ type: 'transcription.final', itemId: id, previousItemId: turn.previous, ...annotation }];
  }
  private checkSize(): void {
    if ([...this.turns.values()].reduce((size, turn) => size + turn.segment.text.length, 0) > 4_194_304) throw transcriptionFailure(502);
  }
  private current(): Turn {
    if (!this.active) {
      throw metaProtocolFailure('Transcript or speaker arrived before a turn.');
    }
    return this.require(this.active);
  }
  private require(id: string): Turn {
    const turn = this.turns.get(id);
    if (!turn) {
      throw metaProtocolFailure('Result referred to an unopened turn.');
    }
    return turn;
  }
}
