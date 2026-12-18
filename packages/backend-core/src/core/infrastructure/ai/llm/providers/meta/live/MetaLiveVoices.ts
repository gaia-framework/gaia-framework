import type { RealtimeVoiceInfo } from '../../../../../../domain/models/speech/RealtimeProviderInfo.js';
import catalog from './muse-voices.json' with { type: 'json' };

// Voice IDs and accents from https://dev.meta.ai/docs/muse-realtime-voice
export const META_LIVE_VOICES: readonly RealtimeVoiceInfo[] = Object.entries(catalog).flatMap(
  ([language, voices]) => voices.map(({ id, type, tone }) => ({
    id,
    displayName: `${id[0].toUpperCase()}${id.slice(1)} · ${language}`,
    type,
    tone,
  })),
);
