import { observeInference } from '../../../../services/telemetry/InferenceTelemetry.js';
import { observeStream } from '../../../../services/chat/InferenceObservation.js';
import { googleResult, observeGoogleChunk } from './GoogleInference.js';
import { hasMediaRetrievalTools } from '../../context/MediaRetrievalAvailability.js';
import {
  Content,
  GenerateContentConfig,
  GenerateContentResponse,
  type GoogleGenAI,
  ThinkingLevel,
} from "@google/genai";
import { createGoogleGenAiClient, googleGenAiConnection } from '../../../google/GoogleGenAiConnection.js';
import { googleChatRoute, type GoogleChatRoute } from './GoogleChatRoute.js';
import { vertexChatProfiles } from './VertexChatProfiles.js';
import { VertexChatVideo, vertexChatHttpOptions } from './video/VertexChatVideo.js';
import { GoogleVideoFiles } from "./video/GoogleVideoFiles.js";
import type { RedisClientManager } from "../../../../../../shared/cache/redis/RedisClientManager.js";
import { inject, injectable, optional, unmanaged } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../di/types.js";
import { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import {
  getGoogleModelProfile,
  GOOGLE_GEMINI4_MAX_OUTPUT_TOKENS,
  googleModelProfiles,
  GoogleModelProfile,
} from "./GoogleConfig.js";
import {
  classifyGoogleErrorForLogging,
  normalizeGoogleError,
} from "./GoogleErrorPolicy.js";
import { createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { buildGoogleFunctionTools } from "./tools/GoogleToolAdapter.js";
import { withBrowserScreenshots } from "./tools/GoogleBrowserScreenshots.js";
import type { LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { googleStructuredOutputConfig } from './GoogleStructuredOutputPolicy.js';
import { buildGoogleTokenCountRequest } from "./GoogleTokenCountRequest.js";
import { googleRequestRetryOptions } from "./GoogleRequestRetry.js";
import { fetchGoogleGeneration, markGooglePhysicalUsage } from './GooglePhysicalRequestUsage.js';
import type { ModelRequestUsage } from '../../../../../domain/models/runs/ModelRequestUsage.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { isAccountedModelRequest, providerOutputTokens } from '../../execution/ModelRequestPolicy.js';

const GEMINI4_GENERATION_TIMEOUT_MS = 20 * 60 * 1000;

export interface GoogleGenerationOptions {
  readonly disableRetries?: boolean;
  readonly reserveAdditionalModelRequest?: import('../../../../../domain/models/tools/ToolExecutionContext.js').ToolExecutionContext['reserveAdditionalModelRequest'];
  readonly onPhysicalModelUsage?: (usage: ModelRequestUsage) => Promise<void>;
  readonly toolExecutionContext?: ToolExecutionContext;
  readonly tools?: readonly ToolReference[] | null;
  readonly instructions?: string | null;
  readonly settings?: LLMSettings | null;
  readonly abortSignal?: AbortSignal | null;
  readonly outputFormat?: "json_object";
  readonly outputSchema?: NonNullable<LLMResponseOptions['outputSchema']>;
  readonly responseJsonSchema?: GenerateContentConfig["responseJsonSchema"];
}

@injectable()
export class GoogleAIService {
  private readonly client: GoogleGenAI;
  private readonly videos: Pick<GoogleVideoFiles, 'dispatch'>;
  private readonly profiles: readonly GoogleModelProfile[];
  readonly route: GoogleChatRoute;

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.ToolProcessor)
    private readonly toolProcessor: ToolProcessor,
    @inject(CoreTypes.ConfigService)
    configService: ConfigService,
    @inject(CoreTypes.RedisClientManager) @optional() redis?: RedisClientManager,
    @unmanaged() provider: "google" | "vertex" = "google",
  ) {
    const connection = googleGenAiConnection(configService, provider);
    this.client = createGoogleGenAiClient(connection);
    this.route = googleChatRoute(connection);
    this.profiles = connection.kind === 'vertex' ? vertexChatProfiles(connection.location) : googleModelProfiles;
    this.videos = connection.kind === 'vertex' ? new VertexChatVideo(connection)
      : new GoogleVideoFiles(this.client.files, connection.apiKey, redis);
  }

  async getModelResponse(
    messages: readonly Content[],
    model: string,
    options: GoogleGenerationOptions = {},
  ): Promise<GenerateContentResponse> {
    const profile = this.requireProfile(model);

    try {
      const response = await this.videos.dispatch(withBrowserScreenshots(messages), profile, options.abortSignal, contents => {
        const config = this.buildGenerationConfig(profile, options, false);
        const send = () => this.client.models.generateContent({ model: profile.info.providerModel, contents, config });

        return this.tracksPhysicalUsage(options) ? send()
          : observeInference(model, send, googleResult, options.abortSignal, 'generate_content');
      });

      return this.tracksPhysicalUsage(options) ? markGooglePhysicalUsage(response) : response;
    } catch (error) {
      this.logFailure("Google generation request failed.", error);

      throw normalizeGoogleError(error);
    }
  }

  async getModelResponseStream(
    messages: readonly Content[],
    model: string,
    options: GoogleGenerationOptions = {},
  ): Promise<AsyncGenerator<GenerateContentResponse>> {
    const profile = this.requireProfile(model);

    if (!profile.supportsNativeStreaming) {
      throw new Error(
        "The selected Google model does not support native streaming.",
      );
    }

    try {
      const stream = await this.videos.dispatch(withBrowserScreenshots(messages), profile, options.abortSignal, contents => {
        const config = this.buildGenerationConfig(profile, options, true);
        const send = () => this.client.models.generateContentStream({ model: profile.info.providerModel, contents, config });

        return this.tracksPhysicalUsage(options) ? send()
          : observeStream(model, send, observeGoogleChunk, options.abortSignal, 'generate_content');
      });

      return this.tracksPhysicalUsage(options) ? this.markPhysicalStream(stream) : stream;
    } catch (error) {
      this.logFailure("Google generation stream failed.", error);

      throw normalizeGoogleError(error);
    }
  }

  canRetrieveContextMedia(model: string, tools?: readonly ToolReference[] | null): boolean {
    return this.requireProfile(model).supportsFunctionCalling && hasMediaRetrievalTools(buildGoogleFunctionTools(this.toolProcessor, tools ?? []));
  }

  async countTokens(
    messages: readonly Content[],
    model: string,
    abortSignal?: AbortSignal | null,
    options: Pick<GoogleGenerationOptions, 'instructions' | 'tools' | 'responseJsonSchema'> = {},
  ): Promise<number> {
    const profile = this.requireProfile(model);

    try {
      const response = await this.videos.dispatch(withBrowserScreenshots(messages), profile, abortSignal, contents => {
        const request = buildGoogleTokenCountRequest(
          profile.info.providerModel,
          contents,
          {
            instructions: options.instructions,
            tools: options.tools ? buildGoogleFunctionTools(this.toolProcessor, options.tools) : undefined,
            responseJsonSchema: options.responseJsonSchema,
          },
          abortSignal ?? undefined,
          this.route.provider,
        );

        request.config = { ...request.config, httpOptions: {
          ...request.config?.httpOptions, ...googleRequestRetryOptions(),
        } };
        if (this.route.provider === 'vertex') request.config.httpOptions = vertexChatHttpOptions(request.config.httpOptions);

        return this.client.models.countTokens(request);
      });

      if (typeof response.totalTokens !== "number") {
        throw new Error("Google token count response was incomplete.");
      }

      return response.totalTokens;
    } catch (error) {
      this.logFailure("Google token count request failed.", error);
      throw normalizeGoogleError(error);
    }
  }

  getModels(filter?: string): LLMInfo[] {
    const models = this.profiles.map(profile => profile.info);
    return filter ? models.filter(model => model.id.toLowerCase().startsWith(filter.toLowerCase())) : models;
  }

  getProfile(model: string): GoogleModelProfile | undefined {
    return this.route.provider === 'google' ? getGoogleModelProfile(model)
      : this.profiles.find(profile => profile.info.id === model);
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.getProfile(model) !== undefined;
  }

  private requireProfile(model: string): GoogleModelProfile {
    const profile = this.getProfile(model);

    if (!profile) {
      throw new Error("Unsupported Google model.");
    }

    return profile;
  }

  private buildGenerationConfig(
    profile: GoogleModelProfile,
    options: GoogleGenerationOptions,
    streaming: boolean,
  ): GenerateContentConfig {
    const tools = profile.supportsFunctionCalling
      ? buildGoogleFunctionTools(this.toolProcessor, options.tools)
      : undefined;

    if (options.tools?.length && !profile.supportsFunctionCalling) {
      throw new Error(
        "The selected Google model does not support GAIA function tools.",
      );
    }

    const config: GenerateContentConfig = {
      automaticContinuation: false,
      abortSignal: options.abortSignal ?? undefined,
      systemInstruction: options.instructions || undefined,
      ...buildSamplingConfig(profile, options.settings),
      ...buildOutputConfig(profile, options),
      ...googleStructuredOutputConfig(profile.info.id, options.outputSchema, !!tools?.length),
      tools,
    };

    const generation = profile.generationPolicy === "gemini4" ? configureGemini4Generation(config, options)
      : profile.kind === "text" ? {
        ...config,
        httpOptions: options.disableRetries || isAccountedModelRequest(options.toolExecutionContext) ? { retryOptions: { attempts: 1 } } : googleRequestRetryOptions()
      } : config;

    const result = this.withPhysicalRequestReservations(generation, options, profile.info.id, streaming);
    if (this.route.provider === 'vertex') result.httpOptions = vertexChatHttpOptions(result.httpOptions);

    return result;
  }

  private withPhysicalRequestReservations(
    config: GenerateContentConfig, options: GoogleGenerationOptions, model: string, streaming: boolean,
  ): GenerateContentConfig {
    const reserve = options.reserveAdditionalModelRequest;

    if (!reserve) return config;

    let dispatched = false;
    let settlementFailure: unknown;

    return {
      ...config,
      httpOptions: {
        ...config.httpOptions,
        retryOptions: { attempts: 1 },
        fetch: async (input, init) => {
          if (settlementFailure) throw settlementFailure;
          // The outer execution service reserved the first call. SDK continuation
          // hops retain full output semantics but must reserve before every dispatch.
          const settle = dispatched ? await reserve(config.maxOutputTokens ?? options.settings?.maxTokens ?? 8192) : options.onPhysicalModelUsage;

          dispatched = true;
          if (!this.tracksPhysicalUsage(options) || !settle) return globalThis.fetch(input, init);

          return fetchGoogleGeneration(model, streaming, input, init, async usage => {
            try {
              await settle(usage);
            }
            catch (error) {
              settlementFailure = error;

              throw error;
            }
          });
        },
      }
    };
  }

  private tracksPhysicalUsage(options: GoogleGenerationOptions): boolean {
    return !!options.reserveAdditionalModelRequest && !!options.onPhysicalModelUsage;
  }

  private async *markPhysicalStream(stream: AsyncGenerator<GenerateContentResponse>): AsyncGenerator<GenerateContentResponse> {
    for await (const chunk of stream)
      yield markGooglePhysicalUsage(chunk);
  }

  private logFailure(message: string, error: unknown): void {
    this.loggerService.error(message, {
      category: classifyGoogleErrorForLogging(error),
    });
  }
}

function buildSamplingConfig(
  profile: GoogleModelProfile,
  settings?: LLMSettings | null,
): Pick<
  GenerateContentConfig,
  "temperature" | "topP" | "frequencyPenalty" | "presencePenalty"
> {
  if (profile.kind === "image" && profile.supportsSamplingParameters === false) return {};

  return {
    ...(profile.supportsSamplingParameters !== false
      ? {
          temperature: settings?.temperature,
          topP: settings?.topP,
        }
      : {}),
    frequencyPenalty: settings?.frequencyPenalty,
    presencePenalty: settings?.presencePenalty,
  };
}

function buildOutputConfig(
  profile: GoogleModelProfile,
  options: GoogleGenerationOptions,
): Pick<
  GenerateContentConfig,
  | "maxOutputTokens"
  | "responseMimeType"
  | "responseJsonSchema"
  | "responseModalities"
  | "thinkingConfig"
> {
  const outputCap = providerOutputTokens(profile.info, options.settings?.maxTokens, options.toolExecutionContext);
  if (profile.supportsOutputTokenLimit === false && isAccountedModelRequest(options.toolExecutionContext)
      && outputCap < (profile.info.maxOutputTokens ?? Infinity)) {
    throw createAIExecutionFailure('provider_request_rejected');
  }

  return {
    maxOutputTokens: profile.supportsOutputTokenLimit === false ? undefined : outputCap,
    responseMimeType:
      options.outputFormat === "json_object" || options.responseJsonSchema !== undefined
        ? "application/json" : undefined,
    ...(options.responseJsonSchema !== undefined
      ? { responseJsonSchema: options.responseJsonSchema } : {}),
    responseModalities:
      profile.kind === "image" ? ["TEXT", "IMAGE"] : undefined,
    thinkingConfig: profile.info.supportsReasoning
      ? resolveThinkingConfig(profile, options.settings)
      : undefined,
  };
}

function configureGemini4Generation(
  config: GenerateContentConfig,
  options: GoogleGenerationOptions,
): GenerateContentConfig {
  const { maxOutputTokens } = config;

  if (
    maxOutputTokens === undefined ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens < 1 ||
    maxOutputTokens > GOOGLE_GEMINI4_MAX_OUTPUT_TOKENS
  ) {
    throw createAIExecutionFailure("provider_request_rejected");
  }

  const deadline = AbortSignal.timeout(GEMINI4_GENERATION_TIMEOUT_MS);
  const abortSignal = options.abortSignal
    ? AbortSignal.any([options.abortSignal, deadline])
    : deadline;

  abortSignal.throwIfAborted();
  delete config.frequencyPenalty;
  delete config.presencePenalty;

  return {
    ...config,
    abortSignal,
    automaticContinuation: true,
    httpOptions: {
      timeout: GEMINI4_GENERATION_TIMEOUT_MS,
      retryOptions: { attempts: 1 },
    },
  };
}

function resolveThinkingConfig(
  profile: GoogleModelProfile,
  settings?: LLMSettings | null,
): GenerateContentConfig["thinkingConfig"] {
  const effort = settings?.reasoningEffort;

  if (!effort) return { includeThoughts: true };

  if (effort === "none") {
    if (profile.generationPolicy === "gemini4") {
      throw createAIExecutionFailure("provider_request_rejected");
    }

    return { includeThoughts: false };
  }

  if (effort === "max") {
    throw createAIExecutionFailure("provider_request_rejected");
  }

  const requestedLevel = effort;

  if (!profile.supportedThinkingLevels.includes(requestedLevel)) {
    throw createAIExecutionFailure("provider_request_rejected");
  }

  const levels = {
    minimal: ThinkingLevel.MINIMAL,
    low: ThinkingLevel.LOW,
    medium: ThinkingLevel.MEDIUM,
    high: ThinkingLevel.HIGH,
    // SDK 2.x serializes XHIGH but has not declared its enum member yet.
    xhigh: "XHIGH" as ThinkingLevel,
  } as const;

  return {
    includeThoughts: true,
    thinkingLevel: levels[requestedLevel],
  };
}
