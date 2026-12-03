import { executeProviderChat } from '../../execution/ProviderChatExecution.js';
import type { LLMResponse as DurableLLMResponse } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { getToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import { inject, injectable } from "inversify";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ChatCompletionService } from "../../../../services/chat/ChatCompletionService.js";
import { OpenRouterService } from "./OpenRouterService.js";
import CoreTypes from "../../../../di/types.js";
import { ChatCompletionMessageMapper } from "../../../../mappers/chat/default/ChatCompletionMessageMapper.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { ChatCompletionAssistantMessageParam, ChatCompletionMessageParam } from "openai/resources/index.mjs";
import { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { ConfigService } from "@gaia-framework/config";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { createOpenAICompatibleMessageCodec } from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";
import { ChatCompletionMessage, ChatCompletionRoles } from "../../../../models/chat/messages/ChatCompletionMessage.js";

const openRouterChatCodec = createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>();

@injectable()
export class OpenRouterLLMProvider extends BaseLLMProvider {
  readonly id: string = 'openrouter';
  supportsBoundedSubagentExecution = (_model: string) => true;



  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.OpenRouterService) private readonly openRouterService: OpenRouterService,
    @inject(CoreTypes.ChatCompletionService) private readonly chatCompletionService: ChatCompletionService,
    @inject(CoreTypes.ChatMessageTransformer) private readonly messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.ChatCompletionMessageMapper) private readonly messageMapper: ChatCompletionMessageMapper,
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
      conversationId,
      abortSignal,
      toolExecutionContext,
    } = options;

    const mappedMessages: ChatCompletionMessageParam[] = await this.transformAndMapMessages(messages, this.messageTransformer, this.messageMapper) as ChatCompletionMessageParam[];

    if (instructions) {
      mappedMessages.unshift({
        role: 'system',
        content: instructions,
      });
    }

    if (toolExecutionContext?.executionSession) {
      return executeProviderChat({
        messages: mappedMessages,
        options,
        modelInfo: (await this.getModels()).find(info => info.id === model),
        request: (requestMessages, requestModel, requestTools, requestSettings, signal) =>
          this.openRouterService.getChatCompletion(requestMessages, requestModel, requestTools, requestSettings, signal),
        codec: openRouterChatCodec,
        service: this.chatCompletionService,
        toMessage: message => this.messageMapper.convertToMessage(new ChatCompletionMessage(message.content ?? '', ChatCompletionRoles.Assistant), options.conversationId ?? undefined),
      });
    }

    let chatResponse = await this.processChatWithTools(mappedMessages, model, userId, tools, abortSignal, toolExecutionContext);

    return this.messageMapper.convertToMessage(
      new ChatCompletionMessage(
        typeof chatResponse.content === "string" ? chatResponse.content : "",
        ChatCompletionRoles.Assistant,
      ),
      conversationId ?? undefined,
    );
  }

  private async processChatWithTools(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    userId: string,
    tools?: readonly ToolReference[] | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: LLMResponseOptions['toolExecutionContext'],
  ): Promise<ChatCompletionAssistantMessageParam> {
    const maxToolIterations = this.configService.getNumber('ai.llm.options.maxToolCallIterations');
    let attempts = 0;
    let localMessages = [...messages];

    const budget = getToolRoundBudget(maxToolIterations, toolExecutionContext, attempts);

    while (true) {

      const chatCompletion = await this.chatCompletionService.getChatCompletion(
        this.openRouterService.getChatCompletion.bind(this.openRouterService),
        localMessages,
        model,
        tools,
        undefined,
        abortSignal,
        toolExecutionContext,
      );

      const toolCalls = chatCompletion.choices[0].message.tool_calls;

      if (!toolCalls || toolCalls.length === 0) {
        return {
          role: 'assistant',
          content: (chatCompletion.choices[0].message.content ?? "").trim(),
        }
      }

      budget.consume();

      let toolResponses = await this.chatCompletionService.handleToolCompletionResponse(
        chatCompletion,
        model,
        openRouterChatCodec,
        userId,
        undefined,
        abortSignal,
        toolExecutionContext,
      );

      localMessages.push(...toolResponses);
    }

  }

  async isValidModel(model: string) {
    if (!this.configService.getBoolean('ai.llm.providers.openrouter.enabled')) {
      return false;
    }
    return this.openRouterService.isValidModel(model);
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean('ai.llm.providers.openrouter.enabled')) {
      return [];
    }
    return this.openRouterService.getModels();
  }
}
