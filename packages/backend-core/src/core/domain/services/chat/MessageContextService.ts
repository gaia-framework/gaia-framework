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
    const editToolSelected = budgetOptions.tools?.some(tool => isImageEditingToolName(tool.name)) === true;
    const selected = budgetOptions.preserveProjection || editToolSelected ? await this.modelService.getModelInfo?.(model) : undefined;
    const info = !selected && editToolSelected ? (await this.modelService.getModels()).find(candidate => candidate.id === model) : selected;
    const includeEditReferences = editToolSelected && info?.supportsConversationalImageEditing !== true && info?.supportsTools !== false;
    const contextMessages = messageHistory
      .map((message) => ({
        ...message,
        content: includeEditReferences ? imageEditContextContent(message.content)
          : message.content.filter((item) => item.type !== 'reasoning_text' && item.type !== 'intermediate_text' && item.type !== 'tool_invocation'),
      }))
      .filter((message) => message.content.length > 0);

    const toolTokens = this.toolInputTokenCounter.countInputTokens(budgetedTools(budgetOptions, info));
    const maxTokens = await this.modelService.getMaxTokensForModel(
      model,
      budgetOptions.settings?.maxTokens ?? budgetOptions.maxOutputTokens,
      budgetOptions.contextWindowTokens,
      budgetOptions.preserveProjection ? budgetOptions.settings ?? { maxTokens: budgetOptions.maxOutputTokens } : undefined,
    );
    const { start, totalTokens } = this.selectHistory(
      contextMessages, instructions, toolTokens, maxTokens, budgetOptions.preserveProjection === true,
    );
    this.loggerService.debug(`User ${userId} has used ${totalTokens} input tokens`, { toolTokens });
    if (budgetOptions.preserveProjection && !includeEditReferences && start === 0) return messageHistory;
    return contextMessages.slice(start);
  }

  private selectHistory(
    messages: Message[], instructions: string, toolTokens: number, maxTokens: number, automatic: boolean,
  ) {
    const count = (text: string) => this.encoder.encode_ordinary(text).length;
    const fixedCost = count(instructions) + toolTokens;
    const latest = messages.at(-1);
    const minimum = fixedCost + (latest ? count(inputText(latest)) : 0);
    if (minimum > maxTokens) throw new LLMContextWindowExceededError();

    // Keep the trigger intact. When adding older messages, allow for the
    // serialized request that automatic adapters count before compaction.
    let tokens = automatic ? toolTokens + count(JSON.stringify({ instructions, messages: [] })) : fixedCost;
    let start = messages.length;
    while (start > 0) {
      const message = messages[start - 1];
      const text = inputText(message);
      const cost = automatic
        ? count(JSON.stringify({ role: message.role, content: [{ type: "text", text }] })) + 1
        : count(text);
      const next = tokens + cost;
      const estimate = automatic ? withTextRequestOverhead(next) : next;
      if (start < messages.length && estimate > maxTokens) break;
      tokens = next;
      start--;
    }
    return { start, totalTokens: automatic ? withTextRequestOverhead(tokens) : tokens };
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
