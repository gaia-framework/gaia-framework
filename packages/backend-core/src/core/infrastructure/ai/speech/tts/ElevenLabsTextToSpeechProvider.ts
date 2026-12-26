import { injectable, inject } from 'inversify';
import { TextToSpeechProvider } from '../../../../domain/ports/speech/TextToSpeechProvider.js';
import { ConfigService } from '@gaia-framework/config';
import { SpeechVoice, VoicePlatform } from '../../../../domain/models/speech/SpeechVoices.js';
import { ElevenLabsClientLoader } from '../ElevenLabsClientLoader.js';
import type { Voice } from '@elevenlabs/elevenlabs-js/api/types/Voice.js';
import type { GetVoicesV2Response } from '@elevenlabs/elevenlabs-js/api/types/GetVoicesV2Response.js';
import type { Subscription } from '@elevenlabs/elevenlabs-js/api/types/Subscription.js';
import CoreTypes from '../../../di/types.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { TextToSpeechModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import type { SpeechSynthesisOptions } from '../../../../domain/models/speech/SpeechSynthesis.js';

const ELEVENLABS_TEXT_TO_SPEECH_MODELS = [
  {
    id: 'elevenlabs/eleven_multilingual_v2',
    providerModel: 'eleven_multilingual_v2',
    displayName: 'Eleven Multilingual v2',
    provider: 'elevenlabs',
    type: 'text_to_speech',
  },
] as const satisfies readonly TextToSpeechModelInfo[];

@injectable()
export class ElevenLabsTextToSpeechProvider implements TextToSpeechProvider {
  private readonly API_BASE_URL = 'https://api.elevenlabs.io';
  id: string;

  private readonly client: ElevenLabsClientLoader;
  private listing?: Promise<VoicePlatform>;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {
    this.id = 'elevenlabs';

    this.client = new ElevenLabsClientLoader({
      environment: this.API_BASE_URL,
      apiKey: this.configService.getOptionalString('ai.speech.providers.elevenlabs.apiKey') ?? '',
    });
  }

  getModels(): readonly TextToSpeechModelInfo[] {
    const key = this.configService.getOptionalString('ai.speech.providers.elevenlabs.apiKey');
    return key?.trim() ? ELEVENLABS_TEXT_TO_SPEECH_MODELS : [];
  }

  public async synthesizeSpeech(
    text: string,
    voiceName?: string,
    _model?: string,
    _instructions?: string,
    options?: SpeechSynthesisOptions,
  ) {
    if (!voiceName) {
      throw new Error('Voice name is required for ElevenLabs TTS synthesis.');
    }

    options?.abortSignal?.throwIfAborted();
    const elevenLabsSubscription: Subscription = await this.getSubscription(options?.abortSignal);
    if (elevenLabsSubscription.characterCount >= elevenLabsSubscription.characterLimit) {
      throw new Error('Character limit reached for ElevenLabs TTS synthesis.');
    }

    options?.abortSignal?.throwIfAborted();
    const client = await this.client.getClient(options?.abortSignal);
    const response = await client.textToSpeech.convert(
      voiceName,
      {
        text: text,
        modelId: 'eleven_multilingual_v2',
        voiceSettings: {
          stability: 0.5,
          similarityBoost: 0.5,
        },
      },
      { abortSignal: options?.abortSignal, maxRetries: 0 },
    );

    const buffer = await this.readableStreamToBuffer(response);
    return buffer;
  }

  async getSubscription(abortSignal?: AbortSignal) {
    const client = await this.client.getClient(abortSignal);
    return await client.user.subscription.get();
  }

  async getVoiceId(voiceName: string) {
    const voices: GetVoicesV2Response = await this.getVoices();
    const voice = voices.voices.find((voice: Voice) => voice.name === voiceName);
    if (!voice) {
      throw new Error(`Voice with name ${voiceName} not found.`);
    }

    return voice.voiceId;
  }

  async listVoices(): Promise<VoicePlatform> {
    // The shared catalog also runs during unrelated calls. Skip SDK initialization
    // and remote discovery when this provider cannot serve speech.
    if (!this.getModels().length) return { name: this.id, voices: [] };

    // Share concurrent catalog reads. VoiceService applies ownership per
    // request. Never retain the result after a voice is added or removed.
    this.listing ??= this.discoverVoices().finally(() => {
      this.listing = undefined;
    });
    return this.listing;
  }

  private async discoverVoices(): Promise<VoicePlatform> {
    try {
      const voices: GetVoicesV2Response = await this.getVoices();
      const voicesList: SpeechVoice[] = voices.voices.map((voice: Voice) => {
        return {
          name: voice.name ?? 'unknown',
          language: 'Multilingual',
          gender: voice.labels?.gender ?? 'unknown',
          id: voice.voiceId,
        };
      });

      return { name: this.id, voices: voicesList };
    } catch (error) {
      const status = (error as { statusCode?: unknown } | null)?.statusCode;
      const category = typeof status === 'number' ? 'HTTP ' + status : 'network or provider error';
      this.loggerService.error(`Error listing ElevenLabs voices (${category}).`);
      return { name: this.id, voices: [] };
    }
  }

  async getVoices() {
    const client = await this.client.getClient();
    // A transient failure can retry this read once. Synthesis still uses zero retries.
    const options = { maxRetries: 1, timeoutInSeconds: 10 };
    const result = await client.voices.search({ pageSize: 100 }, options);
    let page = result;
    const seenTokens = new Set<string>();

    while (page.hasMore && page.nextPageToken) {
      if (seenTokens.has(page.nextPageToken) || seenTokens.size >= 100) {
        throw new Error('Voice listing could not be completed.');
      }

      seenTokens.add(page.nextPageToken);
      page = await client.voices.search({ pageSize: 100, nextPageToken: page.nextPageToken }, options);
      result.voices.push(...page.voices);
    }

    return { ...result, hasMore: false, nextPageToken: undefined };
  }

  async getVoice(id: string): Promise<Voice> {
    const client = await this.client.getClient();
    return await client.voices.get(id);
  }

  private async readableStreamToBuffer(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let done = false;

    while (!done) {
      const { value, done: streamDone } = await reader.read();
      if (value) {
        chunks.push(value);
      }
      done = streamDone;
    }

    // Concatenate all Uint8Array chunks into one
    const totalLength = chunks.reduce((acc, chunk) => acc + chunk.length, 0);
    const result = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }

    return Buffer.from(result.buffer);
  }
}
