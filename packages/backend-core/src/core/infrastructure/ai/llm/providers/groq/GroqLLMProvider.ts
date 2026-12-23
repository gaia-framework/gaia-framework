import { getToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import { inject, injectable } from "inversify";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { GroqService } from "./GroqService.js";
import {
  ChatCompletionCanonicalToolTurn,
  ChatCompletionService,
  restoreChatCompletionContext,
} from "../../../../services/chat/ChatCompletionService.js";
import CoreTypes from "../../../../di/types.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { GroqChatMessageMapper } from "../../../../mappers/chat/groq/GroqChatMessageMapper.js";
import { ChatCompletionAssistantMessageParam, ChatCompletionMessageParam } from "groq-sdk/resources/chat/completions";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { LLMResponse, LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { ConfigService } from "@gaia-framework/config";
import { ChatCompletionStreamService } from "../../../../services/chat/ChatCompletionStreamService.js";
import { LLMExecutionEvent } from "../../../../../domain/models/messages/MessageEvent.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import {
  createOpenAICompatibleMessageCodec,
  createOpenAICompatibleStreamDecoder,
} from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";
import type Groq from "groq-sdk";
import { withContextOverflowRecovery } from '../../execution/ContextOverflowRecovery.js';

const groqChatCodec = createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>();
const groqStreamDecoder = createOpenAICompatibleStreamDecoder<Groq.Chat.Completions.ChatCompletionChunk>();

@injectable()
export class GroqLLMProvider extends BaseLLMProvider {
  readonly id: string = 'groq';

  supportsBoundedSubagentExecution(_model: string): boolean { return true; }
  supportsSubagentCoordination = (model: string) => !model.startsWith('groq/llava');


  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.GroqService) private readonly groqService: GroqService,
    @inject(CoreTypes.ChatCompletionService) private readonly chatCompletionService: ChatCompletionService,
    @inject(CoreTypes.ChatMessageTransformer) private readonly messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.GroqChatMessageMapper) private readonly messageMapper: GroqChatMessageMapper,
    @inject(CoreTypes.ChatCompletionStreamService) protected chatCompletionStreamService: ChatCompletionStreamService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    super();
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    const {
      messages,
      model,
      userId,
      tools,
      instructions,
      settings,
      abortSignal,
      toolExecutionContext,
      runId,
      conversationId,
      approvalResumeCheckpoint,
    } = options;

    try {
      const mappedMessages: ChatCompletionMessageParam[] = await this.transformAndMapMessages(messages, this.messageTransformer, this.messageMapper);

      if (instructions) {
        mappedMessages.unshift({
          role: 'system',
          content: instructions,
        })
      }

      const chatResponse = await this.processChatWithTools(
        mappedMessages,
        model,
        userId,
        tools,
        abortSignal,
        toolExecutionContext,
        runId,
        conversationId,
        approvalResumeCheckpoint,
        settings,
      );

      return isApprovalRequiredEvent(chatResponse)
        ? chatResponse
        : this.messageMapper.convertToMessage(chatResponse);
    } catch (error) {
      if (abortSignal?.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw error;
      }
      throw error;
    }
  }

  async *getResponseStream(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    const {
      messages,
      model,
      tools,
      instructions,
      settings,
      userId,
      conversationId,
      abortSignal,
      toolExecutionContext,
      runId,
      approvalResumeCheckpoint,
    } = options;

    const mappedMessages: ChatCompletionMessageParam[] = await this.transformAndMapMessages(messages, this.messageTransformer, this.messageMapper);

    if (instructions) {
      mappedMessages.unshift({
        role: 'system',
        content: instructions,
      });
    }

    // The legacy Llava endpoint accepts only its latest native vision message.
    // Checkpoint that exact input, including media, rather than a history the transport omits.
    if (model.startsWith('groq/llava') && toolExecutionContext?.executionSession) {
      mappedMessages.splice(0, Math.max(0, mappedMessages.length - 1));
    }

    const contextAdapter = toolExecutionContext?.executionSession ? this.groqService.createContextAdapter(model, tools, toolExecutionContext, settings) : undefined;
    const providerStream = approvalResumeCheckpoint || toolExecutionContext?.executionSession
      ? null
      : await this.groqService.getChatCompletionStream(
        mappedMessages,
        model,
        tools,
        settings,
        abortSignal,
        toolExecutionContext,
      );

    const createChatCompletionStream = async (
      messages: readonly ChatCompletionMessageParam[],
      model: string,
      tools?: readonly ToolReference[] | null,
      _settings?: LLMSettings | null,
      abortSignal?: AbortSignal | null,
    ) => {
      return await this.groqService.getChatCompletionStream(messages, model, tools,
        contextAdapter ? { ...settings, maxTokens: contextAdapter.reservedOutputTokens } : settings, abortSignal, toolExecutionContext);

    };

    for await (const event of this.chatCompletionStreamService.getResponseStream(
      createChatCompletionStream,
      providerStream,
      mappedMessages,
      model,
      tools,
      groqChatCodec,
      groqStreamDecoder,
      userId,
      conversationId,
      abortSignal,
      toolExecutionContext,
      {
        maximumToolCallTurns: this.configService.getNumber('ai.llm.options.maxToolCallIterations'),
        assistantContentPrefix: options.assistantContentPrefix,
        runId,
        approvalResumeCheckpoint,
        contextAdapter,
      },
    )) {
      yield event;
    }
  }

  private async processChatWithTools(
    messages: ChatCompletionMessageParam[],
    model: string,
    userId: string,
    tools?: ToolReference[] | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: LLMResponseOptions['toolExecutionContext'],
    runId?: string,
    conversationId?: string | null,
    approvalResumeCheckpoint?: LLMResponseOptions['approvalResumeCheckpoint'],
    settings?: LLMSettings | null,
  ): Promise<ChatCompletionAssistantMessageParam | import("../../../../../domain/models/messages/MessageEvent.js").ApprovalRequiredEvent> {
    const maxToolIterations = this.configService.getNumber('ai.llm.options.maxToolCallIterations');
    let attempts = 0;

    let localMessages = model.startsWith('groq/llava') && toolExecutionContext?.executionSession
      ? messages.slice(-1) : [...messages];
    const baseMessageCount = messages.length;
    const continuationTurns: ChatCompletionCanonicalToolTurn[] = [];

    if (approvalResumeCheckpoint) {
      const resumed = await this.chatCompletionService.resumeToolCompletionResponse(
        approvalResumeCheckpoint,
        model,
        groqChatCodec,
        toolExecutionContext!,
        tools,
        abortSignal,
      );

      if (resumed.kind === "approval_required") return resumed.event;

      localMessages = restoreChatCompletionContext(localMessages, resumed.messages, approvalResumeCheckpoint, toolExecutionContext);
      continuationTurns.push(...resumed.continuationTurns);
      tools = resumed.remainingTools ?? tools;
      attempts = continuationTurns.length;
    }

    const budget = getToolRoundBudget(maxToolIterations, toolExecutionContext, attempts);
    const contextAdapter = toolExecutionContext?.executionSession ? this.groqService.createContextAdapter(model, tools, toolExecutionContext, settings) : undefined;

    while (true) {
      if (toolExecutionContext?.executionSession) {
        localMessages = await toolExecutionContext.executionSession.prepareRequest(
          { provider: 'chat_completions', model, codecVersion: 1 }, localMessages, contextAdapter,
        );
      }

      const chatCompletion = await withContextOverflowRecovery(toolExecutionContext, () => this.chatCompletionService.getChatCompletion(
        (requestMessages, requestModel, requestTools, requestSettings, signal) => this.groqService.getChatCompletion(
          requestMessages, requestModel, requestTools, requestSettings, signal, toolExecutionContext,
        ),
        localMessages,
        model,
        tools,
        contextAdapter ? { ...settings, maxTokens: contextAdapter.reservedOutputTokens } : settings,

        abortSignal,
        toolExecutionContext,
      ), reduced => { localMessages = [...reduced] as ChatCompletionMessageParam[]; });

      const toolCalls = chatCompletion.choices[0].message.tool_calls;

      if (!toolCalls || toolCalls.length === 0) {
        return {
          role: 'assistant',
          content: (chatCompletion.choices[0].message.content ?? "").trim()
        }
      }

      budget.consume();

      const toolTurn = await this.chatCompletionService.handleApprovalAwareToolCompletionResponse(
        chatCompletion,
        model,
        groqChatCodec,
        userId,
        conversationId,
        abortSignal,
        toolExecutionContext,
        runId,
        tools,
        baseMessageCount,
        continuationTurns,
      );

      if (toolTurn.kind === "approval_required") return toolTurn.event;

      localMessages.push(...toolTurn.messages);
      continuationTurns.push(...toolTurn.continuationTurns);
    }

  }

  async isValidModel(model: string) {
    if (!this.configService.getBoolean('ai.llm.providers.groq.enabled')) {
      return false;
    }
    return this.groqService.isValidModel(model);
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean('ai.llm.providers.groq.enabled')) {
      return [];
    }
    return this.groqService.getModels();
  }
}

function isApprovalRequiredEvent(
  value: ChatCompletionAssistantMessageParam | import("../../../../../domain/models/messages/MessageEvent.js").ApprovalRequiredEvent,
): value is import("../../../../../domain/models/messages/MessageEvent.js").ApprovalRequiredEvent {
  return "event" in value && value.event === "approval.required";
}
