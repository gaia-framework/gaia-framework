import type { ConfigService } from '@gaia-framework/config';

export { META_LIVE_VOICES } from './MetaLiveVoices.js';

export const META_LIVE_MODEL = 'muse-realtime-voice-1.0';

export interface MetaLiveOptions {
  endpointingDelayMs: number;
  maxOutputTokens?: number;
  responsesModel: string;
  reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export function metaLiveKey(config: ConfigService): string | undefined {
  if (!config.getOptionalBoolean('ai.speech.live.meta.enabled')) return undefined;

  return config.getOptionalString('ai.llm.providers.meta.apiKey')?.trim() || undefined;
}

export function metaLiveOptions(config: ConfigService): MetaLiveOptions {
  const maxOutputTokens = config.getOptionalNumber('ai.speech.live.meta.maxOutputTokens');

  return {
    endpointingDelayMs: config.getOptionalNumber('ai.speech.live.meta.endpointingDelayMs') ?? 600,
    ...(maxOutputTokens !== undefined && { maxOutputTokens }),
    responsesModel: config.getOptionalString('ai.speech.live.meta.responsesModel') ?? 'muse-ember-1.1',
    reasoningEffort: config.getOptional<MetaLiveOptions['reasoningEffort']>('ai.speech.live.meta.reasoningEffort') ?? 'low',
  };
}
