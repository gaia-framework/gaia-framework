import { injectable, inject } from "inversify";
import { TextToSpeechProvider } from '../../../../domain/ports/speech/TextToSpeechProvider.js';
import { SpeechVoice, VoicePlatform } from "../../../../domain/models/speech/SpeechVoices.js";
import { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../di/types.js";
import type { SpeechSynthesisOptions } from '../../../../domain/models/speech/SpeechSynthesis.js';

@injectable()
export class DeepgramTextToSpeechProvider implements TextToSpeechProvider {
  id: string;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.id = 'deepgram';
  }

  async synthesizeSpeech(
    text: string,
    voiceName?: string,
    _model?: string,
    _instructions?: string,
    context?: SpeechSynthesisOptions,
  ): Promise<Buffer> {
    // In the case of Deepgram, voiceName is the model name
    const validVoices = await this.listVoices();
    if (!validVoices.voices.some(voice => voice.name === voiceName)) {
      throw new Error(`Voice ${voiceName} not supported by ${this.id}`);
    }

    const deepgramApiKey = this.configService.getString('ai.speech.providers.deepgram.apiKey');
    const url = "https://api.deepgram.com/v1/speak";
    const body = JSON.stringify({ text });
    const options = {
      method: 'POST',
      signal: context?.abortSignal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Token ${deepgramApiKey}`
      },
      body
    };

    try {
      const response = await fetch(`${url}?model=${voiceName}`, options);
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const arrayBuffer = await response.arrayBuffer();
      return Buffer.from(arrayBuffer);
    } catch (error) {
      throw new Error(`Error synthesizing speech: ${error}`, { cause: error });
    }
  }

  async listVoices(): Promise<VoicePlatform> {
    const speechVoices: SpeechVoice[] = [
      { name: "aura-asteria-en", gender: "Female", language: "English (US)" },
      { name: "aura-luna-en", gender: "Female", language: "English (US)" },
      { name: "aura-stella-en", gender: "Female", language: "English (US)" },
      { name: "aura-athena-en", gender: "Female", language: "English (UK)" },
      { name: "aura-hera-en", gender: "Female", language: "English (US)" },
      { name: "aura-orion-en", gender: "Male", language: "English (US)" },
      { name: "aura-arcas-en", gender: "Male", language: "English (US)" },
      { name: "aura-perseus-en", gender: "Male", language: "English (US)" },
      { name: "aura-angus-en", gender: "Male", language: "English (Ireland)" },
      { name: "aura-orpheus-en", gender: "Male", language: "English (US)" },
      { name: "aura-helios-en", gender: "Male", language: "English (UK)" },
      { name: "aura-zeus-en", gender: "Male", language: "English (US)" }
    ];

    const voicePlatform: VoicePlatform = {
      name: this.id,
      voices: speechVoices
    };

    return voicePlatform;
  }
}
