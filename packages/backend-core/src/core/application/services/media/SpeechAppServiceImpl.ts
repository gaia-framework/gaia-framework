import type { CognitiveMemoryStore } from '../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import { RealtimeWorkingContextRegistry } from '../realtime/RealtimeWorkingContextRegistry.js';
import type { ConfigService } from '@gaia-framework/config';
import { injectable, inject, optional } from "inversify";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { SpeechService } from "../../../domain/services/media/SpeechService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { SpeechAppService } from "./SpeechAppService.js";
import { RealtimeSessionConfig } from "../../../domain/models/speech/RealtimeSessionConfig.js";
import { RealtimeTranslationLanguage } from "../../../domain/models/speech/RealtimeTranslationLanguage.js";
import { RealtimeTranslationSessionConfig } from "../../../domain/models/speech/RealtimeTranslationSessionConfig.js";
import { RealtimeConversationContextService } from "../realtime/RealtimeConversationContextService.js";
import type { RealtimeToolApprovalDecisionInput } from "../../../domain/ports/speech/RealtimeProvider.js";
import type { SpeechRecognitionOptions } from "../../../domain/ports/speech/SpeechToTextProvider.js";
import type {
  SpeechSynthesisOptions,
  SpeechSynthesisResult,
} from "../../../domain/models/speech/SpeechSynthesis.js";
import type { SpeechAudioInspector } from "../../../domain/ports/speech/SpeechAudioInspector.js";
import { waitForSharedPromise } from '../../../../shared/runtime/waitForSharedPromise.js';

@injectable()
export class SpeechAppServiceImpl implements SpeechAppService {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.SpeechService) private readonly speechService: SpeechService,
    @inject(CoreTypes.RealtimeConversationContextService)
    private readonly realtimeConversationContextService: RealtimeConversationContextService,
    @inject(CoreTypes.SpeechAudioInspector) private readonly audioInspector: SpeechAudioInspector,
    @inject(CoreTypes.CognitiveMemoryStore) @optional() private readonly memory?: CognitiveMemoryStore,
    @inject(CoreTypes.RealtimeWorkingContextRegistry) @optional() private readonly working?: RealtimeWorkingContextRegistry,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
  ) {}

  async synthesize(
    text: string,
    userId: string,
    voiceName?: string,
    platform?: string,
    model?: string,
    instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<Buffer> {
    if (options)
      return this.speechService.synthesizeSpeech(
        text,
        userId,
        voiceName,
        platform,
        model,
        instructions,
        options,
      );
    return await this.speechService.synthesizeSpeech(
      text,
      userId,
      voiceName,
      platform,
      model,
      instructions,
    );
  }

  async synthesizeResult(
    text: string,
    userId: string,
    voiceName?: string,
    platform?: string,
    model?: string,
    instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<SpeechSynthesisResult> {
    if (this.speechService.synthesizeSpeechResult) {
      return this.speechService.synthesizeSpeechResult(
        text,
        userId,
        voiceName,
        platform,
        model,
        instructions,
        options,
      );
    }
    const audio = await this.synthesize(
      text,
      userId,
      voiceName,
      platform,
      model,
      instructions,
      options,
    );
    options?.abortSignal?.throwIfAborted();
    return this.audioInspector.inspect(audio);
  }

  async recognize(
    audioBuffer: Buffer,
    platform?: string,
    model?: string,
    options?: SpeechRecognitionOptions,
  ): Promise<string> {
    this.loggerService.info("Recognizing audio in app service...");
    return await this.speechService.recognizeSpeech(audioBuffer, platform, model, options);
  }

  async processRealtimeTextData(
    text: string,
    connectionId: string,
    voiceName?: string,
    platform?: string,
    conversationId?: string,
  ): Promise<void> {
    this.loggerService.debug("Processing realtime data in app service...");
    this.loggerService.debug(`Processing with connection ID: ${connectionId}`);
    await this.speechService.processRealtimeTextData(
      text,
      connectionId,
      voiceName,
      platform,
      conversationId,
    );
  }

  async processRealtimeSpeechData(
    audioArray: Uint8Array,
    connectionId: string,
    platform?: string,
    conversationId?: string,
  ): Promise<void> {
    this.loggerService.debug("Processing realtime voice data in app service...");
    this.loggerService.debug(`Processing with connection ID: ${connectionId}`);
    await this.speechService.processRealtimeSpeechData(
      audioArray,
      connectionId,
      platform,
      conversationId,
    );
  }

  async submitRealtimeToolApprovalDecision(
    connectionId: string,
    platform: string | undefined,
    input: RealtimeToolApprovalDecisionInput,
  ): Promise<void> {
    await this.speechService.submitRealtimeToolApprovalDecision(connectionId, platform, input);
  }

  async continueRealtimeResponseAfterClientPlayback(
    connectionId: string,
    platform: string | undefined,
    continuationId: string,
    cancelled?: boolean,
  ): Promise<void> {
    await this.speechService.continueRealtimeResponseAfterClientPlayback(
      connectionId,
      platform,
      continuationId,
      ...(cancelled ? [true] : []),
    );
  }

  async openConnectionToProvider(
    connectionId: string,
    platform: string | undefined,
    userId: string,
    conversationId?: string,
    config?: RealtimeSessionConfig,
    abortSignal?: AbortSignal,
  ) {
    this.loggerService.info(
      `Opening websocket connection to provider in app service: ${platform}...`,
    );
    abortSignal?.throwIfAborted();
    const preparation = this.realtimeConversationContextService.prepareContext({
      userId,
      conversationId,
      instructions: config?.instructions,
      useUserInstructions: config?.useUserInstructions,
      model: config?.model,
    });
    const realtimeContext = abortSignal ? await waitForSharedPromise(preparation, abortSignal) : await preparation;
    abortSignal?.throwIfAborted();

    const permit = conversationId && (this.config?.getOptionalBoolean('memory.consolidation.enabled') || this.config?.getOptionalBoolean('adaptiveIdentity.enabled'))
      ? await this.memory?.openRealtimeSpeech(userId, conversationId).catch(() => {
        this.loggerService.warn('Realtime speech learning unavailable for this call');
        return undefined;
      }) : undefined;
    abortSignal?.throwIfAborted();
    const opening = this.speechService.openConnectionToProvider(connectionId, platform, {
      ...config,
      instructions: realtimeContext.instructions,
      conversationHistory: realtimeContext.conversationHistory,
      timelineReplay: realtimeContext.timelineReplay,
    });
    if (abortSignal) await waitForSharedPromise(opening, abortSignal);
    else await opening;
    abortSignal?.throwIfAborted();

    if (conversationId) this.working?.setSpeechCapture(connectionId, conversationId, permit
      ? input => this.memory!.captureRealtimeSpeech(permit, input).catch(() => {
        this.loggerService.warn('Realtime speech could not be admitted for learning');
      }) : undefined);

    return realtimeContext;
  }

  async openTranslationConnectionToProvider(
    connectionId: string,
    platform: string | undefined,
    config: RealtimeTranslationSessionConfig,
  ): Promise<void> {
    this.loggerService.info(
      `Opening realtime translation websocket connection to provider in app service: ${platform}...`,
    );
    await this.speechService.openTranslationConnectionToProvider(connectionId, platform, config);
  }

  listRealtimeTranslationCapabilities() {
    return this.speechService.listRealtimeTranslationCapabilities();
  }

  listRealtimeTranslationLanguages(
    platform: string | undefined,
  ): readonly RealtimeTranslationLanguage[] {
    return this.speechService.listRealtimeTranslationLanguages(platform);
  }

  async processRealtimeTranslationSpeechData(
    audioArray: Uint8Array,
    connectionId: string,
    platform?: string,
  ): Promise<void> {
    this.loggerService.debug("Processing realtime translation voice data in app service...");
    await this.speechService.processRealtimeTranslationSpeechData(
      audioArray,
      connectionId,
      platform,
    );
  }
}
