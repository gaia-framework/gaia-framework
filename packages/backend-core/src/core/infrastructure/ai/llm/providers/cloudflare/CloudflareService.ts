import { cloudflareUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { observeInference } from '../../../../services/telemetry/InferenceTelemetry.js';
import type { LLMSettings } from '../../../../../domain/models/llms/LLMSettings.js';
import { ConfigService } from "@gaia-framework/config";
import { ChatMessage } from "../../../../models/chat/ChatMessage.js";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { accountedOutputTokens } from '../../../../../domain/services/models/ModelService.js';
import { cloudflareModelInfo } from "./CloudflareConfig.js";
import { inject, injectable } from "inversify";
import CoreTypes from "../../../../di/types.js";
import { LoggerService } from "../../../../../../index.js";

@injectable()
export class CloudflareService {
  private readonly API_BASE_URL = 'https://api.cloudflare.com';
  private readonly modelMap: Map<string, LLMInfo>;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.modelMap = new Map(cloudflareModelInfo.map(model => [model.id, model]));
  }

  async performRequest(messages: ChatMessage[], model: string, abortSignal?: AbortSignal | null, settings?: LLMSettings | null): Promise<any> {
    const modelInfo = this.modelMap.get(model);

    if (!modelInfo) {
      throw new Error(`Invalid model: ${model}`);
    }

    const body = {
      messages: messages,
      max_tokens: accountedOutputTokens(modelInfo, settings),
      temperature: settings?.temperature,
      top_p: settings?.topP,
    }

    const endpoint = `/client/v4/accounts/${this.configService.getString('ai.llm.providers.cloudflare.accountId')}/ai/run/${modelInfo.providerModel}`;
    const url = new URL(endpoint, this.API_BASE_URL).toString();

    this.loggerService.info('Sending request to Cloudflare AI');

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.configService.getString('ai.llm.providers.cloudflare.aiToken')}`
      },
      body: JSON.stringify(body),
      signal: abortSignal ?? undefined,
    };

    return observeInference(model, async () => {
      const response = await fetch(url, options);

      if (!response.ok) {
        throw new Error(`Failed to send request to Cloudflare AI: ${response.status}`);
      }

      return response.json();
    }, result => ({
      usage: cloudflareUsage(result),
      outcome: result && typeof result === 'object' && 'success' in result && result.success ? 'completed' : 'failed',
    }), abortSignal);
  }

  getModels(filter?: string): LLMInfo[] {
    if (filter && filter !== "") {
      return cloudflareModelInfo.filter((model) => model.id.toLowerCase().startsWith(filter.toLowerCase()));
    }

    return cloudflareModelInfo;
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.modelMap.has(model);
  }
}
