import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
  type ConverseCommandInput,
} from '@aws-sdk/client-bedrock-runtime';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import {
  AIExecutionFailure,
  classifyAIExecutionFailure,
  createAIExecutionFailure,
} from '../../../../../domain/errors/AIExecutionFailure.js';
import type { LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import CoreTypes from '../../../../di/types.js';
import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import { isContextSizeRejection } from '../../execution/ContextOverflowRecovery.js';
import { delegatedOutputCap } from '../../execution/ModelRequestPolicy.js';
import type { LocalLLMChatAdapter } from '../local/LocalLLMChatProviderService.js';
import { BedrockCatalog, bedrockConfig, type BedrockModel } from './BedrockCatalog.js';
import { bedrockMessages } from './BedrockMessages.js';
import { bedrockChunks, bedrockCompletion } from './BedrockOutput.js';

function normalize(error: unknown, signal: AbortSignal) {
  if (signal.aborted)
    return createAIExecutionFailure(
      signal.reason?.name === 'TimeoutError' ? 'provider_timeout' : 'operation_cancelled',
    );
  if (error instanceof AIExecutionFailure) return error;

  const sdkError = error as { $metadata?: { httpStatusCode?: number }; message?: string } | null;
  const status = sdkError?.$metadata?.httpStatusCode;
  if (isContextSizeRejection({ status, message: sdkError?.message }))
    return createAIExecutionFailure('llm_context_window_exceeded');
  if (status === 403) return createAIExecutionFailure('provider_access_denied');
  if (status === 404) return createAIExecutionFailure('provider_model_unavailable');

  return createAIExecutionFailure(classifyAIExecutionFailure(status ? { status } : error).code);
}

@injectable()
export class BedrockService implements LocalLLMChatAdapter {
  readonly providerId = 'amazon';
  private runtime?: BedrockRuntimeClient;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(BedrockCatalog) private readonly catalog: BedrockCatalog,
    @inject(CoreTypes.ToolProcessor) private readonly tools: ToolProcessor,
  ) {}

  async getModelInfo(id: string) {
    const model = (await this.catalog.getModels()).find((row) => row.id === id);
    if (!model) throw createAIExecutionFailure('provider_model_unavailable');

    return model;
  }

  async validateRequest(model: BedrockModel, options: LLMResponseOptions) {
    const settings = options.settings;
    if (
      options.outputFormat ||
      options.outputSchema ||
      settings?.reasoningEffort ||
      settings?.frequencyPenalty !== undefined ||
      settings?.presencePenalty !== undefined ||
      (model.maxOutputTokens && settings?.maxTokens && settings.maxTokens > model.maxOutputTokens)
    ) {
      throw createAIExecutionFailure('provider_request_rejected');
    }
    if (options.tools?.length && !model.supportsTools)
      throw createAIExecutionFailure('provider_request_rejected');
  }

  private client() {
    return (this.runtime ??= new BedrockRuntimeClient({
      region: this.config.getString(bedrockConfig + '.region'),
      token: { token: this.config.getString(bedrockConfig + '.apiKey') },
      authSchemePreference: ['httpBearerAuth'],
      maxAttempts: 1,
    }));
  }

  private request(
    history: readonly ChatCompletionMessageParam[],
    model: BedrockModel,
    options: LLMResponseOptions,
  ) {
    const { messages, system } = bedrockMessages(history, model);
    if (system?.length && !model.supportsInstructions) {
      throw createAIExecutionFailure('provider_request_rejected');
    }

    const tools = model.supportsTools
      ? this.tools.getSchemasForTools(options.tools).map((schema) => ({
          toolSpec: {
            name: schema.name,
            description: schema.description,
            inputSchema: {
              json: JSON.parse(JSON.stringify(schema.parameters ?? { type: 'object', properties: {} })),
            },
          },
        }))
      : [];

    const input: ConverseCommandInput = {
      modelId: model.providerModel,
      messages,
      system: model.supportsInstructions ? system : undefined,
      inferenceConfig: {
        maxTokens: delegatedOutputCap(
          options.settings?.maxTokens ?? model.defaultSettings?.maxTokens,
          options.toolExecutionContext,
        ),
        temperature: options.settings?.temperature,
        topP: options.settings?.topP,
      },
      ...(tools.length && { toolConfig: { tools } }),
    };
    const timeout = AbortSignal.timeout(120_000);

    return { input, signal: options.abortSignal ? AbortSignal.any([options.abortSignal, timeout]) : timeout };
  }

  async complete(
    history: readonly ChatCompletionMessageParam[],
    model: BedrockModel,
    options: LLMResponseOptions,
  ) {
    const { input, signal } = this.request(history, model, options);

    try {
      const response = await this.client().send(new ConverseCommand(input), { abortSignal: signal });
      return bedrockCompletion(response, options.requireCompleteOutput === true);
    } catch (error) {
      throw normalize(error, signal);
    }
  }

  async stream(
    history: readonly ChatCompletionMessageParam[],
    model: BedrockModel,
    options: LLMResponseOptions,
  ) {
    const { input, signal } = this.request(history, model, options);

    try {
      const result = await this.client().send(new ConverseStreamCommand(input), { abortSignal: signal });
      const events = result.stream;
      if (!events) throw createAIExecutionFailure('llm_response_incomplete');

      return (async function* () {
        try {
          yield* bedrockChunks(events, options.requireCompleteOutput === true);
        } catch (error) {
          throw normalize(error, signal);
        }
      })();
    } catch (error) {
      throw normalize(error, signal);
    }
  }
}
