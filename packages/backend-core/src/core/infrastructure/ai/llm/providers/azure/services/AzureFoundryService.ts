import { observeChatStream } from '../../../../../services/chat/InferenceObservation.js';
import type { LLMResponseOptions } from '../../../../../../domain/ports/ai/llm/LLMProvider.js';
import type { LLMInfo } from '../../../../../../domain/models/llms/LLMInfo.js';
import { createProviderChatContextAdapter } from '../../../execution/ProviderChatExecution.js';
import { withContextOverflowRecovery } from '../../../execution/ContextOverflowRecovery.js';
import {
  restoreChatCompletionContext,
  ChatCompletionCanonicalToolTurn,
  ChatCompletionService,
} from '../../../../../services/chat/ChatCompletionService.js';
import { azureOpenAIBaseUrl, getAzureModelInfo, resolveAzureConnection } from '../AzureConfig.js';
import { delegatedOutputCap, modelRequestOptions } from "../../../execution/ModelRequestPolicy.js";
import { getToolRoundBudget } from '../../../../../../domain/services/runs/ToolRoundBudget.js';

import { inject, injectable } from "inversify";
import OpenAI from "openai";
import CoreTypes from "../../../../../di/types.js";
import { ToolProcessor } from "../../../../tools/processing/ToolProcessor.js";
import {
  ChatCompletionAssistantMessageParam,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions.js";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { ToolReference } from "../../../../../../domain/models/tools/ToolReference.js";
import { ConfigService } from "@gaia-framework/config";
import { LLMSettings } from "../../../../../../domain/models/llms/LLMSettings.js";
import type { ToolExecutionContext } from "../../../../../../domain/models/tools/ToolExecutionContext.js";
import { createOpenAICompatibleMessageCodec } from "../../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";
import { validateChatCompletionResponse } from "../../../../../models/chat/completions/ChatCompletionResponseValidator.js";
import type { ApprovalRequiredEvent } from "../../../../../../domain/models/messages/MessageEvent.js";
import type { RunApprovalCheckpoint } from "../../../../../../domain/models/runs/RunApproval.js";

const azureChatCodec = createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>();

@injectable()
export class AzureFoundryService {
  constructor(
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ChatCompletionService) private readonly chatCompletionService: ChatCompletionService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {}

  private getAzureOpenAIClient(modelId: string): OpenAI {
    const { endpoint, apiKey } = resolveAzureConnection(this.configService, modelId);
    return new OpenAI({ apiKey, baseURL: azureOpenAIBaseUrl(endpoint) });
  }

  /**
   * Main entry: Handles chat completions and tool calls for Azure models using OpenAI SDK.
   */
  async getModelResponse(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    userId: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    conversationId?: string | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
    runId?: string,
    approvalResumeCheckpoint?: RunApprovalCheckpoint | null,
    approvalModel = model,
  ): Promise<ChatCompletionAssistantMessageParam | ApprovalRequiredEvent> {
    return await this.processChatWithTools(
      messages, model, userId, tools, settings, conversationId, abortSignal,
      toolExecutionContext, runId, approvalResumeCheckpoint, approvalModel,
    );
  }

  createContextAdapter(options: LLMResponseOptions, modelInfo: LLMInfo) {
    return createProviderChatContextAdapter({
      options,
      modelInfo,
      codec: azureChatCodec,
      toolDefinitions: this.toolProcessor.toTools(options.tools),
      request: async (messages, _model, tools, settings, signal) => validateChatCompletionResponse(
        await this.getAzureOpenAIClient(modelInfo.id).chat.completions.create(
          this.createRequestBody(messages, modelInfo.providerModel, tools, settings),
          modelRequestOptions(signal, options.toolExecutionContext),
        ),
      ),
    });
  }

  async getModelResponseStream(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
    modelId = model,
  ) {
    return observeChatStream(modelId, () => this.getAzureOpenAIClient(modelId).chat.completions.create(
      {
        ...this.createRequestBody(messages, model, tools, { ...settings, maxTokens: delegatedOutputCap(settings?.maxTokens, toolExecutionContext) }),
        stream: true,
      },
      modelRequestOptions(abortSignal, toolExecutionContext),
    ), abortSignal);
  }

  /**
   * Handles chat completion with tool calls for Azure models using OpenAI SDK and ChatCompletionService.
   */
  private async processChatWithTools(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    userId: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    conversationId?: string | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
    runId?: string,
    approvalResumeCheckpoint?: RunApprovalCheckpoint | null,
    approvalModel = model,
  ): Promise<ChatCompletionAssistantMessageParam | ApprovalRequiredEvent> {
    const maxToolIterations = this.configService.getNumber('ai.llm.options.maxToolCallIterations') || 5;
    let attempts = 0;
    let localMessages = [...messages];
    const baseMessageCount = messages.length;
    const continuationTurns: ChatCompletionCanonicalToolTurn[] = [];

    if (approvalResumeCheckpoint) {
      const resumed = await this.chatCompletionService.resumeToolCompletionResponse(
        approvalResumeCheckpoint,
        approvalModel,
        azureChatCodec,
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

    // Completion request function for ChatCompletionService
    const completionRequest = async (
      requestMessages: readonly ChatCompletionMessageParam[],
      model: string,
      tools?: readonly ToolReference[] | null,
      settings?: LLMSettings | null,
      abortSignal?: AbortSignal | null,
    ) => {
      const response = await this.getAzureOpenAIClient(approvalModel).chat.completions.create(
        this.createRequestBody(requestMessages, model, tools, { ...settings, maxTokens: delegatedOutputCap(settings?.maxTokens, toolExecutionContext) }),
        modelRequestOptions(abortSignal, toolExecutionContext),
      );

      return validateChatCompletionResponse(response);
    };

    const contextOptions = {
      model: approvalModel,
      userId,
      tools: tools ? [...tools] : tools,
      settings,
      conversationId,
      abortSignal,
      toolExecutionContext,
      runId,
      approvalResumeCheckpoint,
      messages: []
    };
    const contextAdapter = toolExecutionContext?.executionSession ? createProviderChatContextAdapter({
      options: contextOptions,
      modelInfo: getAzureModelInfo(this.configService).find(info => info.id === approvalModel),
      request: (items, _model, selectedTools, selectedSettings, signal) => completionRequest(items, model, selectedTools, selectedSettings, signal),
      codec: azureChatCodec,
      toolDefinitions: this.toolProcessor.toTools(tools),
    }) : undefined;

    const budget = getToolRoundBudget(maxToolIterations, toolExecutionContext, attempts);

    while (true) {
      if (toolExecutionContext?.executionSession) {
        localMessages = await toolExecutionContext.executionSession.prepareRequest(
          { provider: 'chat_completions', model: approvalModel, codecVersion: 1 }, localMessages, contextAdapter,
        );
      }

      // Use ChatCompletionService to handle tool call loop
      const chatCompletion = await withContextOverflowRecovery(toolExecutionContext, () => this.chatCompletionService.getChatCompletion(
        completionRequest,
        localMessages,
        model,
        tools,
        settings,
        abortSignal,
        toolExecutionContext,
        approvalModel,
      ), reduced => { localMessages = [...reduced] as ChatCompletionMessageParam[]; });

      // Azure's response format: tool_calls are in choices[0].message.tool_calls
      const toolCalls = chatCompletion.choices?.[0]?.message?.tool_calls;

      if (!toolCalls || toolCalls.length === 0) {
        // No tool calls, return the assistant message
        const { role, content } = chatCompletion.choices[0].message;

        return {
          role,
          content: content?.trim() ?? "",
        };
      }

      // Handle tool calls (using ChatCompletionService's handler)
      budget.consume();

      const toolTurn = await this.chatCompletionService.handleApprovalAwareToolCompletionResponse(
        chatCompletion,
        approvalModel,
        azureChatCodec,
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

  private createRequestBody(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
  ) {
    const definitions = this.toolProcessor.toTools(tools) as OpenAI.Chat.Completions.ChatCompletionTool[];

    return {
      model,
      messages: [...messages],
      ...(definitions.length ? { tools: definitions, tool_choice: "auto" as const } : {}),
      ...(settings?.temperature !== undefined && { temperature: settings.temperature }),
      ...(settings?.topP !== undefined && { top_p: settings.topP }),
      ...(settings?.maxTokens !== undefined && { max_tokens: settings.maxTokens }),
    };
  }
}
