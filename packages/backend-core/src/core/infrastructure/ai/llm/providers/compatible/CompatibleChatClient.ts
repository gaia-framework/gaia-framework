import { Ajv } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import { fullFormats } from "ajv-formats/dist/formats.js";
import type { ChatCompletionChunk, ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions.js";
import type { CompletionUsage } from "openai/resources/completions.js";
import { AIExecutionFailure, classifyAIExecutionFailure, createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { OpenAICompatibleChatCompletionChunk } from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";
import { modelRequestOptions } from "../../execution/ModelRequestPolicy.js";
import { isContextSizeRejection } from "../../execution/ContextOverflowRecovery.js";
import { readNormalizedReasoning } from "../local/LocalLLMChatProviderService.js";
import { OpenAIClient } from "../openai/OpenAIClient.js";

type ResponseFormat = ChatCompletionCreateParamsNonStreaming["response_format"];
type ReportedCall = { id: string; name: string };
type StreamCall = ReportedCall & { slot: number };

type ChatRequest = { params: ChatCompletionCreateParamsNonStreaming; outputFormat?: ResponseFormat };
type ChatConnection = {
  baseURL: string;
  apiKey: string;
  timeout: number;
  maxRetries: number;
  streaming: { stream_options?: { include_usage: boolean }; tool_stream?: boolean };
  normalizeUsage?: (usage?: CompletionUsage | null) => CompletionUsage | undefined;
};

/** SDK transport and response checks shared by compatible Chat Completions providers. */
export class CompatibleChatClient {
  private readonly client: OpenAIClient;

  constructor(private readonly connection: ChatConnection) {
    const { baseURL, apiKey, timeout, maxRetries } = connection;
    this.client = new OpenAIClient({
      baseURL, apiKey, timeout, maxRetries, logLevel: "off",
      // Do not send OpenAI organization, project or custom headers to another provider.
      fetch: (url, init) => {
        if (String(url) !== `${baseURL}/chat/completions`) throw new Error("Unexpected chat endpoint");
        return fetch(url, { ...init, redirect: "error", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" } });
      },
    });
  }

  async complete({ params, outputFormat }: ChatRequest, options: LLMResponseOptions) {
    const request = this.requestOptions(options);
    try {
      const result = await this.client.chat.completions.create(params, request);
      request.signal.throwIfAborted();
      const choice = result.choices[0];
      if (!choice || (!choice.message?.content && !choice.message?.tool_calls?.length))
        throw new LLMResponseIncompleteError("The provider returned an incomplete chat completion");
      const calls = (choice.message.tool_calls ?? []).map(call => {
        if (call.type !== "function") throw rejected("The provider returned an unsupported tool call.");
        return { id: call.id, name: call.function.name };
      });
      validateTurn(choice.finish_reason, calls, offeredFunctions(params), Boolean(outputFormat || options.requireCompleteOutput));
      if (outputFormat && choice.finish_reason === "stop") {
        choice.message.content = validateJsonOutput(choice.message.content, outputFormat, !params.response_format);
      }
      const reasoning = readNormalizedReasoning(choice.message);
      if (reasoning) Object.assign(choice.message, { reasoning });
      if (this.connection.normalizeUsage) result.usage = this.connection.normalizeUsage(result.usage);
      return result;
    } catch (error) { throw serviceFailure(error, request.signal); }
  }

  async stream({ params, outputFormat }: ChatRequest, options: LLMResponseOptions): Promise<AsyncIterable<OpenAICompatibleChatCompletionChunk>> {
    const request = this.requestOptions(options);
    try {
      const stream = await this.client.chat.completions.create({ ...params, stream: true, ...this.connection.streaming }, request);
      const promptJson = outputFormat?.type === "json_object" && !params.response_format;
      return readStream(stream, request.signal, outputFormat, offeredFunctions(params), options.requireCompleteOutput === true, promptJson, this.connection.normalizeUsage);
    } catch (error) { throw serviceFailure(error, request.signal); }
  }

  private requestOptions(options: LLMResponseOptions) {
    const timeout = AbortSignal.timeout(this.connection.timeout);
    const signal = options.abortSignal ? AbortSignal.any([options.abortSignal, timeout]) : timeout;
    return { ...modelRequestOptions(signal, options.toolExecutionContext), signal };
  }
}

function offeredFunctions(params: ChatCompletionCreateParamsNonStreaming): Set<string> {
  return new Set(params.tools?.flatMap(tool => tool.type === "function" ? [tool.function.name] : []));
}

function validateTurn(finish: string | null | undefined, calls: ReportedCall[], offered: ReadonlySet<string>, strict: boolean): void {
  const ids = new Set<string>();
  for (const call of calls) {
    if (!offered.has(call.name)) throw rejected("The provider requested a tool that was not offered for this turn.");
    if (!call.id || ids.has(call.id)) throw rejected("The provider returned an invalid tool call ID.");
    ids.add(call.id);
  }
  if (finish === "tool_calls" && calls.length > 0) return;
  if (!calls.length && (finish === "stop" || (!strict && (finish === "length" || finish === "content_filter")))) return;
  if (finish === "length") throw new LLMResponseIncompleteError("length");
  throw new LLMResponseIncompleteError("The provider returned an incomplete or inconsistent finish reason");
}

function recordToolDelta(calls: Map<number, StreamCall>, delta: ChatCompletionChunk.Choice.Delta.ToolCall, offered: ReadonlySet<string>): void {
  if (!offered.size) throw rejected("The provider requested a tool that was not offered for this turn.");
  const index = delta.index;
  if (!Number.isSafeInteger(index) || index < 0) {
    throw rejected("The provider returned an invalid tool call index.");
  }
  // Parallel calls can arrive out of order. Keep the shared coordinator's array dense and bind fragments by provider index.
  const call = calls.get(index) ?? { id: "", name: "", slot: calls.size };
  if (delta.id) call.id = delta.id;
  if (delta.function?.name) {
    // Some gateways split names across deltas. The shared decoder expects the current name.
    call.name += delta.function.name;
    if (![...offered].some(candidate => candidate.startsWith(call.name))) {
      throw rejected("The provider requested a tool that was not offered for this turn.");
    }
    delta.function.name = call.name;
  }
  calls.set(index, call);
  delta.index = call.slot;
}

async function* readStream(stream: AsyncIterable<ChatCompletionChunk>, signal: AbortSignal, format: ResponseFormat,
  offered: ReadonlySet<string>, requireComplete: boolean, promptJson: boolean, normalizeUsage: ChatConnection["normalizeUsage"]) {
  try {
    let terminal: string | undefined;
    const calls = new Map<number, StreamCall>();
    const text: string[] = [];
    for await (const chunk of stream) {
      signal.throwIfAborted();
      if (!hasFunctionTools(chunk)) throw createAIExecutionFailure("provider_request_rejected");
      const choice = chunk.choices[0];
      if (terminal && hasResponseData(choice)) {
        throw new LLMResponseIncompleteError("The provider sent more response data after the finish reason");
      }
      for (const delta of choice?.delta.tool_calls ?? []) recordToolDelta(calls, delta, offered);
      if (choice?.finish_reason) {
        if ([...calls.keys()].some(index => index >= calls.size)) throw rejected("The provider returned incomplete tool call indices.");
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
      if (chunk.usage && normalizeUsage) chunk.usage = normalizeUsage(chunk.usage);
      yield chunk;
    }
    signal.throwIfAborted();
    if (!terminal) throw new LLMResponseIncompleteError("The provider stream ended without a finish reason");
    if (format && !promptJson && terminal === "stop") validateJsonOutput(text.join(""), format);
  } catch (error) { throw serviceFailure(error, signal); }
}

function hasResponseData(choice?: ChatCompletionChunk.Choice): boolean {
  return Boolean(choice?.finish_reason || choice?.delta.content || choice?.delta.tool_calls?.length || readNormalizedReasoning(choice?.delta));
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
  throw new LLMResponseIncompleteError("The provider returned invalid structured output");
}

export function rejected(message: string): AIExecutionFailure {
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
