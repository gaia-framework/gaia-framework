import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions.js";
import { createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { chatAttachmentLimits, type LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import type { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import CoreTypes from "../../../../di/types.js";
import type { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import { providerOutputTokens } from "../../execution/ModelRequestPolicy.js";
import { CompatibleChatClient, rejected } from "../compatible/CompatibleChatClient.js";
import type { LocalLLMChatAdapter } from "../local/LocalLLMChatProviderService.js";
import { ZaiChatMessageMapper, toZaiMessage, validateZaiImage } from "./ZaiMessages.js";

const CONFIG = "ai.llm.providers.zai";
const MAX_OUTPUT_TOKENS = 131_072;
const glm: LLMInfo = {
  id: "zai/glm-5.4", providerModel: "glm-5.4", displayName: "GLM 5.4 (Z.ai)", provider: "Z.ai", type: "llm",
  supportsInstructions: true, supportsTools: true, supportsReasoning: true,
  supportedReasoningEfforts: ["low", "high", "max"],
  inputModalities: ["text", "image", "video"], outputModalities: ["text"],
  inputLimits: chatAttachmentLimits,
  maxContextLength: 1_048_576, maxOutputTokens: MAX_OUTPUT_TOKENS,
};

@injectable()
export class ZaiService implements LocalLLMChatAdapter {
  readonly providerId = "zai";
  readonly preserveToolCallReasoning = true;
  readonly inputMapper = new ZaiChatMessageMapper();
  private client?: CompatibleChatClient;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
  ) {}

  async getModels(): Promise<LLMInfo[]> {
    return this.config.getOptionalBoolean(`${CONFIG}.enabled`) ? [glm] : [];
  }

  async getModelInfo(id: string): Promise<LLMInfo> {
    const model = (await this.getModels()).find(info => info.id === id);
    if (!model) throw createAIExecutionFailure("provider_model_unavailable");
    return model;
  }

  validateSettings(model: LLMInfo, settings?: LLMSettings | null) {
    if (!settings) return;
    const { reasoningEffort, maxTokens, temperature, topP, frequencyPenalty, presencePenalty } = settings;
    if (reasoningEffort && !model.supportedReasoningEfforts?.includes(reasoningEffort))
      throw rejected("GLM 5.4 requires reasoning. Choose low, high or max.");
    if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_OUTPUT_TOKENS))
      throw rejected("GLM 5.4 supports up to 131072 output tokens.");
    if (temperature !== undefined && !(temperature >= 0 && temperature <= 1))
      throw rejected("Z.ai temperature must be between 0 and 1.");
    if (topP !== undefined && !(topP >= 0.01 && topP <= 1))
      throw rejected("Z.ai top-p must be between 0.01 and 1.");
    if (frequencyPenalty !== undefined || presencePenalty !== undefined)
      throw rejected("Z.ai does not support frequency or presence penalties.");
  }

  async validateRequest(model: LLMInfo, options: LLMResponseOptions) {
    this.validateSettings(model, options.settings);
    for (const message of options.messages) {
      if (message.role !== "user") continue;
      for (const part of message.content) {
        if (part.type === "image") await validateZaiImage(part.url);
        if (part.type === "audio" || part.type === "document" || part.type === "file")
          throw createAIExecutionFailure("unsupported_media_input");
      }
    }
    this.responseFormat(options);
  }

  async complete(messages: readonly ChatCompletionMessageParam[], model: LLMInfo, options: LLMResponseOptions) {
    const request = this.buildRequest(messages, model, options);
    return this.getClient().complete(request, options);
  }

  async stream(messages: readonly ChatCompletionMessageParam[], model: LLMInfo, options: LLMResponseOptions) {
    const request = this.buildRequest(messages, model, options);
    return this.getClient().stream(request, options);
  }

  private responseFormat(options: LLMResponseOptions) {
    if (options.outputSchema) throw rejected("Z.ai supports JSON objects without strict JSON Schema constraints.");
    return options.outputFormat && { type: options.outputFormat };
  }

  private buildRequest(messages: readonly ChatCompletionMessageParam[], model: LLMInfo, options: LLMResponseOptions) {
    this.validateSettings(model, options.settings);
    const tools = this.toolProcessor.toTools(options.tools);
    if (tools.length > 128) throw rejected("Z.ai accepts at most 128 functions per request.");
    const outputFormat = this.responseFormat(options);
    const params = {
      model: model.providerModel, messages: messages.map(toZaiMessage),
      max_tokens: providerOutputTokens(model, options.settings?.maxTokens, options.toolExecutionContext),
      thinking: { type: "enabled", clear_thinking: false },
      reasoning_effort: options.settings?.reasoningEffort ?? ("max" as const),
      temperature: options.settings?.temperature, top_p: options.settings?.topP,
      tools: tools.length ? tools as ChatCompletionTool[] : undefined,
      response_format: outputFormat,
    };
    return { params, outputFormat };
  }

  private getClient(): CompatibleChatClient {
    const apiKey = this.config.getOptionalString(`${CONFIG}.apiKey`)?.trim();
    if (!apiKey || !this.config.getOptionalBoolean(`${CONFIG}.enabled`))
      throw createAIExecutionFailure("provider_authentication_failed");
    if (this.client) return this.client;

    // Match the SDK's URL normalization before the transport checks the exact destination.
    let baseURL = new URL(this.config.getString(`${CONFIG}.apiUrl`)).href;
    while (baseURL.endsWith("/")) baseURL = baseURL.slice(0, -1);
    this.client = new CompatibleChatClient({
      apiKey, baseURL,
      timeout: this.config.getNumber(`${CONFIG}.requestTimeoutMs`),
      maxRetries: this.config.getNumber(`${CONFIG}.maximumRetries`),
      streaming: { tool_stream: true },
    });
    return this.client;
  }
}
