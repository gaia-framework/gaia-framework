import { randomUUID } from "node:crypto";
import type {
  ChatCompletion,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions.js";
import type { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import type { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import type { ToolProcessor } from "../../../../ai/tools/processing/ToolProcessor.js";
import type { ImageUtilityService } from "../../../../services/media/ImageUtilityService.js";
import { LocalProviderHttp } from "../local/LocalProviderHttp.js";
import type {
  OpenAICompatibleChatCompletionChunk,
} from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";

interface OllamaNativeChatClientOptions {
  readonly baseUrl: string;
  readonly authToken?: string;
  readonly requestTimeoutMs: number;
  readonly maximumRetries: number;
}

export interface OllamaNativeChatRequest {
  readonly disableRetries?: boolean;
  readonly messages: readonly ChatCompletionMessageParam[];
  readonly providerModel: string;
  readonly tools?: readonly ToolReference[] | null;
  readonly settings?: LLMSettings | null;
  readonly outputFormat?: "json_object";
  readonly requireCompleteOutput?: boolean;
  readonly abortSignal?: AbortSignal | null;
}

interface OllamaToolCall {
  id?: string;
  function: {
    index?: number;
    name: string;
    arguments: Record<string, unknown>;
  };
}

interface OllamaMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  thinking?: string;
  images?: string[];
  tool_name?: string;
  tool_calls?: OllamaToolCall[];
}

interface OllamaChatResponse {
  model?: string;
  created_at?: string;
  message?: OllamaMessage;
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
}

export class OllamaNativeChatClient {
  private readonly http: LocalProviderHttp;

  constructor(
    options: OllamaNativeChatClientOptions,
    private readonly toolProcessor: ToolProcessor,
    private readonly imageUtilityService: ImageUtilityService,
    loggerService: LoggerService,
  ) {
    this.http = new LocalProviderHttp(
      {
        provider: "ollama",
        baseUrl: options.baseUrl,
        apiToken: options.authToken,
        requestTimeoutMs: options.requestTimeoutMs,
        maximumRetries: options.maximumRetries,
      },
      loggerService,
    );
  }

  resolvedToolCount(tools?: readonly ToolReference[] | null): number {
    return this.toolProcessor.toTools(tools ? [...tools] : tools).length;
  }

  async complete(request: OllamaNativeChatRequest): Promise<ChatCompletion> {
    const startedAt = Date.now();
    const handle = await this.http.request(
      "/api/chat",
      await this.createBody(request, false),
      request.abortSignal,
      request.disableRetries ? 0 : undefined,
    );

    try {
      const response = await readJson<OllamaChatResponse>(handle.response);
      const completion = this.toCompletion(response, request);

      this.http.logSuccess(
        "chat",
        startedAt,
        response.prompt_eval_count,
        response.eval_count,
      );

      return completion;
    } finally {
      handle.dispose();
    }
  }

  async stream(
    request: OllamaNativeChatRequest,
  ): Promise<AsyncIterable<OpenAICompatibleChatCompletionChunk>> {
    const body = await this.createBody(request, true);
    const http = this.http;

    return {
      async *[Symbol.asyncIterator]() {
        const startedAt = Date.now();
        const fallbackToolCallPrefix = randomUUID();
        const handle = await http.request("/api/chat", body, request.abortSignal, request.disableRetries ? 0 : undefined);
        let sawToolCalls = false;
        let sawContent = false;
        let fullContent = "";
        let terminal: OllamaChatResponse | undefined;

        try {
          for await (const response of readNdjson<OllamaChatResponse>(
            handle.response,
            handle.signal,
          )) {
            const toolCalls = normalizeToolCalls(response.message?.tool_calls, fallbackToolCallPrefix);
            const responseContent = response.message?.content ?? "";

            sawToolCalls ||= toolCalls.length > 0;
            sawContent ||= Boolean(responseContent);
            fullContent += responseContent;

            const finishReason = response.done
              ? toFinishReason(response.done_reason, sawToolCalls, request.requireCompleteOutput)
              : null;

            if (response.done) terminal = response;

            if (response.done && !sawToolCalls && !sawContent) {
              throw new LLMResponseIncompleteError(
                "Ollama returned no final assistant content",
              );
            }

            if (response.done && request.outputFormat && !sawToolCalls) {
              requireJsonObject(fullContent, "Ollama");
            }

            yield {
              id: response.created_at ?? "ollama-stream",
              object: "chat.completion.chunk",
              created: toCreated(response.created_at),
              model: response.model ?? request.providerModel,
              choices: [{
                index: 0,
                delta: {
                  ...(response.message?.content
                    ? { content: response.message.content }
                    : {}),
                  ...(response.message?.thinking
                    ? { reasoning: response.message.thinking }
                    : {}),
                  ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
                },
                finish_reason: finishReason,
              }],
            };
          }

          if (!terminal) {
            throw new LLMResponseIncompleteError(
              "Ollama stream ended without a terminal response",
            );
          }

          http.logSuccess(
            "chat stream",
            startedAt,
            terminal?.prompt_eval_count,
            terminal?.eval_count,
          );
        } finally {
          handle.dispose();
        }
      },
    };
  }

  private async createBody(
    request: OllamaNativeChatRequest,
    stream: boolean,
  ): Promise<Record<string, unknown>> {
    const effort = request.settings?.reasoningEffort;

    if (effort === "minimal" || effort === "xhigh" || effort === "max") {
      throw new Error("The selected Ollama model does not support the requested reasoning effort.");
    }

    const tools = this.toolProcessor.toTools(
      request.tools ? [...request.tools] : request.tools,
    );
    const toolNamesByCallId = collectToolNamesByCallId(request.messages);

    return {
      model: request.providerModel,
      messages: await Promise.all(
        request.messages.map((message) => this.toNativeMessage(message, toolNamesByCallId)),
      ),
      stream,
      ...(tools.length > 0 && { tools }),
      ...(request.outputFormat && { format: "json" }),
      ...(request.settings?.reasoningEffort !== undefined && {
        think: request.settings.reasoningEffort === "none"
          ? false
          : request.settings.reasoningEffort,
      }),
      options: compactRecord({
        temperature: request.settings?.temperature,
        num_predict: request.settings?.maxTokens,
        top_p: request.settings?.topP,
      }),
    };
  }

  private async toNativeMessage(
    message: ChatCompletionMessageParam,
    toolNamesByCallId: ReadonlyMap<string, string>,
  ): Promise<OllamaMessage> {
    const content = await readMessageContent(message, this.imageUtilityService);

    if (message.role === "assistant") {
      return {
        role: "assistant",
        content: content.text,
        ...(content.images.length > 0 && { images: content.images }),
        ...(message.tool_calls?.length && {
          tool_calls: message.tool_calls
            .filter((call) => call.type === "function")
            .map((call, index) => ({
              id: call.id,
              function: {
                index,
                name: call.function.name,
                arguments: parseToolArguments(call.function.arguments),
              },
            })),
        }),
      };
    }

    if (message.role === "tool") {
      const toolName = toolNamesByCallId.get(message.tool_call_id);
      return {
        role: "tool",
        content: content.text,
        ...(toolName && { tool_name: toolName }),
      };
    }

    return {
      role: normalizeOllamaRole(message.role),
      content: content.text,
      ...(content.images.length > 0 && { images: content.images }),
    };
  }

  private toCompletion(
    response: OllamaChatResponse,
    request: OllamaNativeChatRequest,
  ): ChatCompletion {
    if (!response.done || !response.message) {
      throw new LLMResponseIncompleteError(
        "Ollama returned an incomplete chat response",
      );
    }

    const toolCalls = normalizeToolCalls(response.message.tool_calls, randomUUID());
    const finishReason = toFinishReason(response.done_reason, toolCalls.length > 0, request.requireCompleteOutput);

    if (toolCalls.length === 0 && !response.message.content) {
      throw new LLMResponseIncompleteError(
        "Ollama returned no final assistant content",
      );
    }

    if (request.outputFormat && response.message.content) {
      requireJsonObject(response.message.content, "Ollama");
    }

    return {
      id: response.created_at ?? "ollama-completion",
      object: "chat.completion",
      created: toCreated(response.created_at),
      model: response.model ?? request.providerModel,
      choices: [{
        index: 0,
        finish_reason: finishReason,
        logprobs: null,
        message: {
          role: "assistant",
          content: response.message.content ?? "",
          ...(response.message.thinking
            ? { reasoning: response.message.thinking }
            : {}),
          ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
          refusal: null,
        },
      }],
      // The shared completion contract requires complete totals; omitted usage
      // keeps the durable reservation when native metrics are incomplete.
      ...(response.prompt_eval_count !== undefined && response.eval_count !== undefined && {
        usage: {
          prompt_tokens: response.prompt_eval_count,
          completion_tokens: response.eval_count,
          total_tokens: response.prompt_eval_count + response.eval_count,
        },
      }),
    } as ChatCompletion;
  }
}

function collectToolNamesByCallId(
  messages: readonly ChatCompletionMessageParam[],
): ReadonlyMap<string, string> {
  const toolNames = new Map<string, string>();

  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.tool_calls ?? []) {
      if (call.type === "function") {
        toolNames.set(call.id, call.function.name);
      }
    }
  }

  return toolNames;
}

function normalizeToolCalls(
  calls: OllamaToolCall[] | undefined,
  fallbackPrefix: string,
): Array<{
  index: number;
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}> {
  return (calls ?? []).map((call, index) => ({
    index: call.function.index ?? index,
    id: call.id ?? `ollama_call_${fallbackPrefix}_${call.function.index ?? index}`,
    type: "function",
    function: {
      name: call.function.name,
      arguments: JSON.stringify(call.function.arguments ?? {}),
    },
  }));
}

async function readMessageContent(
  message: ChatCompletionMessageParam,
  imageUtilityService: ImageUtilityService,
): Promise<{ readonly text: string; readonly images: string[] }> {
  if (typeof message.content === "string") {
    return { text: message.content, images: [] };
  }

  if (!Array.isArray(message.content)) {
    return { text: "", images: [] };
  }

  const text: string[] = [];
  const images: string[] = [];

  for (const item of message.content) {
    if (item.type === "text") {
      text.push(item.text);
    } else if (item.type === "image_url") {
      images.push(await toOllamaImage(item.image_url.url, imageUtilityService));
    }
  }

  return { text: text.join("\n"), images };
}

async function toOllamaImage(
  value: string,
  imageUtilityService: ImageUtilityService,
): Promise<string> {
  if (isHttpUrl(value)) {
    return imageUtilityService.getImageBase64FromUrl(value);
  }
  return readImageDataUrl(value) ?? value;
}

function normalizeOllamaRole(
  role: ChatCompletionMessageParam["role"],
): OllamaMessage["role"] {
  if (role === "developer") return "system";

  if (role === "function") return "tool";

  return role;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function readImageDataUrl(value: string): string | undefined {
  const lower = value.toLowerCase();
  const prefix = "data:image/";

  if (!lower.startsWith(prefix)) return undefined;

  const separator = lower.indexOf(";base64,", prefix.length);

  if (separator < 0) return undefined;

  const mediaSubtype = value.slice(prefix.length, separator);

  if (!mediaSubtype || mediaSubtype.includes(";") || mediaSubtype.includes(",")) {
    return undefined;
  }

  const data = value.slice(separator + ";base64,".length);

  return data || undefined;
}

function parseToolArguments(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function toFinishReason(
  doneReason: string | undefined,
  hasToolCalls: boolean,
  requireCompleteOutput?: boolean,
): "stop" | "length" | "tool_calls" {
  if (doneReason === "length" && (requireCompleteOutput || hasToolCalls)) {
    throw new LLMResponseIncompleteError("length");
  }

  if (hasToolCalls) return "tool_calls";
  return doneReason === "length" ? "length" : "stop";
}

function toCreated(value?: string): number {
  const timestamp = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(timestamp) ? Math.floor(timestamp / 1_000) : 0;
}

function compactRecord(
  values: Record<string, number | undefined>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(values).filter(
      (entry): entry is [string, number] => entry[1] !== undefined,
    ),
  );
}

async function readJson<T>(response: Response): Promise<T> {
  try {
    return await response.json() as T;
  } catch (error) {
    throw new Error("Ollama returned malformed JSON", { cause: error });
  }
}

async function* readNdjson<T>(
  response: Response,
  signal: AbortSignal,
): AsyncGenerator<T> {
  if (!response.body) throw new Error("Ollama returned an empty stream");

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let reachedEnd = false;

  try {
    while (true) {
      if (signal.aborted) throw signal.reason;

      const { value, done } = await reader.read();

      buffer += value ?? "";
      const complete = takeCompleteLines(buffer);

      buffer = complete.remainder;
      const lines = complete.lines;

      for (const line of lines) {
        const parsed = parseNdjsonLine<T>(line);
        if (parsed !== undefined) yield parsed;
      }

      if (done) {
        reachedEnd = true;
        break;
      }
    }

    const finalValue = parseNdjsonLine<T>(buffer);

    if (finalValue !== undefined) yield finalValue;
  } catch (error) {
    if (isAbortOrTimeout(error)) throw error;
    throw new Error("Ollama returned a malformed stream", { cause: error });
  } finally {
    if (!reachedEnd) await cancelReader(reader);
    reader.releaseLock();
  }
}

async function cancelReader(
  reader: ReadableStreamDefaultReader<string>,
): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // Cleanup is best-effort and must not replace the original stream result.
  }
}

function takeCompleteLines(buffer: string): {
  readonly lines: readonly string[];
  readonly remainder: string;
} {
  const lines: string[] = [];
  let start = 0;
  let newline = buffer.indexOf("\n", start);

  while (newline >= 0) {
    const line = buffer.slice(start, newline);

    lines.push(line.endsWith("\r") ? line.slice(0, -1) : line);
    start = newline + 1;
    newline = buffer.indexOf("\n", start);
  }

  return { lines, remainder: buffer.slice(start) };
}

function parseNdjsonLine<T>(line: string): T | undefined {
  return line.trim() ? JSON.parse(line) as T : undefined;
}

function isAbortOrTimeout(error: unknown): boolean {
  return error instanceof Error
    && (error.name === "AbortError" || error.name === "TimeoutError");
}

function requireJsonObject(value: string, provider: string): void {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
  } catch (error) {
    throw new Error(`${provider} returned invalid JSON object output`, {
      cause: error,
    });
  }
}
