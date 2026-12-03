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
import { OllamaService } from "./OllamaService.js";

@injectable()
export class OllamaLLMProvider extends BaseLLMProvider {
  readonly id = "ollama";
  supportsBoundedSubagentExecution = (_model: string) => true;



  constructor(
    @inject(CoreTypes.OllamaService)
    private readonly ollamaService: OllamaService,
    @inject(CoreTypes.LocalLLMChatProviderService)
    private readonly chatProviderService: LocalLLMChatProviderService,
    @inject(CoreTypes.ConfigService)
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
    if (!this.configService.getBoolean("ai.llm.providers.ollama.enabled")) return [];
    return this.ollamaService.getModels();
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.configService.getBoolean("ai.llm.providers.ollama.enabled")
      && this.ollamaService.isValidModel(model);
  }
}
