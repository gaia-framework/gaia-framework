import { executeProviderChat } from '../../execution/ProviderChatExecution.js';
import type { LLMResponse as DurableLLMResponse } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { getToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import { ChatMessage } from "../../../../models/chat/ChatMessage.js";
import { BasicChatMessage, BasicRoles } from "../../../../models/chat/messages/BasicChatMessage.js";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { inject, injectable } from "inversify";
import { DeepSeekService } from "./DeepSeekService.js";
import {
  ChatCompletionCanonicalToolTurn,
  ChatCompletionService,
} from "../../../../services/chat/ChatCompletionService.js";
import CoreTypes from "../../../../di/types.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { BasicChatMessageMapper } from "../../../../mappers/chat/default/BasicChatMessageMapper.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LoggerService } from "../../../../../../index.js";
import { ConfigService } from "@gaia-framework/config";
import {
  GaiaChatCompletionProviderMessage,
  gaiaChatCompletionMessageCodec,
} from "../../../../models/chat/completions/GaiaChatCompletionMessageCodec.js";

@injectable()
export class DeepSeekLLMProvider extends BaseLLMProvider {
  readonly id: string = 'deepseek';


  supportsBoundedSubagentExecution(_model: string): boolean { return true; }
  supportsSubagentCoordination = (_model: string) => true;

  constructor(
    @inject(CoreTypes.DeepSeekService) private readonly deepSeekService: DeepSeekService,
    @inject(CoreTypes.ChatCompletionService) private readonly chatCompletionService: ChatCompletionService,
    @inject(CoreTypes.ChatMessageTransformer) private readonly messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.BasicChatMessageMapper) private readonly messageMapper: BasicChatMessageMapper,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    super();
  }

  async getResponse(options: LLMResponseOptions): Promise<DurableLLMResponse> {
    const {
      messages,
      model,
      userId,
      tools,
      instructions,
      abortSignal,
      toolExecutionContext,
      runId,
      conversationId,
      approvalResumeCheckpoint,
      settings,
    } = options;

    try {
      const mappedMessages: BasicChatMessage[] = await this.transformAndMapMessages(messages, this.messageTransformer, this.messageMapper);

      if (instructions) {
        mappedMessages.unshift(new BasicChatMessage(instructions, BasicRoles.System));
      }

      if (toolExecutionContext?.executionSession) {
        return executeProviderChat({
          messages: mappedMessages,
          options,
          modelInfo: (await this.getModels()).find(info => info.id === model),
          request: (requestMessages, requestModel, requestTools, requestSettings, signal) =>
            this.deepSeekService.getChatCompletion(requestMessages, requestModel, requestTools, requestSettings, signal),
          codec: gaiaChatCompletionMessageCodec,
          service: this.chatCompletionService,
          toMessage: message => this.messageMapper.convertToMessage(new BasicChatMessage(message.content ?? '', BasicRoles.Assistant)),
        });
      }

      const chatResponse = await this.processChatWithTools(
        mappedMessages, model, userId, tools, abortSignal, toolExecutionContext,
        runId, conversationId, approvalResumeCheckpoint, settings,
      );

      return "event" in chatResponse ? chatResponse : this.messageMapper.convertToMessage(chatResponse);
    } catch (error) {
      if (abortSignal?.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw error;
      }

      throw error;
    }
  }

  private async processChatWithTools(
    messages: readonly GaiaChatCompletionProviderMessage[],
    model: string,
    userId: string,
    tools?: ToolReference[] | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: LLMResponseOptions['toolExecutionContext'],
    runId?: string,
    conversationId?: string | null,
    approvalResumeCheckpoint?: LLMResponseOptions['approvalResumeCheckpoint'],
    settings?: LLMResponseOptions['settings'],
  ): Promise<ChatMessage | import("../../../../../domain/models/messages/MessageEvent.js").ApprovalRequiredEvent> {
    const maxToolIterations = this.configService.getNumber('ai.llm.options.maxToolCallIterations');
    let attempts = 0;
    let localMessages = [...messages];
    const baseMessageCount = messages.length;
    const continuationTurns: ChatCompletionCanonicalToolTurn[] = [];

    if (approvalResumeCheckpoint) {
      const resumed = await this.chatCompletionService.resumeToolCompletionResponse(
        approvalResumeCheckpoint,
        model,
        gaiaChatCompletionMessageCodec,
        toolExecutionContext!,
        tools,
        abortSignal,
      );

      if (resumed.kind === "approval_required") return resumed.event;

      localMessages.push(...resumed.messages);
      continuationTurns.push(...resumed.continuationTurns);
      tools = resumed.remainingTools ?? tools;
      attempts = continuationTurns.length;
    }

    const budget = getToolRoundBudget(maxToolIterations, toolExecutionContext, attempts);

    while (true) {

      const chatCompletion = await this.chatCompletionService.getChatCompletion(
        (requestMessages, requestModel, requestTools, requestSettings, signal) => this.deepSeekService.getChatCompletion(
          requestMessages, requestModel, requestTools, requestSettings, signal, toolExecutionContext,
        ),
        localMessages,
        model,
        tools,
        settings,
        abortSignal,
        toolExecutionContext,
      );

      const toolCalls = chatCompletion.choices[0].message.tool_calls;

      if (!toolCalls || toolCalls.length === 0) {
        return new BasicChatMessage((chatCompletion.choices[0].message.content ?? "").trim(), BasicRoles.Assistant);
      }

      budget.consume();

      const toolTurn = await this.chatCompletionService.handleApprovalAwareToolCompletionResponse(
        chatCompletion,
        model,
        gaiaChatCompletionMessageCodec,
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

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean('ai.llm.providers.deepseek.enabled')) {
      return [];
    }
    return this.deepSeekService.getModels();
  }

  async isValidModel(model: string): Promise<boolean> {
    if (!this.configService.getBoolean('ai.llm.providers.deepseek.enabled')) {
      return false;
    }
    return this.deepSeekService.isValidModel(model);
  }
}
