import { inject, injectable, multiInject } from "inversify";
import { WebhookJob } from "../../types.js";
import { WebhookProviderHandler } from "../../types.js";
import { WebhookTypes } from "../../di/types.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";

@injectable()
export class WebhookJobProcessor {
  private readonly handlersByProvider: Map<string, WebhookProviderHandler>;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @multiInject(WebhookTypes.WebhookProviderHandlers) handlers: WebhookProviderHandler[]
  ) {
    this.handlersByProvider = new Map(
      handlers.map(h => [h.provider.toLowerCase(), h])
    );
  }

  async process(jobName: string, data: WebhookJob, abortSignal?: AbortSignal): Promise<void> {
    abortSignal?.throwIfAborted();
    const { provider, event, payload } = data;
    this.logger.info(`Processing webhook job: ${jobName} provider=${provider} event=${event}`);

    const handler = this.handlersByProvider.get(provider.toLowerCase());
    if (!handler) {
      this.logger.warn(`No webhook handler registered for provider: ${provider}`);
      return;
    }

    await handler.handle(event, payload, abortSignal);
  }
}
