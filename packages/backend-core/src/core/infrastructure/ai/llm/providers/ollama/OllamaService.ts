import { inject, injectable } from "inversify";
import type { LLMInfo, ModelModality } from "../../../../../domain/models/llms/LLMInfo.js";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import type { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../di/types.js";
import type { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import type { ImageUtilityService } from "../../../../services/media/ImageUtilityService.js";
import type { LocalLLMChatAdapter } from "../local/LocalLLMChatProviderService.js";
import { OllamaNativeChatClient } from "./OllamaNativeChatClient.js";
import { isAccountedModelRequest } from '../../execution/ModelRequestPolicy.js';
import type {
  ChatCompletion,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions.js";
import type {
  OpenAICompatibleChatCompletionChunk,
} from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";

interface OllamaTag {
  name: string;
  model?: string;
}

interface OllamaTagsResponse {
  models?: OllamaTag[];
}

interface OllamaRunningModel {
  name: string;
  context_length?: number;
}

interface OllamaPsResponse {
  models?: OllamaRunningModel[];
}

interface OllamaShowResponse {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
}

const MODEL_DISCOVERY_CONCURRENCY = 4;

@injectable()
export class OllamaService implements LocalLLMChatAdapter {
  readonly providerId = "ollama";
  private readonly baseUrl: string;
  private readonly authToken?: string;
  private readonly defaultContextLength: number;
  private readonly chatClient: OllamaNativeChatClient;

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.ToolProcessor)
    toolProcessor: ToolProcessor,
    @inject(CoreTypes.ImageUilityService)
    imageUtilityService: ImageUtilityService,
  ) {
    this.baseUrl = normalizeBaseUrl(
      configService.getString("ai.llm.providers.ollama.baseUrl"),
    );
    this.authToken = configService
      .getOptionalString("ai.llm.providers.ollama.authToken")
      ?.trim() || undefined;
    this.defaultContextLength = configService.getNumber(
      "ai.llm.providers.ollama.defaultContextLength",
    );
    this.chatClient = new OllamaNativeChatClient(
      {
        baseUrl: this.baseUrl,
        authToken: this.authToken,
        requestTimeoutMs: configService.getNumber(
          "ai.llm.providers.ollama.requestTimeoutMs",
        ),
        maximumRetries: configService.getNumber(
          "ai.llm.providers.ollama.maximumRetries",
        ),
      },
      toolProcessor,
      imageUtilityService,
      loggerService,
    );
  }

  async getModels(filter?: string): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean("ai.llm.providers.ollama.enabled")) {
      return [];
    }
    try {
      const [tags, running] = await Promise.all([
        this.request<OllamaTagsResponse>("/api/tags"),
        this.request<OllamaPsResponse>("/api/ps"),
      ]);
      const runningByName = new Map(
        (running.models ?? []).map((model) => [model.name, model]),
      );
      const requested = filter?.trim().toLowerCase();
      const tagsToMap = (tags.models ?? []).filter(
        (tag) => !requested || tag.name.toLowerCase().includes(requested),
      );
      let failedEnrichments = 0;
      const models = await mapWithConcurrency(
        tagsToMap,
        MODEL_DISCOVERY_CONCURRENCY,
        async (tag) => {
          try {
            const shown = await this.request<OllamaShowResponse>("/api/show", {
              method: "POST",
              body: JSON.stringify({ model: tag.name }),
            });
            return this.mapModel(tag, shown, runningByName.get(tag.name));
          } catch {
            failedEnrichments += 1;
            return this.mapModel(tag, {}, runningByName.get(tag.name));
          }
        },
      );
      if (failedEnrichments > 0) {
        this.loggerService.warn(
          `Ollama model capability enrichment failed count=${failedEnrichments}`,
        );
      }
      return models;
    } catch (error) {
      this.loggerService.warn(
        `Ollama model discovery failed category=${categorizeDiscoveryError(error)}`,
      );
      return [];
    }
  }

  async getModelInfo(model: string): Promise<LLMInfo> {
    const modelName = model.startsWith("ollama/") ? model.slice("ollama/".length) : "";
    if (!modelName) throw new Error("Invalid Ollama model identifier");
    const [tags, running] = await Promise.all([
      this.request<OllamaTagsResponse>("/api/tags"),
      this.request<OllamaPsResponse>("/api/ps"),
    ]);
    const tag = (tags.models ?? []).find((candidate) => candidate.name === modelName);
    if (!tag) throw new Error("Ollama model is not installed");
    const shown = await this.request<OllamaShowResponse>("/api/show", {
      method: "POST",
      body: JSON.stringify({ model: modelName }),
    });
    return this.mapModel(
      tag,
      shown,
      (running.models ?? []).find((candidate) => candidate.name === modelName),
    );
  }

  async isValidModel(model: string): Promise<boolean> {
    return (await this.getModels()).some((candidate) => candidate.id === model);
  }

  async validateRequest(
    modelInfo: LLMInfo,
    options: LLMResponseOptions,
  ): Promise<void> {
    const hasImages = options.messages.some((message) =>
      message.content.some((item) => item.type === "image"),
    );
    if (hasImages && !modelInfo.inputModalities?.includes("image")) {
      throw new Error(`Selected Ollama model does not support image input`);
    }
    if (
      this.chatClient.resolvedToolCount(options.tools) > 0
      && modelInfo.supportsTools !== true
    ) {
      throw new Error(`Selected Ollama model does not support tools`);
    }
    if (
      (options.settings?.frequencyPenalty ?? 0) !== 0
      || (options.settings?.presencePenalty ?? 0) !== 0
    ) {
      throw new Error(
        "Ollama native chat does not support frequency or presence penalties",
      );
    }
  }

  complete(
    messages: readonly ChatCompletionMessageParam[],
    modelInfo: LLMInfo,
    options: LLMResponseOptions,
  ): Promise<ChatCompletion> {
    return this.chatClient.complete({
      disableRetries: isAccountedModelRequest(options.toolExecutionContext),
      messages,
      providerModel: requireProviderModel(modelInfo),
      tools: options.tools,
      settings: withDefaults(options, modelInfo),
      outputFormat: options.outputFormat,
      requireCompleteOutput: options.requireCompleteOutput,
      abortSignal: options.abortSignal,
    });
  }

  stream(
    messages: readonly ChatCompletionMessageParam[],
    modelInfo: LLMInfo,
    options: LLMResponseOptions,
  ): Promise<AsyncIterable<OpenAICompatibleChatCompletionChunk>> {
    return this.chatClient.stream({
      disableRetries: isAccountedModelRequest(options.toolExecutionContext),
      messages,
      providerModel: requireProviderModel(modelInfo),
      tools: options.tools,
      settings: withDefaults(options, modelInfo),
      outputFormat: options.outputFormat,
      requireCompleteOutput: options.requireCompleteOutput,
      abortSignal: options.abortSignal,
    });
  }

  private mapModel(
    tag: OllamaTag,
    shown: OllamaShowResponse,
    running?: OllamaRunningModel,
  ): LLMInfo {
    const capabilities = new Set(shown.capabilities ?? []);
    const theoreticalContext = readContextLength(shown.model_info);
    const effectiveContext = running?.context_length
      ?? Math.min(theoreticalContext ?? this.defaultContextLength, this.defaultContextLength);
    // Only advertise inputs the GAIA Ollama chat adapter can serialize.
    const inputModalities: ModelModality[] = [
      "text",
      ...(capabilities.has("vision") ? ["image" as const] : []),
    ];
    return {
      id: `ollama/${tag.name}`,
      provider: "ollama",
      providerModel: tag.model ?? tag.name,
      displayName: tag.name,
      type: "llm",
      supportsTools: capabilities.has("tools"),
      supportsReasoning: capabilities.has("thinking"),
      supportsInstructions: true,
      maxContextLength: effectiveContext,
      inputModalities,
      outputModalities: ["text"],
      defaultSettings: {
        temperature: 0.7,
        maxTokens: Math.min(2_048, Math.max(1, Math.floor(effectiveContext / 2))),
      },
    };
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    if (init.body) headers.set("Content-Type", "application/json");
    if (this.authToken) headers.set("Authorization", `Bearer ${this.authToken}`);
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(
        this.configService.getNumber("ai.llm.providers.ollama.requestTimeoutMs"),
      ),
    });
    if (!response.ok) {
      await cancelResponseBody(response);
      throw new Error(`Ollama discovery HTTP ${response.status}`);
    }
    return response.json() as Promise<T>;
  }
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Preserve the discovery failure; cleanup must never replace it.
  }
}

function readContextLength(modelInfo?: Record<string, unknown>): number | undefined {
  if (!modelInfo) return undefined;
  const entry = Object.entries(modelInfo).find(([key, value]) =>
    key.endsWith(".context_length") && typeof value === "number",
  );
  return entry?.[1] as number | undefined;
}

function requireProviderModel(modelInfo: LLMInfo): string {
  if (!modelInfo.providerModel) throw new Error("Ollama model mapping is incomplete");
  return modelInfo.providerModel;
}

function withDefaults(options: LLMResponseOptions, modelInfo: LLMInfo) {
  return { ...modelInfo.defaultSettings, ...options.settings };
}

function normalizeBaseUrl(value: string): string {
  let normalized = value.trim();
  while (normalized.endsWith("/")) normalized = normalized.slice(0, -1);
  return normalized;
}

function categorizeDiscoveryError(error: unknown): string {
  if (error instanceof Error && error.name.includes("Timeout")) return "timeout";
  return "unavailable";
}

async function mapWithConcurrency<T, TResult>(
  values: readonly T[],
  maximumConcurrency: number,
  map: (value: T) => Promise<TResult>,
): Promise<TResult[]> {
  const results = new Array<TResult>(values.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await map(values[index]);
    }
  };
  const workerCount = Math.min(maximumConcurrency, values.length);
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}
