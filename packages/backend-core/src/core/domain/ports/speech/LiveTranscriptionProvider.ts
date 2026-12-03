import { LiveTranscriptionConfiguration, LiveTranscriptionEvent, TranscriptionCapabilities, TranscriptionProviderCapability } from '../../models/speech/Transcription.js';

export type ProviderTranscriptionEvent = LiveTranscriptionEvent extends infer Event
  ? Event extends LiveTranscriptionEvent ? Omit<Event, 'sessionId' | 'sequence'> : never : never;

export interface LiveTranscriptionSession {
  append(audio: Uint8Array): void;
  commit(): void;
  stop(): Promise<void>;
  cancel(): void;
}

export interface LiveTranscriptionProvider {
  capability(): TranscriptionProviderCapability;
  limits(): TranscriptionCapabilities['limits'];
  connect(config: LiveTranscriptionConfiguration, signal: AbortSignal, emit: (event: ProviderTranscriptionEvent) => void): Promise<LiveTranscriptionSession>;
}
