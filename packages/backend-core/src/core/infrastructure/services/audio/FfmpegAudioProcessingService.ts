import { AudioProcessingService, ConvertToMp3Options } from "../../../domain/ports/services/media/AudioProcessingService.js";
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { inject, injectable } from "inversify";
import { Readable } from "node:stream";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../di/types.js";
import os from 'node:os';
import { decodeTranscriptionWav } from './TranscriptionWav.js';

@injectable()
export class FfmpegAudioProcessingService implements AudioProcessingService {
  toTranscriptionWav(audio: Buffer, signal: AbortSignal): Promise<Buffer> {
    return decodeTranscriptionWav(audio, signal);
  }
  private readonly SEGMENT_DURATION = 15 * 60;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) { }

  async streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
    this.loggerService.info(`Converting stream to buffer...`);
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      stream.on('error', reject);
      stream.on('end', () => resolve(Buffer.concat(chunks)));
    });
  }

  convertToMp3Stream(inputStream: NodeJS.ReadableStream, options: ConvertToMp3Options = {}): NodeJS.ReadableStream {
    const channels = options.channels ?? 1;
    const sampleRate = options.sampleRate ?? 16000;
    const bitrate = options.bitrate ?? '64k';

    this.loggerService.info(
      `Converting audio stream to MP3: channels=${channels}, sampleRate=${sampleRate}, bitrate=${bitrate}`,
    );

    const ffmpegProcess = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-vn',
      '-ac',
      String(channels),
      '-ar',
      String(sampleRate),
      '-codec:a',
      'libmp3lame',
      '-b:a',
      bitrate,
      '-f',
      'mp3',
      'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'pipe'] });

    let ffmpegStderr = '';

    inputStream.on('error', (error) => {
      this.loggerService.error('Input audio stream error:', error);
      ffmpegProcess.stdin.destroy(error);
    });

    ffmpegProcess.stdin.on('error', (error: any) => {
      if (error?.code === 'EPIPE') {
        this.loggerService.info('ffmpeg stdin closed early.');
        return;
      }

      this.loggerService.error('ffmpeg stdin error:', error);
    });

    ffmpegProcess.stdout.on('error', (error) => {
      this.loggerService.error('ffmpeg stdout error:', error);
    });

    ffmpegProcess.stderr.on('data', (data) => {
      ffmpegStderr += data.toString();
    });

    ffmpegProcess.on('error', (error) => {
      this.loggerService.error('Failed to start ffmpeg:', error);
      ffmpegProcess.stdout.destroy(error);
    });

    ffmpegProcess.on('close', (code) => {
      if (code === 0) {
        this.loggerService.info('ffmpeg MP3 conversion completed.');
        return;
      }

      const error = new Error(`ffmpeg MP3 conversion failed with code=${code}: ${ffmpegStderr}`);

      this.loggerService.error('ffmpeg MP3 conversion failed:', error);
      ffmpegProcess.stdout.destroy(error);
    });

    inputStream.pipe(ffmpegProcess.stdin);

    return ffmpegProcess.stdout;
  }

  async splitMp3(inputBuffer: Buffer, segmentDuration: number = this.SEGMENT_DURATION): Promise<Buffer[]> {
    this.loggerService.info(`Splitting MP3 into ${segmentDuration}s chunks...`);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gaia-audio-'));
    const inputFilePath = path.join(tempDir, 'input.mp3');
    const segmentPattern = path.join(tempDir, 'segment%03d.mp3');

    try {
      fs.writeFileSync(inputFilePath, inputBuffer);

      await new Promise<void>((resolve, reject) => {
        const ffmpegProcess = spawn('ffmpeg', [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          inputFilePath,
          '-f',
          'segment',
          '-segment_time',
          String(segmentDuration),
          '-c',
          'copy',
          segmentPattern,
        ]);

        let stderr = '';

        ffmpegProcess.stderr.on('data', (data) => {
          stderr += data.toString();
        });

        ffmpegProcess.on('error', reject);

        ffmpegProcess.on('close', (code) => {
          if (code === 0) {
            resolve();
            return;
          }

          reject(new Error(`ffmpeg split failed with code=${code}: ${stderr}`));
        });
      });

      const buffers: Buffer[] = [];

      for (let i = 0; ; i++) {
        const segmentPath = path.join(tempDir, `segment${i.toString().padStart(3, '0')}.mp3`);

        if (!fs.existsSync(segmentPath)) {
          break;
        }

        this.loggerService.info(`Audio Segment: ${i}`);
        buffers.push(fs.readFileSync(segmentPath));
      }

      this.loggerService.info(`Audio buffers created: ${buffers.length}`);
      return buffers;
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  formatToWav = (stream: Readable): Readable => {
    const ffmpegArgs = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-acodec',
      'pcm_s16le',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      'wav',
      'pipe:1',
    ];
    const ffmpeg = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'pipe', 'pipe'] });

    stream.on('data', (chunk: Buffer) => {
      this.loggerService.info(`Received ${chunk.length} bytes of data...`);
      ffmpeg.stdin.write(chunk);
    });

    stream.on('error', (error: Error) => {
      this.loggerService.error('Readable stream error:', error);
      ffmpeg.stdin.destroy(error);
    });

    stream.on('end', () => {
      ffmpeg.stdin.end();
    });

    ffmpeg.stdout.on('error', (error) => {
      this.loggerService.error('FFMPEG stdout Error:', error);
    });

    ffmpeg.stdin.on('error', (error: any) => {
      if (error?.code === 'EPIPE') return;
      this.loggerService.error('FFMPEG stdin Error:', error);
    });

    return ffmpeg.stdout;
  };

  /**
  * Converts a Float32Array of audio data to PCM16 Little Endian Uint8Array.
  * @param float32Array - The input Float32Array audio data.
  * @returns A Uint8Array containing PCM16 Little Endian audio data.
  */
  floatTo16BitPCM(float32Array: Float32Array): Uint8Array {
    const pcm16Array = new Uint8Array(float32Array.length * 2); // 2 bytes per sample
    for (let i = 0; i < float32Array.length; i++) {
      let s = Math.max(-1, Math.min(1, float32Array[i]));
      s = s < 0 ? s * 0x8000 : s * 0x7FFF;
      pcm16Array[i * 2] = s & 0xFF; // Little Endian: lower byte first
      pcm16Array[i * 2 + 1] = (s >> 8) & 0xFF; // Higher byte
    }
    return pcm16Array;
  }

  base64EncodePCM16(pcm16Array: Uint8Array): string {
    return Buffer.from(pcm16Array).toString('base64');
  }
}
