import { inject, injectable } from "inversify";
import { LoggerService } from "../../ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { SpeechService } from "./SpeechService.js";
import { SpeechProviderFactory } from "../../factories/speech/SpeechProviderFactory.js";
import { VoiceRepository } from "../../ports/repositories/media/VoiceRepository.js";
import { RealtimeSessionConfig } from "../../models/speech/RealtimeSessionConfig.js";
import { RealtimeTranslationLanguage } from "../../models/speech/RealtimeTranslationLanguage.js";
import { RealtimeTranslationSessionConfig } from "../../models/speech/RealtimeTranslationSessionConfig.js";
import type { RealtimeToolApprovalDecisionInput } from "../../ports/speech/RealtimeProvider.js";
import type { SpeechRecognitionOptions } from "../../ports/speech/SpeechToTextProvider.js";
import type {
  SpeechSynthesisOptions,
  SpeechSynthesisResult,
} from "../../models/speech/SpeechSynthesis.js";
import type { SpeechAudioInspector } from "../../ports/speech/SpeechAudioInspector.js";
import type { ProviderSynthesisOptions } from "../../ports/speech/TextToSpeechProvider.js";
import { SpeechSynthesisError } from "../../errors/SpeechSynthesisError.js";

@injectable()
export class SpeechServiceImpl implements SpeechService {
  private readonly defaultTtsPlatform: string = "azure";
  private readonly defaultSttPlatform: string = "openai";
  private readonly defaultRealtimePlatform: string = "openai";

  constructor(
    @inject(CoreTypes.SpeechProviderFactory) private readonly speechProviderFactory: SpeechProviderFactory,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.VoiceRepository) private readonly voiceRepository: VoiceRepository,
    @inject(CoreTypes.SpeechAudioInspector) private readonly audioInspector: SpeechAudioInspector,
  ) {}

  async synthesizeSpeech(
    text: string,
    userId: string,
    voiceName?: string,
    platform?: string,
    model?: string,
    instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<Buffer> {
    const { provider, voice, selectedModel, ownedVoice } = await this.resolveSynthesisProvider(
      userId,
      voiceName,
      platform,
      model,
    );
    options?.abortSignal?.throwIfAborted();
    const synthesisOptions = this.providerOptions(options, ownedVoice);
    const audio = synthesisOptions
      ? await provider.synthesizeSpeech(text, voice, selectedModel, instructions, synthesisOptions)
      : await provider.synthesizeSpeech(text, voice, selectedModel, instructions);
    options?.abortSignal?.throwIfAborted();
    return audio;
  }

  async synthesizeSpeechResult(
    text: string,
    userId: string,
    voiceName?: string,
    platform?: string,
    model?: string,
    instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<SpeechSynthesisResult> {
    const { provider, voice, selectedModel, ownedVoice } = await this.resolveSynthesisProvider(
      userId,
      voiceName,
      platform,
      model,
    );
    options?.abortSignal?.throwIfAborted();
    const synthesisOptions = this.providerOptions(options, ownedVoice);
    const enhanced = !!provider.synthesizeSpeechResult;
    const result = provider.synthesizeSpeechResult
      ? await provider.synthesizeSpeechResult(text, voice, selectedModel, instructions, synthesisOptions)
      : undefined;
    if (enhanced && !result?.audio) throw new SpeechSynthesisError("invalid_output");
    const audio = enhanced
      ? result!.audio
      : await provider.synthesizeSpeech(text, voice, selectedModel, instructions, synthesisOptions);
    options?.abortSignal?.throwIfAborted();
    const verified = await this.audioInspector.inspect(audio);
    if (
      result &&
      (result.mimeType !== verified.mimeType || result.extension !== verified.extension)
    ) {
      throw new SpeechSynthesisError("invalid_output");
    }
    return verified;
  }

  private providerOptions(
    options?: SpeechSynthesisOptions,
    ownedVoice?: ProviderSynthesisOptions['ownedVoice'],
  ): ProviderSynthesisOptions | undefined {
    // Private voice authority comes from the repository. Only cancellation comes from the caller.
    if (ownedVoice) {
      return { abortSignal: options?.abortSignal, ownedVoice };
    }

    return options && { abortSignal: options.abortSignal };
  }

  private async resolveSynthesisProvider(
    userId: string,
    voiceName?: string,
    platform?: string,
    model?: string,
  ) {
    const providerId = platform ?? this.defaultTtsPlatform;
    const provider = this.speechProviderFactory.getTtsProvider(providerId);
    let providerVoiceParam = voiceName;
    let ownedVoice: ProviderSynthesisOptions['ownedVoice'];
    const personalVoicesOnly = providerId === "elevenlabs";

    if (voiceName && (personalVoicesOnly || provider.supportsPersonalAndSystemVoices)) {
      const record = await this.voiceRepository.getVoiceByNameAndUserId(voiceName, userId);
      if (record?.provider === providerId && record.userId === userId) {
        if (personalVoicesOnly) {
          providerVoiceParam = record.externalVoiceId;
        } else {
          ownedVoice = { externalVoiceId: record.externalVoiceId };
        }
      } else if (personalVoicesOnly) {
        throw new Error("Voice not found or not owned by user");
      }
    }

    const catalogModel = provider
      .getModels?.()
      ?.find((item) => item.id === model || item.providerModel === model);
    if (provider.getModels && model?.includes("/") && !catalogModel)
      throw new SpeechSynthesisError("validation");
    return {
      provider,
      voice: providerVoiceParam,
      ownedVoice,
      selectedModel: catalogModel?.providerModel ?? model,
    };
  }

  async recognizeSpeech(
    audioBuffer: Buffer,
    platform?: string,
    model?: string,
    options?: SpeechRecognitionOptions,
  ): Promise<string> {
    this.loggerService.info(`Platform specified for STT: ${platform ?? this.defaultSttPlatform}`);

    const sttProvider = this.speechProviderFactory.getSttProvider(
      platform ?? this.defaultSttPlatform,
    );
    return await sttProvider.recognizeSpeech(audioBuffer, model, options);
  }

  async processRealtimeTextData(
    text: string,
    connectionId: string,
    voiceName?: string,
    platform?: string,
    conversationId?: string,
  ): Promise<void> {
    this.loggerService.info(
      `Processing realtime text data... platform=${platform}, conversationId=${conversationId}, voiceName=${voiceName}, connectionId=${connectionId}, textLength=${text.length}`,
    );

    const realtimeProvider = this.speechProviderFactory.getRealtimeSpeechProvider(
      platform ?? this.defaultRealtimePlatform,
    );
    await realtimeProvider.sendText(text, connectionId);
  }

  async processRealtimeSpeechData(
    audioArray: Uint8Array,
    connectionId: string,
    platform?: string,
    conversationId?: string,
  ): Promise<void> {
    this.loggerService.debug(
      `Processing realtime voice data... connectionId=${connectionId}, platform=${platform}, conversationId=${conversationId}, audioLength=${audioArray.length}`,
    );

    const realtimeProvider = this.speechProviderFactory.getRealtimeSpeechProvider(
      platform ?? this.defaultRealtimePlatform,
    );
    await realtimeProvider.sendAudio(audioArray, connectionId);
  }

  async submitRealtimeToolApprovalDecision(
    connectionId: string,
    platform: string | undefined,
    input: RealtimeToolApprovalDecisionInput,
  ): Promise<void> {
    const realtimeProvider = this.speechProviderFactory.getRealtimeSpeechProvider(
      platform ?? this.defaultRealtimePlatform,
    );
    if (!realtimeProvider.submitToolApprovalDecision) {
      throw new Error(
        `Realtime provider ${platform ?? this.defaultRealtimePlatform} does not support tool approval decisions`,
      );
    }

    await realtimeProvider.submitToolApprovalDecision(connectionId, input);
  }

  async continueRealtimeResponseAfterClientPlayback(
    connectionId: string,
    platform: string | undefined,
    continuationId: string,
    cancelled?: boolean,
  ): Promise<void> {
    const realtimeProvider = this.speechProviderFactory.getRealtimeSpeechProvider(
      platform ?? this.defaultRealtimePlatform,
    );
    if (!realtimeProvider.continueAfterClientPlayback) {
      throw new Error(
        `Realtime provider ${platform ?? this.defaultRealtimePlatform} does not support client playback continuations`,
      );
    }

    await realtimeProvider.continueAfterClientPlayback(connectionId, continuationId, ...(cancelled ? [true] : []));
  }

  async openConnectionToProvider(
    connectionId: string,
    platform: string | undefined,
    config?: RealtimeSessionConfig,
  ) {
    this.loggerService.info(
      `Opening websocket connection to provider in domain service: ${platform}...`,
    );
    const realtimeSpeechProvider = this.speechProviderFactory.getRealtimeSpeechProvider(
      platform ?? "openai",
    );
    try {
      await realtimeSpeechProvider.openConnectionIfNotExists(connectionId, config);
    } catch (error) {
      this.loggerService.error(`Error opening connection to provider: ${error}`);
      throw error;
    }
  }

  async openTranslationConnectionToProvider(
    connectionId: string,
    platform: string | undefined,
    config: RealtimeTranslationSessionConfig,
  ): Promise<void> {
    const provider = platform ?? this.defaultRealtimePlatform;
    this.loggerService.info(
      `Opening realtime translation websocket connection to provider in domain service: ${provider}...`,
    );
    const realtimeTranslationProvider =
      this.speechProviderFactory.getRealtimeTranslationProvider(provider);
    try {
      await realtimeTranslationProvider.openTranslationConnectionIfNotExists(connectionId, config);
    } catch (error) {
      this.loggerService.error(
        `Error opening realtime translation connection to provider: ${error}`,
      );
      throw error;
    }
  }

  listRealtimeTranslationCapabilities() {
    return this.speechProviderFactory.listRealtimeTranslationCapabilities();
  }

  listRealtimeTranslationLanguages(
    platform: string | undefined,
  ): readonly RealtimeTranslationLanguage[] {
    return this.speechProviderFactory.listRealtimeTranslationLanguages(
      platform ?? this.defaultRealtimePlatform,
    );
  }

  async processRealtimeTranslationSpeechData(
    audioArray: Uint8Array,
    connectionId: string,
    platform?: string,
  ): Promise<void> {
    this.loggerService.debug(
      `Processing realtime translation voice data... connectionId=${connectionId}, platform=${platform}, audioLength=${audioArray.length}`,
    );

    const realtimeTranslationProvider = this.speechProviderFactory.getRealtimeTranslationProvider(
      platform ?? this.defaultRealtimePlatform,
    );
    await realtimeTranslationProvider.sendTranslationAudio(audioArray, connectionId);
  }
}
