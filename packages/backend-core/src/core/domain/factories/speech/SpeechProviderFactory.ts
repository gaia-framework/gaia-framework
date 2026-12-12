import { collectProviderModels } from "../../services/models/ProviderCatalog.js";
import type { LoggerService } from "../../ports/services/LoggerService.js";
import { inject, injectable, multiInject, optional } from "inversify";
import CoreTypes from "../../../infrastructure/di/types.js";
import { RealtimeProvider } from "../../ports/speech/RealtimeProvider.js";
import { RealtimeProviderInfo } from "../../models/speech/RealtimeProviderInfo.js";
import { RealtimeTranslationLanguage } from "../../models/speech/RealtimeTranslationLanguage.js";
import { SpeechCloningProvider } from "../../ports/speech/SpeechCloningProvider.js";
import { SpeechToTextProvider } from "../../ports/speech/SpeechToTextProvider.js";
import { TextToSpeechProvider } from "../../ports/speech/TextToSpeechProvider.js";
import { RealtimeTranslationProvider } from "../../ports/speech/RealtimeTranslationProvider.js";
import { SpeechToTextModelInfo, TextToSpeechModelInfo } from "../../models/speech/SpeechModelInfo.js";
import { LiveTranscriptionProvider } from '../../ports/speech/LiveTranscriptionProvider.js';
import { defaultLiveTranscriptionModel, transcriptionRejection } from '../../services/media/TranscriptionPolicy.js';

/**
 * Factory class for managing and providing various speech providers.
 * 
 * @class SpeechProviderFactory
 */
@injectable()
export class SpeechProviderFactory {
  private readonly ttsProviders: Map<string, TextToSpeechProvider>;
  private readonly sttProviders: Map<string, SpeechToTextProvider>;
  private readonly cloningProviders: Map<string, SpeechCloningProvider>;
  private readonly realtimeProviders: Map<string, RealtimeProvider>;
  private readonly realtimeTranslationProviders: Map<string, RealtimeTranslationProvider>;

  constructor(
    @multiInject(CoreTypes.TextToSpeechProvider) ttsProviders: TextToSpeechProvider[],
    @multiInject(CoreTypes.SpeechToTextProvider) sttProviders: SpeechToTextProvider[],
    @multiInject(CoreTypes.SpeechCloningProvider) cloningProviders: SpeechCloningProvider[],
    @multiInject(CoreTypes.RealtimeProvider) realtimeProviders: RealtimeProvider[],
    @multiInject(CoreTypes.RealtimeTranslationProvider) realtimeTranslationProviders: RealtimeTranslationProvider[],
    @multiInject(CoreTypes.LiveTranscriptionProvider) private readonly liveTranscriptionProviders: LiveTranscriptionProvider[] = [],
    @inject(CoreTypes.LoggerService) @optional() private readonly logger?: LoggerService,
  ) {
    this.ttsProviders = new Map(ttsProviders.map(s => [s.id, s]));
    this.sttProviders = new Map(sttProviders.map(s => [s.id, s]));
    this.cloningProviders = new Map(cloningProviders.map(s => [s.id, s]));
    this.realtimeProviders = new Map(realtimeProviders.map(s => [s.id, s]));
    this.realtimeTranslationProviders = new Map(realtimeTranslationProviders.map(s => [s.id, s]));
  }

  getTtsProvider(identifier: string): TextToSpeechProvider {
    const provider = this.ttsProviders.get(identifier);
    if (!provider) {
      throw new Error(`No TTS service found with the name: ${identifier}`);
    }
    return provider;
  }

  getSttProvider(identifier: string): SpeechToTextProvider {
    const provider = this.sttProviders.get(identifier);
    if (!provider) {
      throw new Error(`No STT service found with the name: ${identifier}`);
    }
    return provider;
  }

  listSpeechToTextModels(): SpeechToTextModelInfo[] {
    return collectProviderModels(this.sttProviders.values(), provider => provider.getModels?.() ?? [], this.logger);
  }

  listTranscriptionCapabilities() {
    return Array.from(this.sttProviders.values()).flatMap(provider => {
      const capability = provider.getTranscriptionCapabilities?.();
      return capability ? [capability] : [];
    });
  }

  listLiveTranscriptionCapabilities() {
    return this.liveTranscriptionProviders.map(provider => provider.capability());
  }

  resolveLiveTranscription(model?: string) {
    const requestedModel = model ?? defaultLiveTranscriptionModel(this.listLiveTranscriptionCapabilities());
    if (requestedModel === undefined) throw transcriptionRejection('No configured live transcription model is available.');
    for (const provider of this.liveTranscriptionProviders) {
      const selected = provider.capability().models.find(candidate => candidate.id === requestedModel || candidate.providerModel === requestedModel);
      if (selected) return { provider, model: selected };
    }
    throw transcriptionRejection(`Unknown live transcription model: ${requestedModel}`);
  }

  listTextToSpeechModels(): TextToSpeechModelInfo[] {
    return collectProviderModels(this.ttsProviders.values(), provider => provider.getModels?.() ?? [], this.logger);
  }

  getCloningProvider(identifier: string): SpeechCloningProvider {
    const provider = this.cloningProviders.get(identifier);
    if (!provider) {
      throw new Error(`No cloning service found with the name: ${identifier}`);
    }
    return provider;
  }

  getRealtimeSpeechProvider(identifier: string): RealtimeProvider {
    const provider = this.realtimeProviders.get(identifier);
    if (!provider) {
      throw new Error(`No realtime speech service found with the name: ${identifier}`);
    }
    return provider;
  }

  getRealtimeTranslationProvider(identifier: string): RealtimeTranslationProvider {
    const provider = this.realtimeTranslationProviders.get(identifier);
    if (!provider) {
      throw new Error(`No realtime translation service found with the name: ${identifier}`);
    }
    return provider;
  }

  listRealtimeTranslationCapabilities() {
    return Array.from(this.realtimeTranslationProviders.values()).flatMap(provider => provider.capability?.() ?? []);
  }

  listRealtimeTranslationLanguages(identifier: string): readonly RealtimeTranslationLanguage[] {
    return this.getRealtimeTranslationProvider(identifier).listSupportedTranslationLanguages();
  }

  listRealtimeProviders(): RealtimeProviderInfo[] {
    return Array.from(this.realtimeProviders.values())
      .map(provider => provider.getProviderInfo())
      .sort((a, b) => a.name.localeCompare(b.name));
  }

}
