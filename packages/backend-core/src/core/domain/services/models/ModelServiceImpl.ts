import { inject, injectable, multiInject } from "inversify";
import { LLMInfo } from "../../models/llms/LLMInfo.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { discoverProviderModels } from "./ProviderCatalog.js";
import { estimateModelContextWindow, resolveModelRequestSettings, type ModelService } from "./ModelService.js";
import { ConfigService } from "@gaia-framework/config";
import { getRoutableProviderModels } from '../runs/ProviderRunTurn.js';
import { LLMProvider } from "../../ports/ai/llm/LLMProvider.js";
import type { LLMSettings } from "../../models/llms/LLMSettings.js";
import { AppError } from "../../../../shared/types/errorTypes.js";

const MODEL_CATALOG_TTL_MS = 300_000;

interface ModelCatalogCacheEntry {
  models: LLMInfo[];
  expiresAt: number;
}

const explicitHostedRoutes = [
  'abliteration/', 'alibaba/', 'amazon/', 'huggingface/', 'empero/', 'minimax/', 'ollama-cloud/',
  'opencode/', 'perplexity/', 'requesty/', 'silkcompute/', 'togetherai/', 'zai/',
];
const isExplicitHostedRoute = (model: string) => explicitHostedRoutes.some(prefix => model.startsWith(prefix));

// Scheduled tasks can retain former chat IDs. Never route their payload to a
// different deployment just because those entries moved out of chat.
const retiredChatModels = new Set([
  "openai/gpt-4o-audio-preview",
  "openai/gpt-4o-mini-audio-preview",
  "openai/gpt-4o-transcribe",
  "openai/gpt-4o-mini-transcribe",
]);

function requiresExactModel(model: string, defaultModel: string): boolean {
  const wouldSendLocalModelToCloud = isExplicitHostedRoute(defaultModel)
    && (model.startsWith("lmstudio/") || model.startsWith("foundry-local/"));

  return retiredChatModels.has(model) || model.startsWith("ollama/") || isExplicitHostedRoute(model) || wouldSendLocalModelToCloud;
}

@injectable()
export default class ModelServiceImpl implements ModelService {
  private readonly defaultModel: string;
  readonly fallbackOutputTokens?: number;
  private modelCatalogCache?: ModelCatalogCacheEntry;
  private modelCatalogRefresh?: Promise<LLMInfo[]>;
  private readonly selectedProviderCatalogs = new Map<LLMProvider, ModelCatalogCacheEntry>();
  private readonly selectedProviderRefreshes = new Map<LLMProvider, Promise<LLMInfo[]>>();
  private readonly warnedMissingContextModels = new Set<string>();

  constructor(
    @multiInject(CoreTypes.LLMProvider) private readonly languageModelServices: LLMProvider[],
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.defaultModel = this.configService.getString('defaultModel');
    this.fallbackOutputTokens = this.configService.getOptionalNumber?.('ai.llm.options.fallbackOutputTokens');
  }

  async getModels(): Promise<LLMInfo[]> {
    const now = Date.now();

    if (this.modelCatalogCache && this.modelCatalogCache.expiresAt > now) {
      return this.modelCatalogCache.models;
    }

    // Concurrent validation shares only an identical in-flight catalog load.
    // TTL, provider isolation and the catalog contents are unchanged.
    if (!this.modelCatalogRefresh) {
      this.modelCatalogRefresh = this.refreshModelCatalog(now).finally(() => {
        this.modelCatalogRefresh = undefined;
      });
    }

    return this.modelCatalogRefresh;
  }

  private async refreshModelCatalog(now: number): Promise<LLMInfo[]> {
    const { models, complete } = await discoverProviderModels(
      this.languageModelServices,
      getRoutableProviderModels,
      this.loggerService,
    );
    // A partial catalog must not hide a recovered provider during validation.
    if (complete) {
      this.modelCatalogCache = { models, expiresAt: now + MODEL_CATALOG_TTL_MS };
    }

    return models;
  }

  async isValidModel(model: string): Promise<boolean> {
    const models = await this.getModelsForSelection(model);

    return models.some(obj => obj.id === model);
  }

  async getModelInfo(model: string): Promise<LLMInfo | undefined> {
    const entry = (await this.getModelsForSelection(model)).find(candidate => candidate.id === model);
    const provider = this.findProviderForModel(model);
    if (!entry || !provider?.getModelDetails) return entry;

    const details = await provider.getModelDetails(model);
    return {
      ...entry,
      maxContextLength: details.maxContextLength ?? entry.maxContextLength,
      maxOutputTokens: details.maxOutputTokens ?? entry.maxOutputTokens,
      defaultSettings: details.defaultSettings ?? entry.defaultSettings,
      supportedReasoningEfforts: details.supportedReasoningEfforts ?? entry.supportedReasoningEfforts,
    };
  }

  async validateSettings(model: string, settings?: LLMSettings): Promise<void> {
    await this.findProviderForModel(model)?.validateSettings?.(model, settings);
  }

  async resolveModel(model?: string | null): Promise<string> {
    const defaultModel = this.getDefaultModel();
    if (model) {
      if (await this.canResolveModel(model)) {
        this.loggerService.info(`Using provided model for request: ${model}`);
        return model;
      }

      if (requiresExactModel(model, defaultModel)) {
        throw new AppError(422, `Selected model is unavailable: ${model}`, { code: "run_model_unavailable" });
      }
    }

    if (retiredChatModels.has(defaultModel) && !await this.canResolveModel(defaultModel)) {
      throw new AppError(422, `Selected model is unavailable: ${defaultModel}`, { code: "run_model_unavailable" });
    }

    this.loggerService.info(`Using default model for request: ${defaultModel}`);
    return defaultModel;
  }

  private async canResolveModel(model: string): Promise<boolean> {
    if (this.modelCatalogCache && this.modelCatalogCache.expiresAt > Date.now()) {
      return this.modelCatalogCache.models.some(item => item.id === model);
    }
    if (!this.getProviderQualifier(model)) return this.isValidModel(model);
    return await this.findProviderForModel(model)?.isValidModel(model) ?? false;
  }

  async getMaxTokensForModel(
    model: string,
    requestedMaxOutputTokens?: number,
    contextWindowTokens?: number,
    automaticSettings?: LLMSettings,
  ): Promise<number> {
    const modelInfo = await this.getModelInfo(model);

    if (!modelInfo) {
      throw new Error(`Model ${model} not found`);
    }

    const maxContextLength = contextWindowTokens === undefined
      ? modelInfo.maxContextLength ?? this.getUnknownModelContextLength(modelInfo)
      : Math.min(contextWindowTokens, modelInfo.maxContextLength ?? contextWindowTokens);

    const { maxTokens: configuredMaxOutputTokens } = resolveModelRequestSettings(
      this.findProviderForModel(model), model, modelInfo,
      { ...automaticSettings, maxTokens: automaticSettings?.maxTokens ?? requestedMaxOutputTokens },
      { contextWindowTokens: maxContextLength, fallbackOutputTokens: this.fallbackOutputTokens },
    );

    const maxTokensForInput = Math.min(
      maxContextLength - configuredMaxOutputTokens,
      modelInfo.maxInputTokens ?? maxContextLength,
    );

    if (maxTokensForInput <= 0) {
      throw new Error(`Configured output tokens exceed or match total context window.`);
    }

    return maxTokensForInput;
  }

  private getModelsForSelection(model: string): Promise<LLMInfo[]> {
    const now = Date.now();
    if (this.modelCatalogCache && this.modelCatalogCache.expiresAt > now)
      return Promise.resolve(this.modelCatalogCache.models);

    const provider = this.findProviderForModel(model);
    if (!provider)
      return this.getModels();

    const cached = this.selectedProviderCatalogs.get(provider);
    if (cached && cached.expiresAt > now)
      return Promise.resolve(cached.models);

    let refresh = this.selectedProviderRefreshes.get(provider);
    if (!refresh) {
      refresh = this.loadSelectedProvider(provider, now).finally(() => {
        this.selectedProviderRefreshes.delete(provider);
      });
      this.selectedProviderRefreshes.set(provider, refresh);
    }
    return refresh;
  }

  private async loadSelectedProvider(provider: LLMProvider, now: number): Promise<LLMInfo[]> {
    try {
      const models = await getRoutableProviderModels(provider);
      this.selectedProviderCatalogs.set(provider, { models, expiresAt: now + MODEL_CATALOG_TTL_MS });
      return models;
    } catch {
      this.loggerService.warn('Model catalog provider is unavailable', { provider: provider.id });
      return [];
    }
  }

  getDefaultModel(): string {
    return this.defaultModel;
  }

  private getUnknownModelContextLength(modelInfo: LLMInfo): number {
    const fallback = estimateModelContextWindow(this.findProviderForModel(modelInfo.id), modelInfo.id);

    if (!this.warnedMissingContextModels.has(modelInfo.id)) {
      this.warnedMissingContextModels.add(modelInfo.id);
      this.loggerService.warn(
        "Model catalog entry is missing context metadata; using conservative fallback",
        {
          model: modelInfo.id,
          provider: modelInfo.provider,
          fallbackContextLength: fallback,
        },
      );
    }

    return fallback;
  }

  private findProviderForModel(model: string): LLMProvider | undefined {
    const providerQualifier = this.getProviderQualifier(model);

    if (!providerQualifier) {
      return undefined;
    }

    return this.languageModelServices.find((provider) => provider.id === providerQualifier);
  }

  private getProviderQualifier(model: string): string | undefined {
    const separatorIndex = model.indexOf('/');

    if (separatorIndex <= 0) {
      return undefined;
    }

    return model.slice(0, separatorIndex);
  }
}
