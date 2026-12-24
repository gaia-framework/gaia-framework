import { inject, injectable } from "inversify";
import type OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions.js";
import type { CompletionUsage } from "openai/resources/completions.js";
import { z } from "zod";
import type { ConfigService } from "@gaia-framework/config";
import { createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import type { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import CoreTypes from "../../../../di/types.js";
import { normalizeProviderImageUrl } from "../../../../mappers/chat/normalizeProviderImageUrl.js";
import type { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import { providerOutputTokens } from "../../execution/ModelRequestPolicy.js";
import type { LocalLLMChatAdapter } from "../local/LocalLLMChatProviderService.js";
import { CompatibleChatClient, rejected } from "../compatible/CompatibleChatClient.js";
import { OpenCodeCatalog, type OpenCodeModelInfo } from "./OpenCodeCatalog.js";

const BASE_URL = "https://opencode.ai/inference/openai/v1";
const CONFIG = "ai.llm.providers.opencode";
const jsonInstruction = "Return the final answer as one valid JSON object, without Markdown or surrounding text.";
const count = z.number().int().nonnegative();
const consoleUsage = z.object({ opencode: z.object({ tokens: z.object({
  input: count, output: count, cache_read: count, cache_write_5m: count, cache_write_1h: count, reasoning: count,
}) }) });

@injectable()
export class OpenCodeService implements LocalLLMChatAdapter {
  readonly providerId = "opencode";
  readonly preserveToolCallReasoning = true;
  private client?: CompatibleChatClient;
  private readonly apiKey?: string;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.OpenCodeCatalog) private readonly catalog: OpenCodeCatalog,
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
  ) {
    this.apiKey = config.getOptionalString(`${CONFIG}.apiKey`)?.trim();
  }

  async getModelInfo(id: string): Promise<OpenCodeModelInfo> {
    const model = await this.catalog.getModelInfo(id);
    if (!model) throw createAIExecutionFailure("provider_model_unavailable");
    return model;
  }

  validateSettings(model: OpenCodeModelInfo, settings?: LLMSettings | null): void {
    if (settings?.reasoningEffort && !model.supportedReasoningEfforts?.includes(settings.reasoningEffort))
      throw rejected("The selected OpenCode model does not support the requested reasoning effort.");
    if (settings?.temperature !== undefined && !model.inference.temperature)
      throw rejected("The selected OpenCode model does not support a custom temperature.");
    if (settings?.topP !== undefined && !model.inference.topP)
      throw rejected("The selected OpenCode model does not support top-p sampling.");
    if (settings?.maxTokens !== undefined && model.maxOutputTokens && settings.maxTokens > model.maxOutputTokens)
      throw rejected("The requested output token budget exceeds the selected OpenCode model's limit.");
  }

  async validateRequest(model: OpenCodeModelInfo, options: LLMResponseOptions): Promise<void> {
    this.validateSettings(model, options.settings);
    for (const message of options.messages) {
      for (const part of message.content) {
        if (part.type === "image") validateImage(model, part.url);
      }
    }
    if (this.toolProcessor.toTools(options.tools).length && !model.supportsTools)
      throw rejected("The selected OpenCode model does not support tools.");
    this.responseFormat(model, options);
  }

  async complete(messages: readonly ChatCompletionMessageParam[], model: OpenCodeModelInfo, options: LLMResponseOptions) {
    const request = this.buildRequest(messages, model, options);
    return this.getClient().complete(request, options);
  }

  async stream(messages: readonly ChatCompletionMessageParam[], model: OpenCodeModelInfo, options: LLMResponseOptions) {
    const request = this.buildRequest(messages, model, options);
    return this.getClient().stream(request, options);
  }

  private buildRequest(messages: readonly ChatCompletionMessageParam[], model: OpenCodeModelInfo, options: LLMResponseOptions) {
    const settings = { ...model.defaultSettings, ...options.settings };
    this.validateSettings(model, settings);
    const tools = this.toolProcessor.toTools(options.tools);
    if (tools.length && !model.supportsTools) throw rejected("The selected OpenCode model does not support tools.");
    const wireMessages = messages.map(message => {
      if (Array.isArray(message.content)) {
        for (const part of message.content) if (part.type === "image_url") validateImage(model, part.image_url.url);
      }
      if (message.role !== "assistant") return message;
      const { reasoning, reasoning_content, ...base } = message as typeof message & { reasoning?: string; reasoning_content?: string };
      const field = model.inference.reasoningField;
      return field ? { ...base, [field]: reasoning ?? reasoning_content ?? "" } : base;
    });
    const outputFormat = this.responseFormat(model, options);
    if (outputFormat && !model.inference.structuredOutput) {
      wireMessages.unshift({ role: "system", content: jsonInstruction });
    }
    const outputCap = providerOutputTokens(model, options.settings?.maxTokens, options.toolExecutionContext);
    const params: ChatCompletionCreateParamsNonStreaming = {
      model: model.providerModel, messages: wireMessages, stream: false,
      [model.inference.maxTokensField ?? "max_completion_tokens"]: outputCap,
      temperature: settings.temperature, top_p: settings.topP,
      frequency_penalty: settings.frequencyPenalty, presence_penalty: settings.presencePenalty,
      reasoning_effort: settings.reasoningEffort,
      tools: tools.length ? tools as OpenAI.Chat.ChatCompletionTool[] : undefined,
      response_format: model.inference.structuredOutput ? outputFormat : undefined,
    };
    return { params, outputFormat };
  }

  private responseFormat(model: OpenCodeModelInfo, options: LLMResponseOptions): ChatCompletionCreateParamsNonStreaming["response_format"] {
    if (!options.outputFormat && !options.outputSchema) return undefined;
    if (options.outputSchema) {
      if (!model.inference.structuredOutput) throw rejected("The selected OpenCode model does not support JSON Schema output.");
      return { type: "json_schema", json_schema: { ...options.outputSchema, strict: true } };
    }
    return { type: "json_object" };
  }

  private getClient(): CompatibleChatClient {
    const key = this.apiKey;
    if (!key || !this.config.getBoolean(`${CONFIG}.enabled`)) throw createAIExecutionFailure("provider_authentication_failed");
    return this.client ??= new CompatibleChatClient({
      baseURL: BASE_URL, apiKey: key, normalizeUsage,
      timeout: this.config.getNumber(`${CONFIG}.requestTimeoutMs`),
      maxRetries: this.config.getNumber(`${CONFIG}.maximumRetries`),
      streaming: { stream_options: { include_usage: true } },
    });
  }
}

function validateImage(model: OpenCodeModelInfo, url: string): void {
  if (!model.inputModalities?.includes("image")) throw rejected("The selected OpenCode model does not support images.");
  if (/^https?:\/\//i.test(url)) {
    if (URL.canParse(url)) return;
    throw rejected("OpenCode requires a valid HTTP or HTTPS image URL.");
  }
  // The shared mapper treats legacy, unprefixed base64 attachments as PNG.
  const inline = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(normalizeProviderImageUrl(url));
  if (!inline || inline[2].length % 4 !== 0) {
    throw rejected("OpenCode requires a valid HTTP or HTTPS image URL or inline base64 image data.");
  }
  if (!model.inference.imageMimeTypes.includes(inline[1].toLowerCase())) {
    throw rejected("The selected OpenCode model does not support this image format.");
  }
}

function normalizeUsage(usage?: CompletionUsage | null): CompletionUsage | undefined {
  if (!usage) return undefined;
  const billed = consoleUsage.safeParse(usage);
  if (billed.success) {
    // Console input excludes cache reads and writes, while output includes reasoning tokens.
    const tokens = billed.data.opencode.tokens;
    const input = tokens.input + tokens.cache_read + tokens.cache_write_5m + tokens.cache_write_1h;
    return { ...usage, prompt_tokens: input, completion_tokens: tokens.output, total_tokens: input + tokens.output,
      prompt_tokens_details: { ...usage.prompt_tokens_details, cached_tokens: tokens.cache_read },
      completion_tokens_details: { ...usage.completion_tokens_details, reasoning_tokens: tokens.reasoning } };
  }
  // Some Console responses only report standard prompt and completion counts.
  if (!Number.isSafeInteger(usage.prompt_tokens) || !Number.isSafeInteger(usage.completion_tokens)) return undefined;
  return { ...usage, total_tokens: usage.total_tokens ?? usage.prompt_tokens + usage.completion_tokens };
}
