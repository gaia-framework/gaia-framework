import type { LLMSettings } from '../../../../../domain/models/llms/LLMSettings.js';
import {
  isAccountedModelRequest,
  contextSummaryOutputCap,
  delegatedOutputCap,
  reserveContextSummary,
} from '../../execution/ModelRequestPolicy.js';
import { googleUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { hasGooglePhysicalUsage } from './GooglePhysicalRequestUsage.js';
import type { Content } from "@google/genai";
import { SubagentWaitSuspended } from '../../../../../domain/errors/SubagentWaitSuspended.js';
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS, CONTEXT_SUMMARY_JSON_SCHEMA } from '../../context/PortableContextAdapter.js';
import { googleContextCodec } from '../../context/codecs/PortableContextCodecs.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { inject, injectable, optional } from "inversify";
import type { RunApprovalContinuationProtector } from "../../../../../domain/ports/services/runs/RunApprovalContinuationProtector.js";

import { ConfigService } from "@gaia-framework/config";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import {
  LLMInputContentItem,
  Message,
} from "../../../../../domain/models/messages/Message.js";
import { AssistantResponseEventBuilder } from "../../../../../domain/models/messages/AssistantResponseEventBuilder.js";
import { getNextGaiaTextContentItemId, isProviderInputTextContentItem } from "../../../../../domain/models/messages/ContentItemGuards.js";
import type { LLMExecutionEvent } from "../../../../../domain/models/messages/MessageEvent.js";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { LLMResponse } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import type { RunApprovalService } from "../../../../../domain/services/runs/RunApprovalService.js";
import { createToolExecutionContext } from "../../../../../domain/services/tools/ToolExecutionContextPolicy.js";
import type { ToolInvocationService } from "../../../../../domain/services/tools/ToolInvocationService.js";
import CoreTypes from "../../../../di/types.js";
import { GeminiChatMessageMapper } from "../../../../mappers/chat/google/GeminiChatMessageMapper.js";
import { GeminiChatMessageTransformer } from "../../../../transformers/google/GeminiChatMessageTransformer.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import type { DefaultToolExecutor } from "../../../tools/executors/DefaultToolExecutor.js";
import { GoogleAIService } from "./GoogleAIService.js";
import { GoogleApprovalCoordinator } from "./tools/GoogleApprovalCoordinator.js";
import { classifyGoogleErrorForLogging, normalizeGoogleError } from "./GoogleErrorPolicy.js";
import { googleStructuredOutputConfig, supportsGoogleStructuredOutput } from './GoogleStructuredOutputPolicy.js';
import {
  streamGoogleBufferedToolLoop,
  streamGoogleNativeToolLoop,
  type GoogleBufferedToolLoopOptions,
  type GoogleToolLoopUpdate,
} from "./tools/GoogleToolLoop.js";

@injectable()
export class GoogleLLMProvider extends BaseLLMProvider {
  get id(): "google" | "vertex" {
    return this.googleService.route.provider;
  }

  supportsBoundedSubagentExecution(model: string): boolean {
    const profile = this.googleService.getProfile(model);

    return !!profile;
  }
  resolveRequestSettings(model: string, settings?: LLMSettings | null): LLMSettings {
    const profile = this.requireProfile(model);
    const info = profile.info;

    return {
      ...settings,
      // Reserve the full possible output when Google has no parameter to bound the request.
      maxTokens: profile.supportsOutputTokenLimit === false ? info.maxOutputTokens
        : settings?.maxTokens ?? info.defaultSettings?.maxTokens ?? info.maxOutputTokens ?? 8192
    };
  }

  supportsStructuredOutput = supportsGoogleStructuredOutput;

  constructor(
    @inject(CoreTypes.ToolExecutor) private readonly toolExecutor: DefaultToolExecutor,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.GoogleAIService) private readonly googleService: GoogleAIService,
    @inject(CoreTypes.GeminiChatMessageTransformer) private readonly messageTransformer: GeminiChatMessageTransformer,
    @inject(CoreTypes.GeminiChatMessageMapper) private readonly messageMapper: GeminiChatMessageMapper,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.ToolInvocationService) private readonly toolInvocationService: ToolInvocationService,
    @inject(CoreTypes.RunApprovalService) private readonly runApprovalService: RunApprovalService,
    @inject(CoreTypes.RunApprovalContinuationProtector) @optional()
    private readonly continuationProtector?: RunApprovalContinuationProtector,
  ) {
    super();
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    let completed: LLMResponse | undefined;

    for await (const event of this.getResponseEvents(options)) {
      if (event.type === "message.completed" && "message" in event) {
        completed = event.message;
      } else if (event.type === "approval.required" && "approvalRequestId" in event) {
        completed = event;
      }
    }

    if (!completed) {
      throw new LLMResponseIncompleteError("google_response_missing_terminal_message");
    }

    return completed;
  }

  async *getResponseEvents(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    googleStructuredOutputConfig(options.model, options.outputSchema, !!options.tools?.length);

    const profile = this.requireProfile(options.model);
    let contents = await this.mapMessages(options.messages);
    const baseMessageCount = contents.length;
    const builder = new AssistantResponseEventBuilder(options.assistantContentPrefix);
    const toolExecutionContext = options.toolExecutionContext ?? createToolExecutionContext({
      userId: options.userId,
      runId: options.runId,
      conversationId: options.conversationId,
      abortSignal: options.abortSignal,
    });
    const approvalCoordinator = new GoogleApprovalCoordinator(
      this.runApprovalService,
      this.toolExecutor,
      this.toolInvocationService,
      options.abortSignal,
      options.model,
      this.continuationProtector,
      this.googleService.route,
    );

    if (options.approvalResumeCheckpoint) {
      const resumed = await approvalCoordinator.resume(
        options.approvalResumeCheckpoint,
        toolExecutionContext,
      );

      contents = this.resumedContents(contents, resumed.contents, options, toolExecutionContext);

      for (const invocation of resumed.toolInvocations) {
        const event = builder.upsertToolInvocation(invocation);

        if (event) yield event;
      }
    }

    try {
      for await (const update of streamGoogleBufferedToolLoop({
        contents,
        prepareContext: this.contextPreparation(options, toolExecutionContext),
        maxIterations: this.configService.getNumber("ai.llm.options.maxToolCallIterations"),
        toolExecutionContext,
        provider: this.id,
        toolExecutor: this.toolExecutor,
        toolInvocationService: this.toolInvocationService,
        loggerService: this.loggerService,
        approvalCoordinator,
        baseMessageCount,
        beforeFinalCandidate: this.finalCandidatePolicy(options),
        requireCompleteOutput: options.requireCompleteOutput,
        request: context => this.googleService.getModelResponse(context, options.model, {
          tools: profile.supportsFunctionCalling ? options.tools : [],
          instructions: this.resolveInstructions(options),
          settings: options.settings,
          abortSignal: options.abortSignal,
          outputFormat: options.outputFormat,
          outputSchema: options.outputSchema,
          ...(isAccountedModelRequest(toolExecutionContext) ? {
            disableRetries: true,
            reserveAdditionalModelRequest: toolExecutionContext.reserveAdditionalModelRequest,
            onPhysicalModelUsage: toolExecutionContext.onModelUsage
          } : {}),
          toolExecutionContext,
        }),
      })) {
        const event = this.toExecutionEvent(update, builder, options);

        if (event) yield event;

        if (isTerminalUpdate(update)) return;
      }

      throw new LLMResponseIncompleteError("google_response_missing_terminal_message");
    } catch (error) {
      this.handleFailure("Google response generation failed.", error, options.abortSignal);
    }
  }

  async *getResponseStream(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    googleStructuredOutputConfig(options.model, options.outputSchema, !!options.tools?.length);

    const profile = this.requireProfile(options.model);

    if (!profile.supportsNativeStreaming) {
      yield* this.getResponseEvents(options);

      return;
    }

    let contents = await this.mapMessages(options.messages);
    const baseMessageCount = contents.length;
    const builder = new AssistantResponseEventBuilder(options.assistantContentPrefix);
    const toolExecutionContext = options.toolExecutionContext ?? createToolExecutionContext({
      userId: options.userId,
      runId: options.runId,
      conversationId: options.conversationId,
      abortSignal: options.abortSignal,
    });
    const approvalCoordinator = new GoogleApprovalCoordinator(
      this.runApprovalService,
      this.toolExecutor,
      this.toolInvocationService,
      options.abortSignal,
      options.model,
      this.continuationProtector,
      this.googleService.route,
    );
    let sequenceNumber = 1;

    if (options.approvalResumeCheckpoint) {
      const resumed = await approvalCoordinator.resume(
        options.approvalResumeCheckpoint,
        toolExecutionContext,
      );

      contents = this.resumedContents(contents, resumed.contents, options, toolExecutionContext);

      for (const invocation of resumed.toolInvocations) {
        const event = builder.upsertToolInvocation(invocation);

        if (event) {
          event.sequence_number = sequenceNumber++;
          yield event;
        }
      }
    }

    try {
      for await (const update of streamGoogleNativeToolLoop({
        contents,
        prepareContext: this.contextPreparation(options, toolExecutionContext),
        maxIterations: this.configService.getNumber("ai.llm.options.maxToolCallIterations"),
        toolExecutionContext,
        provider: this.id,
        toolExecutor: this.toolExecutor,
        toolInvocationService: this.toolInvocationService,
        loggerService: this.loggerService,
        approvalCoordinator,
        baseMessageCount,
        beforeFinalCandidate: this.finalCandidatePolicy(options),
        requireCompleteOutput: options.requireCompleteOutput,
        textContentItemId: getNextGaiaTextContentItemId(options.assistantContentPrefix ?? []),
        request: context => this.googleService.getModelResponseStream(context, options.model, {
          tools: profile.supportsFunctionCalling ? options.tools : [],
          instructions: this.resolveInstructions(options),
          settings: options.settings,
          abortSignal: options.abortSignal,
          outputFormat: options.outputFormat,
          outputSchema: options.outputSchema,
          ...(isAccountedModelRequest(toolExecutionContext) ? {
            disableRetries: true,
            reserveAdditionalModelRequest: toolExecutionContext.reserveAdditionalModelRequest,
            onPhysicalModelUsage: toolExecutionContext.onModelUsage
          } : {}),
          toolExecutionContext,
        }),
      })) {
        const event = this.toExecutionEvent(update, builder, options);

        if (event) {
          event.sequence_number = sequenceNumber++;
          yield event;
        }

        if (isTerminalUpdate(update)) return;
      }

      throw new LLMResponseIncompleteError("google_stream_missing_terminal_message");
    } catch (error) {
      this.handleFailure("Google response stream failed.", error, options.abortSignal);
    }
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean(`ai.llm.providers.${this.id}.enabled`)) return [];
    return this.googleService.getModels().filter(model => !model.disabled);
  }

  private resumedContents(
    contents: readonly Content[],
    resumed: readonly Content[],
    options: LLMResponseOptions,
    context: ToolExecutionContext,
  ): Content[] {
    return options.approvalResumeCheckpoint?.baseMessageCount === 0 && context.executionSession
      ? [...resumed]
      : [...contents, ...resumed];
  }

  private toExecutionEvent(
    update: GoogleToolLoopUpdate,
    builder: AssistantResponseEventBuilder,
    options: LLMResponseOptions,
  ): LLMExecutionEvent | null {
    switch (update.kind) {
      case "text_delta":
        return {
          event: "message.delta",
          type: "message.delta",
          contentItemId: update.contentItemId,
          delta: update.delta,
        };
      case "reasoning_delta":
        return {
          event: "message.reasoning_text.delta",
          type: "message.reasoning_text.delta",
          contentItemId: update.contentItemId,
          delta: update.delta,
        };
      case "reasoning_text":
        return builder.appendReasoningText(update.text);
      case "reasoning_done":
        return builder.appendReasoningText(update.text, update.contentItemId);
      case "tool_call":
        return { event: "tool_call", type: "tool_call", tool_name: update.toolName };
      case "tool_invocation":
        return builder.upsertToolInvocation(update.toolInvocation);
      case "approval_required":
        return update.event;
      case "completed":
        return builder.completeMessage(update.finalMessage ?? this.messageMapper.convertToMessage(
          update.content,
          options.conversationId ?? undefined,
        ));
    }
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.configService.getBoolean(`ai.llm.providers.${this.id}.enabled`)
      && this.googleService.isValidModel(model);
  }

  private contextPreparation(options: LLMResponseOptions, context: ToolExecutionContext) {
    const session = context.executionSession;

    if (!session) return undefined;

    const profile = this.requireProfile(options.model);
    const instructions = this.resolveInstructions(options);
    const tools = profile.supportsFunctionCalling ? options.tools : [];
    const maxTokens = delegatedOutputCap(options.settings?.maxTokens, context)
      ?? profile.info.defaultSettings?.maxTokens ?? profile.info.maxOutputTokens ?? 8192;
    const summaryInput = (history: readonly Content[]): Content[] => [
      ...history,
      { role: 'user', parts: [{ text: 'Return the historical summary JSON now.' }] },
    ];
    const adapter = new PortableContextAdapter(
      profile.info.maxContextLength,
      maxTokens,
      googleContextCodec,
      {
        mediaRetrievalAvailable: this.googleService.canRetrieveContextMedia(options.model, tools),
        countTokens: (items, signal) => this.googleService.countTokens(items, options.model, signal, { instructions, tools }),
        maxSummaryOutputTokens: contextSummaryOutputCap(profile.info.maxOutputTokens, maxTokens, context),
        countSummaryTokens: (history, signal) => this.googleService.countTokens(summaryInput(history), options.model, signal, {
          instructions: CONTEXT_SUMMARY_INSTRUCTIONS,
          tools: [],
          responseJsonSchema: CONTEXT_SUMMARY_JSON_SCHEMA,
        }),
        summarize: async (history, maxTokens, signal) => {
          const settle = await reserveContextSummary(maxTokens, context);
          const result = await this.googleService.getModelResponse(summaryInput(history), options.model, {
            instructions: CONTEXT_SUMMARY_INSTRUCTIONS,
            tools: [],
            settings: { maxTokens, reasoningEffort: profile.supportedThinkingLevels[0] },
            outputFormat: 'json_object',
            responseJsonSchema: CONTEXT_SUMMARY_JSON_SCHEMA,
            abortSignal: signal,
            ...(context.reserveAdditionalModelRequest ? {
              disableRetries: true,
              reserveAdditionalModelRequest: context.reserveAdditionalModelRequest,
              onPhysicalModelUsage: settle
            } : {}),
            toolExecutionContext: context,
          });

          if (!hasGooglePhysicalUsage(result)) await settle?.(googleUsage(result.usageMetadata));

          if (result.candidates?.[0]?.finishReason !== 'STOP') {
            throw new LLMResponseIncompleteError('google_summary_incomplete');
          }

          return result.text ?? '';
        },
      },
    );

    const route = this.googleService.route;
    return (items: readonly Content[]) => session.prepareRequest(
      { provider: route.checkpoint, model: options.model, codecVersion: 1,
        ...(route.provider === 'vertex' && { transportIdentity: route.transportIdentity }) }, items, adapter,
    );
  }

  supportsAssistantMediaContext(model: string): boolean {
    return this.googleService.getProfile(model)?.kind === "image";
  }

  supportsConversationalImageEditing(model: string): boolean {
    return this.googleService.getProfile(model)?.kind === "image";
  }

  supportsFinalCandidatePolicy(model: string): boolean {
    return this.googleService.getProfile(model)?.supportsFunctionCalling === true;
  }

  private finalCandidatePolicy(options: LLMResponseOptions): GoogleBufferedToolLoopOptions['beforeFinalCandidate'] {
    const review = options.beforeFinalCandidate;

    if (!review) return undefined;

    return async (content, remaining) => {
      options.abortSignal?.throwIfAborted();

      const decision = await review(this.messageMapper.convertToMessage(content, options.conversationId ?? undefined), remaining);

      options.abortSignal?.throwIfAborted();

      return decision;
    };
  }

  private requireProfile(model: string) {
    const profile = this.googleService.getProfile(model);

    if (!profile) throw new Error("Unsupported Google model.");

    return profile;
  }

  private async mapMessages(
    messages: readonly Message<LLMInputContentItem>[],
  ): Promise<Content[]> {
    const mapped = await this.transformAndMapMessages(
      messages.filter(message => message.role !== "system"),
      this.messageTransformer,
      this.messageMapper,
    );
    return mapped.map(content => (
      content.parts?.length ? content : { ...content, parts: [{ text: "" }] }
    ));
  }

  private resolveInstructions(options: LLMResponseOptions): string | undefined {
    if (options.instructions) return options.instructions;

    const system = options.messages.find(message => message.role === "system");

    return system?.content
      .filter(isProviderInputTextContentItem)
      .map(item => item.text)
      .join("\n") || undefined;
  }

  private handleFailure(message: string, error: unknown, signal?: AbortSignal | null): never {
    if (error instanceof SubagentWaitSuspended)
      throw error;

    if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      throw error;
    }

    this.loggerService.error(message, {
      category: classifyGoogleErrorForLogging(error),
    });
    throw normalizeGoogleError(error);
  }
}

function isTerminalUpdate(update: GoogleToolLoopUpdate): boolean {
  return update.kind === "approval_required" || update.kind === "completed";
}
