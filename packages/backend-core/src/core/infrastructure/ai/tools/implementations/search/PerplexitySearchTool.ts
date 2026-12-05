import { inject, injectable } from 'inversify';
import { z } from 'zod';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../di/types.js';
import { defineFunctionToolSchemas } from '../../../../../domain/models/tools/schemas/FunctionToolSchema.js';
import { normalizePublicWebUrl } from '../../../../../domain/services/web/retrieval/WebCapturePolicy.js';
import { perplexityConnection } from '../../../perplexity/PerplexityConnection.js';
import { BaseTool } from '../../base/BaseTool.js';
import type { ToolFunctionSpec } from '../../base/ToolSpec.js';
import { postWebProviderJson, WebProviderError } from '../web/WebProviderHttp.js';

const argsSchema = z
  .object({
    query: z.string().trim().min(1).max(400),
    max_results: z.number().int().min(1).max(10).default(5),
  })
  .strict();

const resultsSchema = z.object({
  results: z
    .array(
      z.object({
        title: z.string(),
        url: z.string(),
        snippet: z.string(),
        date: z.string().nullish(),
        last_updated: z.string().nullish(),
      }),
    )
    .max(100),
});

const schemas = defineFunctionToolSchemas({
  perplexity_search: {
    name: 'perplexity_search',
    description: 'Search the web for ranked pages and relevant excerpts using Perplexity.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Web search query, up to 400 characters.' },
        max_results: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: 'Maximum results (default 5).',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
});

@injectable()
export class PerplexitySearchTool extends BaseTool {
  readonly id = 'perplexity';
  readonly description = 'Search the web with Perplexity';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {
    super();
  }

  getEnabledOverride(): boolean {
    return (
      this.config.getOptionalBoolean('tools.capabilities.perplexity.enabled') === true &&
      Boolean(perplexityConnection(this.config))
    );
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: schemas.perplexity_search,
        handler: async (args, _user, _conversation, context) => {
          const connection = perplexityConnection(this.config);
          if (!connection) throw new WebProviderError('web_provider_not_configured');

          const input = argsSchema.parse(args);
          const raw = await postWebProviderJson(
            connection.searchUrl,
            connection.apiKey,
            input,
            30_000,
            context?.abortSignal,
          );

          return { results: parsePerplexitySearch(raw, input.max_results) };
        },
      },
    ];
  }
}

export function parsePerplexitySearch(payload: unknown, limit: number) {
  const parsed = resultsSchema.safeParse(payload);
  if (!parsed.success) throw new WebProviderError('web_provider_invalid_response');

  const seen = new Set<string>();
  return parsed.data.results
    .flatMap(row => {
      let url: string;
      try {
        url = normalizePublicWebUrl(row.url);
      } catch {
        return [];
      }

      if (seen.has(url)) return [];
      seen.add(url);

      return [
        {
          url,
          title: row.title.slice(0, 300),
          snippet: row.snippet.slice(0, 2000),
          date: row.date ?? undefined,
          last_updated: row.last_updated ?? undefined,
        },
      ];
    })
    .slice(0, limit);
}
