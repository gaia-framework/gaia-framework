import { inject, injectable } from "inversify";
import { SpeechVoice, VoicePlatform } from "../../../../domain/models/speech/SpeechVoices.js";
import { TextToSpeechProvider } from '../../../../domain/ports/speech/TextToSpeechProvider.js';
import { Engine, OutputFormat, Polly, SynthesizeSpeechCommand, VoiceId } from "@aws-sdk/client-polly"
import { ConfigService } from "@gaia-framework/config";
import { Readable } from "node:stream";
import CoreTypes from "../../../di/types.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { TextToSpeechModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import type { SpeechSynthesisOptions } from '../../../../domain/models/speech/SpeechSynthesis.js';

const AMAZON_TEXT_TO_SPEECH_MODELS = [
  { id: 'amazon/standard', providerModel: 'standard', displayName: 'Amazon Polly Standard', provider: 'amazon', type: 'text_to_speech' },
  { id: 'amazon/neural', providerModel: 'neural', displayName: 'Amazon Polly Neural', provider: 'amazon', type: 'text_to_speech' },
] as const satisfies readonly TextToSpeechModelInfo[];

@injectable()
export class AmazonTextToSpeechProvider implements TextToSpeechProvider {
  private pollyClient?: Polly;
  id: string;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.id = "amazon";
  }

  private getPollyClient(): Polly {
    this.pollyClient ??= new Polly({
      credentials: {
        accessKeyId: this.configService.getString('ai.speech.providers.polly.accessKeyId'),
        secretAccessKey: this.configService.getString('ai.speech.providers.polly.secretAccessKey')
      },
      region: this.configService.getString('ai.speech.providers.polly.region'),
      maxAttempts: 1,
    });

    return this.pollyClient;
  }

  getModels(): readonly TextToSpeechModelInfo[] {
    const configured = ['accessKeyId', 'secretAccessKey', 'region'].every(
      field => this.configService.getOptionalString(`ai.speech.providers.polly.${field}`)?.trim(),
    );
    return configured ? AMAZON_TEXT_TO_SPEECH_MODELS : [];
  }

  async synthesizeSpeech(
    text: string,
    voiceName: string = 'Joanna',
    model: string = 'neural',
    _instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<Buffer> {
    const engine = model === 'neural' ? Engine.NEURAL : Engine.STANDARD;
    const voiceId = voiceName as VoiceId;
    const params = {
      Text: text,
      OutputFormat: OutputFormat.MP3,
      VoiceId: voiceId,
      Engine: engine,
    };

    const command = new SynthesizeSpeechCommand(params);

    try {
      const { AudioStream } = await this.getPollyClient().send(command, { abortSignal: options?.abortSignal });
      if (AudioStream) {
        return this.streamToBuffer(AudioStream as Readable);
      } else {
        throw new Error('Amazon Polly returned no audio stream.');
      }
    } catch (error) {
      throw new Error(`Error during speech synthesis: ${error}`, { cause: error });
    }
  }

  private streamToBuffer(stream: Readable): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  }

  async listVoices(): Promise<VoicePlatform> {
    if (!this.getModels().length) return { name: this.id, voices: [] };

    try {
      const client = this.getPollyClient();
      const voices: SpeechVoice[] = [];
      const seen = new Set<string>();
      let next: string | undefined;

      do {
        const page = await client.describeVoices(next ? { NextToken: next } : {});
        for (const voice of page.Voices ?? []) {
          if (!voice.Name) continue;
          voices.push({
            name: voice.Name,
            language: voice.LanguageName ?? '',
            gender: voice.Gender ?? '',
          });
        }

        next = page.NextToken;
        if (next && (seen.has(next) || seen.size >= 100)) {
          throw new Error('Voice listing could not be completed.');
        }
        if (next) seen.add(next);
      } while (next);

      return { name: this.id, voices };
    } catch (error) {
      const category = error instanceof Error ? error.name : 'UnknownError';
      this.loggerService.error(`Could not retrieve voice list for Amazon (${category}).`);
      return { name: this.id, voices: [] };
    }
  }
}
