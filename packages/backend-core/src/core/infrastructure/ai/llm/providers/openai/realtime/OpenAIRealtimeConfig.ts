import type { RealtimeModelInfo } from '../../../../../../domain/models/speech/RealtimeProviderInfo.js';

export const DEFAULT_OPENAI_REALTIME_MODEL = 'gpt-realtime-2.1';
export const DEFAULT_OPENAI_REALTIME_TRANSCRIPTION_MODEL = 'gpt-realtime-whisper';

export const openaiRealtimeModels: readonly RealtimeModelInfo[] = [
  { id: 'gpt-realtime-2.1', displayName: 'GPT-Realtime-2.1' },
] as const;

export const openaiRealtimeTranslationModels: string[] = [
  "gpt-realtime-translate",
]

export const OPENAI_REALTIME_VOICES = [
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
  "marin",
  "cedar",
] as const;
