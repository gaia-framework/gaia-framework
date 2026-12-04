import { inject, injectable } from "inversify";
import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import type { LLMExecutionEvent } from "../../../../../domain/models/messages/MessageEvent.js";
import type {
  LLMResponse,
  LLMResponseOptions,
} from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../di/types.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { LocalLLMChatProviderService } from "../local/LocalLLMChatProviderService.js";
import { OllamaCloudService } from "./OllamaCloudService.js";
import { OllamaService } from "./OllamaService.js";

abstract class OllamaProvider<Service extends OllamaService | OllamaCloudService> extends BaseLLMProvider {
  supportsBoundedSubagentExecution = (_model: string) => true;

  protected constructor(
    readonly id: "ollama" | "ollama-cloud",
    protected readonly ollamaService: Service,
    private readonly chatProviderService: LocalLLMChatProviderService,
    private readonly configService: ConfigService,
  ) {
    super();
  }

  getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    return this.chatProviderService.getResponse(this.ollamaService, options);
  }

  getResponseStream(
    options: LLMResponseOptions,
  ): AsyncGenerator<LLMExecutionEvent> {
    return this.chatProviderService.getResponseStream(this.ollamaService, options);
  }

  getResponseEvents(
    options: LLMResponseOptions,
  ): AsyncGenerator<LLMExecutionEvent> {
    return this.chatProviderService.getResponseEvents(
      this.ollamaService,
      options,
    );
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean(`ai.llm.providers.${this.id}.enabled`)) return [];
    return this.ollamaService.getModels();
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.configService.getBoolean(`ai.llm.providers.${this.id}.enabled`)
      && this.ollamaService.isValidModel(model);
  }
}

@injectable()
export class OllamaLLMProvider extends OllamaProvider<OllamaService> {
  constructor(
    @inject(CoreTypes.OllamaService) service: OllamaService,
    @inject(CoreTypes.LocalLLMChatProviderService) chat: LocalLLMChatProviderService,
    @inject(CoreTypes.ConfigService) config: ConfigService,
  ) {
    super("ollama", service, chat, config);
  }
}

@injectable()
export class OllamaCloudLLMProvider extends OllamaProvider<OllamaCloudService> {
  constructor(
    @inject(CoreTypes.OllamaCloudService) service: OllamaCloudService,
    @inject(CoreTypes.LocalLLMChatProviderService) chat: LocalLLMChatProviderService,
    @inject(CoreTypes.ConfigService) config: ConfigService,
  ) {
    super("ollama-cloud", service, chat, config);
  }

  getModelDetails(model: string): Promise<LLMInfo> {
    return this.ollamaService.getModelInfo(model);
  }

  async validateSettings(model: string, settings?: LLMResponseOptions["settings"]): Promise<void> {
    if (settings?.reasoningEffort) {
      const modelInfo = await this.getModelDetails(model);
      this.ollamaService.validateSettings(modelInfo, settings);
    }
  }
}
