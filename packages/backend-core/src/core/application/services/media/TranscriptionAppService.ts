import { inject, injectable } from 'inversify';
import CoreTypes from '../../../infrastructure/di/types.js';
import { SpeechProviderFactory } from '../../../domain/factories/speech/SpeechProviderFactory.js';
import { SpeechRecognitionOptions } from '../../../domain/ports/speech/SpeechToTextProvider.js';
import { TranscriptionCapabilities, TranscriptionEvent, TranscriptionProviderCapability, TranscriptionResult } from '../../../domain/models/speech/Transcription.js';
import { defaultLiveTranscriptionModel, resolveTranscriptionModel, transcriptionRejection, validateTranscriptionContext } from '../../../domain/services/media/TranscriptionPolicy.js';
import { ConfigService } from '@gaia-framework/config';

@injectable()
export class TranscriptionAppService {
  constructor(
    @inject(CoreTypes.SpeechProviderFactory) private readonly factory: SpeechProviderFactory,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {}

  capabilities(): TranscriptionCapabilities {
    const providers = this.factory.listTranscriptionCapabilities();
    for (const live of this.factory.listLiveTranscriptionCapabilities()) this.mergeLiveCapability(providers, live);
    const available = providers.filter(provider => provider.configured).flatMap(provider => provider.models);
    const maxUpload = this.config.getOptionalNumber('ai.speech.transcription.maxUploadBytes') ?? 26_214_400;
    for (const provider of providers) for (const model of provider.models) {
      if (model.maxUploadBytes) model.maxUploadBytes = Math.min(model.maxUploadBytes, maxUpload);
    }
    const defaults = {
      file: available.find(model => model.id === 'openai/gpt-transcribe')?.id ?? available.find(model => model.modes.includes('file'))?.id,
      live: defaultLiveTranscriptionModel(providers),
    };
    const limits = defaults.live ? this.factory.resolveLiveTranscription(defaults.live).provider.limits() : {
      sessionMs: this.config.getOptionalNumber('ai.speech.transcription.live.sessionMs') ?? 900_000,
      idleMs: this.config.getOptionalNumber('ai.speech.transcription.live.idleMs') ?? 120_000,
      finalizationMs: this.config.getOptionalNumber('ai.speech.transcription.live.finalizationMs') ?? 30_000,
      maxFrameBytes: 65_536,
    };
    return { providers, defaults, limits };
  }

  private mergeLiveCapability(providers: TranscriptionProviderCapability[], live: TranscriptionProviderCapability): void {
    const existing = providers.find(provider => provider.id === live.id);
    if (!existing) { providers.push(live); return; }
    for (const model of live.models) {
      const file = existing.models.find(entry => entry.id === model.id);
      if (file) Object.assign(file, { modes: [...file.modes, 'live'], liveBehavior: model.liveBehavior, turnDetections: model.turnDetections });
      else existing.models.push(model);
    }
  }

  private selection(platform: string | undefined, model: string | undefined, options: SpeechRecognitionOptions, streaming: boolean, size: number) {
    const providers = this.factory.listTranscriptionCapabilities();
    const qualified = model?.includes('/') ? model.split('/')[0] : undefined;
    if (platform && qualified && platform !== qualified) throw transcriptionRejection('Provider and model selections conflict.');
    const provider = providers.find(entry => entry.id === (platform ?? qualified ?? 'openai'));
    if (!provider) throw transcriptionRejection('Unknown transcription provider.');
    const defaultModel = provider.id === 'openai' ? 'gpt-4o-transcribe' : provider.models[0]?.providerModel;
    const selected = resolveTranscriptionModel(provider.models, model, defaultModel ?? '');
    validateTranscriptionContext(options, selected);
    if (streaming && !selected.modes.includes('file-stream')) throw transcriptionRejection(`${selected.id} does not support file streaming.`);
    const max = Math.min(selected.maxUploadBytes ?? 26_214_400, this.config.getOptionalNumber('ai.speech.transcription.maxUploadBytes') ?? 26_214_400);
    if (!size || size > max) throw transcriptionRejection('Audio exceeds the model upload limit or is empty.');
    return { provider: this.factory.getSttProvider(provider.id), model: selected.providerModel };
  }

  async transcribe(audio: Buffer, platform?: string, model?: string, options: SpeechRecognitionOptions = {}): Promise<TranscriptionResult> {
    const selected = this.selection(platform, model, options, false, audio.length);
    return selected.provider.transcribe
      ? selected.provider.transcribe(audio, selected.model, options)
      : { text: await selected.provider.recognizeSpeech(audio, selected.model, options) };
  }

  async *stream(audio: Buffer, platform?: string, model?: string, options: SpeechRecognitionOptions = {}): AsyncIterable<TranscriptionEvent> {
    const selected = this.selection(platform, model, options, true, audio.length);
    if (!selected.provider.streamTranscription) throw transcriptionRejection('Streaming is not implemented by this adapter.');
    yield* selected.provider.streamTranscription(audio, selected.model, options);
  }
}
