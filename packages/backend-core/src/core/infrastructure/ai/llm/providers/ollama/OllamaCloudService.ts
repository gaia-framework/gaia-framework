import { inject, injectable } from "inversify";
import OpenAI from "openai";
import type { ConfigService } from "@gaia-framework/config";
import type { ChatCompletion, ChatCompletionChunk, ChatCompletionMessageParam } from "openai/resources/chat/completions.js";
import { AIExecutionFailure, classifyAIExecutionFailure, createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import type { ReasoningEffort } from "../../../../../domain/models/llms/LLMSettings.js";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../di/types.js";
import { normalizeProviderImageUrl } from "../../../../mappers/chat/normalizeProviderImageUrl.js";
import type { OpenAICompatibleChatCompletionChunk } from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";
import type { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import { delegatedOutputCap, modelRequestOptions } from "../../execution/ModelRequestPolicy.js";
import type { LocalLLMChatAdapter } from "../local/LocalLLMChatProviderService.js";
import { OpenAIClient } from "../openai/OpenAIClient.js";

const CLOUD_ORIGIN = "https://ollama.com";
const CONFIG = "ai.llm.providers.ollama-cloud";
const TAG_CACHE_MS = 60_000;

interface CloudTag {
  name: string;
  model?: string;
  digest?: string;
  capabilities?: string[];
}

interface CloudDetails {
  model_info?: Record<string, unknown>;
  thinking?: { values?: (string | boolean)[] };
}

@injectable()
export class OllamaCloudService implements LocalLLMChatAdapter {
  readonly providerId = "ollama-cloud";
  readonly preserveToolCallReasoning = true;
  private readonly details = new Map<string, { digest: string; details: CloudDetails }>();
  private readonly apiKey?: string;
  private readonly timeout: number;
  private readonly defaultContextLength: number;
  private client?: OpenAI;
  private catalog?: { tags: CloudTag[]; expiresAt: number };
  private loadingCatalog?: Promise<CloudTag[]>;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
  ) {
    this.apiKey = config.getOptionalString(`${CONFIG}.apiKey`)?.trim();
    this.timeout = config.getNumber(`${CONFIG}.requestTimeoutMs`);
    this.defaultContextLength = config.getNumber(`${CONFIG}.defaultContextLength`);
  }

  async getModels(filter?: string): Promise<LLMInfo[]> {
    if (!this.isConfigured()) return [];
    try {
      const search = filter?.trim().toLowerCase();
      return (await this.getTags())
        .filter(tag => !search || tag.name.toLowerCase().includes(search))
        .map(tag => this.modelInfo(tag, this.cachedDetails(tag)));
    } catch (error) {
      this.logger.warn(`Ollama Cloud catalog unavailable category=${classifyAIExecutionFailure(error).category}`);
      return [];
    }
  }

  async isValidModel(model: string): Promise<boolean> {
    return model.startsWith("ollama-cloud/")
      && (await this.getModels()).some(candidate => candidate.id === model);
  }

  async getModelInfo(model: string): Promise<LLMInfo> {
    const prefix = "ollama-cloud/";
    if (!this.isConfigured() || !model.startsWith(prefix)) throw createAIExecutionFailure("provider_model_unavailable");
    const tag = (await this.getTags()).find(candidate => candidate.name === model.slice(prefix.length));
    if (!tag) throw createAIExecutionFailure("provider_model_unavailable");
    let details = this.cachedDetails(tag);
    if (!details) {
      try {
        details = await this.metadata<CloudDetails>("/api/show", { model: tag.name });
        if (tag.digest) this.details.set(tag.name, { digest: tag.digest, details });
      } catch (error) {
        // Tags already established the model's chat capabilities. Show adds context and named efforts.
        this.logger.warn(`Ollama Cloud model details unavailable category=${classifyAIExecutionFailure(error).category}`);
      }
    }
    return this.modelInfo(tag, details);
  }

  async validateRequest(model: LLMInfo, options: LLMResponseOptions): Promise<void> {
    if (options.outputSchema || options.outputFormat) {
      throw rejectedCloudRequest("Ollama Cloud does not support structured outputs.");
    }
    if (!model.supportsTools && this.toolProcessor.toTools(options.tools).length) {
      throw rejectedCloudRequest("The selected Ollama Cloud model does not support tools.");
    }
    for (const message of options.messages) {
      for (const item of message.content) {
        if (item.type === "image") validateCloudImage(model, normalizeProviderImageUrl(item.url));
      }
    }
    this.validateSettings(model, options.settings);
  }

  validateSettings(model: LLMInfo, settings?: LLMResponseOptions["settings"]): void {
    const effort = settings?.reasoningEffort;
    if (!effort || (!model.supportsReasoning && effort === "none")) return;
    if (!model.supportsReasoning || !model.supportedReasoningEfforts?.includes(effort)) {
      throw rejectedCloudRequest("The selected Ollama Cloud model does not support the requested reasoning effort.");
    }
  }

  async complete(messages: readonly ChatCompletionMessageParam[], model: LLMInfo, options: LLMResponseOptions): Promise<ChatCompletion> {
    const params = this.chatParams(messages, model, options);
    const request = this.requestOptions(options);
    try {
      const response = await this.getClient().chat.completions.create({ ...params, stream: false }, request);
      const choice = response.choices[0];
      if (!choice || (!choice.message.content && !choice.message.tool_calls?.length)
        || (options.requireCompleteOutput && choice.finish_reason !== "stop" && choice.finish_reason !== "tool_calls")) {
        throw new LLMResponseIncompleteError("Ollama Cloud returned an incomplete chat response");
      }
      return response;
    } catch (error) {
      throw cloudError(error, request.signal);
    }
  }

  async stream(messages: readonly ChatCompletionMessageParam[], model: LLMInfo, options: LLMResponseOptions): Promise<AsyncIterable<OpenAICompatibleChatCompletionChunk>> {
    const params = this.chatParams(messages, model, options);
    const request = this.requestOptions(options);
    try {
      const stream = await this.getClient().chat.completions.create({
        ...params, stream: true, stream_options: { include_usage: true },
      }, request);
      return readCloudStream(stream, request.signal);
    } catch (error) {
      throw cloudError(error, request.signal);
    }
  }

  private chatParams(messages: readonly ChatCompletionMessageParam[], model: LLMInfo, options: LLMResponseOptions) {
    if (options.outputSchema || options.outputFormat) throw rejectedCloudRequest("Ollama Cloud does not support structured outputs.");
    for (const message of messages) {
      if (!Array.isArray(message.content)) continue;
      for (const part of message.content) {
        if (part.type === "image_url") validateCloudImage(model, part.image_url.url);
      }
    }
    const settings = { ...model.defaultSettings, ...options.settings };
    this.validateSettings(model, settings);
    const tools = this.toolProcessor.toTools(options.tools);
    return {
      model: model.providerModel,
      messages: [...messages],
      tools: tools.length ? tools as OpenAI.Chat.ChatCompletionTool[] : undefined,
      max_tokens: delegatedOutputCap(settings.maxTokens, options.toolExecutionContext),
      temperature: settings.temperature,
      top_p: settings.topP,
      frequency_penalty: settings.frequencyPenalty,
      presence_penalty: settings.presencePenalty,
      reasoning_effort: model.supportsReasoning ? settings.reasoningEffort : undefined,
    };
  }

  private requestOptions(options: LLMResponseOptions) {
    const timeout = AbortSignal.timeout(this.timeout);
    const signal = options.abortSignal ? AbortSignal.any([timeout, options.abortSignal]) : timeout;
    return { ...modelRequestOptions(signal, options.toolExecutionContext), signal };
  }

  private isConfigured(): boolean {
    return Boolean(this.apiKey) && this.config.getBoolean(`${CONFIG}.enabled`);
  }

  private getClient(): OpenAI {
    const apiKey = this.apiKey;
    if (!apiKey || !this.isConfigured()) throw createAIExecutionFailure("provider_authentication_failed");
    return this.client ??= new OpenAIClient({
      apiKey, baseURL: `${CLOUD_ORIGIN}/v1`, logLevel: "off",
      maxRetries: this.config.getNumber(`${CONFIG}.maximumRetries`), timeout: this.timeout,
      // The SDK can inherit arbitrary OPENAI_CUSTOM_HEADERS. Only Ollama's credential belongs on this request.
      fetch: (url, init) => {
        if (String(url) !== `${CLOUD_ORIGIN}/v1/chat/completions`) throw new Error("Unexpected Ollama Cloud endpoint.");
        return fetch(url, {
          ...init, redirect: "error",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
        });
      },
    });
  }

  private async metadata<T>(path: "/api/tags" | "/api/show", body?: { model: string }): Promise<T> {
    const response = await fetch(`${CLOUD_ORIGIN}${path}`, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(this.timeout),
      ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw cloudError({ status: response.status });
    }
    return response.json() as Promise<T>;
  }

  private getTags(): Promise<CloudTag[]> {
    if (this.catalog && Date.now() < this.catalog.expiresAt) return Promise.resolve(this.catalog.tags);
    this.loadingCatalog ??= this.loadTags().finally(() => { this.loadingCatalog = undefined; });
    return this.loadingCatalog;
  }

  private async loadTags(): Promise<CloudTag[]> {
    const { models } = await this.metadata<{ models: CloudTag[] }>("/api/tags");
    const tags = models.filter(tag => typeof tag.name === "string" && tag.name.length > 0
      && Array.isArray(tag.capabilities) && tag.capabilities.includes("completion"));
    const digests = new Map(tags.map(tag => [tag.name, tag.digest]));
    for (const [name, entry] of this.details) {
      if (entry.digest !== digests.get(name)) this.details.delete(name);
    }
    this.catalog = { tags, expiresAt: Date.now() + TAG_CACHE_MS };
    return tags;
  }

  private cachedDetails(tag: CloudTag): CloudDetails | undefined {
    const entry = this.details.get(tag.name);
    return entry && entry.digest === tag.digest ? entry.details : undefined;
  }

  private modelInfo(tag: CloudTag, details?: CloudDetails): LLMInfo {
    const context = Object.entries(details?.model_info ?? {}).find(([key, value]) =>
      key.endsWith(".context_length") && typeof value === "number" && Number.isSafeInteger(value) && value > 0)?.[1];
    const maxContextLength = typeof context === "number" ? context : this.defaultContextLength;
    const values = details?.thinking?.values;
    const efforts: ReasoningEffort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
    const supported = values && efforts.filter(effort => values.includes(effort)
      || (effort === "none" && values.includes(false)) || (effort === "low" && values.includes(true)));
    return {
      id: `ollama-cloud/${tag.name}`, provider: this.providerId, providerModel: tag.model || tag.name,
      displayName: tag.name, type: "llm", supportsInstructions: true,
      supportsTools: tag.capabilities?.includes("tools") ?? false,
      supportsReasoning: tag.capabilities?.includes("thinking") ?? false,
      ...(supported && { supportedReasoningEfforts: supported }),
      inputModalities: tag.capabilities?.includes("vision") ? ["text", "image"] : ["text"],
      outputModalities: ["text"], maxContextLength,
      defaultSettings: { maxTokens: Math.min(2048, Math.max(1, Math.floor(maxContextLength / 2))) },
    };
  }
}

async function* readCloudStream(stream: AsyncIterable<ChatCompletionChunk>, signal: AbortSignal) {
  try {
    let terminal = false;
    for await (const chunk of stream) {
      if (!hasOnlyFunctionTools(chunk)) throw createAIExecutionFailure("provider_request_rejected");
      terminal ||= Boolean(chunk.choices[0]?.finish_reason);
      yield chunk;
    }
    signal.throwIfAborted();
    if (!terminal) throw new LLMResponseIncompleteError("Ollama Cloud stream ended without a finish reason");
  } catch (error) {
    throw cloudError(error, signal);
  }
}

function hasOnlyFunctionTools(chunk: ChatCompletionChunk): chunk is ChatCompletionChunk & OpenAICompatibleChatCompletionChunk {
  return chunk.choices.every(choice => choice.delta.tool_calls?.every(call =>
    call.type === undefined || call.type === "function") !== false);
}

function rejectedCloudRequest(message: string): AIExecutionFailure {
  return new AIExecutionFailure({
    code: "provider_request_rejected", category: "request_rejected", statusCode: 422, retryable: false, message,
  });
}

function validateCloudImage(model: LLMInfo, url: string): void {
  if (!model.inputModalities?.includes("image")) {
    throw rejectedCloudRequest("The selected Ollama Cloud model does not support images.");
  }
  const match = /^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!match || match[1].length % 4 !== 0) {
    throw rejectedCloudRequest("Ollama Cloud requires inline base64 image data in JPEG, PNG, or WebP format.");
  }
}

function cloudError(error: unknown, signal?: AbortSignal) {
  if (error instanceof LLMResponseIncompleteError && !signal?.aborted) return error;
  if (signal?.aborted) return createAIExecutionFailure(signal.reason?.name === "TimeoutError" ? "provider_timeout" : "operation_cancelled");
  const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
  if (status === 401) return createAIExecutionFailure("provider_authentication_failed");
  if (status === 403) return createAIExecutionFailure("provider_access_denied");
  if (status === 404) return createAIExecutionFailure("provider_model_unavailable");
  // SDK error bodies may echo inputs. Keep only the classified failure.
  return createAIExecutionFailure(classifyAIExecutionFailure(error).code);
}
