import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AppError } from '../../../../shared/types/errorTypes.js';

const run = promisify(execFile);
const formats = new Map([
  ['audio/mpeg', ['mp3', 'mp3']],
  ['audio/mp4', ['mov', 'm4a']],
  ['audio/wav', ['wav', 'wav']],
  ['audio/ogg', ['ogg', 'ogg']],
  ['audio/webm', ['matroska', 'webm']],
]);

type AudioUse = 'chat' | 'video-reference';

export function audioSource(path: string, mime: string, use: AudioUse = 'chat') {
  const format = use === 'video-reference' && mime === 'audio/flac'
    ? ['flac', 'flac']
    : formats.get(mime);
  if (!format) throw new AppError(415, 'Choose a WAV, MP3, M4A, Ogg or WebM recording.');
  const [demuxer, extension] = format;
  const args = ['-v', 'error', '-max_alloc', '134217728', '-protocol_whitelist', 'file', '-f', demuxer];
  if (demuxer === 'mov') args.push('-enable_drefs', '0', '-use_absolute_path', '0');
  return { extension, input: [...args, '-i', path] };
}

/** Measure decoded sample time. WebM recorders often omit duration and container metadata can lie. */
export async function inspectChatAudio(
  path: string, mime: string, maxSeconds: number, signal?: AbortSignal, use: AudioUse = 'chat',
) {
  const { extension, input } = audioSource(path, mime, use);
  const options = { signal, timeout: 120_000, windowsHide: true, maxBuffer: 512 * 1024, killSignal: 'SIGKILL' } as const;
  try {
    const probe = await run(process.env.FFPROBE_PATH || 'ffprobe', [
      ...input, '-show_entries', 'stream=codec_type:stream_disposition=attached_pic', '-of', 'json',
    ], options);
    const streams = JSON.parse(probe.stdout).streams as { codec_type: string; disposition?: { attached_pic?: number } }[];
    if (streams.filter(x => x.codec_type === 'audio').length !== 1 ||
        streams.some(x => x.codec_type === 'video' && !x.disposition?.attached_pic)) throw new Error('Expected just one audio track');

    const decoded = await run(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-nostdin', '-xerror', '-threads', '1', ...input, '-map', '0:a:0', '-af', 'asetpts=N/SR/TB',
      '-t', String(maxSeconds + 1), '-progress', 'pipe:1', '-f', 'null', '-',
    ], options);
    const duration = Number([...decoded.stdout.matchAll(/^out_time_us=(\d+)/gm)].at(-1)?.[1]) / 1e6;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('No audio samples');
    if (duration > maxSeconds) {
      throw new AppError(413, 'Recording exceeds the configured duration limit.', { code: 'audio_duration_exceeded' });
    }
    return { extension, duration };
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof AppError) throw cause;
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError(503, 'Audio inspection is unavailable.');
    throw new AppError(415, 'Choose a readable audio-only recording.', { code: 'unsupported_media_audio', cause: cause instanceof Error ? cause : undefined });
  }
}
