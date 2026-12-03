import type { LLMSettings, ReasoningEffort } from '../../../../../domain/models/llms/LLMSettings.js';
import { anthropicUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { inject, injectable, optional } from "inversify";
import { PortableContextAdapter } from '../../context/PortableContextAdapter.js';
import { anthropicContextCodec } from '../../context/codecs/PortableContextCodecs.js';
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { DefaultToolExecutor } from "../../../tools/executors/DefaultToolExecutor.js";
import { AnthropicService } from "./AnthropicService.js";
import { assertAnthropicStructuredOutput, supportsAnthropicStructuredOutput } from './AnthropicStructuredOutputPolicy.js';
import { resolveAnthropicThinkingPolicy } from './AnthropicThinkingPolicy.js';
import { contextSummaryOutputCap, delegatedOutputCap, isAccountedModelRequest, reserveContextSummary } from '../../execution/ModelRequestPolicy.js';
import CoreTypes from "../../../../di/types.js";
import { LLMInputContentItem, Message, MessageContentInput } from "../../../../../domain/models/messages/Message.js";
import { ClaudeChatMessageMapper } from "../../../../mappers/chat/anthropic/ClaudeChatMessageMapper.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { anthropicModelInfo } from "./AnthropicConfig.js";
import { resolveClaudeContextSummaryInstructions } from "./AnthropicModelCapabilities.js";
import Anthropic from "@anthropic-ai/sdk";
import { LLMResponse, LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { ApprovalRequiredEvent, LLMExecutionEvent } from "../../../../../domain/models/messages/MessageEvent.js";
import { AssistantResponseEventBuilder } from "../../../../../domain/models/messages/AssistantResponseEventBuilder.js";
import { getNextGaiaTextContentItemId, isTextContentItem } from "../../../../../domain/models/messages/ContentItemGuards.js";
import { ConfigService } from "@gaia-framework/config";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { ClaudeChatMessageTransformer } from "../../../../transformers/anthropic/ClaudeChatMessageTransformer.js";
import { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";
import { createToolExecutionContext } from "../../../../../domain/services/tools/ToolExecutionContextPolicy.js";
import { AIExecutionFailure, createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import {
  getVisibleAnthropicReasoning,
  streamAnthropicNativeToolLoop,
  streamAnthropicToolLoop,
  type AnthropicToolLoopOptions,
} from "./AnthropicToolLoop.js";
import { ensureAnthropicTerminalResponse, getAnthropicTextContent } from "./AnthropicResponsePolicy.js";
import type { ToolInvocationService } from "../../../../../domain/services/tools/ToolInvocationService.js";
import { classifyAnthropicErrorForLogging } from "./AnthropicErrorPolicy.js";
import type { RunApprovalService } from "../../../../../domain/services/runs/RunApprovalService.js";
import type { RunApprovalContinuationProtector } from "../../../../../domain/ports/services/runs/RunApprovalContinuationProtector.js";
import { AnthropicApprovalCoordinator } from "./AnthropicApprovalCoordinator.js";
import {
  projectAnthropicBufferedToolUpdates,
  projectAnthropicStreamingToolUpdates,
} from "./AnthropicExecutionEventProjector.js";

@injectable()
export class AnthropicLLMProvider extends BaseLLMProvider {
  readonly id: string = 'anthropic';

  supportsBoundedSubagentExecution(_model: string): boolean {
    return true;
  }

  supportsStructuredOutput = supportsAnthropicStructuredOutput;

  constructor(
    @inject(CoreTypes.ToolExecutor) private toolExecutor: DefaultToolExecutor,
    @inject(CoreTypes.LoggerService) private loggerService: LoggerService,
    @inject(CoreTypes.AnthropicService) private anthropicService: AnthropicService,
    @inject(CoreTypes.ClaudeChatMessageTransformer) private messageTransformer: ClaudeChatMessageTransformer,
    @inject(CoreTypes.AnthropicChatMessageMapper) private messageMapper: ClaudeChatMessageMapper,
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
      throw new Error("Anthropic response completed without a terminal message");
    }

    return completedMessage;
  }

  async *getResponseEvents(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    yield* this.createResponseEvents(options);
  }

  async *getResponseStream(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    this.validateSettings(options.model, options.settings);
    assertAnthropicStructuredOutput(options.model, options.outputSchema, !!options.tools?.length);

    const {
      messages,
      model,
      userId,
      tools,
      instructions,
      abortSignal,
    } = options;
    const toolExecutionContext = options.toolExecutionContext ?? createToolExecutionContext({
      userId,
      runId: options.runId,
      conversationId: options.conversationId,
      abortSignal,
    });
    const builder = new AssistantResponseEventBuilder(options.assistantContentPrefix);

    try {
      const modelInfo = anthropicModelInfo.find((candidate) => candidate.id === model);

      if (!modelInfo) {
        this.loggerService.error(`Invalid model for Anthropic: ${model}`);

        throw new Error(`Invalid model for Anthropic: ${model}`);
      }

      const maxTokens = this.outputBudget(modelInfo, options.settings?.maxTokens, toolExecutionContext);
      const effectiveInstructions = modelInfo.supportsInstructions
        ? instructions || this.getSystemMessageText(messages)
        : undefined;
      const messagesToTransform = messages.filter(message => message.role !== "system");
      const mappedMessages = await this.transformAndMapMessages(
        messagesToTransform,
        this.messageTransformer,
        this.messageMapper,
      );
      const maxToolIterations = this.configService.getNumber("ai.llm.options.maxToolCallIterations");
      const approvalCoordinator = this.createApprovalCoordinator(options, modelInfo.id, "direct", toolExecutionContext);

      const updates = streamAnthropicNativeToolLoop({
        messages: mappedMessages,
        prepareContext: this.contextPreparation(toolExecutionContext, modelInfo, maxTokens, tools, effectiveInstructions),
        maxIterations: maxToolIterations,
        toolExecutionContext,
        toolExecutor: this.toolExecutor,
        toolInvocationService: this.toolInvocationService,
        provider: "anthropic",
        loggerService: this.loggerService,
        approvalCoordinator,
        approvalResumeCheckpoint: options.approvalResumeCheckpoint,
        baseMessageCount: mappedMessages.length,
        beforeFinalCandidate: this.finalCandidatePolicy(options),
        textContentItemId: getNextGaiaTextContentItemId(options.assistantContentPrefix ?? []),
        request: contextMessages => modelInfo.supportsTools
          ? this.anthropicService.createToolMessageStream(
            contextMessages,
            modelInfo,
            tools,
            effectiveInstructions,
            maxTokens,

            abortSignal,
            options.settings?.reasoningEffort,
            options.outputSchema,
            toolExecutionContext,
          )
          : this.anthropicService.createMessageStream(
            contextMessages,
            model,
            effectiveInstructions,
            maxTokens,

            abortSignal,
            options.settings?.reasoningEffort,
            options.outputSchema,
            toolExecutionContext,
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
      if (abortSignal?.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw error;
      }

      this.loggerService.error("Anthropic message stream failed.", {
        category: classifyAnthropicErrorForLogging(error),
      });

      throw error;
    }
  }

  private async *createResponseEvents(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    this.validateSettings(options.model, options.settings);
    assertAnthropicStructuredOutput(options.model, options.outputSchema, !!options.tools?.length);

    const {
      messages,
      model,
      userId,
      tools,
      instructions,
      abortSignal,
    } = options;
    const toolExecutionContext = options.toolExecutionContext ?? createToolExecutionContext({
      userId,
      runId: options.runId,
      conversationId: options.conversationId,
      abortSignal,
    });
    const builder = new AssistantResponseEventBuilder(options.assistantContentPrefix);

    const modelInfo = anthropicModelInfo.find((m) => m.id === model);

    if (!modelInfo) {
      this.loggerService.error(`Invalid model for Anthropic: ${model}`);

      throw new Error(`Invalid model for Anthropic: ${model}`);
    }

    const maxTokens = this.outputBudget(modelInfo, options.settings?.maxTokens, toolExecutionContext);
    const effectiveInstructions = modelInfo.supportsInstructions
      ? instructions || this.getSystemMessageText(messages)
      : undefined;

    const messagesToTransform = messages.filter(message => message.role !== 'system');
    const mappedMessages: Anthropic.Messages.MessageParam[] = await this.transformAndMapMessages(messagesToTransform, this.messageTransformer, this.messageMapper);

    if (modelInfo.supportsTools) {
      const approvalCoordinator = this.createApprovalCoordinator(options, modelInfo.id, "direct", toolExecutionContext);
      const updates = this.getResponseWithToolSupport(
        mappedMessages,
        modelInfo,
        maxTokens,
        toolExecutionContext,
        tools,
        effectiveInstructions,
        abortSignal,
        approvalCoordinator,
        options.approvalResumeCheckpoint,
        mappedMessages.length,
        this.finalCandidatePolicy(options),
        options.settings?.reasoningEffort,
        options.outputSchema,
      );

      yield* projectAnthropicBufferedToolUpdates(updates, {
        builder,
        convertMessage: message => this.messageMapper.convertToMessage(message),
      });

      return;
    }

    const response = await this.requestWithoutToolSupport(
      mappedMessages,
      model,
      effectiveInstructions,
      maxTokens,
      abortSignal,
      options.settings?.reasoningEffort,
      options.outputSchema,
      toolExecutionContext,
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

  private async requestWithoutToolSupport(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: string,
    instructions?: string | null,
    maxTokens?: number,
    abortSignal?: AbortSignal | null,
    reasoningEffort?: ReasoningEffort,
    outputSchema?: LLMResponseOptions['outputSchema'],
    toolExecutionContext?: ToolExecutionContext,
  ): Promise<Anthropic.Messages.Message> {
    const message = await this.anthropicService.createMessage(messages, model, instructions, maxTokens, abortSignal, reasoningEffort, outputSchema, toolExecutionContext);

    if (message.stop_reason === 'refusal') {
      throw createAIExecutionFailure("provider_request_rejected", message);
    }

    ensureAnthropicTerminalResponse(message.stop_reason);

    return message;
  }

  private getResponseWithToolSupport(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: LLMInfo,
    maxTokens: number,
    toolExecutionContext: ToolExecutionContext,
    tools?: readonly ToolReference[] | null,
    instructions?: string | null,
    abortSignal?: AbortSignal | null,
    approvalCoordinator?: AnthropicApprovalCoordinator,
    approvalResumeCheckpoint?: LLMResponseOptions["approvalResumeCheckpoint"],
    baseMessageCount?: number,
    beforeFinalCandidate?: AnthropicToolLoopOptions['beforeFinalCandidate'],
    reasoningEffort?: ReasoningEffort,
    outputSchema?: LLMResponseOptions['outputSchema'],
  ) {
    const maxToolIterations = this.configService.getNumber('ai.llm.options.maxToolCallIterations');

    return streamAnthropicToolLoop({
      messages,
      prepareContext: this.contextPreparation(toolExecutionContext, model, maxTokens, tools, instructions),
      maxIterations: maxToolIterations,
      toolExecutionContext,
      toolExecutor: this.toolExecutor,
      toolInvocationService: this.toolInvocationService,
      provider: "anthropic",
      loggerService: this.loggerService,
      approvalCoordinator,
      approvalResumeCheckpoint,
      baseMessageCount,
      beforeFinalCandidate,
      request: contextMessages => this.anthropicService.createToolMessage(
        contextMessages,
        model,
        tools,
        instructions,
        maxTokens,
        abortSignal,
        reasoningEffort,
        outputSchema,
        toolExecutionContext,
      ),
    });
  }

  supportsFinalCandidatePolicy(model: string): boolean {
    return anthropicModelInfo.find(candidate => candidate.id === model)?.supportsTools === true;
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

  private contextPreparation(
    context: ToolExecutionContext,
    model: LLMInfo,
    maxTokens: number,
    tools?: readonly ToolReference[] | null,
    instructions?: string | null,
  ) {
    const session = context.executionSession;

    if (!session) return undefined;

    const summaryInput = (history: readonly Anthropic.Messages.MessageParam[]): Anthropic.Messages.MessageParam[] => [
      ...history,
      { role: 'user', content: 'Return the historical summary JSON now.' },
    ];
    const summaryInstructions = resolveClaudeContextSummaryInstructions(model.providerModel);
    const adapter = new PortableContextAdapter(
      model.maxContextLength,
      maxTokens,
      anthropicContextCodec,
      {
        mediaRetrievalAvailable: this.anthropicService.canRetrieveContextMedia(model, tools),
        countTokens: (items, signal) => this.anthropicService.countTokens(items, model, tools, instructions, signal),
        maxSummaryOutputTokens: contextSummaryOutputCap(model.maxOutputTokens, maxTokens, context),
        countSummaryTokens: (history, signal) => this.anthropicService.countTokens(
          summaryInput(history), model, [], summaryInstructions, signal,
        ),
        summarize: async (history, maxTokens, signal) => {
          const settle = await reserveContextSummary(maxTokens, context);
          const result = await this.anthropicService.summarizeContext(
            summaryInput(history), model, summaryInstructions, maxTokens, signal, context,
          );

          await settle?.(anthropicUsage(result.usage));
          ensureAnthropicTerminalResponse(result.stop_reason);

          return getAnthropicTextContent(result.content).map(block => block.text).join('');
        },
      },
    );

    return (items: readonly Anthropic.Messages.MessageParam[]) => session.prepareRequest(
      { provider: 'anthropic_messages', model: model.id, codecVersion: 1 }, items, adapter,
    );
  }

  private createApprovalCoordinator(
    options: LLMResponseOptions,
    model: string,
    transport: "direct" | "azure_foundry",
    toolExecutionContext: ToolExecutionContext,
  ): AnthropicApprovalCoordinator | undefined {
    if (!toolExecutionContext.runId || !this.runApprovalService || !this.continuationProtector) return undefined;
    return new AnthropicApprovalCoordinator(
      this.runApprovalService,
      this.continuationProtector,
      this.toolExecutor,
      transport,
      model,
      "anthropic",
      this.toolInvocationService,
      options.abortSignal,
    );
  }

  private getSystemMessageText(messages: readonly Message<LLMInputContentItem>[]): string | undefined {
    const systemMessage = messages.find(message => message.role === 'system');
    return systemMessage?.content.find(isTextContentItem)?.text;
  }

  validateSettings(model: string, settings?: LLMSettings | null): void {
    const effort = settings?.reasoningEffort;
    const supported = anthropicModelInfo.find(candidate => candidate.id === model)?.supportedReasoningEfforts;

    if (effort && supported && !supported.includes(effort)) {
      throw new AIExecutionFailure({
        code: 'provider_request_rejected',
        message: `Model ${model} does not support reasoning effort "${effort}". Allowed: ${supported.join(', ')}.`,
        retryable: false,
        category: 'request_rejected',
        statusCode: 422,
      });
    }
  }

  resolveRequestSettings(model: string, settings?: LLMSettings | null): LLMSettings {
    const info = anthropicModelInfo.find(candidate => candidate.id === model);

    if (!info) throw createAIExecutionFailure('provider_request_rejected');

    const policy = resolveAnthropicThinkingPolicy(info.providerModel);
    const minimum = policy.thinking?.type === 'enabled' ? 1025 : policy.minimumMaxTokens;

    if (settings?.maxTokens !== undefined && settings.maxTokens < minimum) throw createAIExecutionFailure('provider_request_rejected');

    const maxTokens = settings?.maxTokens ?? this.outputBudget(info);

    if (!Number.isSafeInteger(maxTokens) || maxTokens < minimum || (info.maxOutputTokens !== undefined && maxTokens > info.maxOutputTokens))
      throw createAIExecutionFailure('provider_request_rejected');

    return { ...settings, maxTokens };
  }

  private outputBudget(model: LLMInfo, requested?: number, context?: ToolExecutionContext): number {
    const configured = delegatedOutputCap(requested, context) ?? model.defaultSettings?.maxTokens ?? 2000;
    const minimum = resolveAnthropicThinkingPolicy(model.providerModel, configured, context).minimumMaxTokens;
    const maxTokens = Math.max(configured, minimum);

    if (!Number.isSafeInteger(configured) || configured < 1 || (isAccountedModelRequest(context) && configured < minimum)
      || (model.maxOutputTokens !== undefined && maxTokens > model.maxOutputTokens)) {
      throw createAIExecutionFailure('provider_request_rejected');
    }

    return maxTokens;
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean('ai.llm.providers.anthropic.enabled')) {
      return [];
    }
    return this.anthropicService.getModels();
  }

  async isValidModel(model: string): Promise<boolean> {
    if (!this.configService.getBoolean('ai.llm.providers.anthropic.enabled')) {
      return false;
    }
    return this.anthropicService.getModels().some((m) => m.id === model);
  }
}
