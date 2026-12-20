import type {
  ChatCompletion,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions.js";
import type { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import type { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import type { ToolProcessor } from "../../../../ai/tools/processing/ToolProcessor.js";
import { LocalProviderHttp } from "../local/LocalProviderHttp.js";
import type {
  OpenAICompatibleChatCompletionChunk,
} from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";

interface LMStudioResponsesClientOptions {
  readonly baseUrl: string;
  readonly apiToken?: string;
  readonly requestTimeoutMs: number;
  readonly maximumRetries: number;
}

export interface LMStudioResponsesRequest {
  readonly disableRetries?: boolean;
  readonly messages: readonly ChatCompletionMessageParam[];
  readonly providerModel: string;
  readonly tools?: readonly ToolReference[] | null;
  readonly settings?: LLMSettings | null;
  readonly outputFormat?: "json_object";
  readonly requireCompleteOutput?: boolean;
  readonly abortSignal?: AbortSignal | null;
}

interface LMStudioResponse {
  id?: string;
  created_at?: number;
  status?: string;
  incomplete_details?: { reason?: string } | null;
  model?: string;
  output?: LMStudioOutputItem[];
  error?: unknown;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  };
}

type LMStudioOutputItem =
  | {
    type: "message";
    content?: Array<{ type: string; text?: string }>;
  }
  | {
    type: "reasoning";
    content?: Array<{ type: string; text?: string }>;
    summary?: Array<{ type: string; text?: string }>;
  }
  | {
    type: "function_call";
    id?: string;
    call_id?: string;
    name?: string;
    arguments?: string;
  };

interface LMStudioStreamEvent {
  type?: string;
  delta?: string;
  output_index?: number;
  item?: LMStudioOutputItem;
  response?: LMStudioResponse;
}

interface LMStudioStreamState {
  fullContent: string;
  sawToolCalls: boolean;
  readonly toolCallOrdinals: Map<number, number>;
  terminal?: LMStudioResponse;
}

export class LMStudioResponsesClient {
  private readonly http: LocalProviderHttp;

  constructor(
    options: LMStudioResponsesClientOptions,
    private readonly toolProcessor: ToolProcessor,
    loggerService: LoggerService,
  ) {
    this.http = new LocalProviderHttp(
      {
        provider: "lmstudio",
        baseUrl: options.baseUrl,
        apiToken: options.apiToken,
        requestTimeoutMs: options.requestTimeoutMs,
        maximumRetries: options.maximumRetries,
      },
      loggerService,
    );
  }

  resolvedToolCount(tools?: readonly ToolReference[] | null): number {
    return this.toolProcessor.toTools(tools ? [...tools] : tools).length;
  }

  async complete(request: LMStudioResponsesRequest): Promise<ChatCompletion> {
    const startedAt = Date.now();
    const handle = await this.http.request(
      "/v1/responses",
      this.createBody(request, false),
      request.abortSignal,
      request.disableRetries ? 0 : undefined,
    );
    try {
      const response = await readJson<LMStudioResponse>(handle.response);
      const completion = this.toCompletion(response, request);
      this.http.logSuccess(
        "response",
        startedAt,
        response.usage?.input_tokens,
        response.usage?.output_tokens,
      );
      return completion;
    } finally {
      handle.dispose();
    }
  }

  async stream(
    request: LMStudioResponsesRequest,
  ): Promise<AsyncIterable<OpenAICompatibleChatCompletionChunk>> {
    const body = this.createBody(request, true);
    const http = this.http;
    return {
      async *[Symbol.asyncIterator]() {
        const startedAt = Date.now();
        const handle = await http.request(
          "/v1/responses",
          body,
          request.abortSignal,
          request.disableRetries ? 0 : undefined,
        );
        const state: LMStudioStreamState = {
          fullContent: "",
          sawToolCalls: false,
          toolCallOrdinals: new Map(),
        };
        try {
          for await (const event of readSse<LMStudioStreamEvent>(
            handle.response,
            handle.signal,
          )) {
            const chunk = translateStreamEvent(event, state, request);
            if (chunk) yield chunk;
          }
          if (!state.terminal) {
            throw new LLMResponseIncompleteError(
              "LM Studio stream ended without a terminal response",
            );
          }
          http.logSuccess(
            "response stream",
            startedAt,
            state.terminal.usage?.input_tokens,
            state.terminal.usage?.output_tokens,
          );
        } finally {
          handle.dispose();
        }
      },
    };
  }

  private createBody(
    request: LMStudioResponsesRequest,
    stream: boolean,
  ): Record<string, unknown> {
    const settings = request.settings;
    if (settings?.reasoningEffort === "minimal" || settings?.reasoningEffort === "xhigh" || settings?.reasoningEffort === "max") {
      throw new Error("The selected LM Studio model does not support the requested reasoning effort.");
    }
    const tools = this.toolProcessor.getSchemasForTools(
      request.tools ? [...request.tools] : request.tools,
    ).map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      strict: false,
    }));
    return {
      model: request.providerModel,
      input: toResponsesInput(request.messages, request.outputFormat),
      stream,
      store: false,
      ...(tools.length > 0 && {
        tools,
        tool_choice: "auto",
        parallel_tool_calls: true,
      }),
      ...(settings?.temperature !== undefined && {
        temperature: settings.temperature,
      }),
      ...(settings?.maxTokens !== undefined && {
        max_output_tokens: settings.maxTokens,
      }),
      ...(settings?.topP !== undefined && { top_p: settings.topP }),
      ...(settings?.frequencyPenalty !== undefined && {
        frequency_penalty: settings.frequencyPenalty,
      }),
      ...(settings?.presencePenalty !== undefined && {
        presence_penalty: settings.presencePenalty,
      }),
      ...(settings?.reasoningEffort !== undefined && {
        reasoning: { effort: settings.reasoningEffort },
      }),
    };
  }

  private toCompletion(
    response: LMStudioResponse,
    request: LMStudioResponsesRequest,
  ): ChatCompletion {
    const toolCalls = readToolCalls(response.output);
    const content = readOutputText(response.output);
    const reasoning = readReasoning(response.output);
    const finishReason = responseFinishReason(response, toolCalls.length > 0, request.requireCompleteOutput);
    if (toolCalls.length === 0 && !content) {
      throw new LLMResponseIncompleteError(
        "LM Studio returned no final assistant content",
      );
    }
    if (request.outputFormat && content) {
      requireJsonObject(content, "LM Studio");
    }
    return {
      id: response.id ?? "lmstudio-response",
      object: "chat.completion",
      created: response.created_at ?? 0,
      model: response.model ?? request.providerModel,
      choices: [{
        index: 0,
        finish_reason: finishReason,
        logprobs: null,
        message: {
          role: "assistant",
          content,
          ...(reasoning ? { reasoning } : {}),
          ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
          refusal: null,
        },
      }],
      // The shared completion contract requires complete totals; omitted usage
      // keeps the durable reservation when native metrics are incomplete.
      ...(response.usage?.input_tokens !== undefined && response.usage.output_tokens !== undefined && {
        usage: {
          prompt_tokens: response.usage.input_tokens,
          completion_tokens: response.usage.output_tokens,
          total_tokens: response.usage.total_tokens
            ?? response.usage.input_tokens + response.usage.output_tokens,
        },
      }),
    } as ChatCompletion;
  }
}

function toResponsesInput(
  messages: readonly ChatCompletionMessageParam[],
  outputFormat?: "json_object",
): unknown[] {
  const input = messages.flatMap(toResponsesInputItems);
  if (outputFormat) {
    input.unshift({
      role: "system",
      content: [{
        type: "input_text",
        text: "Return exactly one valid JSON object and no surrounding prose.",
      }],
    });
  }
  return input;
}

function toResponsesInputItems(message: ChatCompletionMessageParam): unknown[] {
  if (message.role === "assistant" && message.tool_calls?.length) {
    return toAssistantResponseItems(message);
  }
  if (message.role === "tool") {
    return [{
      type: "function_call_output",
      call_id: message.tool_call_id,
      output: typeof message.content === "string"
        ? message.content
        : JSON.stringify(message.content),
    }];
  }
  return [{
    role: message.role === "developer" ? "system" : message.role,
    content: toResponsesContent(message),
  }];
}

function toAssistantResponseItems(
  message: Extract<ChatCompletionMessageParam, { role: "assistant" }>,
): unknown[] {
  const items: unknown[] = [];
  if (typeof message.content === "string" && message.content) {
    items.push({
      role: "assistant",
      content: [{ type: "output_text", text: message.content }],
    });
  }
  for (const call of message.tool_calls ?? []) {
    if (call.type !== "function") continue;
    items.push({
      type: "function_call",
      id: call.id,
      call_id: call.id,
      name: call.function.name,
      arguments: call.function.arguments,
    });
  }
  return items;
}

function toResponsesContent(message: ChatCompletionMessageParam): unknown[] {
  if (typeof message.content === "string") {
    return [{
      type: message.role === "assistant" ? "output_text" : "input_text",
      text: message.content,
    }];
  }
  if (!Array.isArray(message.content)) return [];
  const content: unknown[] = [];
  for (const item of message.content) {
    if (item.type === "text") {
      content.push({
        type: message.role === "assistant" ? "output_text" : "input_text",
        text: item.text,
      });
      continue;
    }
    if (item.type === "image_url") {
      content.push({ type: "input_image", image_url: item.image_url.url });
    }
  }
  return content;
}

function readToolCalls(
  output: LMStudioOutputItem[] | undefined,
): Array<{
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}> {
  return (output ?? [])
    .filter((item): item is Extract<LMStudioOutputItem, { type: "function_call" }> =>
      item.type === "function_call",
    )
    .map((item, index) => ({
      id: item.call_id ?? item.id ?? `lmstudio_call_${index}`,
      type: "function",
      function: {
        name: item.name ?? "",
        arguments: item.arguments ?? "{}",
      },
    }));
}

function readOutputText(output: LMStudioOutputItem[] | undefined): string {
  return (output ?? [])
    .filter((item): item is Extract<LMStudioOutputItem, { type: "message" }> =>
      item.type === "message",
    )
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text ?? "")
    .join("");
}

function readReasoning(output: LMStudioOutputItem[] | undefined): string {
  return (output ?? [])
    .filter((item): item is Extract<LMStudioOutputItem, { type: "reasoning" }> =>
      item.type === "reasoning",
    )
    .flatMap((item) => [...(item.summary ?? []), ...(item.content ?? [])])
    .map((part) => part.text ?? "")
    .filter(Boolean)
    .join("\n");
}

function responseFinishReason(
  response: LMStudioResponse | undefined,
  hasToolCalls: boolean,
  requireCompleteOutput?: boolean,
): "stop" | "length" | "tool_calls" {
  if (!response) {
    throw new LLMResponseIncompleteError(
      "LM Studio stream ended without a terminal response",
    );
  }
  if (response.status === "failed" || response.error) {
    throw new Error("LM Studio response failed");
  }
  if (response.status === "incomplete") {
    if (!requireCompleteOutput && !hasToolCalls) return "length";

    throw new LLMResponseIncompleteError(
      response.incomplete_details?.reason === "max_output_tokens" ? "max_output_tokens" : "LM Studio returned an incomplete response",
    );
  }
  if (response.status !== "completed") {
    throw new LLMResponseIncompleteError(
      "LM Studio returned an incomplete response",
    );
  }
  return hasToolCalls ? "tool_calls" : "stop";
}

function streamChunk(
  model: string,
  delta: OpenAICompatibleChatCompletionChunk["choices"][number]["delta"],
  finishReason: "stop" | "length" | "tool_calls" | null = null,
): OpenAICompatibleChatCompletionChunk {
  return {
    id: "lmstudio-response-stream",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: [{
      index: 0,
      delta,
      finish_reason: finishReason,
    }],
  };
}

function translateStreamEvent(
  event: LMStudioStreamEvent,
  state: LMStudioStreamState,
  request: LMStudioResponsesRequest,
): OpenAICompatibleChatCompletionChunk | undefined {
  if (event.type === "response.output_text.delta" && event.delta) {
    state.fullContent += event.delta;
    return streamChunk(request.providerModel, { content: event.delta });
  }
  if (isReasoningDelta(event)) {
    return streamChunk(request.providerModel, { reasoning: event.delta });
  }
  if (event.type === "response.output_item.added"
    && event.item?.type === "function_call") {
    state.sawToolCalls = true;
    return streamChunk(request.providerModel, {
      tool_calls: [{
        index: resolveToolCallOrdinal(state, event.output_index),
        id: event.item.call_id ?? event.item.id ?? "lmstudio_call_0",
        type: "function",
        function: {
          name: event.item.name ?? "",
          arguments: "",
        },
      }],
    });
  }
  if (event.type === "response.function_call_arguments.delta" && event.delta) {
    return streamChunk(request.providerModel, {
      tool_calls: [{
        index: resolveToolCallOrdinal(state, event.output_index),
        function: { arguments: event.delta },
      }],
    });
  }
  if (!isTerminalEvent(event)) return undefined;
  state.terminal = event.response;
  const finishReason = responseFinishReason(state.terminal, state.sawToolCalls, request.requireCompleteOutput);
  validateTerminalStreamContent(state, request, finishReason);
  return streamChunk(request.providerModel, {}, finishReason);
}

function resolveToolCallOrdinal(
  state: LMStudioStreamState,
  outputIndex: number | undefined,
): number {
  if (outputIndex === undefined) return 0;
  const existing = state.toolCallOrdinals.get(outputIndex);
  if (existing !== undefined) return existing;
  const ordinal = state.toolCallOrdinals.size;
  state.toolCallOrdinals.set(outputIndex, ordinal);
  return ordinal;
}

function isReasoningDelta(
  event: LMStudioStreamEvent,
): event is LMStudioStreamEvent & { delta: string } {
  return (event.type === "response.reasoning_text.delta"
      || event.type === "response.reasoning_summary_text.delta")
    && Boolean(event.delta);
}

function isTerminalEvent(event: LMStudioStreamEvent): boolean {
  return event.type === "response.completed"
    || event.type === "response.incomplete"
    || event.type === "response.failed";
}

function validateTerminalStreamContent(
  state: LMStudioStreamState,
  request: LMStudioResponsesRequest,
  finishReason: "stop" | "length" | "tool_calls",
): void {
  if (finishReason === "stop" && !state.fullContent) {
    throw new LLMResponseIncompleteError(
      "LM Studio returned no final assistant content",
    );
  }
  if (request.outputFormat && state.fullContent) {
    requireJsonObject(state.fullContent, "LM Studio");
  }
}

async function readJson<T>(response: Response): Promise<T> {
  try {
    return await response.json() as T;
  } catch (error) {
    throw new Error("LM Studio returned malformed JSON", { cause: error });
  }
}

async function* readSse<T>(
  response: Response,
  signal: AbortSignal,
): AsyncGenerator<T> {
  if (!response.body) throw new Error("LM Studio returned an empty stream");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let reachedEnd = false;
  try {
    while (true) {
      if (signal.aborted) throw signal.reason;
      const { value, done } = await reader.read();
      buffer += value ?? "";
      const complete = takeCompleteSseLines(buffer);
      buffer = complete.remainder;
      for (const line of complete.lines) {
        const parsed = parseSseDataLine<T>(line);
        if (parsed !== undefined) yield parsed;
      }
      if (done) {
        reachedEnd = true;
        break;
      }
    }
    const finalEvent = parseSseDataLine<T>(stripCarriageReturn(buffer));
    if (finalEvent !== undefined) yield finalEvent;
  } catch (error) {
    if (isAbortOrTimeout(error)) throw error;
    throw new Error("LM Studio returned a malformed response stream", {
      cause: error,
    });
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

function takeCompleteSseLines(buffer: string): {
  readonly lines: readonly string[];
  readonly remainder: string;
} {
  const lines: string[] = [];
  let start = 0;
  let newline = buffer.indexOf("\n", start);
  while (newline >= 0) {
    lines.push(stripCarriageReturn(buffer.slice(start, newline)));
    start = newline + 1;
    newline = buffer.indexOf("\n", start);
  }
  return { lines, remainder: buffer.slice(start) };
}

function stripCarriageReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function parseSseDataLine<T>(line: string): T | undefined {
  if (!line.startsWith("data:")) return undefined;
  let data = line.slice("data:".length);
  if (data.startsWith(" ")) data = data.slice(1);
  if (!data || data === "[DONE]") return undefined;
  return JSON.parse(data) as T;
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
