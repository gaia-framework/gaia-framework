import { inject, injectable } from "inversify";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import CoreTypes from "../../../../di/types.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { LocalLLMChatProviderService } from "../local/LocalLLMChatProviderService.js";
import { OpenCodeCatalog } from "./OpenCodeCatalog.js";
import { OpenCodeService } from "./OpenCodeService.js";

@injectable()
export class OpenCodeLLMProvider extends BaseLLMProvider {
  readonly id = "opencode";
  supportsBoundedSubagentExecution = (_model: string) => true;

  constructor(
    @inject(CoreTypes.OpenCodeCatalog) private readonly catalog: OpenCodeCatalog,
    @inject(CoreTypes.OpenCodeService) private readonly service: OpenCodeService,
    @inject(CoreTypes.LocalLLMChatProviderService) private readonly chat: LocalLLMChatProviderService,
  ) {
    super();
  }

  getModels() { return this.catalog.getModels(); }

  async isValidModel(model: string) { return Boolean(await this.catalog.getModelInfo(model)); }

  supportsStructuredOutput(model: string) {
    return this.catalog.getCachedModelInfo(model)?.inference.structuredOutput === true;
  }

  async validateSettings(model: string, settings?: LLMSettings | null) {
    if (settings) this.service.validateSettings(await this.service.getModelInfo(model), settings);
  }

  getResponse(options: LLMResponseOptions) { return this.chat.getResponse(this.service, options); }

  getResponseStream(options: LLMResponseOptions) { return this.chat.getResponseStream(this.service, options); }

  getResponseEvents(options: LLMResponseOptions) { return this.chat.getResponseEvents(this.service, options); }
}
