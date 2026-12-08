import type { ConfigService } from '@gaia-framework/config';
import type { TextToSpeechModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import type { SpeechSynthesisOptions, SpeechSynthesisResult } from '../../../../domain/models/speech/SpeechSynthesis.js';
import type { VoicePlatform } from '../../../../domain/models/speech/SpeechVoices.js';
import type { TextToSpeechProvider } from '../../../../domain/ports/speech/TextToSpeechProvider.js';

export abstract class SingleModelTextToSpeechProvider implements TextToSpeechProvider {
  abstract readonly id: string;
  protected abstract readonly model: TextToSpeechModelInfo;
  protected abstract readonly voices: VoicePlatform['voices'];

  protected constructor(protected readonly config: ConfigService) {}

  protected get key() {
    const path = `ai.speech.providers.${this.id}`;
    return this.config.getOptionalBoolean(path + '.enabled')
      ? this.config.getOptionalString(path + '.apiKey')?.trim() : undefined;
  }

  getModels() {
    return this.key ? [this.model] : [];
  }

  async listVoices(): Promise<VoicePlatform> {
    return { name: this.id, voices: this.key ? this.voices : [] };
  }

  async synthesizeSpeech(
    text: string, voice?: string, model?: string, instructions?: string, options?: SpeechSynthesisOptions,
  ) {
    return (await this.synthesizeSpeechResult(text, voice, model, instructions, options)).audio;
  }

  abstract synthesizeSpeechResult(
    text: string, voice?: string, model?: string, instructions?: string, options?: SpeechSynthesisOptions,
  ): Promise<SpeechSynthesisResult>;
}
