import { inject, injectable } from "inversify";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../di/types.js";
import OpenAISpeechToTextProvider from "../../ai/speech/stt/OpenAISpeechToTextProvider.js";
import { AudioProcessingService, TranscriptionService } from "../../../domain/ports/services/index.js";

@injectable()
export default class SpeechTranscriptionService implements TranscriptionService {
  constructor(
    @inject(CoreTypes.AudioService) private readonly audioService: AudioProcessingService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.OpenAISpeechToTextService) private readonly openAISttService: OpenAISpeechToTextProvider
  ) {
  }

  async transcribeAudioFromBuffer(audioBuffer: Buffer): Promise<string> {
    this.loggerService.info(`Transcribing audio buffer. size=${audioBuffer.length} bytes`);
    let transcriptionResponse = await this.openAISttService.recognizeSpeech(audioBuffer);
    return transcriptionResponse;
  }

  async transcribeAudioFromStream(audioStream: NodeJS.ReadableStream): Promise<string> {
    this.loggerService.info("Transcribing audio from stream...");
    const buffer = await this.audioService.streamToBuffer(audioStream);
    return await this.transcribeAudioFromBuffer(buffer);
  }
}