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

const recencyPeriods = ['hour', 'day', 'week', 'month', 'year'] as const;
const domainFilterLimit = 200;
const domainFilterEntry = z.string().trim().min(1).max(253).refine(value => {
  const rule = value.replace(/^-/, '');
  if (/^\.[a-z][a-z0-9-]*$/i.test(rule)) return true;

  const [host] = rule.split('/');
  const labels = host.split('.');
  return !/[\s?#]/.test(rule) && !/^www\./i.test(host) && labels.length > 1 &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}, 'Use a domain, domain/path, or .tld without a URL scheme. Prefix an exclusion with -.');

const argsSchema = z
  .object({
    query: z.string().trim().min(1).max(400),
    max_results: z.number().int().min(1).max(10).default(5),
    search_domain_filter: z.array(domainFilterEntry).min(1).max(domainFilterLimit).optional(),
    search_recency_filter: z.enum(recencyPeriods).optional(),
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
        search_domain_filter: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: domainFilterLimit,
          description: 'Limit sources to these domains, paths or top-level domains. Prefix exclusions with - (e.g. -reddit.com).',
        },
        search_recency_filter: {
          type: 'string',
          enum: [...recencyPeriods],
          description: 'Limit results by publication time, relative to now.',
        },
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
