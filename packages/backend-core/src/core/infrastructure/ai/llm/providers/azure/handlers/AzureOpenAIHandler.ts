import { inject } from "inversify";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../../di/types.js";
import { BaseAzureModelHandler } from "./BaseAzureModelHandler.js";
import { LLMResponse, LLMResponseOptions } from "../../../../../../domain/ports/ai/llm/LLMProvider.js";
import { ChatCompletionMessageParam } from "openai/resources/index.js";
import { ResponseInput } from "openai/resources/responses/responses.js";
import { OpenAIResponsesApiService } from "../../openai/responses/OpenAIResponsesApiService.js";
import { ToolReference } from "../../../../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../../../../domain/models/llms/LLMSettings.js";
import { AzureAIModelInfo, getAzureModelInfo, azureOpenAIBaseUrl, resolveAzureConnection, resolveAzureModelApi } from "../AzureConfig.js";
import { ConfigService } from "@gaia-framework/config";
import { AzureFoundryService } from "../services/AzureFoundryService.js";
import { OpenAIChatMessageMapper } from "../../../../../mappers/chat/openai/OpenAIChatMessageMapper.js";
import { OpenAIResponsesApiMessageMapper } from "../../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js";
import { DefaultChatMessageTransformer } from "../../../../../transformers/default/DefaultChatMessageTransformer.js";
import { prepareOpenAIResponsesInput } from "../../openai/responses/OpenAIResponsesInput.js";
import { VoiceContextSuspended } from "../../../../../../domain/errors/VoiceContextSuspended.js";
import { SubagentWaitSuspended } from "../../../../../../domain/errors/SubagentWaitSuspended.js";
import { LLMResponseIncompleteError } from "../../../../../../domain/errors/LLMResponseIncompleteError.js";
import { LLMExecutionEvent } from "../../../../../../domain/models/messages/MessageEvent.js";
import {
  CreateResponsesStreamFn,
  ResponsesApiStreamService,
} from "../../../../../services/chat/ResponsesApiStreamService.js";
import { ChatCompletionStreamService } from "../../../../../services/chat/ChatCompletionStreamService.js";
import {
  isOperationCancelledError,
  toOperationCancelledError,
} from "../../../../../../domain/errors/OperationCancelledError.js";
import {
  createOpenAICompatibleMessageCodec,
  createOpenAICompatibleStreamDecoder,
} from "../../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";
import type { ChatCompletionChunk } from "openai/resources/chat/completions.js";
import { createAzureResponsesTokenCounter } from '../../../context/counting/AzureResponsesTokenCounter.js';

const azureChatCodec = createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>();
const azureStreamDecoder = createOpenAICompatibleStreamDecoder<ChatCompletionChunk>();

export class AzureOpenAIHandler extends BaseAzureModelHandler {
  constructor(
    @inject(CoreTypes.ChatMessageTransformer) private readonly messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.OpenAIChatMessageMapper) private readonly chatCompletionsMapper: OpenAIChatMessageMapper,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper) private readonly responsesMapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.LoggerService) protected loggerService: LoggerService,
    @inject(CoreTypes.OpenAIResponsesApiService) private readonly openAiResponsesApiService: OpenAIResponsesApiService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.AzureFoundryService) private readonly azureFoundryService: AzureFoundryService,
    @inject(CoreTypes.ResponsesApiStreamService) private readonly responsesApiStreamService: ResponsesApiStreamService,
    @inject(CoreTypes.ChatCompletionStreamService) private readonly chatCompletionStreamService: ChatCompletionStreamService,
  ) {
    super();
  }

  async *getResponseStream(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    try {
      const azureModelInfo = getAzureModelInfo(this.configService);
      const modelInfo = this.requireModelInfo(options.model, azureModelInfo);
      const api = resolveAzureModelApi(modelInfo);

      if (api === "responses") {
        yield* this.getResponsesStream(options, azureModelInfo);

        return;
      }

      if (api === "chat_completions") {
        yield* this.getChatCompletionsStream(options, modelInfo);

        return;
      }

      throw new Error(`Azure OpenAI handler cannot stream API ${api} for model ${options.model}`);
    } catch (error) {
      if (error instanceof LLMResponseIncompleteError || (error instanceof VoiceContextSuspended || error instanceof SubagentWaitSuspended))
        throw error;

      if (isOperationCancelledError(error, options.abortSignal)) {
        throw toOperationCancelledError(
          error,
          options.abortSignal,
          "Azure OpenAI streaming request cancelled",
        );
      }

      this.loggerService.error("Azure OpenAI streaming request failed");

      throw new Error("Azure OpenAI streaming request failed", { cause: error });
    }
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    const azureModelInfo = getAzureModelInfo(this.configService);
    const modelInfo = this.requireModelInfo(options.model, azureModelInfo);
    const api = resolveAzureModelApi(modelInfo);

    if (api === 'responses') {
      const preparedInput = prepareOpenAIResponsesInput(options.messages, options.instructions);
      const mappedMessages: ResponseInput = await this.transformAndMapMessages(
        preparedInput.messages,
        this.messageTransformer,
        this.responsesMapper,
      );
      const response = await this.getModelResponse(
        mappedMessages,
        options.model,
        options.userId,
        options.tools,
        preparedInput.instructions,
        options.settings,
        options.conversationId,
        options.abortSignal,
        options.toolExecutionContext,
        options.outputFormat,
        options.requireCompleteOutput,
        options.runId,
        options.approvalResumeCheckpoint,
        options.beforeFinalCandidate,
        options.assistantContentPrefix,
        options.outputSchema,
      );

      if ("kind" in response && response.kind === "approval_required")
        return response.event;

      if (response.kind === 'voice_receipt') return response.finalMessage;

      return response.finalMessage ?? this.responsesMapper.convertToMessage(response.response.output, options.conversationId ?? undefined);
    }

    if (api !== 'chat_completions') {
      throw new Error(`Azure OpenAI handler cannot process API ${api} for model ${options.model}`);
    }

    if (options.outputSchema || options.outputFormat || options.requireCompleteOutput || options.beforeFinalCandidate) {
      throw new Error(
        `Azure model ${options.model} must use the responses API for structured or completion-required output`,
      );
    }

    const mappedMessages = await this.transformAndMapMessages<ChatCompletionMessageParam>(
      options.messages,
      this.messageTransformer,
      this.chatCompletionsMapper,
    );

    if (options.instructions) {
      mappedMessages.unshift({ role: 'system', content: options.instructions });
    }

    const response = await this.azureFoundryService.getModelResponse(
      mappedMessages,
      modelInfo.providerModel,
      options.userId,
      options.tools,
      options.settings,
      options.conversationId,
      options.abortSignal,
      options.toolExecutionContext,
      options.runId,
      options.approvalResumeCheckpoint,
      options.model,
    );

    if (isApprovalRequiredEvent(response))
      return response;

    return this.chatCompletionsMapper.convertToMessage(response, options.conversationId ?? undefined);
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
    toolExecutionContext?: LLMResponseOptions['toolExecutionContext'],
    outputFormat?: LLMResponseOptions['outputFormat'],
    requireCompleteOutput?: boolean,
    runId?: string,
    approvalResumeCheckpoint?: LLMResponseOptions["approvalResumeCheckpoint"],
    beforeFinalCandidate?: LLMResponseOptions["beforeFinalCandidate"],
    assistantContentPrefix?: LLMResponseOptions["assistantContentPrefix"],
    outputSchema?: LLMResponseOptions['outputSchema'],
  ): Promise<import("../../openai/responses/OpenAIResponsesApiService.js").OpenAIResponsesApiResult> {
    try {
      const azureModelInfo = getAzureModelInfo(this.configService);
      const modelInfo = azureModelInfo.find(m => m.id === model);

      if (!modelInfo) {
        throw new Error(`Model ${model} is not supported by Azure LLM Provider`);
      }

      if (resolveAzureModelApi(modelInfo) !== 'responses') {
        throw new Error(`Model ${model} does not support the responses API`);
      }

      const connection = resolveAzureConnection(this.configService, model);
      const response = await this.openAiResponsesApiService.getResponse({
        messages,
        model,
        tools,
        instructions,
        settings,
        userId,
        conversationId,
        toolExecutionContext,
        outputFormat,
        outputSchema,
        requireCompleteOutput,
        runId,
        approvalResumeCheckpoint,
        beforeFinalCandidate,
        assistantContentPrefix,
      }, {
        baseURL: azureOpenAIBaseUrl(connection.endpoint),
        apiKey: connection.apiKey,
        signal: abortSignal,
        inputTokenCounter: createAzureResponsesTokenCounter(modelInfo.baseModel),
      },
        azureModelInfo,
        response => this.responsesMapper.convertToMessage(response.output, conversationId ?? undefined),
      );

      return response;
    } catch (error) {
      if (error instanceof LLMResponseIncompleteError)
        throw error;

      throw error;
    }
  }

  private requireModelInfo(model: string, models: AzureAIModelInfo[]): AzureAIModelInfo {
    const modelInfo = models.find(candidate => candidate.id === model);

    if (!modelInfo) {
      throw new Error(`Model ${model} is not supported by Azure LLM Provider`);
    }

    return modelInfo;
  }

  private async *getResponsesStream(
    options: LLMResponseOptions,
    azureModelInfo: AzureAIModelInfo[],
  ): AsyncGenerator<LLMExecutionEvent> {
    const preparedInput = prepareOpenAIResponsesInput(options.messages, options.instructions);
    const mappedMessages: ResponseInput = await this.transformAndMapMessages(
      preparedInput.messages,
      this.messageTransformer,
      this.responsesMapper,
    );
    const { endpoint, apiKey } = resolveAzureConnection(this.configService, options.model);
    const baseUrl = azureOpenAIBaseUrl(endpoint);

    const createResponsesStream: CreateResponsesStreamFn = (params, streamOptions, diagnosticContext) => (
      this.openAiResponsesApiService.getResponseStream(params, streamOptions, azureModelInfo, diagnosticContext)
    );

    yield* this.responsesApiStreamService.getResponseStream(
      createResponsesStream,
      {
        messages: mappedMessages,
        model: options.model,
        tools: options.tools,
        instructions: preparedInput.instructions,
        settings: options.settings,
        userId: options.userId,
        conversationId: options.conversationId,
        runId: options.runId,
        approvalResumeCheckpoint: options.approvalResumeCheckpoint,
        assistantContentPrefix: options.assistantContentPrefix,
        abortSignal: options.abortSignal,
        toolExecutionContext: options.toolExecutionContext,
        outputFormat: options.outputFormat,
        outputSchema: options.outputSchema,
        requireCompleteOutput: options.requireCompleteOutput,
        beforeFinalCandidate: options.beforeFinalCandidate,
      },
      {
        apiKey,
        baseUrl,
        signal: options.abortSignal,
        contextAdapter: options.toolExecutionContext?.executionSession
          ? this.openAiResponsesApiService.createContextAdapter({
            runId: options.runId, conversationId: options.conversationId, assistantContentPrefix: options.assistantContentPrefix,
            approvalResumeCheckpoint: options.approvalResumeCheckpoint, requireCompleteOutput: options.requireCompleteOutput,
            messages: mappedMessages,
            model: options.model,
            tools: options.tools,
            instructions: preparedInput.instructions,
            settings: options.settings,
            userId: options.userId,
            toolExecutionContext: options.toolExecutionContext,
            outputFormat: options.outputFormat,
            outputSchema: options.outputSchema,
          }, { apiKey, baseURL: baseUrl,
            inputTokenCounter: createAzureResponsesTokenCounter(this.requireModelInfo(options.model, azureModelInfo).baseModel) }, azureModelInfo)
          : undefined,
      },
    );
  }

  private async *getChatCompletionsStream(
    options: LLMResponseOptions,
    modelInfo: AzureAIModelInfo,
  ): AsyncGenerator<LLMExecutionEvent> {
    if (options.outputSchema || options.outputFormat || options.requireCompleteOutput || options.beforeFinalCandidate) {
      throw new Error(
        `Azure model ${options.model} must use the responses API for structured or completion-required output`,
      );
    }

    const mappedMessages = await this.transformAndMapMessages<ChatCompletionMessageParam>(
      options.messages,
      this.messageTransformer,
      this.chatCompletionsMapper,
    );

    if (options.instructions) {
      mappedMessages.unshift({ role: "system", content: options.instructions });
    }

    const createStream = (
      messages: readonly ChatCompletionMessageParam[],
      _model: string,
      tools?: readonly ToolReference[] | null,
      _settings?: LLMSettings | null,
      abortSignal?: AbortSignal | null,
    ) => this.azureFoundryService.getModelResponseStream(
      messages,
      modelInfo.providerModel,
      tools,
      _settings ?? options.settings,
      abortSignal,
      options.toolExecutionContext,
      modelInfo.id,
    );

    const initialStream = options.approvalResumeCheckpoint || options.toolExecutionContext?.executionSession
      ? null
      : await createStream(
        mappedMessages,
        options.model,
        options.tools,
        options.settings,
        options.abortSignal,
      );

    // Legacy approval checkpoints stored the Azure deployment name. Named connections
    // use the GAIA model ID because different resources can reuse a deployment name.
    const useModelId = options.toolExecutionContext?.executionSession
      || this.configService.getOptional("ai.llm.providers.azure.connections");

    yield* this.chatCompletionStreamService.getResponseStream(
      createStream,
      initialStream,
      mappedMessages,
      useModelId ? options.model : modelInfo.providerModel,
      options.tools,
      azureChatCodec,
      azureStreamDecoder,
      options.userId,
      options.conversationId,
      options.abortSignal,
      options.toolExecutionContext,
      {
        maximumToolCallTurns: this.configService.getNumber("ai.llm.options.maxToolCallIterations"),
        runId: options.runId,
        approvalResumeCheckpoint: options.approvalResumeCheckpoint,
        contextAdapter: options.toolExecutionContext?.executionSession
          ? this.azureFoundryService.createContextAdapter(options, modelInfo) : undefined,
      },
    );
  }
}

function isApprovalRequiredEvent(
  value: ChatCompletionMessageParam | import("../../../../../../domain/models/messages/MessageEvent.js").ApprovalRequiredEvent,
): value is import("../../../../../../domain/models/messages/MessageEvent.js").ApprovalRequiredEvent {
  return "event" in value && value.event === "approval.required";
}
