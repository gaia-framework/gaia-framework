import { observeChatStream } from '../../../../services/chat/InferenceObservation.js';
import { executeProviderChat, executeProviderChatEvents, createProviderChatContextAdapter } from '../../execution/ProviderChatExecution.js';
import type { LLMResponse, LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { getToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import { inject, injectable } from "inversify";
import type {
  ChatCompletionAssistantMessageParam,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions.js";
import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import {
  mergeAssistantDisplayContentPrefix,
} from "../../../../../domain/models/messages/ContentItemGuards.js";
import type {
  Message,
  MessageContentInput,
  ToolInvocationContentItem,
  ToolInvocationStatus,
} from "../../../../../domain/models/messages/Message.js";
import type { LLMExecutionEvent } from "../../../../../domain/models/messages/MessageEvent.js";
import type { RunApprovalJsonValue } from "../../../../../domain/models/runs/RunApproval.js";
import type { ToolInvocationService } from "../../../../../domain/services/tools/ToolInvocationService.js";
import type { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../di/types.js";
import { transformAndMapMessages } from "../../../../mappers/chat/transformAndMapMessages.js";
import { OpenAIChatMessageMapper } from "../../../../mappers/chat/openai/OpenAIChatMessageMapper.js";
import { ChatCompletionService } from "../../../../services/chat/ChatCompletionService.js";
import { ChatCompletionStreamService } from "../../../../services/chat/ChatCompletionStreamService.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { ChatCompletion } from "../../../../models/chat/completions/ChatCompletion.js";
import { validateChatCompletionResponse } from "../../../../models/chat/completions/ChatCompletionResponseValidator.js";
import { ChatCompletionRequest } from "../../../../models/chat/completions/ChatCompletionRequest.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import {
  createOpenAICompatibleMessageCodec,
  createOpenAICompatibleStreamDecoder,
  OpenAICompatibleChatCompletionChunk,
} from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";

const localChatCodec = createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>();
const reasoningChatCodec = createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>({ preserveToolCallReasoning: true });
function messageCodec(adapter: LocalLLMChatAdapter) {
  return adapter.preserveToolCallReasoning ? reasoningChatCodec : localChatCodec;
}
const localStreamDecoder = createOpenAICompatibleStreamDecoder<
  OpenAICompatibleChatCompletionChunk
>();

/**
 * Adapters own their inference protocol and share GAIA's trusted tool loop.
 */
export interface LocalLLMChatAdapter {
  readonly providerId: string;
  readonly preserveToolCallReasoning?: boolean;
  /** Optional wire format for providers supporting additional chat content blocks. */
  readonly inputMapper?: OpenAIChatMessageMapper;
  getModelInfo(model: string): Promise<LLMInfo>;
  validateRequest(modelInfo: LLMInfo, options: LLMResponseOptions): Promise<void>;
  complete(
    messages: readonly ChatCompletionMessageParam[],
    modelInfo: LLMInfo,
    options: LLMResponseOptions,
  ): Promise<unknown>;
  stream(
    messages: readonly ChatCompletionMessageParam[],
    modelInfo: LLMInfo,
    options: LLMResponseOptions,
  ): Promise<AsyncIterable<OpenAICompatibleChatCompletionChunk>>;
}

@injectable()
export class LocalLLMChatProviderService {
  constructor(
    @inject(CoreTypes.ChatCompletionService)
    private readonly chatCompletionService: ChatCompletionService,
    @inject(CoreTypes.ChatCompletionStreamService)
    private readonly chatCompletionStreamService: ChatCompletionStreamService,
    @inject(CoreTypes.ToolInvocationService)
    private readonly toolInvocationService: ToolInvocationService,
    @inject(CoreTypes.ChatMessageTransformer)
    private readonly messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.OpenAIChatMessageMapper)
    private readonly messageMapper: OpenAIChatMessageMapper,
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
  ) {}

  async getResponse(
    adapter: LocalLLMChatAdapter,
    options: LLMResponseOptions,
  ): Promise<LLMResponse> {
    const modelInfo = await adapter.getModelInfo(options.model);

    await adapter.validateRequest(modelInfo, options);

    const messages = await this.mapMessages(options, adapter);
    const completionRequest = this.createCompletionRequest(adapter, modelInfo, options);

    if (options.toolExecutionContext?.executionSession) {
      return executeProviderChat({
        messages,
        options,
        modelInfo,
        request: completionRequest,
        codec: messageCodec(adapter),
        service: this.chatCompletionService,
        toMessage: message => this.toMessage(message, options.conversationId ?? undefined),
      });
    }

    const maximumIterations = this.configService.getNumber(
      "ai.llm.options.maxToolCallIterations",
    );
    const localMessages = [...messages];

    const budget = getToolRoundBudget(maximumIterations, options.toolExecutionContext);

    while (true) {
      const completion = await this.chatCompletionService.getChatCompletion(
        completionRequest,
        localMessages,
        options.model,
        options.tools,
        options.settings ?? undefined,
        options.abortSignal,
        options.toolExecutionContext,
      );
      const choice = completion.choices[0];

      if (!choice.message.tool_calls?.length) {
        return this.toMessage(choice.message, options.conversationId ?? undefined);
      }

      budget.consume();

      const responses = await this.chatCompletionService.handleToolCompletionResponse(
        completion,
        options.model,
        messageCodec(adapter),
        options.userId,
        options.conversationId,
        options.abortSignal,
        options.toolExecutionContext,
        adapter.providerId,
      );

      localMessages.push(...responses);
    }
  }

  async *getResponseStream(
    adapter: LocalLLMChatAdapter,
    options: LLMResponseOptions,
  ): AsyncGenerator<LLMExecutionEvent> {
    const modelInfo = await adapter.getModelInfo(options.model);

    await adapter.validateRequest(modelInfo, options);

    const messages = await this.mapMessages(options, adapter);
    const createStream = (
      nextMessages: readonly ChatCompletionMessageParam[],
      _model: string,
      tools: readonly ToolReference[] | null | undefined = options.tools,
      settings: LLMSettings | null | undefined = options.settings,
      abortSignal = options.abortSignal,
    ) => observeChatStream(options.model, () => adapter.stream(nextMessages, modelInfo, {
      ...options,
      tools: tools ? [...tools] : tools,
      settings,
      abortSignal,
    }), abortSignal);
    const contextAdapter = options.toolExecutionContext?.executionSession
      ? createProviderChatContextAdapter({
        options,
        modelInfo,
        request: this.createCompletionRequest(adapter, modelInfo, options),
        codec: messageCodec(adapter),
        toolDefinitions: this.chatCompletionService.getToolDefinitions(options.tools)
      })
      : undefined;
    const initialStream = options.approvalResumeCheckpoint || options.toolExecutionContext?.executionSession
      ? null : await createStream(messages, options.model);

    yield* this.chatCompletionStreamService.getResponseStream(
      createStream,
      initialStream,
      messages,
      options.model,
      options.tools,
      messageCodec(adapter),
      localStreamDecoder,
      options.userId,
      options.conversationId,
      options.abortSignal,
      options.toolExecutionContext,
      {
        runId: options.runId,
        maximumToolCallTurns: this.configService.getNumber(
          "ai.llm.options.maxToolCallIterations",
        ),
        assistantContentPrefix: options.assistantContentPrefix,
        requireCompleteOutput: options.requireCompleteOutput === true,
        approvalResumeCheckpoint: options.approvalResumeCheckpoint,
        contextAdapter,
      },
    );
  }

  async *getResponseEvents(
    adapter: LocalLLMChatAdapter,
    options: LLMResponseOptions,
  ): AsyncGenerator<LLMExecutionEvent> {
    if (options.toolExecutionContext?.executionSession) {
      const modelInfo = await adapter.getModelInfo(options.model);

      await adapter.validateRequest(modelInfo, options);
      const messages = await this.mapMessages(options, adapter);

      yield* executeProviderChatEvents({
        messages,
        options,
        modelInfo,
        codec: messageCodec(adapter),
        request: this.createCompletionRequest(adapter, modelInfo, options),
        service: this.chatCompletionService,
        toMessage: message => this.toMessage(message, options.conversationId ?? undefined)
      });

      return;
    }

    if (!options.runId) {
      const message = await this.getResponse(adapter, options);

      if (!('role' in message)) {
        yield message;

        return;
      }

      yield {
        event: "message.completed",
        type: "message.completed",
        message,
      };

      return;
    }

    const modelInfo = await adapter.getModelInfo(options.model);

    await adapter.validateRequest(modelInfo, options);

    const messages = await this.mapMessages(options, adapter);
    const completionRequest = this.createCompletionRequest(adapter, modelInfo, options);
    const maximumIterations = this.configService.getNumber(
      "ai.llm.options.maxToolCallIterations",
    );
    const localMessages = [...messages];
    const toolInvocations = new Map<string, ToolInvocationContentItem>();

    const budget = getToolRoundBudget(maximumIterations, options.toolExecutionContext);

    while (true) {
      const completion = await this.chatCompletionService.getChatCompletion(
        completionRequest,
        localMessages,
        options.model,
        options.tools,
        options.settings ?? undefined,
        options.abortSignal,
        options.toolExecutionContext,
      );
      const choice = completion.choices[0];
      const toolCalls = choice.message.tool_calls ?? [];

      if (toolCalls.length === 0) {
        const message = this.toMessage(
          choice.message,
          options.conversationId ?? undefined,
        );
        const contentPrefix = [
          ...(options.assistantContentPrefix ?? []),
          ...toolInvocations.values(),
        ];

        yield {
          event: "message.completed",
          type: "message.completed",
          message: {
            ...message,
            content: mergeAssistantDisplayContentPrefix(
              message.content,
              contentPrefix,
            ),
          },
        };

        return;
      }

      budget.consume();

      for (const toolCall of toolCalls) {
        const invocation = await this.toolInvocationService.recordProviderToolInvocation({
          runId: options.runId,
          userId: options.userId,
          conversationId: options.conversationId,
          provider: adapter.providerId,
          providerResponseId: completion.id,
          providerToolCallId: toolCall.id,
          functionName: toolCall.function.name,
          rawArguments: toJsonValue(toolCall.function.arguments),
          status: "started",
        });

        toolInvocations.set(invocation.toolInvocationId, invocation);
        yield toToolInvocationEvent(invocation);
      }

      const responses = await this.chatCompletionService.handleToolCompletionResponse(
        completion,
        options.model,
        messageCodec(adapter),
        options.userId,
        options.conversationId,
        options.abortSignal,
        options.toolExecutionContext,
        adapter.providerId,
      );
      const responseMessages = responses;

      for (const toolCall of toolCalls) {
        const resultMessage = responseMessages.find(
          (message) => isToolResultMessage(message)
            && message.tool_call_id === toolCall.id,
        );
        const rawResult = toJsonValue(readToolResult(resultMessage?.content));
        const invocation = await this.toolInvocationService.updateProviderToolInvocation({
          runId: options.runId,
          userId: options.userId,
          conversationId: options.conversationId,
          provider: adapter.providerId,
          providerResponseId: completion.id,
          providerToolCallId: toolCall.id,
          functionName: toolCall.function.name,
          rawArguments: toJsonValue(toolCall.function.arguments),
          rawResult,
          status: classifyToolResult(rawResult),
        });

        toolInvocations.set(invocation.toolInvocationId, invocation);
        yield toToolInvocationEvent(invocation);
      }

      localMessages.push(...responseMessages);
    }
  }

  private async mapMessages(
    options: LLMResponseOptions, adapter: LocalLLMChatAdapter,
  ): Promise<ChatCompletionMessageParam[]> {
    const messages = await transformAndMapMessages(
      options.messages,
      this.messageTransformer,
      adapter.inputMapper ?? this.messageMapper,
    );

    if (options.instructions) {
      messages.unshift({ role: "system", content: options.instructions });
    }

    return messages;
  }

  private createCompletionRequest(
    adapter: LocalLLMChatAdapter,
    modelInfo: LLMInfo,
    options: LLMResponseOptions,
  ): ChatCompletionRequest<ChatCompletionMessageParam> {
    return async (
      messages: readonly ChatCompletionMessageParam[],
      _model: string,
      tools: readonly ToolReference[] | null | undefined = options.tools,
      settings: LLMSettings | null | undefined = options.settings ?? undefined,
      abortSignal = options.abortSignal,
    ) => validateChatCompletionResponse(
      await adapter.complete(messages, modelInfo, {
        ...options,
        tools: tools ? [...tools] : tools,
        settings,
        abortSignal,
      }),
      undefined,
      adapter,
    );
  }

  private toMessage(
    message: ChatCompletion["choices"][number]["message"],
    conversationId?: string,
  ): Message<MessageContentInput> {
    const mapped = this.messageMapper.convertToMessage(
      message as ChatCompletionAssistantMessageParam,
      conversationId,
    );
    const reasoning = readNormalizedReasoning(message);

    if (!reasoning) return mapped;

    return {
      ...mapped,
      content: [{ type: "reasoning_text", text: reasoning }, ...mapped.content],
    };
  }
}

function toToolInvocationEvent(toolInvocation: ToolInvocationContentItem): LLMExecutionEvent {
  return {
    event: "message.tool_invocation.updated",
    type: "message.tool_invocation.updated",
    toolInvocation,
  };
}

function readToolResult(content: unknown): string {
  if (typeof content === "string") return content;
  return JSON.stringify(content ?? null);
}

function isToolResultMessage(
  message: ChatCompletionMessageParam,
): message is Extract<ChatCompletionMessageParam, { role: "tool" }> {
  return message.role === "tool";
}

function toJsonValue(value: string): RunApprovalJsonValue {
  try {
    return JSON.parse(value) as RunApprovalJsonValue;
  } catch {
    return value;
  }
}

function classifyToolResult(result: RunApprovalJsonValue): ToolInvocationStatus {
  const text = readToolErrorText(result);
  const normalized = text.trim().toLowerCase();

  return isExplicitToolError(result)
    || normalized.startsWith("error executing tool call")
    || normalized.startsWith("failed to correct")
    ? "failed"
    : "completed";
}

function isExplicitToolError(result: RunApprovalJsonValue): boolean {
  return result !== null
    && typeof result === "object"
    && !Array.isArray(result)
    && typeof result.error === "string"
    && result.error.trim().length > 0;
}

function readToolErrorText(result: RunApprovalJsonValue): string {
  if (typeof result === "string") return result;

  if (!result || typeof result !== "object" || Array.isArray(result)) return "";

  return typeof result.error === "string" ? result.error : "";
}

export function readNormalizedReasoning(message: unknown): string {
  if (!message || typeof message !== "object") return "";

  const candidate = message as Record<string, unknown>;
  const value = candidate.reasoning ?? candidate.reasoning_content;

  return typeof value === "string" ? value : "";
}
