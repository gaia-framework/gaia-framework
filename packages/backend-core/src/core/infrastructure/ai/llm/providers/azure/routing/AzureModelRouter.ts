import { inject, injectable } from "inversify";
import CoreTypes from "../../../../../di/types.js";
import { AzureAnthropicHandler } from "../handlers/AzureAnthropicHandler.js";
import { AzureOpenAIHandler } from "../handlers/AzureOpenAIHandler.js";
import { AzureAIModelInfo, resolveAzureModelApi } from "../AzureConfig.js";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";

@injectable()
export class AzureModelRouter {
  private readonly warnedImplicitMultiApiModels = new Set<string>();

  constructor(
    @inject(CoreTypes.AzureOpenAIHandler)
    private readonly openaiHandler: AzureOpenAIHandler,

    @inject(CoreTypes.AzureAnthropicHandler)
    private readonly anthropicHandler: AzureAnthropicHandler,

    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) { }

  /**
   * Resolve the correct handler based on the model name.
   */
  resolve(model: AzureAIModelInfo) {
    const api = resolveAzureModelApi(model);
    if (
      !model.api
      && (model.supportedApis?.length ?? 0) > 1
      && !this.warnedImplicitMultiApiModels.has(model.id)
    ) {
      this.warnedImplicitMultiApiModels.add(model.id);
      this.loggerService.warn(`Azure model ${model.id} advertises multiple APIs without selecting one; using ${api}.`);
    }

    if (api === "responses" || api === "chat_completions") {
      return this.openaiHandler;
    }

    if (api === "messages") {
      return this.anthropicHandler;
    }

    throw new Error(`No handler found for model ${model.id} with supported APIs: ${model.supportedApis}`);
  }
}
