import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { META_VIDEO_ASPECT_RATIOS, META_VIDEO_REFERENCE_LIMITS } from '../../../../domain/models/videos/MetaVideoModels.js';
import {
  inlineReferenceBytes,
  type ResolvedVideoReference,
  throwIfVideoAborted,
  VideoGenerationFailure,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';

export type MetaVideoRatio = typeof META_VIDEO_ASPECT_RATIOS[number];

export interface MetaClip {
  bytes: Uint8Array;
  mimeType: string;
  ratio: MetaVideoRatio;
  frames: number;
  hasAudio: boolean;
}

interface Stream {
  index: number;
  codec_type: string;
  width: number;
  height: number;
  duration?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  nb_read_packets?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: Array<{ rotation?: number }>;
  tags?: { rotate?: string };
}

const dimensions: Record<MetaVideoRatio, [number, number]> = {
  '16:9': [1280, 720],
  '9:16': [720, 1280],
  '4:3': [960, 720],
  '3:4': [720, 960],
  '1:1': [720, 720],
  '21:9': [1680, 720],
};
const maxInlineClip = 50 * 1024 ** 2;
const run = promisify(execFile);

// Only parse local MP4/MOV bytes. Disable both network protocols and MOV external references.
const movInput = [
  '-v', 'error', '-max_alloc', '134217728', '-protocol_whitelist', 'file',
  '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0',
];

function invalidClip() {
  return new VideoGenerationFailure('invalid_video_options', 422, 'Use a readable MP4 or MOV between 4 and 30 seconds long.');
}

function is24fps(rate?: string) {
  const [numerator, denominator] = (rate ?? '').split('/').map(Number);
  return denominator > 0 && numerator / denominator === 24;
}

async function probe(path: string, signal: AbortSignal) {
  const { stdout } = await run(process.env.FFPROBE_PATH || 'ffprobe', [
    ...movInput, '-count_packets', '-show_entries',
    'stream=index,codec_type,width,height,duration,avg_frame_rate,r_frame_rate,nb_read_packets:stream_disposition=attached_pic:stream_tags=rotate:stream_side_data=rotation',
    '-of', 'json', path,
  ], { signal, timeout: 15_000, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 64 * 1024 });

  const { streams = [] }: { streams?: Stream[] } = JSON.parse(stdout);
  const video = streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  if (!video || !video.width || !video.height || video.width * video.height > 8192 * 4320) throw invalidClip();

  const frames = Number(video.nb_read_packets);
  const duration = Number(video.duration);
  const { minVideoSeconds, maxClipSeconds } = META_VIDEO_REFERENCE_LIMITS;

  if (!Number.isSafeInteger(frames) || frames < 1 || !(duration >= minVideoSeconds && duration <= maxClipSeconds)) {
    throw invalidClip();
  }

  const rotation = video.side_data_list?.find(entry => entry.rotation !== undefined)?.rotation ?? Number(video.tags?.rotate ?? 0);
  const hasAudio = streams.some(stream => stream.codec_type === 'audio');
  const exactRate = is24fps(video.avg_frame_rate) && is24fps(video.r_frame_rate) && Math.abs(frames - duration * 24) < 0.001;

  return { video, frames, duration, rotation, hasAudio, exactRate };
}

type Metadata = Awaited<ReturnType<typeof probe>>;

function closestRatio({ video, rotation }: Metadata) {
  const ratio = rotation % 180 === 0 ? video.width / video.height : video.height / video.width;
  const difference = (candidate: MetaVideoRatio) => {
    const [width, height] = dimensions[candidate];
    return Math.abs(Math.log(ratio / (width / height)));
  };

  return META_VIDEO_ASPECT_RATIOS.reduce((best, candidate) => difference(candidate) < difference(best) ? candidate : best);
}

function matches(info: Metadata, ratio: MetaVideoRatio) {
  const [width, height] = dimensions[ratio];
  return info.exactRate && info.rotation === 0 && info.video.width === width && info.video.height === height;
}

async function convert(path: string, output: string, info: Metadata, ratio: MetaVideoRatio, signal: AbortSignal) {
  const [width, height] = dimensions[ratio];
  const filters = [
    'fps=24',
    'scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease:force_divisible_by=2',
    'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2',
    'setsar=1',
  ];

  await run(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-nostdin', ...movInput, '-threads', '2', '-i', path,
    '-map', '0:' + info.video.index, '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', filters.join(','), '-t', String(info.duration), '-c:v', 'libx264', '-threads', '2',
    '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', '18', '-maxrate', '10M', '-bufsize', '10M',
    '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-ar', '48000', '-fs', String(maxInlineClip), output,
  ], { signal, timeout: 90_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024, windowsHide: true });

  if ((await stat(output)).size > maxInlineClip) throw invalidClip();
  const converted = await probe(output, signal);
  if (!matches(converted, ratio) || Math.abs(converted.frames - info.duration * 24) > 1) throw invalidClip();

  const bytes = await readFile(output, { signal });
  return { bytes, mimeType: 'video/mp4', ratio, frames: converted.frames, hasAudio: converted.hasAudio };
}

export async function normalizeMetaClip(
  reference: ResolvedVideoReference,
  signal: AbortSignal,
  requestedRatio?: MetaVideoRatio,
): Promise<MetaClip> {
  throwIfVideoAborted(signal);
  const bytes = inlineReferenceBytes(reference);
  let directory: string | undefined;

  try {
    directory = await mkdtemp(join(tmpdir(), 'gaia-muse-video-'));
    const path = join(directory, 'source');
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx', signal });

    const info = await probe(path, signal);
    const ratio = requestedRatio ?? closestRatio(info);
    if (bytes.byteLength <= maxInlineClip && matches(info, ratio)) {
      return { bytes, mimeType: reference.mimeType, ratio, frames: info.frames, hasAudio: info.hasAudio };
    }

    return await convert(path, join(directory, 'normalized.mp4'), info, ratio, signal);
  } catch (error) {
    throwIfVideoAborted(signal);

    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new VideoGenerationFailure('video_validation_unavailable', 503, 'Muse Video references require ffprobe and ffmpeg on this server.');
    }
    throw invalidClip();
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
