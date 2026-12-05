import type { ConfigService } from '@gaia-framework/config';

export type AlibabaCapability = 'llm' | 'images' | 'videos';

export function alibabaWorkspace(config: ConfigService, capability: AlibabaCapability) {
  const path = `ai.${capability}.providers.alibaba`;
  if (!config.getOptionalBoolean(path + '.enabled')) return undefined;

  const apiKey = config.getOptionalString(path + '.apiKey')?.trim();
  const value = config.getOptionalString(path + '.baseUrl')?.trim();
  if (!apiKey || !value) return undefined;

  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname.replace(/\/$/, '') !== '/compatible-mode/v1') {
    throw new Error('Alibaba Cloud requires the HTTPS OpenAI Compatible Endpoint ending in /compatible-mode/v1.');
  }

  return { apiKey, baseURL: url.origin + '/compatible-mode/v1', dashScopeURL: url.origin + '/api/v1' };
}
