import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import {
  AIExecutionFailure,
  createAIExecutionFailure,
} from '../../../../../domain/errors/AIExecutionFailure.js';
import CoreTypes from '../../../../di/types.js';

export const bedrockConfig = 'ai.llm.providers.amazon';
const foundation = z.object({
  modelId: z.string(),
  modelName: z.string(),
  providerName: z.string(),
  inputModalities: z.array(z.string()),
  outputModalities: z.array(z.string()),
  inferenceTypesSupported: z.array(z.string()),
  modelLifecycle: z.object({ status: z.string() }),
  responseStreamingSupported: z.boolean().optional(),
  inferenceAPIsSupported: z
    .object({
      converse: z.object({ sync: z.boolean(), streaming: z.boolean() }).nullish(),
    })
    .nullish(),
  converse: z
    .object({
      systemRoleSupported: z.boolean().nullish(),
      maxTokensMaximum: z.number().int().positive().nullish(),
      userImageTypesSupported: z.array(z.string()).nullish(),
    })
    .nullish(),
});
const profile = z.object({
  inferenceProfileId: z.string(),
  inferenceProfileName: z.string(),
  status: z.string(),
  models: z.array(z.object({ modelArn: z.string() })),
});

type Foundation = z.infer<typeof foundation>;

type Profile = z.infer<typeof profile>;

export interface BedrockModel extends LLMInfo {
  imageFormats: readonly string[];
}

// Older ListFoundationModels responses omit Converse limits. Use exact Bedrock
// model cards, since output limits can differ from the direct provider.
const millionContext = { maxContextLength: 1_000_000, maxOutputTokens: 128_000 };
const claude45 = { maxContextLength: 200_000, maxOutputTokens: 64_000 };
const modelLimits = new Map([
  ['anthropic.claude-fable-5-2', millionContext],
  ['anthropic.claude-fable-5-1', millionContext],
  ['anthropic.claude-fable-5', millionContext],
  ['anthropic.claude-opus-5-5', millionContext],
  ['anthropic.claude-sonnet-5-5', millionContext],
  ['anthropic.claude-haiku-5-5', millionContext],
  ['anthropic.claude-opus-5', millionContext],
  ['anthropic.claude-sonnet-5', millionContext],
  ['anthropic.claude-opus-4-8', millionContext],
  ['anthropic.claude-opus-4-7', millionContext],
  ['anthropic.claude-opus-4-6-v1', millionContext],
  ['anthropic.claude-sonnet-4-6', { maxContextLength: 1_000_000, maxOutputTokens: 64_000 }],
  ['anthropic.claude-opus-4-5-20251101-v1:0', claude45],
  ['anthropic.claude-sonnet-4-5-20250929-v1:0', claude45],
  ['anthropic.claude-haiku-4-5-20251001-v1:0', claude45],
  ['amazon.nova-2-lite-v1:0', { maxContextLength: 1_000_000, maxOutputTokens: 64_000 }],
]);

function supportsChat(model: Foundation): boolean {
  if (
    model.modelLifecycle.status !== 'ACTIVE' ||
    !model.inputModalities.includes('TEXT') ||
    !model.outputModalities.includes('TEXT')
  )
    return false;
  if (model.inferenceAPIsSupported) {
    const converse = model.inferenceAPIsSupported.converse;
    return converse?.sync === true && converse.streaming;
  }

  // Older control-plane responses omit API capabilities. Only infer known Converse families.
  return (
    model.responseStreamingSupported === true &&
    /^(?:anthropic\.claude-(?!mythos-5$)|amazon\.(?:ergo-|nova-(?:2-lite|micro|lite|pro)))/.test(
      model.modelId,
    )
  );
}

function modelInfo(row: Foundation, route: string, displayName: string): BedrockModel {
  const imageFormats = row.converse?.userImageTypesSupported ?? [];
  const limits = modelLimits.get(row.modelId);
  const maxOutputTokens = row.converse?.maxTokensMaximum ?? limits?.maxOutputTokens;

  return {
    id: 'amazon/' + route,
    provider: 'Amazon Bedrock',
    providerModel: route,
    displayName,
    type: 'llm',
    supportsTools: /^(?:anthropic\.claude-|amazon\.(?:ergo-|nova-))/.test(row.modelId),
    supportsInstructions: row.converse?.systemRoleSupported ?? true,
    inputModalities: imageFormats.length ? ['text', 'image'] : ['text'],
    outputModalities: ['text'],
    maxContextLength: limits?.maxContextLength,
    maxOutputTokens,
    imageFormats,
    // Legacy routes such as Nova v1 can reject the general 8K fallback.
    ...(!maxOutputTokens && { defaultSettings: { maxTokens: 4_096 } }),
  };
}

export function catalogModels(foundations: Foundation[], profiles: Profile[]): BedrockModel[] {
  const rows = new Map(foundations.filter(supportsChat).map((row) => [row.modelId, row]));
  const models = new Map<string, BedrockModel>();

  for (const row of rows.values()) {
    if (row.inferenceTypesSupported.includes('ON_DEMAND'))
      models.set(row.modelId, modelInfo(row, row.modelId, row.modelName));
  }

  for (const route of profiles) {
    if (route.status !== 'ACTIVE') continue;

    const modelId = route.models[0]?.modelArn.split('/').pop();
    const row = modelId && rows.get(modelId);
    if (row)
      models.set(
        route.inferenceProfileId,
        modelInfo(row, route.inferenceProfileId, route.inferenceProfileName),
      );
  }

  return [...models.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

@injectable()
export class BedrockCatalog {
  private cached?: { models: BedrockModel[]; expires: number };
  private pending?: Promise<BedrockModel[]>;

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  async getModels(): Promise<BedrockModel[]> {
    if (!this.config.getOptionalBoolean(bedrockConfig + '.enabled')) return [];
    if (this.cached && Date.now() < this.cached.expires) return this.cached.models;

    this.pending ??= this.refresh().finally(() => {
      this.pending = undefined;
    });

    return this.pending;
  }

  private async refresh() {
    try {
      const [raw, profiles] = await Promise.all([this.read('/foundation-models'), this.profiles()]);
      const { modelSummaries } = z.object({ modelSummaries: z.array(z.unknown()) }).parse(raw);
      const rows = modelSummaries.flatMap((value) => {
        const result = foundation.safeParse(value);
        return result.success ? [result.data] : [];
      });
      const models = catalogModels(rows, profiles);
      this.cached = { models, expires: Date.now() + 300_000 };

      return models;
    } catch (error) {
      if (error instanceof AIExecutionFailure && !error.retryable) {
        this.cached = undefined;
        throw error;
      }
      if (!this.cached) throw createAIExecutionFailure('provider_unavailable');

      this.cached.expires = Date.now() + 30_000;

      return this.cached.models;
    }
  }

  private async profiles(): Promise<Profile[]> {
    const rows: Profile[] = [];
    const query = new URLSearchParams({ typeEquals: 'SYSTEM_DEFINED' });
    const seen = new Set<string>();
    let token: string | null | undefined;

    do {
      const data = z
        .object({ inferenceProfileSummaries: z.array(profile), nextToken: z.string().nullish() })
        .parse(await this.read('/inference-profiles?' + query));
      rows.push(...data.inferenceProfileSummaries);
      token = data.nextToken;
      if (token) {
        if (seen.has(token)) throw createAIExecutionFailure('provider_unavailable');

        seen.add(token);
        query.set('nextToken', token);
      }
    } while (token);

    return rows;
  }

  private async read(path: string): Promise<unknown> {
    const region = this.config.getString(bedrockConfig + '.region');
    const suffix = region.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com';

    const response = await fetch('https://bedrock.' + region + '.' + suffix + path, {
      headers: { Authorization: 'Bearer ' + this.config.getString(bedrockConfig + '.apiKey') },
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    if (response.ok) return response.json();

    if (response.status === 403) {
      // Bedrock also uses AccessDeniedException for an invalid bearer key.
      const body: unknown = await response.json().catch(() => null);
      const rejectedKey = z.string().startsWith('Authentication failed:');
      const authenticationFailed = z.union([
        z.object({ Message: rejectedKey }),
        z.object({ message: rejectedKey }),
      ]).safeParse(body).success;
      throw createAIExecutionFailure(authenticationFailed ? 'provider_authentication_failed' : 'provider_access_denied');
    }

    await response.body?.cancel();
    if (response.status === 401) throw createAIExecutionFailure('provider_authentication_failed');

    throw createAIExecutionFailure('provider_unavailable');
  }
}
