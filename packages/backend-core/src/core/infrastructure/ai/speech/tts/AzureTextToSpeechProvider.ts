import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { VoicePlatform } from "../../../../domain/models/speech/SpeechVoices.js";
import * as sdk from "microsoft-cognitiveservices-speech-sdk"
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";
import { TextToSpeechProvider } from "../../../../domain/ports/speech/TextToSpeechProvider.js";
import type { SpeechSynthesisOptions } from '../../../../domain/models/speech/SpeechSynthesis.js';
import { SpeechSynthesisError } from '../../../../domain/errors/SpeechSynthesisError.js';

@injectable()
export class AzureTextToSpeechProvider implements TextToSpeechProvider {
  id: string;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.id = 'azure';
  }

  private getCredentials(): { apiKey: string; region: string } {
    const apiKey = this.configService.getString('ai.speech.providers.azure.apiKey');
    const region = this.configService.getString('ai.speech.providers.azure.region');

    if (!apiKey.trim() || !region.trim()) {
      throw new SpeechSynthesisError('configuration');
    }

    return { apiKey, region };
  }

  /**
   * Fetches an access token from Azure Speech Service API.
   * @returns {Promise<string>} A promise that resolves to the access token.
   */
  private async fetchToken(): Promise<string> {
    const { apiKey, region } = this.getCredentials();
    const endpoint = `https://${region}.api.cognitive.microsoft.com/sts/v1.0/issuetoken`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': apiKey
      }
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch token: ${response.statusText}`);
    }
    return await response.text();
  }

  /**
   * Returns a list of available voices for text-to-speech conversion from Azure Speech Service.
   * @returns A Promise that resolves to an array of strings representing the available voices.
   */
  async listVoices(): Promise<VoicePlatform> {
    const endpoint = `https://${this.configService.getString('ai.speech.providers.azure.region')}.tts.speech.microsoft.com/cognitiveservices/voices/list`;
    const token = await this.fetchToken();
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    });
    if (!response.ok) {
      throw new Error(`Failed to list voices: ${response.statusText}`);
    }
    const data: any = await response.json();
    const voices = data.map((voice: any) => {
      return {
        name: voice.ShortName,
        gender: voice.Gender,
        language: voice.Locale
      }
    });

    return { name: this.id, voices: voices };
  }

  /**
   * Synthesizes speech from the given text using the Azure Speech Service.
   * @param text - The text to synthesize speech from.
   * @returns A Promise that resolves with a Buffer containing the synthesized audio data.
   * @throws An error if synthesis fails.
   */
  async synthesizeSpeech(
    text: string,
    voiceName?: string,
    _model?: string,
    _instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<Buffer> {
    options?.abortSignal?.throwIfAborted();
    this.loggerService.info('Synthesizing audio with Azure Speech Service');
    const { apiKey, region } = this.getCredentials();
    const speechConfig = sdk.SpeechConfig.fromSubscription(apiKey, region);
    speechConfig.speechRecognitionLanguage = "en-US";
    speechConfig.speechSynthesisVoiceName = voiceName || "en-US-SteffanNeural";
    const synthesizer = new sdk.SpeechSynthesizer(speechConfig);

    return new Promise((resolve, reject) => {
      const abort = () => {
        synthesizer.close();
        reject(new SpeechSynthesisError('cancelled'));
      };

      options?.abortSignal?.addEventListener('abort', abort, { once: true });
      synthesizer.speakTextAsync(
        text,
        result => {
          options?.abortSignal?.removeEventListener('abort', abort);
          synthesizer.close();
          if (result) {
            this.loggerService.info(`Synthesized audio data`);
            resolve(Buffer.from(result.audioData));
          } else {
            this.loggerService.error(`Synthesis failed`);
            reject(new Error("Synthesis failed"));
          }
        },
        error => {
          options?.abortSignal?.removeEventListener('abort', abort);
          synthesizer.close();
          reject(new Error(error));
        }
      );
    });
  }
}
