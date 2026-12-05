import type { ConfigService } from '@gaia-framework/config';
import { canUsePerplexityGrounding } from '../../ai/perplexity/PerplexityConnection.js';
import type { SupportedTool } from '../../../domain/models/tools/SupportedTool.js';

/** The existing public built-in tool catalog, shared by discovery and selection validation. */
export function providerToolCatalog(config?: ConfigService): SupportedTool[] {
  return [
    {
      id: 'openai',
      description: 'OpenAI built-in tools',
      provider: 'openai',
      functions: [
        { name: 'code_interpreter', description: 'Run Python code and analyze data.', parameters: {} },
        { name: 'web_search_preview', description: 'Search the web for up-to-date information.', parameters: {} },
        { name: 'computer_use_preview', description: 'Preview computer use capabilities.', parameters: {} },
      ]
    },
    ...(config && canUsePerplexityGrounding(config) ? [{
      id: 'perplexity-agent', provider: 'perplexity', description: 'Perplexity Agent tools',
      functions: [{ name: 'perplexity_web_search', description: 'Ground this Perplexity answer in web sources.', parameters: {} }],
    }] : []),
  ];
}
