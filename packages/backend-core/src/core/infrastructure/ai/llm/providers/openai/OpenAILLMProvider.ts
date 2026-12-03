import { getToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import { LLMResponseIncompleteError } from '../../../../../domain/errors/LLMResponseIncompleteError.js';
import { inject, injectable } from "inversify";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { OpenAIChatCompletionsService } from "./chat-completions/OpenAIChatCompletionsService.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import {
  ChatCompletionCanonicalToolTurn,
  ChatCompletionService,
  restoreChatCompletionContext,
} from "../../../../services/chat/ChatCompletionService.js";
import CoreTypes from "../../../../di/types.js";
import { OpenAIResponsesApiService } from "./responses/OpenAIResponsesApiService.js";
import { Message, MessageContentInput, MessageRole } from "../../../../../domain/models/messages/Message.js";
import { isAssistantDisplayContentItem, mergeAssistantDisplayContentPrefix, withGaiaTextContentItemIds } from "../../../../../domain/models/messages/ContentItemGuards.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { ChatCompletionAssistantMessageParam, ChatCompletionMessageParam } from "openai/resources/chat/index.mjs";
import { ResponseInput } from "openai/resources/responses/responses.js";
import { LLMResponse, LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { ConfigService } from "@gaia-framework/config";
import { LLMExecutionEvent } from "../../../../../domain/models/messages/MessageEvent.js";
import { ResponsesApiStreamService, type CreateResponsesStreamFn } from "../../../../services/chat/ResponsesApiStreamService.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import {
  isOperationCancelledError,
  toOperationCancelledError,
} from "../../../../../domain/errors/OperationCancelledError.js";
import { RunApprovalCheckpoint } from "../../../../../domain/models/runs/RunApproval.js";
import { OpenAIResponsesApiApprovalRequiredResult, OpenAIResponsesApiResult } from "./responses/OpenAIResponsesApiService.js";
import { OpenAIChatMessageMapper } from "../../../../mappers/chat/openai/OpenAIChatMessageMapper.js";
import { OpenAIResponsesApiMessageMapper } from "../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js";
import { ChatCompletionStreamService } from "../../../../services/chat/ChatCompletionStreamService.js";
import { OpenAIModelNotSupportedError, openaiModelInfo, requireOpenAIModelInfo } from "./OpenAIConfig.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { prepareOpenAIResponsesInput } from "./responses/OpenAIResponsesInput.js";
import { resolveOpenAIResponseSettings } from "./responses/OpenAIResponseSettingsPolicy.js";
import {
  createOpenAICompatibleMessageCodec,
  createOpenAICompatibleStreamDecoder,
} from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";
import type { ChatCompletionChunk } from "openai/resources/chat/completions.js";
import { withContextOverflowRecovery } from '../../execution/ContextOverflowRecovery.js';

const openAIChatCodec = createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>();
const openAIStreamDecoder = createOpenAICompatibleStreamDecoder<ChatCompletionChunk>();

@injectable()
export class OpenAILLMProvider extends BaseLLMProvider {
  readonly id: string = 'openai';

  supportsBoundedSubagentExecution(_model: string): boolean {
    return true;
  }

  supportsVoiceFirstTool(model: string): boolean {
    return openaiModelInfo.some(info => info.id === model && info.api === 'responses' && info.supportsTools === true);
  }



  override supportsToolFreeCompletion(model: string): boolean {
    return !model.includes('deep-research');
  }

  supportsFinalCandidatePolicy(model: string): boolean {
    return !model.includes("deep-research") && openaiModelInfo.some(info => info.id === model && info.api === "responses");
  }

  supportsStructuredOutput(model: string): boolean {
    return this.supportsToolFreeCompletion(model)
      && openaiModelInfo.some(info => info.id === model && info.api === 'responses' && info.supportsStructuredOutputs === true);
  }

  private validateOutputSchema(options: LLMResponseOptions): void {
    if (!options.outputSchema) return;

    if (!this.supportsStructuredOutput(options.model)) throw new Error('Structured output requires a supported OpenAI Responses model');

    if (options.tools?.length) throw new Error('Structured output requires tool-free completion');
  }

  validateSettings(model: string, settings?: LLMSettings | null): void {
    resolveOpenAIResponseSettings(this.requireModelInfo(model), settings);
  }

  constructor(

    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.OpenAIChatCompletionsService) private readonly openAIChatCompletionsService: OpenAIChatCompletionsService,
    @inject(CoreTypes.OpenAIResponsesApiService) private readonly openAiResponsesApiService: OpenAIResponsesApiService,
    @inject(CoreTypes.ChatCompletionService) private readonly chatCompletionService: ChatCompletionService,
    @inject(CoreTypes.ChatMessageTransformer) private readonly messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.OpenAIChatMessageMapper) private readonly chatCompletionsMapper: OpenAIChatMessageMapper,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper) private readonly responsesMapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ResponsesApiStreamService) private readonly responsesApiStreamService: ResponsesApiStreamService,
    @inject(CoreTypes.ChatCompletionStreamService) private readonly chatCompletionStreamService: ChatCompletionStreamService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    super();
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    this.validateOutputSchema(options);

    const {
      messages,
      model,
      tools,
      instructions,
      settings,
      userId,
      conversationId,
      abortSignal,
      runId,
      approvalResumeCheckpoint,
      assistantContentPrefix,
      toolExecutionContext,
      outputFormat,
      outputSchema,
      requireCompleteOutput,
      beforeFinalCandidate,
    } = options;

    try {
      const modelInfo = this.requireModelInfo(model);

      resolveOpenAIResponseSettings(modelInfo, settings);

      if (beforeFinalCandidate && !this.supportsFinalCandidatePolicy(model))
        throw new Error("Final candidate policy requires a supported Responses model");

      if (modelInfo.api === 'responses') {
        const preparedInput = prepareOpenAIResponsesInput(messages, instructions);
        const mappedMessages: ResponseInput = await this.transformAndMapMessages(
          preparedInput.messages,
          this.messageTransformer,
          this.responsesMapper,
        );
        const response = await this.getModelResponse(
          mappedMessages,
          model,
          userId,
          tools,
          preparedInput.instructions,
          settings,
          conversationId,
          abortSignal,
          runId,
          approvalResumeCheckpoint,
          toolExecutionContext,
          outputFormat,
          requireCompleteOutput,
          beforeFinalCandidate,
          assistantContentPrefix,
          outputSchema,
        );

        return this.mapResponsesResult(response, conversationId);
      }

      const mappedMessages = await this.transformAndMapMessages(
        messages,
        this.messageTransformer,
        this.chatCompletionsMapper,
      );

      if (instructions) {
        mappedMessages.unshift({ role: 'system', content: instructions });
      }

      const chatResponse = await this.processChatWithTools(
        mappedMessages,
        model,
        userId,
        tools,
        settings,
        conversationId,
        abortSignal,
        toolExecutionContext,
        runId,
        approvalResumeCheckpoint,
      );

      return isApprovalRequiredEvent(chatResponse)
        ? chatResponse
        : this.chatCompletionsMapper.convertToMessage(chatResponse, conversationId ?? undefined);
    } catch (error) {
      if (error instanceof OpenAIModelNotSupportedError) {
        throw error;
      }

      if (error instanceof LLMResponseIncompleteError) throw error;

      if (isOperationCancelledError(error, abortSignal)) {
        throw toOperationCancelledError(
          error,
          abortSignal,
          "OpenAI chat request cancelled",
        );
      }

      throw error;
    }
  }

  async *getResponseStream(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    this.validateOutputSchema(options);

    const {
      messages,
      model,
      tools,
      instructions,
      settings,
      userId,
      conversationId,
      abortSignal,
      runId,
      approvalResumeCheckpoint,
      assistantContentPrefix,
      toolExecutionContext,
      outputFormat,
      outputSchema,
      requireCompleteOutput,
      beforeFinalCandidate,
    } = options;

    try {
      const modelInfo = this.requireModelInfo(model);

      resolveOpenAIResponseSettings(modelInfo, settings);

      if (beforeFinalCandidate && !this.supportsFinalCandidatePolicy(model))
        throw new Error("Final candidate policy requires a supported Responses model");

      if (modelInfo.api === 'chat_completions') {
        yield* this.getChatCompletionsStream(options);

        return;
      }

      const preparedInput = prepareOpenAIResponsesInput(messages, instructions);
      const mappedMessages: ResponseInput = await this.transformAndMapMessages(
        preparedInput.messages,
        this.messageTransformer,
        this.responsesMapper,
      );

      const createResponsesStream: CreateResponsesStreamFn = (params, streamOptions, diagnosticContext) =>
        this.openAiResponsesApiService.getResponseStream(params, streamOptions, undefined, diagnosticContext);

      const stream = this.responsesApiStreamService.getResponseStream(
        createResponsesStream,
        {
          messages: mappedMessages,
          model,
          tools,
          instructions: preparedInput.instructions,
          settings,
          userId,
          conversationId,
          abortSignal,
          runId,
          approvalResumeCheckpoint,
          assistantContentPrefix,
          toolExecutionContext,
          outputFormat,
          outputSchema,
          requireCompleteOutput,
          beforeFinalCandidate,
        },
        {
          contextAdapter: toolExecutionContext?.executionSession ? this.openAiResponsesApiService.createContextAdapter({
            runId, conversationId, assistantContentPrefix, approvalResumeCheckpoint, outputFormat, outputSchema, requireCompleteOutput,
            messages: mappedMessages,
            model,
            tools,
            instructions: preparedInput.instructions,
            settings,
            userId,
            toolExecutionContext,
          }) : undefined,
        },
      );

      for await (const event of stream) {
        yield this.mapResponsesStreamEvent(event, conversationId);
      }

      return;
    } catch (error) {
      if (error instanceof OpenAIModelNotSupportedError) {
        throw error;
      }

      if (error instanceof LLMResponseIncompleteError) throw error;

      if (isOperationCancelledError(error, abortSignal)) {
        throw toOperationCancelledError(
          error,
          abortSignal,
          "OpenAI streaming request cancelled",
        );
      }

      throw error;
    }
  }

  async *getResponseEvents(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    this.validateOutputSchema(options);

    const {
      messages,
      model,
      tools,
      instructions,
      settings,
      userId,
      conversationId,
      abortSignal,
      runId,
      approvalResumeCheckpoint,
      assistantContentPrefix,
      toolExecutionContext,
      outputFormat,
      outputSchema,
      requireCompleteOutput,
      beforeFinalCandidate,
    } = options;

    try {
      const modelInfo = this.requireModelInfo(model);

      resolveOpenAIResponseSettings(modelInfo, settings);

      if (beforeFinalCandidate && !this.supportsFinalCandidatePolicy(model))
        throw new Error("Final candidate policy requires a supported Responses model");

      if (modelInfo.api !== 'responses') {
        yield* this.getChatCompletionsStream(options);

        return;
      }

      const preparedInput = prepareOpenAIResponsesInput(messages, instructions);
      const mappedMessages: ResponseInput = await this.transformAndMapMessages(
        preparedInput.messages,
        this.messageTransformer,
        this.responsesMapper,
      );

      for await (const event of this.openAiResponsesApiService.getResponseEvents({
        messages: mappedMessages,
        model,
        tools,
        instructions: preparedInput.instructions,
        settings,
        userId,
        conversationId,
        runId,
        approvalResumeCheckpoint,
        assistantContentPrefix,
        toolExecutionContext,
        outputFormat,
        outputSchema,
        requireCompleteOutput,
        beforeFinalCandidate,
      }, {
        signal: abortSignal,
      }, undefined, (response) => {
        return this.responsesMapper.convertToMessage(response.output, conversationId ?? undefined);
      })) {
        yield event;
      }
    } catch (error) {
      if (error instanceof OpenAIModelNotSupportedError) {
        throw error;
      }

      if (error instanceof LLMResponseIncompleteError) throw error;

      if (isOperationCancelledError(error, abortSignal)) {
        throw toOperationCancelledError(
          error,
          abortSignal,
          "OpenAI response event request cancelled",
        );
      }

      throw error;
    }
  }

  private async *getChatCompletionsStream(
    options: LLMResponseOptions,
  ): AsyncGenerator<LLMExecutionEvent> {
    this.validateOutputSchema(options);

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

    const mappedMessages = await this.transformAndMapMessages(
      messages,
      this.messageTransformer,
      this.chatCompletionsMapper,
    );

    if (instructions) {
      mappedMessages.unshift({ role: 'system', content: instructions });
    }

    const createStream = (
      nextMessages: readonly ChatCompletionMessageParam[],
      nextModel: string,
      nextTools?: readonly ToolReference[] | null,
      _settings?: LLMSettings | null,
      signal?: AbortSignal | null,
    ) => this.openAIChatCompletionsService.getChatCompletionStream(
      nextMessages,
      nextModel,
      nextTools,
      settings,
      signal,
      toolExecutionContext,
    );

    const initialStream = approvalResumeCheckpoint || toolExecutionContext?.executionSession
      ? null
      : await createStream(mappedMessages, model, tools, settings, abortSignal);

    yield* this.chatCompletionStreamService.getResponseStream(
      createStream,
      initialStream,
      mappedMessages,
      model,
      tools,
      openAIChatCodec,
      openAIStreamDecoder,
      userId,
      conversationId,
      abortSignal,
      toolExecutionContext,
      {
        maximumToolCallTurns: this.configService.getNumber('ai.llm.options.maxToolCallIterations'),
        requireCompleteOutput: options.requireCompleteOutput,
        runId,
        approvalResumeCheckpoint,
        contextAdapter: toolExecutionContext?.executionSession
          ? this.openAIChatCompletionsService.createContextAdapter(model, tools, settings, toolExecutionContext)
          : undefined,
      },
    );
  }

  private async processChatWithTools(
    messages: ChatCompletionMessageParam[],
    model: string,
    userId: string,
    tools?: ToolReference[] | null,
    settings?: LLMSettings | null,
    conversationId?: string | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: LLMResponseOptions['toolExecutionContext'],
    runId?: string,
    approvalResumeCheckpoint?: RunApprovalCheckpoint | null,
  ): Promise<ChatCompletionAssistantMessageParam | import("../../../../../domain/models/messages/MessageEvent.js").ApprovalRequiredEvent> {
    const maxToolIterations = this.configService.getNumber('ai.llm.options.maxToolCallIterations');
    let attempts = 0;

    let localMessages = [...messages];
    const baseMessageCount = messages.length;
    const continuationTurns: ChatCompletionCanonicalToolTurn[] = [];

    if (approvalResumeCheckpoint) {
      const resumed = await this.chatCompletionService.resumeToolCompletionResponse(
        approvalResumeCheckpoint,
        model,
        openAIChatCodec,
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

    while (true) {

      if (toolExecutionContext?.executionSession) {
        localMessages = await toolExecutionContext.executionSession.prepareRequest(
          { provider: 'chat_completions', model, codecVersion: 1 },
          localMessages,
          this.openAIChatCompletionsService.createContextAdapter(model, tools, settings, toolExecutionContext),
        );
      }

      const chatCompletion = await withContextOverflowRecovery(toolExecutionContext, () => this.chatCompletionService.getChatCompletion(
        (requestMessages, requestModel, requestTools, requestSettings, signal) => this.openAIChatCompletionsService.getChatCompletion(
          requestMessages, requestModel, requestTools, requestSettings, signal, toolExecutionContext,
        ),
        localMessages,
        model,
        tools,
        settings,
        abortSignal,
        toolExecutionContext,
      ), reduced => { localMessages = [...reduced] as ChatCompletionMessageParam[]; });

      const toolCalls = chatCompletion.choices[0].message.tool_calls;

      if (!toolCalls || toolCalls.length === 0) {
        const { role, content } = chatCompletion.choices[0].message;

        return {
          role,
          content: (content ?? "").trim(),
        }
      }

      budget.consume();

      const toolTurn = await this.chatCompletionService.handleApprovalAwareToolCompletionResponse(
        chatCompletion,
        model,
        openAIChatCodec,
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

  async getModelResponse(
    messages: ResponseInput,
    model: string,
    userId: string,
    tools?: ToolReference[] | null,
    instructions?: string | null,
    settings?: LLMSettings | null,
    conversationId?: string | null,
    abortSignal?: AbortSignal | null,
    runId?: string,
    approvalResumeCheckpoint?: RunApprovalCheckpoint | null,
    toolExecutionContext?: LLMResponseOptions['toolExecutionContext'],
    outputFormat?: LLMResponseOptions['outputFormat'],
    requireCompleteOutput?: boolean,
    beforeFinalCandidate?: LLMResponseOptions['beforeFinalCandidate'],
    assistantContentPrefix?: LLMResponseOptions['assistantContentPrefix'],
    outputSchema?: LLMResponseOptions['outputSchema'],
  ): Promise<OpenAIResponsesApiResult> {
    try {
      return await this.openAiResponsesApiService.getResponse({
        messages,
        model,
        tools,
        instructions,
        settings,
        userId,
        conversationId,
        runId,
        approvalResumeCheckpoint,
        toolExecutionContext,
        outputFormat,
        outputSchema,
        requireCompleteOutput,
        beforeFinalCandidate,
        assistantContentPrefix,
      }, {
        signal: abortSignal,
      }, undefined, response => this.responsesMapper.convertToMessage(response.output, conversationId ?? undefined));
    } catch (error) {
      if (error instanceof LLMResponseIncompleteError) throw error;

      if (isOperationCancelledError(error, abortSignal)) {
        throw toOperationCancelledError(
          error,
          abortSignal,
          "OpenAI model response cancelled",
        );
      }

      throw error;
    }
  }

  private requireModelInfo(model: string) {
    return requireOpenAIModelInfo(model);
  }

  private mapResponsesResult(response: OpenAIResponsesApiResult, conversationId?: string | null): LLMResponse {
    if (this.isApprovalRequiredResult(response)) return response.event;

    if (response.kind === 'voice_receipt') return response.finalMessage;
    if (response.finalMessage) return response.finalMessage;

    const message = this.responsesMapper.convertToMessage(response.response.output, conversationId ?? undefined);

    if (response.displayContentPrefix.length > 0) {
      message.content = message.content.filter((item) => !isAssistantDisplayContentItem(item));
      message.content = mergeAssistantDisplayContentPrefix(message.content, response.displayContentPrefix);
    } else if (response.toolInvocationContent.length > 0) {
      message.content = mergeAssistantDisplayContentPrefix(message.content, response.toolInvocationContent);
    }

    return message;
  }

  private mapResponsesStreamEvent(event: LLMExecutionEvent, conversationId?: string | null): LLMExecutionEvent {
    if (event.event !== "message.completed" || !("message" in event) || !event.message) return event;

    const finalMessage: Message<MessageContentInput> = withGaiaTextContentItemIds({
      ...event.message,
      role: 'assistant' as MessageRole,
      conversationId: conversationId ?? undefined
    });

    return {
      event: "message.completed",
      type: "message.completed",
      message: finalMessage,
      sequence_number: event.sequence_number
    };
  }

  async isValidModel(model: string) {
    if (!this.configService.getBoolean('ai.llm.providers.openai.enabled')) {
      return false;
    }
    return this.openAIChatCompletionsService.isValidModel(model);
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean('ai.llm.providers.openai.enabled')) {
      return [];
    }
    return (await this.openAIChatCompletionsService.getModels()).filter(model => !model.disabled);
  }

  private isApprovalRequiredResult(
    response: OpenAIResponsesApiResult,
  ): response is OpenAIResponsesApiApprovalRequiredResult {
    return response.kind === 'approval_required';
  }
}

function isApprovalRequiredEvent(
  value: ChatCompletionAssistantMessageParam | import("../../../../../domain/models/messages/MessageEvent.js").ApprovalRequiredEvent,
): value is import("../../../../../domain/models/messages/MessageEvent.js").ApprovalRequiredEvent {
  return "event" in value && value.event === "approval.required";
}
