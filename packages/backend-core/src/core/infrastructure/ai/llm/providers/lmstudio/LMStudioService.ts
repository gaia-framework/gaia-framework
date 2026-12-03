import { inject, injectable } from "inversify";
import type { LLMInfo, ModelModality } from "../../../../../domain/models/llms/LLMInfo.js";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import type { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../di/types.js";
import type { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import type { LocalLLMChatAdapter } from "../local/LocalLLMChatProviderService.js";
import { LMStudioResponsesClient } from "./LMStudioResponsesClient.js";
import { isAccountedModelRequest } from '../../execution/ModelRequestPolicy.js';
import type {
  ChatCompletion,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions.js";
import type {
  OpenAICompatibleChatCompletionChunk,
} from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";

interface LMStudioLoadedInstance {
  config?: {
    context_length?: number;
  };
}

interface LMStudioModel {
  type: string;
  key: string;
  display_name?: string;
  max_context_length?: number;
  loaded_instances?: LMStudioLoadedInstance[];
  capabilities?: {
    vision?: boolean;
    trained_for_tool_use?: boolean;
    reasoning?: {
      allowed_options?: string[];
      default?: string;
    };
  };
}

interface LMStudioModelsResponse {
  models?: LMStudioModel[];
}

@injectable()
export class LMStudioService implements LocalLLMChatAdapter {
  readonly providerId = "lmstudio";
  private readonly baseUrl: string;
  private readonly apiToken?: string;
  private readonly defaultContextLength: number;
  private readonly requestTimeoutMs: number;
  private readonly responsesClient: LMStudioResponsesClient;

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.ToolProcessor)
    toolProcessor: ToolProcessor,
  ) {
    this.baseUrl = removeTrailingSlashes(
      configService.getString("ai.llm.providers.lmstudio.baseUrl").trim(),
    );
    this.apiToken = configService
      .getOptionalString("ai.llm.providers.lmstudio.apiToken")
      ?.trim() || undefined;
    this.defaultContextLength = configService.getNumber(
      "ai.llm.providers.lmstudio.defaultContextLength",
    );
    this.requestTimeoutMs = configService.getNumber(
      "ai.llm.providers.lmstudio.requestTimeoutMs",
    );
    this.responsesClient = new LMStudioResponsesClient(
      {
        baseUrl: this.baseUrl,
        apiToken: this.apiToken,
        requestTimeoutMs: this.requestTimeoutMs,
        maximumRetries: configService.getNumber(
          "ai.llm.providers.lmstudio.maximumRetries",
        ),
      },
      toolProcessor,
      loggerService,
    );
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.isEnabled()) return [];
    try {
      return await this.discoverModels();
    } catch (error) {
      this.loggerService.warn(
        `LM Studio model discovery failed category=${categorizeDiscoveryError(error)}`,
      );
      return [];
    }
  }

  async getModelInfo(model: string): Promise<LLMInfo> {
    if (!this.isEnabled()) throw new Error("LM Studio model is not installed");
    const found = (await this.discoverModels())
      .find((candidate) => candidate.id === model);
    if (!found) throw new Error("LM Studio model is not installed");
    return found;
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
      throw new Error("Selected LM Studio model does not support image input");
    }
  }

  complete(
    messages: readonly ChatCompletionMessageParam[],
    modelInfo: LLMInfo,
    options: LLMResponseOptions,
  ): Promise<ChatCompletion> {
    return this.responsesClient.complete({
      disableRetries: isAccountedModelRequest(options.toolExecutionContext),
      messages,
      providerModel: requireProviderModel(modelInfo),
      tools: options.tools,
      settings: { ...modelInfo.defaultSettings, ...options.settings },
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
    return this.responsesClient.stream({
      disableRetries: isAccountedModelRequest(options.toolExecutionContext),
      messages,
      providerModel: requireProviderModel(modelInfo),
      tools: options.tools,
      settings: { ...modelInfo.defaultSettings, ...options.settings },
      outputFormat: options.outputFormat,
      requireCompleteOutput: options.requireCompleteOutput,
      abortSignal: options.abortSignal,
    });
  }

  private isEnabled(): boolean {
    return this.configService.getBoolean("ai.llm.providers.lmstudio.enabled");
  }

  private async discoverModels(): Promise<LLMInfo[]> {
    const response = await this.request<LMStudioModelsResponse>("/api/v1/models");
    return (response.models ?? [])
      .filter((model) => model.type === "llm")
      .map((model) => this.mapModel(model));
  }

  private mapModel(model: LMStudioModel): LLMInfo {
    const loadedContexts = (model.loaded_instances ?? [])
      .map((instance) => instance.config?.context_length)
      .filter((value): value is number => typeof value === "number" && value > 0);
    const effectiveContext = loadedContexts.length > 0
      ? Math.min(...loadedContexts)
      : Math.min(
        model.max_context_length ?? this.defaultContextLength,
        this.defaultContextLength,
      );
    const inputModalities: ModelModality[] = [
      "text",
      ...(model.capabilities?.vision ? ["image" as const] : []),
    ];
    return {
      id: `lmstudio/${model.key}`,
      provider: "lmstudio",
      providerModel: model.key,
      displayName: model.display_name ?? model.key,
      type: "llm",
      supportsTools: true,
      supportsReasoning: Boolean(model.capabilities?.reasoning),
      supportsInstructions: true,
      maxContextLength: effectiveContext,
      inputModalities,
      outputModalities: ["text"],
      defaultSettings: {
        temperature: 0.7,
        maxTokens: Math.min(4_096, Math.max(1, Math.floor(effectiveContext / 2))),
      },
    };
  }

  private async request<T>(path: string): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    if (this.apiToken) headers.set("Authorization", `Bearer ${this.apiToken}`);
    const response = await fetch(`${this.baseUrl}${path}`, {
      headers,
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!response.ok) {
      await cancelResponseBody(response);
      throw new Error(`LM Studio discovery HTTP ${response.status}`);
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

function requireProviderModel(modelInfo: LLMInfo): string {
  if (!modelInfo.providerModel) {
    throw new Error("LM Studio model mapping is incomplete");
  }
  return modelInfo.providerModel;
}

function categorizeDiscoveryError(error: unknown): string {
  if (error instanceof Error && error.name.includes("Timeout")) return "timeout";
  return "unavailable";
}

function removeTrailingSlashes(value: string): string {
  let normalized = value;
  while (normalized.endsWith("/")) normalized = normalized.slice(0, -1);
  return normalized;
}
