import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileTypeFromBuffer, fileTypeFromFile } from 'file-type';
import type {
  ResponseVideoFrameOptions,
  ResponseVideoMediaInput,
  ResponseVideoReadCall,
} from 'openai/resources/responses/responses';
import { pcmToWav } from '../../../../../services/audio/TranscriptionWav.js';

import { MAX_VIDEO_UPLOAD_BYTES } from '../../../../../../domain/models/media/VideoUpload.js';
const MAX_INLINE_BYTES = 24 * 1024 * 1024;
const MAX_FRAMES = 256;
const MAX_EDGE = 8192;
const MAX_PIXELS = 8192 * 4320;
const PCM_BYTES_PER_SECOND = 24_000 * 2;
const TOO_LARGE = 'Video read is too large. Request a shorter interval, fewer frames or a smaller frame size.';
const INVALID_VIDEO = 'A readable MP4 video is required.';
const run = promisify(execFile);

// The input is a private local MP4. Disable MOV data references and all network protocols.
const inputOptions = [
  '-v', 'error', '-max_alloc', '134217728', '-protocol_whitelist', 'file',
  '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0',
];

type Metadata = {
  width: number;
  height: number;
  duration_seconds: number;
  source_fps: number;
  has_audio: boolean;
};

interface Probe {
  format?: { duration?: string };
  streams?: Array<{
    codec_type: string;
    width?: number;
    height?: number;
    duration?: string;
    avg_frame_rate?: string;
    r_frame_rate?: string;
    disposition?: { attached_pic?: number };
    side_data_list?: Array<{ rotation?: number }>;
  }>;
}

export class VideoReadError extends Error {}

function validateSize(width: number, height: number): void {
  if (![width, height].every(edge => Number.isSafeInteger(edge) && edge > 0 && edge <= MAX_EDGE)
    || width * height > MAX_PIXELS) {
    throw new VideoReadError('Invalid or oversized frame dimensions.');
  }
}

function frameRate(rate?: string): number {
  const [numerator, denominator] = (rate ?? '').split('/').map(Number);
  return denominator ? numerator / denominator : 0;
}

function parseProbe(info: Probe): Metadata {
  const stream = info.streams?.find(item => item.codec_type === 'video' && !item.disposition?.attached_pic);
  if (!stream?.width || !stream.height) throw new VideoReadError(INVALID_VIDEO);

  const { width, height } = stream;
  validateSize(width, height);
  const duration = Number(stream.duration || info.format?.duration);
  const fps = frameRate(stream.avg_frame_rate) || frameRate(stream.r_frame_rate);
  if (!(duration > 0 && duration <= 86_400 && fps > 0 && fps <= 1_000)) {
    throw new VideoReadError(INVALID_VIDEO);
  }

  // FFmpeg applies the display matrix before our filters, including phone recordings.
  const rotated = stream.side_data_list?.some(data => Math.abs(data.rotation ?? 0) % 180 === 90);
  return {
    width: rotated ? height : width,
    height: rotated ? width : height,
    duration_seconds: duration,
    source_fps: fps,
    has_audio: info.streams?.some(item => item.codec_type === 'audio') ?? false,
  };
}

function frameFilters(options: ResponseVideoFrameOptions, source: Metadata): string {
  const { fps, crop, size } = options;
  if (!(Number.isFinite(fps) && fps >= 0.00001 && fps <= 120)) {
    throw new VideoReadError('Choose a positive frame rate up to 120 fps.');
  }

  const filters = [`fps=fps=${fps}:start_time=0:round=up:eof_action=pass`];
  if (crop) {
    validateSize(crop.width, crop.height);
    if (![crop.x, crop.y].every(value => Number.isSafeInteger(value) && value >= 0)
      || crop.x + crop.width > source.width || crop.y + crop.height > source.height) {
      throw new VideoReadError('The crop must fit inside the video.');
    }
    filters.push(`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`);
  }
  if (size) {
    validateSize(size.width, size.height);
    filters.push(`scale=${size.width}:${size.height}`);
  }
  return filters.join(',');
}

function unpackFrames(data: Buffer, start: number, end: number, fps: number): ResponseVideoMediaInput.Frame[] {
  // The encoder emits a sequence of JPEGs without source metadata.
  const frames: ResponseVideoMediaInput.Frame[] = [];
  const marker = Buffer.from([0xff, 0xd9]);
  let offset = 0;
  while (offset < data.length) {
    const timestamp = start + frames.length / fps;
    if (timestamp >= end) break;

    const last = data.indexOf(marker, offset);
    if (last === -1 || data[offset] !== 0xff || data[offset + 1] !== 0xd8) {
      throw new VideoReadError('The requested frames could not be decoded.');
    }
    frames.push({
      timestamp_seconds: Number(timestamp.toFixed(9)),
      image_url: 'data:image/jpeg;base64,' + data.toString('base64', offset, last + 2),
    });
    offset = last + 2;
  }
  if (!frames.length) throw new VideoReadError('No frames in that interval. Try an earlier start time.');
  return frames;
}

async function decode(args: string[], maxBuffer: number, signal?: AbortSignal, timeout = 120_000): Promise<Buffer> {
  if (maxBuffer < 1) throw new VideoReadError(TOO_LARGE);
  const { stdout } = await run(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-nostdin', '-threads', '1', '-filter_threads', '1', ...inputOptions, ...args, 'pipe:1',
  ], { encoding: 'buffer', windowsHide: true, signal, timeout, killSignal: 'SIGKILL', maxBuffer });
  return stdout;
}

interface Segment {
  start: number;
  end: number;
  seek: string[];
  signal?: AbortSignal;
}

async function readAudio({ start, end, seek, signal }: Segment): Promise<ResponseVideoMediaInput.Audio> {
  const duration = end - start;
  if (duration * PCM_BYTES_PER_SECOND * 4 / 3 >= MAX_INLINE_BYTES) throw new VideoReadError(TOO_LARGE);

  const pcm = await decode([
    ...seek, '-map', '0:a:0', '-vn', '-t', duration.toFixed(6),
    '-ac', '1', '-ar', '24000', '-f', 's16le', '-acodec', 'pcm_s16le',
  ], MAX_INLINE_BYTES * 3 / 4, signal);
  if (pcm.length < PCM_BYTES_PER_SECOND / 80) {
    throw new VideoReadError('Request at least 12.5 ms of available audio.');
  }

  const url = 'data:audio/wav;base64,' + pcmToWav(pcm).toString('base64');
  if (url.length > MAX_INLINE_BYTES) throw new VideoReadError(TOO_LARGE);
  return { start_seconds: start, audio_url: url };
}

async function readFrames(
  { start, end, seek, signal }: Segment,
  options: ResponseVideoFrameOptions,
  source: Metadata,
  budget: number,
): Promise<ResponseVideoMediaInput.Frame[]> {
  const filters = frameFilters(options, source);
  const count = Math.ceil((end - start) * options.fps);
  if (count > MAX_FRAMES) throw new VideoReadError(TOO_LARGE);

  // Include the preceding keyframe for seeks between frames. The FPS filter starts sampling at zero.
  // Reserve one data URL prefix and up to four base64 padding characters per image.
  const maxJpegBytes = Math.floor((budget - count * ('data:image/jpeg;base64,'.length + 4)) * 3 / 4);
  const jpeg = await decode([
    '-noaccurate_seek', ...seek, '-map', '0:V:0', '-an', '-vf', filters, '-frames:v', String(count),
    '-threads', '1', '-c:v', 'mjpeg', '-pix_fmt', 'yuvj444p', '-q:v', '3', '-f', 'image2pipe',
  ], maxJpegBytes, signal);
  return unpackFrames(jpeg, start, end, options.fps);
}

/** A request-local reader. No file paths, provider identifiers or media bytes enter saved history. */
export class OpenAIVideoReader {
  private info?: Metadata;

  constructor(private readonly source: string | Uint8Array | ((signal?: AbortSignal) => Promise<Uint8Array>)) {}

  async bytes(signal?: AbortSignal): Promise<Uint8Array | string> {
    signal?.throwIfAborted();
    return typeof this.source === 'function' ? this.source(signal) : this.source;
  }

  async metadata(signal?: AbortSignal): Promise<Metadata> {
    signal?.throwIfAborted();
    if (!this.info) {
      this.info = await this.withInput(async path => {
        const { stdout } = await run(process.env.FFPROBE_PATH || 'ffprobe', [
          ...inputOptions, '-show_entries',
          'stream=codec_type,width,height,duration,r_frame_rate,avg_frame_rate:stream_side_data=rotation:stream_disposition=attached_pic:format=duration',
          '-of', 'json', path,
        ], { encoding: 'utf8', windowsHide: true, signal, timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 128 * 1024 });
        return parseProbe(JSON.parse(stdout));
      }, signal);
    }
    return { ...this.info };
  }

  /** Build a physically bounded source so neither hosted nor local reads can request adjacent content. */
  async clip(start: number, end: number, signal?: AbortSignal): Promise<OpenAIVideoReader> {
    const info = await this.metadata(signal);
    if (!(start >= 0 && end > start && end <= info.duration_seconds)) {
      throw new VideoReadError('The selected range must be inside the video.');
    }

    if ((end - start) * info.source_fps < 1 - 1e-6) {
      throw new VideoReadError('Choose a longer interval that contains at least one video frame.');
    }

    const args = (path: string) => [
      '-ss', start.toFixed(6), '-i', path, '-t', (end - start).toFixed(6),
      '-map', '0:V:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
      '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-bf', '0', '-preset', 'veryfast', '-threads', '2', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4',
    ];
    const clip = await this.withInput(async path => {
      if (typeof this.source !== 'string') return decode(args(path), MAX_VIDEO_UPLOAD_BYTES, signal, 180_000);
      const target = join(dirname(path), 'selection.mp4');
      await run(process.env.FFMPEG_PATH || 'ffmpeg', [
        '-nostdin', '-threads', '1', '-filter_threads', '1', ...inputOptions, ...args(path), target,
      ], { windowsHide: true, signal, timeout: 600_000, killSignal: 'SIGKILL', maxBuffer: 65536 });
      return target;
    }, signal);
    const bounded = new OpenAIVideoReader(clip);
    await bounded.metadata(signal);
    return bounded;
  }

  /** A bounded visual pass. Each sample represents a distinct interval of the timeline. */
  async overview(detailed: boolean, signal?: AbortSignal) {
    const source = await this.metadata(signal);
    const duration = source.duration_seconds;
    const fps = Math.min(detailed ? 4 : 1, source.source_fps, 119 / duration);
    const scale = Math.min(1, 384 / Math.max(source.width, source.height));
    const size = {
      width: Math.max(1, Math.round(source.width * scale)),
      height: Math.max(1, Math.round(source.height * scale)),
    };

    const result = await this.read({
      type: 'video_read_call', id: 'overview', call_id: 'overview', status: 'completed',
      start_seconds: 0, end_seconds: duration, modalities: ['frames'], frames: { fps, size },
    }, signal);
    const frames = result.frames ?? [];
    const last = frames.at(-1);
    if (!last || last.timestamp_seconds + 1 / fps < duration - 0.001) {
      throw new VideoReadError('Could not sample the complete timeline.');
    }
    // Include the final frame even when a long interval would otherwise skip the ending.
    const tail = Math.max(0, duration - 1 / source.source_fps);
    if (tail - last.timestamp_seconds > 0.001) {
      const closing = await this.read({
        type: 'video_read_call', id: 'closing', call_id: 'closing', status: 'completed',
        start_seconds: tail, end_seconds: duration, modalities: ['frames'], frames: { fps: Math.min(1, source.source_fps), size },
      }, signal);
      if (closing.frames?.[0]) frames.push(closing.frames[0]);
    }

    return { duration, frames, fps };
  }

  async read(call: ResponseVideoReadCall, signal?: AbortSignal): Promise<ResponseVideoMediaInput> {
    const { start_seconds: start, end_seconds, modalities } = call;
    if (!Number.isFinite(start) || start === undefined || start < 0 || end_seconds === undefined
      || !Number.isFinite(end_seconds) || end_seconds <= start) {
      throw new VideoReadError('Choose a valid start and end time.');
    }
    if (!modalities?.length || !modalities.every(mode => mode === 'frames' || mode === 'audio')) {
      throw new VideoReadError('Request frames or audio.');
    }

    const source = await this.metadata(signal);
    const end = Math.min(end_seconds, source.duration_seconds);
    if (start >= end) throw new VideoReadError('Start time is outside the video.');

    const frames = modalities.includes('frames') ? call.frames : undefined;
    const audio = modalities.includes('audio') && source.has_audio;
    if (modalities.includes('frames') && !frames) throw new VideoReadError('Specify frame sampling options.');
    if (!frames && !audio) throw new VideoReadError('This video has no audio track.');

    return this.withInput(async path => {
      const output: ResponseVideoMediaInput = {};
      const seek = ['-ss', start.toFixed(6), '-i', path, '-map_metadata', '-1'];
      const segment = { start, end, signal, seek };

      if (audio) output.audio = await readAudio(segment);
      if (frames) {
        const budget = MAX_INLINE_BYTES - (output.audio?.audio_url.length ?? 0);
        output.frames = await readFrames(segment, frames, source, budget);
      }
      return output;
    }, signal);
  }

  private async withInput<T>(action: (path: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    try {
      const bytes = await this.bytes(signal);
      if (typeof bytes === 'string') {
        if ((await stat(bytes)).size > MAX_VIDEO_UPLOAD_BYTES || (await fileTypeFromFile(bytes))?.mime !== 'video/mp4') {
          throw new VideoReadError(INVALID_VIDEO);
        }
        return await action(bytes);
      }
      if (bytes.length > MAX_VIDEO_UPLOAD_BYTES || (await fileTypeFromBuffer(bytes))?.mime !== 'video/mp4') {
        throw new VideoReadError(INVALID_VIDEO);
      }

      const directory = await mkdtemp(join(tmpdir(), 'gaia-video-read-'));
      try {
        const path = join(directory, 'source.mp4');
        await writeFile(path, bytes, { mode: 0o600, flag: 'wx', signal });
        return await action(path);
      } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 3 });
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof VideoReadError) throw error;
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new VideoReadError(TOO_LARGE);
      if (code === 'ENOENT') throw new VideoReadError('Local video decoding is unavailable.');
      throw new VideoReadError('Could not read the MP4. Try a shorter interval or another video.');
    }
  }
}
