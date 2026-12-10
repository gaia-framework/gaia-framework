import type { ConfigService } from '@gaia-framework/config';

export const FAMILIAR_LIVE_MODEL = 'familiar-1';
export const FAMILIAR_LIVE_VOICES = ['leo', 'mia', 'zoe'] as const;
export const FAMILIAR_LIVE_BASE_URL = 'https://api.familiar.io/v1';

export function familiarLiveEnabled(config: ConfigService): boolean {
  return config.getOptionalBoolean('ai.speech.live.familiar.enabled') === true;
}
