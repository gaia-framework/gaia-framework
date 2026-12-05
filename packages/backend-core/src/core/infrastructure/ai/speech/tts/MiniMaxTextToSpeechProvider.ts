import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { z } from 'zod';
import CoreTypes from '../../../di/types.js';
import type {
  TextToSpeechProvider,
  ProviderSynthesisOptions,
} from '../../../../domain/ports/speech/TextToSpeechProvider.js';
import type { TextToSpeechModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import type { SpeechAudioInspector } from '../../../../domain/ports/speech/SpeechAudioInspector.js';
import type { SpeechVoice } from '../../../../domain/models/speech/SpeechVoices.js';
import { MAX_SYNTHESIS_AUDIO_BYTES } from '../../../../domain/models/speech/SpeechSynthesis.js';
import { SpeechSynthesisError } from '../../../../domain/errors/SpeechSynthesisError.js';
import { miniMaxSpeechKey, miniMaxSpeechPost } from '../MiniMaxSpeechHttp.js';

const models: TextToSpeechModelInfo[] = [
  'speech-2.8-turbo',
  'speech-2.8-hd',
  'speech-2.6-turbo',
  'speech-2.6-hd',
  'speech-02-turbo',
  'speech-02-hd',
].map((providerModel) => ({
  id: 'minimax/' + providerModel,
  providerModel,
  displayName: 'MiniMax ' + providerModel,
  provider: 'minimax',
  type: 'text_to_speech',
}));
const voiceResponse = z.object({
  system_voice: z.array(z.object({ voice_id: z.string().trim().min(1) })),
});
const synthesisResponse = z.object({
  data: z.object({ status: z.literal(2), audio: z.string().min(2) }),
});

@injectable()
export class MiniMaxTextToSpeechProvider implements TextToSpeechProvider {
  readonly id = 'minimax';

  readonly supportsPersonalAndSystemVoices = true;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.SpeechAudioInspector) private readonly audioInspector: SpeechAudioInspector,
  ) {}

  getModels() {
    return miniMaxSpeechKey(this.config) ? models : [];
  }

  async listVoices(callerSignal?: AbortSignal) {
    if (!miniMaxSpeechKey(this.config)) {
      return { name: this.id, voices: [] };
    }

    const deadline = AbortSignal.timeout(10_000);
    const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
    const response = await miniMaxSpeechPost(
      this.config,
      'get_voice',
      JSON.stringify({ voice_type: 'system' }),
      signal,
    );
    const parsed = voiceResponse.safeParse(response);
    if (!parsed.success) {
      throw new SpeechSynthesisError('invalid_output');
    }

    const voices: SpeechVoice[] = parsed.data.system_voice.map(({ voice_id }) => ({
      name: voice_id,
      gender: 'unknown',
      language: 'Multilingual',
    }));

    return { name: this.id, voices };
  }

  async synthesizeSpeech(
    text: string,
    voice?: string,
    model?: string,
    instructions?: string,
    options?: ProviderSynthesisOptions,
  ) {
    return (await this.synthesizeSpeechResult(text, voice, model, instructions, options)).audio;
  }

  async synthesizeSpeechResult(
    text: string,
    voice = 'English_expressive_narrator',
    selected = models[0].providerModel,
    instructions?: string,
    options?: ProviderSynthesisOptions,
  ) {
    if (!miniMaxSpeechKey(this.config)) {
      throw new SpeechSynthesisError('configuration');
    }

    const model = models.find((item) => item.id === selected || item.providerModel === selected);
    if (!model || !text.trim() || text.length > 10_000 || instructions?.trim()) {
      throw new SpeechSynthesisError('validation');
    }

    const deadline = AbortSignal.timeout(120_000);
    const signal = options?.abortSignal
      ? AbortSignal.any([options.abortSignal, deadline])
      : deadline;
    // Only the owner's repository record can authorize a private provider ID.
    const voiceId = options?.ownedVoice?.externalVoiceId ?? voice;
    if (
      !options?.ownedVoice &&
      !(await this.listVoices(signal)).voices.some((item) => item.name === voiceId)
    ) {
      throw new SpeechSynthesisError('validation');
    }

    const result = await miniMaxSpeechPost(
      this.config,
      't2a_v2',
      JSON.stringify({
        model: model.providerModel,
        text,
        stream: false,
        output_format: 'hex',
        voice_setting: { voice_id: voiceId },
        audio_setting: { format: 'mp3', sample_rate: 32000, bitrate: 128000, channel: 1 },
      }),
      signal,
      2 * MAX_SYNTHESIS_AUDIO_BYTES + 65_536,
    );
    const parsed = synthesisResponse.safeParse(result);
    if (!parsed.success) {
      throw new SpeechSynthesisError('invalid_output');
    }

    const hex = parsed.data.data.audio;
    if (hex.length > 2 * MAX_SYNTHESIS_AUDIO_BYTES || hex.length % 2 || /[^a-f\d]/i.test(hex)) {
      throw new SpeechSynthesisError('invalid_output');
    }

    const verified = await this.audioInspector.inspect(Buffer.from(hex, 'hex'));
    if (verified.extension !== 'mp3' || verified.mimeType !== 'audio/mpeg') {
      throw new SpeechSynthesisError('invalid_output');
    }

    return verified;
  }
}
