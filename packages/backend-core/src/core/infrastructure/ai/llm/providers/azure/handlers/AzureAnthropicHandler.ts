import { PortableContextAdapter } from '../../../context/PortableContextAdapter.js';
import { anthropicContextCodec } from '../../../context/codecs/PortableContextCodecs.js';
import { estimateChatRequestTokens } from '../../../context/counting/ChatContextTokenEstimator.js';
import { anthropicUsage } from '../../../../../services/chat/ProviderRequestUsage.js';
import { contextSummaryOutputCap, reserveContextSummary } from '../../../execution/ModelRequestPolicy.js';
import { inject, optional } from "inversify";
import { AzureAnthropicService } from "../services/AzureAnthropicService.js";
import CoreTypes from "../../../../../di/types.js";
import { ClaudeChatMessageMapper } from "../../../../../mappers/chat/anthropic/ClaudeChatMessageMapper.js";
import { Anthropic } from "@anthropic-ai/sdk";
import { getNextGaiaTextContentItemId, isTextContentItem } from "../../../../../../domain/models/messages/ContentItemGuards.js";
import { Message, MessageContentInput } from "../../../../../../domain/models/messages/Message.js";
import type { ReasoningEffort } from "../../../../../../domain/models/llms/LLMSettings.js";
import { LLMResponse, LLMResponseOptions } from "../../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { ApprovalRequiredEvent, LLMExecutionEvent } from "../../../../../../domain/models/messages/MessageEvent.js";
import { AssistantResponseEventBuilder } from "../../../../../../domain/models/messages/AssistantResponseEventBuilder.js";
import { BaseAzureModelHandler } from "./BaseAzureModelHandler.js";
import { LLMInfo } from "../../../../../../domain/models/llms/LLMInfo.js";
import { ToolReference } from "../../../../../../domain/models/tools/ToolReference.js";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { DefaultToolExecutor } from "../../../../tools/executors/DefaultToolExecutor.js";
import { getAzureModelInfo, resolveAzureModelBaseModel } from "../AzureConfig.js";
import { resolveAnthropicRequestBudget } from "../../anthropic/AnthropicThinkingPolicy.js";
import { withBrowserScreenshots } from '../../anthropic/AnthropicBrowserScreenshots.js';
import { resolveClaudeContextSummaryInstructions } from "../../anthropic/AnthropicModelCapabilities.js";
import { ConfigService } from "@gaia-framework/config";
import { ClaudeChatMessageTransformer } from "../../../../../transformers/anthropic/ClaudeChatMessageTransformer.js";
import { ToolExecutionContext } from "../../../../../../domain/models/tools/ToolExecutionContext.js";
import { createToolExecutionContext } from "../../../../../../domain/services/tools/ToolExecutionContextPolicy.js";
import { createAIExecutionFailure } from "../../../../../../domain/errors/AIExecutionFailure.js";
import {
  getVisibleAnthropicReasoning,
  streamAnthropicNativeToolLoop,
  streamAnthropicToolLoop,
  type AnthropicToolLoopOptions,
} from "../../anthropic/AnthropicToolLoop.js";
import { ensureAnthropicTerminalResponse, getAnthropicTextContent } from "../../anthropic/AnthropicResponsePolicy.js";
import type { ToolInvocationService } from "../../../../../../domain/services/tools/ToolInvocationService.js";
import { classifyAnthropicErrorForLogging } from "../../anthropic/AnthropicErrorPolicy.js";
import type { RunApprovalService } from "../../../../../../domain/services/runs/RunApprovalService.js";
import type { RunApprovalContinuationProtector } from "../../../../../../domain/ports/services/runs/RunApprovalContinuationProtector.js";
import { AnthropicApprovalCoordinator } from "../../anthropic/AnthropicApprovalCoordinator.js";
import {
  projectAnthropicBufferedToolUpdates,
  projectAnthropicStreamingToolUpdates,
} from "../../anthropic/AnthropicExecutionEventProjector.js";

export class AzureAnthropicHandler extends BaseAzureModelHandler {
  constructor(
    @inject(CoreTypes.AzureAnthropicService) private azureAnthropicService: AzureAnthropicService,
    @inject(CoreTypes.ClaudeChatMessageTransformer) private messageTransformer: ClaudeChatMessageTransformer,
    @inject(CoreTypes.AnthropicChatMessageMapper) private messageMapper: ClaudeChatMessageMapper,
    @inject(CoreTypes.LoggerService) protected loggerService: LoggerService,
    @inject(CoreTypes.ToolExecutor) private toolExecutor: DefaultToolExecutor,
    @inject(CoreTypes.ConfigService) private configService: ConfigService,
    @inject(CoreTypes.ToolInvocationService) private toolInvocationService: ToolInvocationService,
    @inject(CoreTypes.RunApprovalService) @optional() private readonly runApprovalService?: RunApprovalService,
    @inject(CoreTypes.RunApprovalContinuationProtector) @optional()
    private readonly continuationProtector?: RunApprovalContinuationProtector,
  ) {
    super();
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    let completedMessage: Message<MessageContentInput> | undefined;
    let approvalRequired: ApprovalRequiredEvent | undefined;

    for await (const event of this.createResponseEvents(options)) {
      if (event.type === "message.completed" && "message" in event) {
        completedMessage = event.message;
      } else if (event.type === "approval.required" && "approvalRequestId" in event) {
        approvalRequired = event;
      }
    }

    if (approvalRequired) return approvalRequired;

    if (!completedMessage) {
      throw new Error("Azure Anthropic response completed without a terminal message");
    }

    return completedMessage;
  }

  async *getResponseStream(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    const toolExecutionContext = options.toolExecutionContext ?? createToolExecutionContext({
      userId: options.userId,
      runId: options.runId,
      conversationId: options.conversationId,
      abortSignal: options.abortSignal,
    });
    const builder = new AssistantResponseEventBuilder(options.assistantContentPrefix);

    try {
      const modelInfo = getAzureModelInfo(this.configService).find(
        (candidate) => candidate.id === options.model,
      );

      if (!modelInfo) {
        this.loggerService.error('Invalid Azure Anthropic deployment.');

        throw new Error(`Invalid model for Anthropic: ${options.model}`);
      }

      const instructions = options.instructions ?? this.getSystemMessageText(options.messages);
      const messagesToTransform = options.messages.filter(message => message.role !== "system");
      const mappedMessages = await this.transformAndMapMessages(
        messagesToTransform,
        this.messageTransformer,
        this.messageMapper,
      );
      const maxToolIterations = this.configService.getNumber("ai.llm.options.maxToolCallIterations");
      const approvalCoordinator = this.createApprovalCoordinator(options, modelInfo.id, toolExecutionContext);

      const updates = streamAnthropicNativeToolLoop({
        messages: mappedMessages,
        prepareContext: this.contextPreparation(toolExecutionContext, modelInfo, options.settings?.maxTokens, options.tools, instructions),
        maxIterations: maxToolIterations,
        toolExecutionContext,
        toolExecutor: this.toolExecutor,
        toolInvocationService: this.toolInvocationService,
        provider: "azure_anthropic",
        loggerService: this.loggerService,
        approvalCoordinator,
        approvalResumeCheckpoint: options.approvalResumeCheckpoint,
        baseMessageCount: mappedMessages.length,
        beforeFinalCandidate: this.finalCandidatePolicy(options),
        textContentItemId: getNextGaiaTextContentItemId(options.assistantContentPrefix ?? []),
        request: contextMessages => modelInfo.supportsTools
          ? this.azureAnthropicService.createToolMessageStream(
            contextMessages,
            modelInfo,
            options.tools,
            instructions,
            options.settings?.maxTokens,
            options.abortSignal,
            toolExecutionContext,
            options.settings?.reasoningEffort,
          )
          : this.azureAnthropicService.createMessageStream(
            contextMessages,
            modelInfo.id,
            instructions,
            options.settings?.maxTokens,
            options.abortSignal,
            toolExecutionContext,
            options.settings?.reasoningEffort,
          ),
      });

      yield* projectAnthropicStreamingToolUpdates(updates, {
        builder,
        convertMessage: message => this.messageMapper.convertToMessage(
          message,
          options.conversationId ?? undefined,
        ),
      });
    } catch (error) {
      if (options.abortSignal?.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw error;
      }

      this.loggerService.error("Azure Anthropic message stream failed.", {
        category: classifyAnthropicErrorForLogging(error),
      });

      throw error;
    }
  }

  async *getResponseEvents(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    yield* this.createResponseEvents(options);
  }

  private async *createResponseEvents(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    const toolExecutionContext = options.toolExecutionContext ?? createToolExecutionContext({
      userId: options.userId,
      runId: options.runId,
      conversationId: options.conversationId,
      abortSignal: options.abortSignal,
    });
    const builder = new AssistantResponseEventBuilder(options.assistantContentPrefix);
    const modelInfo = getAzureModelInfo(this.configService).find((candidate) => candidate.id === options.model);

    if (!modelInfo) {
      this.loggerService.error('Invalid Azure Anthropic deployment.');

      throw new Error(`Invalid model for Anthropic: ${options.model}`);
    }

    const instructions = options.instructions ?? this.getSystemMessageText(options.messages);
    const messagesToTransform = options.messages.filter(message => message.role !== 'system');
    const mappedMessages: Anthropic.Messages.MessageParam[] = await this.transformAndMapMessages(messagesToTransform, this.messageTransformer, this.messageMapper);

    if (modelInfo.supportsTools) {
      const approvalCoordinator = this.createApprovalCoordinator(options, modelInfo.id, toolExecutionContext);
      const updates = this.getResponseWithToolSupport(
        mappedMessages,
        modelInfo,
        toolExecutionContext,
        options.tools,
        instructions,
        options.abortSignal,
        approvalCoordinator,
        options.approvalResumeCheckpoint,
        mappedMessages.length,
        this.finalCandidatePolicy(options),
        options.settings?.maxTokens,
        options.settings?.reasoningEffort,
      );

      yield* projectAnthropicBufferedToolUpdates(updates, {
        builder,
        convertMessage: message => this.messageMapper.convertToMessage(message),
      });

      return;
    }

    const response = await this.requestWithoutToolSupport(
      mappedMessages,
      modelInfo.id,
      instructions,
      options.abortSignal,
      options.settings?.maxTokens,
      toolExecutionContext,
      options.settings?.reasoningEffort,
    );

    for (const reasoningText of getVisibleAnthropicReasoning(response.content)) {
      const event = builder.appendReasoningText(reasoningText);

      if (event) yield event;
    }

    yield builder.completeMessage(this.messageMapper.convertToMessage({
      role: "assistant",
      content: getAnthropicTextContent(response.content),
    }));
  }

  private getResponseWithToolSupport(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: LLMInfo,
    toolExecutionContext: ToolExecutionContext,
    tools?: readonly ToolReference[] | null,
    instructions?: string | null,
    abortSignal?: AbortSignal | null,
    approvalCoordinator?: AnthropicApprovalCoordinator,
    approvalResumeCheckpoint?: LLMResponseOptions["approvalResumeCheckpoint"],
    baseMessageCount?: number,
    beforeFinalCandidate?: AnthropicToolLoopOptions['beforeFinalCandidate'],
    maxTokens?: number | null,
    reasoningEffort?: ReasoningEffort,
  ) {
    const maxToolIterations = this.configService.getNumber('ai.llm.options.maxToolCallIterations');

    return streamAnthropicToolLoop({
      messages,
      prepareContext: this.contextPreparation(toolExecutionContext, model, maxTokens, tools, instructions),
      maxIterations: maxToolIterations,
      toolExecutionContext,
      toolExecutor: this.toolExecutor,
      toolInvocationService: this.toolInvocationService,
      provider: "azure_anthropic",
      loggerService: this.loggerService,
      approvalCoordinator,
      approvalResumeCheckpoint,
      baseMessageCount,
      beforeFinalCandidate,
      request: contextMessages => this.azureAnthropicService.createToolMessage(
        contextMessages,
        model,
        tools,
        instructions,
        maxTokens,
        abortSignal,
        toolExecutionContext,
        reasoningEffort,
      ),
    });
  }

  private finalCandidatePolicy(options: LLMResponseOptions): AnthropicToolLoopOptions['beforeFinalCandidate'] {
    const review = options.beforeFinalCandidate;

    if (!review) return undefined;

    return async (message, remaining) => {
      options.abortSignal?.throwIfAborted();

      const decision = await review(this.messageMapper.convertToMessage(message, options.conversationId ?? undefined), remaining);

      options.abortSignal?.throwIfAborted();

      return decision;
    };
  }

  private async requestWithoutToolSupport(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: string,
    instructions?: string | null,
    abortSignal?: AbortSignal | null,
    maxTokens?: number | null,
    toolExecutionContext?: ToolExecutionContext,
    reasoningEffort?: ReasoningEffort,
  ): Promise<Anthropic.Messages.Message> {
    const info = getAzureModelInfo(this.configService).find(candidate => candidate.id === model);
    const prepare = info && toolExecutionContext ? this.contextPreparation(toolExecutionContext, info, maxTokens, [], instructions) : undefined;
    const prepared = prepare ? await prepare(messages) : messages;
    const message = await this.azureAnthropicService.createMessage(prepared, model, instructions, maxTokens, abortSignal, toolExecutionContext, reasoningEffort);

    if (message.stop_reason === 'refusal') {
      throw createAIExecutionFailure("provider_request_rejected", message);
    }

    ensureAnthropicTerminalResponse(message.stop_reason);

    return message;
  }

  private contextPreparation(context: ToolExecutionContext, model: LLMInfo,
    maxTokens?: number | null, tools?: readonly ToolReference[] | null, instructions?: string | null) {
    const session = context.executionSession;

    if (!session) return undefined;

    const policyModel = resolveAzureModelBaseModel(this.configService, model.id);
    const reserved = resolveAnthropicRequestBudget(model, maxTokens, context, policyModel).max_tokens;
    const summaryInput = (history: readonly Anthropic.Messages.MessageParam[]): Anthropic.Messages.MessageParam[] => [
      ...history, { role: 'user', content: 'Return the historical summary JSON now.' },
    ];
    const summaryInstructions = resolveClaudeContextSummaryInstructions(policyModel);
    const adapter = new PortableContextAdapter(model.maxContextLength, reserved, anthropicContextCodec, {
      mediaRetrievalAvailable: this.azureAnthropicService.canRetrieveContextMedia(model, tools),
      countTokens: items => Promise.resolve(estimateChatRequestTokens({ messages: withBrowserScreenshots(items), tools, instructions })),
      maxSummaryOutputTokens: contextSummaryOutputCap(model.maxOutputTokens, reserved, context),
      countSummaryTokens: history => Promise.resolve(estimateChatRequestTokens({
        messages: withBrowserScreenshots(summaryInput(history)), instructions: summaryInstructions,
      })),
      summarize: async (history, output, signal) => {
        const settle = await reserveContextSummary(output, context);
        const response = await this.azureAnthropicService.summarizeContext(summaryInput(history), model,
          summaryInstructions, output, signal);

        await settle?.(anthropicUsage(response.usage));
        ensureAnthropicTerminalResponse(response.stop_reason);

        return getAnthropicTextContent(response.content).map(block => block.text).join('');
      },
    });

    return (items: readonly Anthropic.Messages.MessageParam[]) => session.prepareRequest(
      { provider: 'anthropic_messages', model: model.id, codecVersion: 1 }, items, adapter,
    );
  }

  private createApprovalCoordinator(
    options: LLMResponseOptions,
    model: string,
    toolExecutionContext: ToolExecutionContext,
  ): AnthropicApprovalCoordinator | undefined {
    if (!toolExecutionContext.runId || !this.runApprovalService || !this.continuationProtector) return undefined;
    return new AnthropicApprovalCoordinator(
      this.runApprovalService,
      this.continuationProtector,
      this.toolExecutor,
      "azure_foundry",
      model,
      "azure_anthropic",
      this.toolInvocationService,
      options.abortSignal,
    );
  }

  private getSystemMessageText(messages: LLMResponseOptions["messages"]): string | undefined {
    const systemMessage = messages.find(message => message.role === "system");
    return systemMessage?.content.find(isTextContentItem)?.text;
  }

}
