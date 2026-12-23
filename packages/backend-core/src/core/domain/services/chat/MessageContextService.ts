import { withRunResultTools } from "../runs/RunToolResultContext.js";
import type { LLMInfo } from "../../models/llms/LLMInfo.js";
import { withTextRequestOverhead } from "./TextRequestBudget.js";
import { inject, injectable } from "inversify";
import type { LLMSettings } from "../../models/llms/LLMSettings.js";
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
  settings?: LLMSettings;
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
    const budget = await this.historyBudget(instructions, model, budgetOptions);
    const contextMessages = messageHistory
      .map((message) => ({
        ...message,
        content: budget.includeEditReferences ? imageEditContextContent(message.content)
          : message.content.filter((item) => item.type !== 'reasoning_text' && item.type !== 'intermediate_text' && item.type !== 'tool_invocation'),
      }))
      .filter((message) => message.content.length > 0);
    let start = contextMessages.length;
    while (start > 0 && budget.accept(contextMessages[start - 1])) start--;
    budget.log(userId);
    if (budgetOptions.preserveProjection && !budget.includeEditReferences && start === 0) return messageHistory;
    return contextMessages.slice(start);
  }

  /** Use the same admission policy without retaining or tokenizing the unaffordable prefix. */
  async trimPlainTextHistory(
    userId: string,
    trigger: Message,
    instructions: string,
    model: string,
    options: MessageContextBudgetOptions,
    read: (accept: (message: Message) => boolean) => Promise<Message[] | undefined>,
    excludeTrigger = false,
  ): Promise<Message[] | undefined> {
    if (!trigger.content.length || trigger.content.some(item => item.type !== 'text')
      || options.tools?.some(tool => isImageEditingToolName(tool.name))) return undefined;
    const budget = await this.historyBudget(instructions, model, options);
    budget.accept(trigger);
    const skip = (message: Message) => excludeTrigger && message.id === trigger.id;
    const history = await read(message => skip(message) || budget.accept(message));
    if (!history) return undefined;
    budget.log(userId);
    return [...(excludeTrigger ? history.filter(message => !skip(message)) : history), trigger];
  }

  private async historyBudget(instructions: string, model: string, budgetOptions: MessageContextBudgetOptions) {
    const editToolSelected = budgetOptions.tools?.some(tool => isImageEditingToolName(tool.name)) === true;
    const selected = budgetOptions.preserveProjection || editToolSelected ? await this.modelService.getModelInfo?.(model) : undefined;
    const info = !selected && editToolSelected ? (await this.modelService.getModels()).find(candidate => candidate.id === model) : selected;
    const includeEditReferences = editToolSelected && info?.supportsConversationalImageEditing !== true && info?.supportsTools !== false;
    const toolTokens = this.toolInputTokenCounter.countInputTokens(budgetedTools(budgetOptions, info));
    const maxTokens = await this.modelService.getMaxTokensForModel(
      model,
      budgetOptions.settings?.maxTokens ?? budgetOptions.maxOutputTokens,
      budgetOptions.contextWindowTokens,
      budgetOptions.preserveProjection ? budgetOptions.settings ?? { maxTokens: budgetOptions.maxOutputTokens } : undefined,
    );
    const automatic = budgetOptions.preserveProjection === true;
    const count = (text: string) => this.encoder.encode_ordinary(text).length;
    const fixedCost = count(instructions) + toolTokens;
    if (fixedCost > maxTokens) throw new LLMContextWindowExceededError();

    // Keep the trigger intact. When adding older messages, allow for the
    // serialized request that automatic adapters count before compaction.
    let tokens = automatic ? toolTokens + count(JSON.stringify({ instructions, messages: [] })) : fixedCost;
    let newest = true;
    const accept = (message: Message) => {
      const text = inputText(message);
      const plainCost = newest || !automatic ? count(text) : 0;
      if (newest && fixedCost + plainCost > maxTokens) throw new LLMContextWindowExceededError();
      const cost = automatic
        ? count(JSON.stringify({ role: message.role, content: [{ type: "text", text }] })) + 1
        : plainCost;
      const next = tokens + cost;
      const estimate = automatic ? withTextRequestOverhead(next) : next;
      if (!newest && estimate > maxTokens) return false;
      tokens = next;
      newest = false;
      return true;
    };
    return {
      includeEditReferences,
      accept,
      log: (userId: string) => {
        const totalTokens = automatic ? withTextRequestOverhead(tokens) : tokens;
        this.loggerService.debug(`User ${userId} has used ${totalTokens} input tokens`, { toolTokens });
      },
    };
  }
}

function inputText(message: Message): string {
  return message.content.filter(isProviderInputTextContentItem).map(item => item.text).join(" ");
}

function budgetedTools(options: MessageContextBudgetOptions, info?: LLMInfo): ToolReference[] | null | undefined {
  const tools = info?.supportsConversationalImageEditing
    ? options.tools?.filter(tool => !isImageEditingToolName(tool.name)) : options.tools;
  if (!options.preserveProjection) return tools;
  if (info?.supportsTools === false) return tools ?? [];
  // An omitted selection already counts the whole registry. An explicit list
  // (even an empty one) is extended by the worker for durable tool results.
  return tools ? withRunResultTools(tools, true) : tools;
}
