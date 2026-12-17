import type { ConfigService } from '@gaia-framework/config';
import { OPENAI_LIVE_MODEL } from '../../openai/live/OpenAILiveConfig.js';

// Keep the provider discriminator across the API-to-worker boundary. Both resources
// can serve the same model and only the worker needs the private deployment name.
export const AZURE_LIVE_ID = `azure:${OPENAI_LIVE_MODEL}` as const;

export function azureLiveConfig(config: ConfigService) {
  if (!config.getOptionalBoolean('ai.speech.live.enabled')
    || config.getOptionalBoolean('voiceMedia.primaryWebSocketRollback')) return;

  const endpoint = config.getOptionalString('ai.speech.live.azure.endpoint')?.trim();
  const apiKey = config.getOptionalString('ai.speech.live.azure.apiKey')?.trim();
  const deployment = config.getOptionalString('ai.speech.live.azure.deployment')?.trim();
  if (!endpoint || !apiKey || !deployment || !/^[a-z0-9][a-z0-9._-]*$/i.test(deployment)) return;

  const url = URL.parse(endpoint);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port
    || !/^[a-z0-9-]+\.openai\.azure\.com$/i.test(url.hostname)
    || !['/', '/openai/v1', '/openai/v1/'].includes(url.pathname)) return;

  return { deployment, apiKey, baseURL: url.origin + '/openai/v1' };
}
