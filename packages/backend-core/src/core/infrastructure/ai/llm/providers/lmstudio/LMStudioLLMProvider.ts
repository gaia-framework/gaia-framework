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
import { LMStudioService } from "./LMStudioService.js";

@injectable()
export class LMStudioLLMProvider extends BaseLLMProvider {
  readonly id = "lmstudio";
  supportsBoundedSubagentExecution = (_model: string) => true;



  constructor(
    @inject(CoreTypes.LMStudioService)
    private readonly lmStudioService: LMStudioService,
    @inject(CoreTypes.LocalLLMChatProviderService)
    private readonly chatProviderService: LocalLLMChatProviderService,
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
  ) {
    super();
  }

  getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    return this.chatProviderService.getResponse(this.lmStudioService, options);
  }

  getResponseStream(
    options: LLMResponseOptions,
  ): AsyncGenerator<LLMExecutionEvent> {
    return this.chatProviderService.getResponseStream(
      this.lmStudioService,
      options,
    );
  }

  getResponseEvents(
    options: LLMResponseOptions,
  ): AsyncGenerator<LLMExecutionEvent> {
    return this.chatProviderService.getResponseEvents(
      this.lmStudioService,
      options,
    );
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean("ai.llm.providers.lmstudio.enabled")) {
      return [];
    }
    return this.lmStudioService.getModels();
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.configService.getBoolean("ai.llm.providers.lmstudio.enabled")
      && this.lmStudioService.isValidModel(model);
  }
}
