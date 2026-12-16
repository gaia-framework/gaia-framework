import { inject, injectable } from "inversify";
import { Message } from "../../models/messages/Message.js";
import { encoding_for_model } from "tiktoken";
import { isProviderInputTextContentItem } from "../../models/messages/ContentItemGuards.js";
import { ModelService } from "../models/ModelService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import type { ToolReference } from "../../models/tools/ToolReference.js";
import type { ToolInputTokenCounter } from "../../ports/ai/llm/ToolInputTokenCounter.js";
import { LLMContextWindowExceededError } from "../../errors/LLMContextWindowExceededError.js";
import { imageEditContextContent, isImageEditingToolName } from '../media/ImageReferencePolicy.js';

interface MessageContextBudgetOptions {
  tools?: ToolReference[] | null;
  maxOutputTokens?: number;
  contextWindowTokens?: number;
  /** Keep the exact projected input when the automatic policy can use it. */
  preserveProjection?: boolean;
}

@injectable()
export class MessageContextService {
  private readonly encoder = encoding_for_model("gpt-4o");

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ModelService) private readonly modelService: ModelService,
    @inject(CoreTypes.ToolInputTokenCounter)
    private readonly toolInputTokenCounter: ToolInputTokenCounter,
  ) {}

  initializeTokenizer(): void {
    this.encoder.encode("");
  }
  
  async trimToContextLimit(
    userId: string,
    messageHistory: Message[],
    instructions: string,
    model: string,
    budgetOptions: MessageContextBudgetOptions = {},
  ): Promise<Message[]> {
    const enc = this.encoder;
    const editToolSelected = budgetOptions.tools?.some(tool => isImageEditingToolName(tool.name)) === true;
    const info = editToolSelected ? (await this.modelService.getModels()).find(candidate => candidate.id === model) : undefined;
    const includeEditReferences = editToolSelected && info?.supportsConversationalImageEditing !== true && info?.supportsTools !== false;
    const contextMessages = messageHistory
      .map((message) => ({
        ...message,
        content: includeEditReferences ? imageEditContextContent(message.content)
          : message.content.filter((item) => item.type !== 'reasoning_text' && item.type !== 'intermediate_text' && item.type !== 'tool_invocation'),
      }))
      .filter((message) => message.content.length > 0);

    const historyContent = contextMessages.map((message) => message.content).flat();
    const historyText = historyContent
      .filter(isProviderInputTextContentItem)
      .map((item) => item.text)
      .join(' ');

    const historyTextTokens = enc.encode(historyText);
    const instructionsTokens = enc.encode(instructions);
    const toolTokens = this.toolInputTokenCounter.countInputTokens(
      info?.supportsConversationalImageEditing === true
        ? budgetOptions.tools?.filter(tool => !isImageEditingToolName(tool.name))
        : budgetOptions.tools,
    );
    let totalTokens =
      historyTextTokens.length + instructionsTokens.length + toolTokens;
    this.loggerService.debug(`User ${userId} has used ${totalTokens} input tokens`, {
      toolTokens,
    });

    const maxTokens = await this.modelService.getMaxTokensForModel(
      model,
      budgetOptions.maxOutputTokens,
      budgetOptions.contextWindowTokens,
    );
    if (budgetOptions.preserveProjection && totalTokens <= maxTokens) return messageHistory;

    while (totalTokens > maxTokens && contextMessages.length > 1) {
      const oldestMessage = contextMessages.shift();
      if (!oldestMessage) break;

      const oldestContent = oldestMessage.content
        .filter(isProviderInputTextContentItem)
        .map((item) => item.text)
        .join(' ');

      const oldestTokens = enc.encode(oldestContent).length;
      totalTokens -= oldestTokens;
    }

    if (totalTokens > maxTokens) {
      throw new LLMContextWindowExceededError();
    }

    return contextMessages;
  }
}
