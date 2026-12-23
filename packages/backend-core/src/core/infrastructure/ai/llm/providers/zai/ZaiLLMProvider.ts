import { inject, injectable } from "inversify";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import CoreTypes from "../../../../di/types.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { LocalLLMChatProviderService } from "../local/LocalLLMChatProviderService.js";
import { ZaiService } from "./ZaiService.js";

@injectable()
export class ZaiLLMProvider extends BaseLLMProvider {
  readonly id = "zai";

  constructor(
    @inject(CoreTypes.ZaiService) private readonly service: ZaiService,
    @inject(CoreTypes.LocalLLMChatProviderService) private readonly chat: LocalLLMChatProviderService,
  ) {
    super();
  }

  getModels() { return this.service.getModels(); }

  async isValidModel(id: string) { return (await this.getModels()).some(model => model.id === id); }

  supportsBoundedSubagentExecution = (_model: string) => true;

  async validateSettings(id: string, settings?: LLMSettings | null) {
    this.service.validateSettings(await this.service.getModelInfo(id), settings);
  }

  getResponse(options: LLMResponseOptions) { return this.chat.getResponse(this.service, options); }

  getResponseStream(options: LLMResponseOptions) { return this.chat.getResponseStream(this.service, options); }

  getResponseEvents(options: LLMResponseOptions) { return this.chat.getResponseEvents(this.service, options); }
}
