import { inject, injectable } from "inversify";

import CoreTypes from "../../di/types.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { AudioProcessingService, YoutubeMediaService } from "../../../domain/ports/services/index.js";
import SpeechTranscriptionService from "../speech/SpeechTranscriptionService.js";

export interface TranscribeYoutubeVideoParams {
  url: string;
  preferExistingCaptions?: boolean;
  segmentDurationSeconds?: number;
}

@injectable()
export class YoutubeVideoTranscriptionService {
  private readonly DEFAULT_SEGMENT_DURATION_SECONDS = 15 * 60;

  constructor(
    @inject(CoreTypes.YoutubeMediaService) private readonly youtubeMediaService: YoutubeMediaService,
    @inject(CoreTypes.AudioService) private readonly audioService: AudioProcessingService,
    @inject(CoreTypes.TranscriptionService) private readonly transcriptionService: SpeechTranscriptionService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) { }

  async transcribeYoutubeVideo(params: TranscribeYoutubeVideoParams): Promise<string> {
    const {
      url,
      preferExistingCaptions = true,
      segmentDurationSeconds = this.DEFAULT_SEGMENT_DURATION_SECONDS,
    } = params;

    const videoId = this.youtubeMediaService.getVideoId(url);

    this.loggerService.info(
      `Starting YouTube transcription. videoId=${videoId}, preferExistingCaptions=${preferExistingCaptions}`,
    );

    if (preferExistingCaptions) {
      const existingTranscript = await this.youtubeMediaService.getTranscript(url);

      if (existingTranscript) {
        this.loggerService.info(`Using existing YouTube transcript. videoId=${videoId}, length=${existingTranscript.length}`);
        return existingTranscript;
      }
    }

    this.loggerService.info(`Falling back to audio transcription. videoId=${videoId}`);

    const rawAudioStream = await this.youtubeMediaService.downloadAudioStream(url);
    const mp3Stream = this.audioService.convertToMp3Stream(rawAudioStream, {
      channels: 1,
      sampleRate: 16000,
      bitrate: "64k",
    });
    const mp3Buffer = await this.audioService.streamToBuffer(mp3Stream);
    const splitBuffers = await this.audioService.splitMp3(mp3Buffer, segmentDurationSeconds);

    if (splitBuffers.length === 0) {
      throw new Error(`No audio segments were created for videoId=${videoId}`);
    }

    const transcriptions = await this.transcribeSequentially(splitBuffers, videoId);
    const finalTranscript = transcriptions
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    if (!finalTranscript) {
      throw new Error(`No transcription text was produced for videoId=${videoId}`);
    }

    this.loggerService.info(`Finished YouTube transcription. videoId=${videoId}, length=${finalTranscript.length}`);
    return finalTranscript;
  }

  private async transcribeSequentially(buffers: Buffer[], videoId: string): Promise<string[]> {
    const results: string[] = [];

    for (let index = 0; index < buffers.length; index++) {
      const buffer = buffers[index];

      this.loggerService.info(
        `Transcribing YouTube audio segment ${index + 1}/${buffers.length}. videoId=${videoId}, size=${buffer.length} bytes`,
      );

      const transcription = await this.transcriptionService.transcribeAudioFromBuffer(buffer);

      if (!transcription) {
        this.loggerService.error(`Empty transcription for segment ${index + 1}/${buffers.length}. videoId=${videoId}`);
        continue;
      }

      results.push(transcription);
    }

    return results;
  }
}
