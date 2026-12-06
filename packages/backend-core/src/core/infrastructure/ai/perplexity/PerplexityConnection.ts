import type { ConfigService } from '@gaia-framework/config';
import { configuredToolApprovalPolicy } from '../../services/runs/approval/resolveToolApprovalPolicy.js';

export function canUsePerplexityGrounding(config: ConfigService) {
  const searchTools = ['perplexity_search', 'perplexity_web_search'];

  return (
    config.getOptionalBoolean('ai.llm.providers.perplexity.enabled') === true &&
    !searchTools.some(name => configuredToolApprovalPolicy(config, name, undefined)?.mode === 'always')
  );
}

export function perplexityConnection(config: ConfigService) {
  const apiKey = config.getOptionalString('integrations.perplexity.apiKey')?.trim();
  if (!apiKey) return undefined;

  const configured =
    config.getOptionalString('integrations.perplexity.apiUrl') ?? 'https://api.perplexity.ai';
  const root = configured.replace(/\/+$/, '').replace(/\/v1$/, '');

  return {
    apiKey,
    agentUrl: root + '/v1',
    searchUrl: root + '/search',
  };
}
