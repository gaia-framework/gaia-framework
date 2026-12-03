import { inject, injectable } from "inversify";
import { TextToSpeechProvider } from '../../../../domain/ports/speech/TextToSpeechProvider.js';
import { SpeechVoice, VoicePlatform } from "../../../../domain/models/speech/SpeechVoices.js";
import CoreTypes from "../../../di/types.js";
import OpenAI from "openai";
import { ConfigService } from "@gaia-framework/config";
import { TextToSpeechModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import type { SpeechSynthesisOptions } from '../../../../domain/models/speech/SpeechSynthesis.js';

const OPENAI_TEXT_TO_SPEECH_MODELS = [
  { id: 'openai/tts-1', providerModel: 'tts-1', displayName: 'TTS-1', provider: 'openai', type: 'text_to_speech' },
  { id: 'openai/tts-1-hd', providerModel: 'tts-1-hd', displayName: 'TTS-1 HD', provider: 'openai', type: 'text_to_speech' },
  { id: 'openai/gpt-4o-mini-tts', providerModel: 'gpt-4o-mini-tts', displayName: 'GPT-4o Mini TTS', provider: 'openai', type: 'text_to_speech' },
  { id: 'openai/gpt-4o-mini-tts-2025-12-15', providerModel: 'gpt-4o-mini-tts-2025-12-15', displayName: 'GPT-4o Mini TTS (2025-12-15)', provider: 'openai', type: 'text_to_speech', supportsInstructions: true },
] as const satisfies readonly TextToSpeechModelInfo[];

@injectable()
export class OpenAITextToSpeechProvider implements TextToSpeechProvider {
  id: string;

  constructor(
    @inject(CoreTypes.OpenAI) private readonly openAiClient: OpenAI,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {
    this.id = 'openai';
  }

  getModels(): readonly TextToSpeechModelInfo[] {
    return this.config.getOptionalString('ai.llm.providers.openai.apiKey')?.trim() ? OPENAI_TEXT_TO_SPEECH_MODELS : [];
  }

  async synthesizeSpeech(
    text: string,
    voiceName?: string | undefined,
    model?: string,
    instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<Buffer> {
    const voice = voiceName && await this.isValidVoice(voiceName)
      ? voiceName
      : 'alloy';

    const speechModel = model && await this.isValidModel(model)
      ? model
      : "gpt-4o-mini-tts-2025-12-15";

    const mp3 = await this.openAiClient.audio.speech.create({
      model: speechModel,
      voice: voice as any,
      input: text,
      instructions: (speechModel === "gpt-4o-mini-tts-2025-12-15") ? instructions : undefined
    }, { signal: options?.abortSignal, maxRetries: 0 });

    const audioBuffer = await mp3.arrayBuffer();
    return Buffer.from(audioBuffer);
  }

  async isValidVoice(voiceName: string): Promise<boolean> {
    const voices = await this.listVoices();
    return voices.voices.some(voice => voice.name === voiceName);
  }

  async isValidModel(model: string): Promise<boolean> {
    return OPENAI_TEXT_TO_SPEECH_MODELS.some(info => info.providerModel === model);
  }

  async listVoices(): Promise<VoicePlatform> {
    const voices: SpeechVoice[] = [
      {
        name: 'alloy',
        gender: 'female',
        language: 'en-US'
      },
      {
        name: 'echo',
        gender: 'male',
        language: 'en-US'
      },
      {
        name: 'fable',
        gender: 'male',
        language: 'en-US'
      },
      {
        name: 'onyx',
        gender: 'male',
        language: 'en-US'
      },
      {
        name: 'nova',
        gender: 'female',
        language: 'en-US'
      },
      {
        name: 'shimmer',
        gender: 'female',
        language: 'en-US'
      },
      {
        name: 'coral',
        gender: 'female',
        language: 'en-US'
      },
      {
        name: 'ash',
        gender: 'male',
        language: 'en-US'
      },
      {
        name: 'ballad',
        gender: 'male',
        language: 'en-US'
      },
      {
        name: 'nova',
        gender: 'female',
        language: 'en-US'
      },
      {
        name: 'sage',
        gender: 'female',
        language: 'en-US'
      },
      {
        name: 'verse',
        gender: 'male',
        language: 'en-US'
      }
    ];

    return { name: this.id, voices: voices };
  }
}
