import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileTypeFromBuffer } from 'file-type';
import type { GenerateVideoParams } from '../../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import {
  isOmniVideoModel,
  throwIfVideoAborted,
  VideoGenerationFailure,
} from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import { OMNI_VIDEO_LIMIT } from './OmniVideoProtocol.js';

type VideoFileOperations = Pick<typeof import('node:fs/promises'), 'mkdtemp' | 'writeFile' | 'rm'>;

const nativeFiles: VideoFileOperations = { mkdtemp, writeFile, rm };

interface VideoProbeInfo {
  format?: { duration?: string };
  streams?: Array<{
    codec_type?: string;
    width?: number;
    height?: number;
    avg_frame_rate?: string;
    duration?: string;
    nb_read_packets?: string;
  }>;
}

type VideoStreamProbe = NonNullable<VideoProbeInfo['streams']>[number];

export async function ensureOmniValidationReady(
  signal?: AbortSignal,
  executable = process.env.FFPROBE_PATH || 'ffprobe',
): Promise<void> {
  throwIfVideoAborted(signal);

  try {
    const { stdout } = await promisify(execFile)(executable, ['-version'], {
      timeout: 5000,
      maxBuffer: 64 * 1024,
      signal,
      windowsHide: true,
    });

    if (!stdout.startsWith('ffprobe version ')) {
      throw new Error('Unexpected probe executable');
    }
  } catch {
    throwIfVideoAborted(signal);

    throw new VideoGenerationFailure(
      'video_validation_unavailable',
      503,
      'Video validation requires an available ffprobe executable on this server.',
    );
  }
}

export function validateOmniMetadata(info: VideoProbeInfo, params: GenerateVideoParams): void {
  const streams = info.streams?.filter((stream) => stream.codec_type === 'video') ?? [];
  const video = streams[0];

  if (streams.length !== 1) {
    throw invalidMp4();
  }

  validateVideoTiming(video, info.format?.duration, params.model && isOmniVideoModel(params.model) ? 15 : 10);
  validateVideoGeometry(video, params);
}

function validateVideoTiming(video: VideoStreamProbe, formatDuration: string | undefined, maxDuration: number): void {
  const duration = Number(video.duration ?? formatDuration);
  const [numerator, denominator] = (video.avg_frame_rate ?? '').split('/').map(Number);
  const rate = numerator / denominator;
  const packets = Number(video.nb_read_packets);

  if (
    !Number.isFinite(duration) ||
    duration < 2.8 ||
    duration > maxDuration + 0.2 ||
    !Number.isFinite(rate) ||
    Math.abs(rate - 24) > 0.5 ||
    !Number.isFinite(packets) ||
    packets <= 0
  ) {
    throw invalidMp4();
  }
}

function validateVideoGeometry(video: VideoStreamProbe, params: GenerateVideoParams): void {
  if (params.resolution === '480p' || params.resolution === '1440p') throw invalidMp4();
  const shortEdge = { '360p': 360, '720p': 720, '1080p': 1080, '4k': 2160 }[
    params.resolution ?? '720p'
  ];
  const ratio = params.aspectRatio === '9:16' ? 9 / 16 : 16 / 9;

  if (
    !video.width ||
    !video.height ||
    Math.min(video.width, video.height) !== shortEdge ||
    Math.abs(video.width / video.height - ratio) > 0.03
  ) {
    throw invalidMp4();
  }
}

function invalidMp4(): VideoGenerationFailure {
  return new VideoGenerationFailure(
    'video_invalid_output',
    502,
    'The video provider returned invalid MP4 output.',
    true,
  );
}

export async function validateOmniBytes(
  bytes: Uint8Array,
  params: GenerateVideoParams,
  files: VideoFileOperations = nativeFiles,
  maximumBytes = OMNI_VIDEO_LIMIT,
): Promise<void> {
  await validateMp4Container(bytes, maximumBytes);
  const directory = await createProbeDirectory(files);

  let failure: VideoGenerationFailure | undefined;

  try {
    const path = join(directory, 'video.mp4');

    await stageVideo(files, path, bytes, params.abortSignal);
    const { stdout } = await promisify(execFile)(
      process.env.FFPROBE_PATH || 'ffprobe',
      ['-v', 'error', '-count_packets', '-show_streams', '-show_format', '-of', 'json', path],
      { timeout: 15_000, maxBuffer: 1024 * 1024, signal: params.abortSignal, windowsHide: true },
    );

    validateOmniMetadata(JSON.parse(stdout) as VideoProbeInfo, params);
  } catch (error) {
    failure = normalizeProbeFailure(error, params.abortSignal);
  } finally {
    try {
      await files.rm(directory, { recursive: true, force: true });
    } catch {
      // Preserve an earlier classified failure instead of masking it with cleanup diagnostics.
      failure ??= validationUnavailable();
    }
  }

  if (failure) {
    throw failure;
  }
}

async function validateMp4Container(bytes: Uint8Array, maximumBytes: number): Promise<void> {
  if (!bytes.length || bytes.length > maximumBytes) {
    throw invalidMp4();
  }

  const type = await fileTypeFromBuffer(bytes).catch(() => undefined);

  if (type?.mime !== 'video/mp4') {
    throw invalidMp4();
  }
}

async function stageVideo(
  files: VideoFileOperations,
  path: string,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  try {
    await files.writeFile(path, bytes, { signal });
  } catch {
    throwIfVideoAborted(signal, true);

    // Staging is a local filesystem operation, not evidence of malformed provider bytes.
    throw validationUnavailable();
  }
}

async function createProbeDirectory(files: VideoFileOperations): Promise<string> {
  try {
    return await files.mkdtemp(join(tmpdir(), 'gaia-omni-'));
  } catch {
    throw validationUnavailable();
  }
}

function validationUnavailable(): VideoGenerationFailure {
  return new VideoGenerationFailure(
    'video_validation_unavailable',
    503,
    'Video generation completed but local validation is unavailable; do not repeat generation automatically.',
    true,
  );
}

function normalizeProbeFailure(error: unknown, signal?: AbortSignal): VideoGenerationFailure {
  if (signal?.aborted) {
    const timedOut = signal.reason?.name === 'TimeoutError';

    return new VideoGenerationFailure(
      timedOut ? 'video_timeout' : 'video_cancelled',
      timedOut ? 504 : 499,
      'Video generation stopped; its provider outcome is uncertain.',
      true,
    );
  }

  if (error instanceof VideoGenerationFailure) {
    return error;
  }

  if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
    return new VideoGenerationFailure(
      'video_validation_unavailable',
      503,
      'Video validation requires ffprobe on this server.',
      true,
    );
  }

  return invalidMp4();
}
