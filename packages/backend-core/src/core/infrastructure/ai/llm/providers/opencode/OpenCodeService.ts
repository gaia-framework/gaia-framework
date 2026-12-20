import { inject, injectable } from "inversify";
import { Ajv } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import { fullFormats } from "ajv-formats/dist/formats.js";
import type OpenAI from "openai";
import type { ChatCompletionChunk, ChatCompletionMessageParam, ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions.js";
import type { CompletionUsage } from "openai/resources/completions.js";
import { z } from "zod";
import type { ConfigService } from "@gaia-framework/config";
import { AIExecutionFailure, classifyAIExecutionFailure, createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import type { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import CoreTypes from "../../../../di/types.js";
import { normalizeProviderImageUrl } from "../../../../mappers/chat/normalizeProviderImageUrl.js";
import type { OpenAICompatibleChatCompletionChunk } from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";
import type { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import { modelRequestOptions, providerOutputTokens } from "../../execution/ModelRequestPolicy.js";
import { isContextSizeRejection } from "../../execution/ContextOverflowRecovery.js";
import { readNormalizedReasoning, type LocalLLMChatAdapter } from "../local/LocalLLMChatProviderService.js";
import { OpenAIClient } from "../openai/OpenAIClient.js";
import { OpenCodeCatalog, type OpenCodeModelInfo } from "./OpenCodeCatalog.js";

const BASE_URL = "https://opencode.ai/inference/openai/v1";
const CONFIG = "ai.llm.providers.opencode";
type ResponseFormat = ChatCompletionCreateParamsNonStreaming["response_format"];
type ReportedCall = { id: string; name: string };
type StreamCall = ReportedCall & { slot: number };
const jsonInstruction = "Return the final answer as one valid JSON object, without Markdown or surrounding text.";
const count = z.number().int().nonnegative();
const consoleUsage = z.object({ opencode: z.object({ tokens: z.object({
  input: count, output: count, cache_read: count, cache_write_5m: count, cache_write_1h: count, reasoning: count,
}) }) });

@injectable()
export class OpenCodeService implements LocalLLMChatAdapter {
  readonly providerId = "opencode";
  readonly preserveToolCallReasoning = true;
  private client?: OpenAIClient;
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
    const { params, outputFormat } = this.buildRequest(messages, model, options);
    const request = this.requestOptions(options);
    try {
      const result = await this.getClient().chat.completions.create(params, request);
      request.signal.throwIfAborted();
      const choice = result.choices[0];
      if (!choice || (!choice.message?.content && !choice.message?.tool_calls?.length))
        throw new LLMResponseIncompleteError("OpenCode returned an incomplete chat completion");
      const calls = (choice.message.tool_calls ?? []).map(call => {
        if (call.type !== "function") throw rejected("OpenCode returned an unsupported tool call.");
        return { id: call.id, name: call.function.name };
      });
      validateTurn(choice.finish_reason, calls, offeredFunctions(params), Boolean(outputFormat || options.requireCompleteOutput));
      if (outputFormat && choice.finish_reason === "stop") {
        choice.message.content = validateJsonOutput(choice.message.content, outputFormat, !params.response_format);
      }
      const reasoning = readNormalizedReasoning(choice.message);
      if (reasoning) Object.assign(choice.message, { reasoning });
      result.usage = normalizeUsage(result.usage);
      return result;
    } catch (error) { throw serviceFailure(error, request.signal); }
  }

  async stream(messages: readonly ChatCompletionMessageParam[], model: OpenCodeModelInfo, options: LLMResponseOptions): Promise<AsyncIterable<OpenAICompatibleChatCompletionChunk>> {
    const { params, outputFormat } = this.buildRequest(messages, model, options);
    const request = this.requestOptions(options);
    try {
      const stream = await this.getClient().chat.completions.create({ ...params, stream: true, stream_options: { include_usage: true } }, request);
      const promptJson = outputFormat?.type === "json_object" && !params.response_format;
      return readStream(stream, request.signal, outputFormat, offeredFunctions(params), options.requireCompleteOutput === true, promptJson);
    } catch (error) { throw serviceFailure(error, request.signal); }
  }

  private requestOptions(options: LLMResponseOptions) {
    const timeout = AbortSignal.timeout(this.config.getNumber(`${CONFIG}.requestTimeoutMs`));
    const signal = options.abortSignal ? AbortSignal.any([options.abortSignal, timeout]) : timeout;
    return { ...modelRequestOptions(signal, options.toolExecutionContext), signal };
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

  private getClient(): OpenAIClient {
    const key = this.apiKey;
    if (!key || !this.config.getBoolean(`${CONFIG}.enabled`)) throw createAIExecutionFailure("provider_authentication_failed");
    return this.client ??= new OpenAIClient({
      baseURL: BASE_URL, apiKey: key, logLevel: "off",
      timeout: this.config.getNumber(`${CONFIG}.requestTimeoutMs`),
      maxRetries: this.config.getNumber(`${CONFIG}.maximumRetries`),
      // The OpenAI SDK can import arbitrary headers from OPENAI_CUSTOM_HEADERS.
      fetch: (url, init) => {
        if (String(url) !== `${BASE_URL}/chat/completions`) throw new Error("Unexpected OpenCode endpoint");
        return fetch(url, { ...init, redirect: "error", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" } });
      },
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

function offeredFunctions(params: ChatCompletionCreateParamsNonStreaming): Set<string> {
  return new Set(params.tools?.flatMap(tool => tool.type === "function" ? [tool.function.name] : []));
}

function validateTurn(finish: string | null | undefined, calls: ReportedCall[], offered: ReadonlySet<string>, strict: boolean): void {
  const ids = new Set<string>();
  for (const call of calls) {
    if (!offered.has(call.name)) throw rejected("OpenCode requested a tool that was not offered for this turn.");
    if (!call.id || ids.has(call.id)) throw rejected("OpenCode returned an invalid tool call ID.");
    ids.add(call.id);
  }
  if (finish === "tool_calls" && calls.length > 0) return;
  if (!calls.length && (finish === "stop" || (!strict && (finish === "length" || finish === "content_filter")))) return;
  if (finish === "length") throw new LLMResponseIncompleteError("length");
  throw new LLMResponseIncompleteError("OpenCode returned an incomplete or inconsistent finish reason");
}

function recordToolDelta(calls: Map<number, StreamCall>, delta: ChatCompletionChunk.Choice.Delta.ToolCall, offered: ReadonlySet<string>): void {
  if (!offered.size) throw rejected("OpenCode requested a tool that was not offered for this turn.");
  const index = delta.index;
  if (!Number.isSafeInteger(index) || index < 0) {
    throw rejected("OpenCode returned an invalid tool call index.");
  }
  // Parallel calls can arrive out of order. Keep the shared coordinator's array dense and bind fragments by provider index.
  const call = calls.get(index) ?? { id: "", name: "", slot: calls.size };
  if (delta.id) call.id = delta.id;
  if (delta.function?.name) {
    // Some gateways split names across deltas. The shared decoder expects the current name.
    call.name += delta.function.name;
    if (![...offered].some(candidate => candidate.startsWith(call.name))) {
      throw rejected("OpenCode requested a tool that was not offered for this turn.");
    }
    delta.function.name = call.name;
  }
  calls.set(index, call);
  delta.index = call.slot;
}

async function* readStream(stream: AsyncIterable<ChatCompletionChunk>, signal: AbortSignal, format: ResponseFormat,
  offered: ReadonlySet<string>, requireComplete: boolean, promptJson: boolean) {
  try {
    let terminal: string | undefined;
    const calls = new Map<number, StreamCall>();
    const text: string[] = [];
    for await (const chunk of stream) {
      signal.throwIfAborted();
      if (!hasFunctionTools(chunk)) throw createAIExecutionFailure("provider_request_rejected");
      const choice = chunk.choices[0];
      if (terminal && (choice?.finish_reason || choice?.delta.content || choice?.delta.tool_calls?.length || readNormalizedReasoning(choice?.delta))) {
        throw new LLMResponseIncompleteError("OpenCode sent more response data after the finish reason");
      }
      for (const delta of choice?.delta.tool_calls ?? []) recordToolDelta(calls, delta, offered);
      if (choice?.finish_reason) {
        if ([...calls.keys()].some(index => index >= calls.size)) throw rejected("OpenCode returned incomplete tool call indices.");
        validateTurn(choice.finish_reason, [...calls.values()], offered, Boolean(format || requireComplete));
        terminal = choice.finish_reason;
      }
      if (format && choice?.delta.content) {
        text.push(choice.delta.content);
        if (promptJson) delete choice.delta.content;
      }
      if (promptJson && format && choice?.finish_reason) {
        const content = terminal === "stop" ? validateJsonOutput(text.join(""), format, true) : text.join("");
        if (content) {
          // Deliver the validated answer (or an intermediate tool-turn preamble) before the stop frame.
          yield { choices: [{ index: choice.index, delta: { content }, finish_reason: null }] };
          signal.throwIfAborted();
        }
      }
      if (chunk.usage) chunk.usage = normalizeUsage(chunk.usage);
      yield chunk;
    }
    signal.throwIfAborted();
    if (!terminal) throw new LLMResponseIncompleteError("OpenCode stream ended without a finish reason");
    if (format && !promptJson && terminal === "stop") validateJsonOutput(text.join(""), format);
  } catch (error) { throw serviceFailure(error, signal); }
}

function hasFunctionTools(chunk: ChatCompletionChunk): chunk is ChatCompletionChunk & OpenAICompatibleChatCompletionChunk {
  return chunk.choices.every(choice => choice.delta.tool_calls?.every(call => call.type === undefined || call.type === "function") !== false);
}

function validateJsonOutput(text: string | null, format: NonNullable<ResponseFormat>, promptJson = false): string {
  try {
    const raw = text ?? "";
    // A prompt-based response may wrap its entire JSON object in one Markdown fence.
    const fence = promptJson ? /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(raw.trim()) : undefined;
    const content = fence ? fence[1] : raw;
    const json: unknown = JSON.parse(content);
    if (format.type === "json_schema" && format.json_schema.schema) {
      const schema = format.json_schema.schema;
      const dialect = String(schema.$schema ?? "").replace(/#$/, "");
      const Validator = dialect.endsWith("/2020-12/schema") ? Ajv2020 : dialect.endsWith("/2019-09/schema") ? Ajv2019 : Ajv;
      // Response schemas belong to this request. An invalid gateway response must not complete the Run.
      const validate = new Validator({ strict: false, logger: false, ownProperties: true, formats: fullFormats }).compile(schema);
      if (!("$async" in validate) && validate(json)) return content;
    } else if (json !== null && typeof json === "object" && !Array.isArray(json)) return content;
  } catch { /* Report a bounded failure, excluding provider text. */ }
  throw new LLMResponseIncompleteError("OpenCode returned invalid structured output");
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

function rejected(message: string): AIExecutionFailure {
  return new AIExecutionFailure({ code: "provider_request_rejected", category: "request_rejected", statusCode: 422, retryable: false, message });
}

function serviceFailure(error: unknown, signal: AbortSignal) {
  if (signal.aborted) return createAIExecutionFailure(signal.reason?.name === "TimeoutError" ? "provider_timeout" : "operation_cancelled");
  if (error instanceof LLMResponseIncompleteError || error instanceof AIExecutionFailure) return error;
  if (isContextSizeRejection(error)) return createAIExecutionFailure("llm_context_window_exceeded");
  const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
  if (status === 401) return createAIExecutionFailure("provider_authentication_failed");
  if (status === 403) return createAIExecutionFailure("provider_access_denied");
  if (status === 404) return createAIExecutionFailure("provider_model_unavailable");
  return createAIExecutionFailure(classifyAIExecutionFailure(typeof status === "number" ? { status } : error).code);
}
