import { GaiaFrameworkClient, type RecognizeSpeechOptions } from "@gaia-framework/browser-sdk";

export class SpeechService {
  constructor(private readonly client: GaiaFrameworkClient) {
  }

  transcriptionCapabilities(signal?: AbortSignal) {
    return this.client.speech.transcriptionCapabilities({ signal });
  }

  translationCapabilities(signal?: AbortSignal) {
    return this.client.speech.translationCapabilities({ signal });
  }

  transcribe(file: File, options: RecognizeSpeechOptions) {
    return this.client.speech.recognizeSpeech(undefined, file, options);
  }

  streamTranscription(file: File, options: RecognizeSpeechOptions) {
    return this.client.speech.streamTranscription(file, options);
  }

  async synthesize(
    text: string,
    voice: string,
    platform: string,
    instructions?: string,
    model?: string,
    signal?: AbortSignal,
  ): Promise<Blob> {
    return this.client.speech.synthesizeSpeech(
      text,
      voice,
      platform,
      model,
      instructions,
      { signal },
    );
  }

  async recognize(
    arrayBuffer?: ArrayBuffer,
    file?: File,
    options?: { platform?: string; model?: string },
  ): Promise<string> {
    const response = await this.client.speech.recognizeSpeech(arrayBuffer, file, options);
    return response.text;
  }
}
