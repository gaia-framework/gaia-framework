import { inject, injectable } from 'inversify';
import type { LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import CoreTypes from '../../../../di/types.js';
import { BaseLLMProvider } from '../../base/BaseLLMProvider.js';
import { LocalLLMChatProviderService } from '../local/LocalLLMChatProviderService.js';
import { BedrockCatalog } from './BedrockCatalog.js';
import { BedrockService } from './BedrockService.js';

@injectable()
export class BedrockLLMProvider extends BaseLLMProvider {
  readonly id = 'amazon';

  constructor(
    @inject(BedrockCatalog) private readonly catalog: BedrockCatalog,
    @inject(BedrockService) private readonly service: BedrockService,
    @inject(CoreTypes.LocalLLMChatProviderService) private readonly chat: LocalLLMChatProviderService,
  ) {
    super();
  }

  supportsBoundedSubagentExecution() {
    return true;
  }

  getModels() {
    return this.catalog.getModels();
  }

  async isValidModel(id: string) {
    return id.startsWith('amazon/') && (await this.getModels()).some((model) => model.id === id);
  }

  getResponse(options: LLMResponseOptions) {
    return this.chat.getResponse(this.service, options);
  }

  getResponseEvents(options: LLMResponseOptions) {
    return this.chat.getResponseEvents(this.service, options);
  }

  getResponseStream(options: LLMResponseOptions) {
    return this.chat.getResponseStream(this.service, options);
  }
}
