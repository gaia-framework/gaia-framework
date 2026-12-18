import type { ConfigService } from '@gaia-framework/config';
import { GOOGLE_REALTIME_VOICES } from '../realtime/GoogleRealtimeConfig.js';

export const GOOGLE_LIVE_MODELS = ['gemini-live-1', 'gemini-live-duplex-1'] as const;
export type GoogleLiveModel = typeof GOOGLE_LIVE_MODELS[number];

export const GOOGLE_LIVE_VOICES = [
  { id: 'Fola', displayName: 'Fola' },
  ...GOOGLE_REALTIME_VOICES,
];

export function isGoogleLiveModel(model: string): model is GoogleLiveModel {
  return GOOGLE_LIVE_MODELS.some(id => id === model);
}

export function googleLiveKey(config: ConfigService): string | undefined {
  if (!config.getOptionalBoolean('ai.speech.live.google.enabled')) return undefined;

  return config.getOptionalString('ai.llm.providers.google.apiKey')?.trim() || undefined;
}

export function googleVideoEnabled(config: ConfigService): boolean {
  return config.getOptionalBoolean('ai.speech.live.google.videoEnabled') ?? true;
}
