import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { META_VIDEO_REFERENCE_LIMITS } from '../../../../domain/models/videos/MetaVideoModels.js';
import {
  inlineReferenceBytes,
  type ResolvedVideoReference,
  throwIfVideoAborted,
  VideoGenerationFailure,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';

function audioTooLarge() {
  return new VideoGenerationFailure('video_reference_limit', 413, 'The prepared references exceed 128 MiB. Choose smaller clips.');
}

// Muse accepts Ogg but not WebM. Remux browser recordings without re-encoding their audio.
async function toOgg(input: Uint8Array, maximum: number, signal: AbortSignal): Promise<Buffer> {
  const task = promisify(execFile)(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-v', 'error', '-xerror', '-nostdin', '-max_alloc', '67108864',
    '-protocol_whitelist', 'pipe', '-f', 'webm', '-i', 'pipe:0',
    '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
    '-c:a', 'copy', '-f', 'ogg', 'pipe:1',
  ], { encoding: 'buffer', maxBuffer: maximum, windowsHide: true, timeout: 30_000, killSignal: 'SIGKILL', signal });

  // ffmpeg may stop reading before the entire recording has been written.
  task.child.stdin?.on('error', () => undefined).end(input);

  try {
    const { stdout } = await task;
    const header = stdout.subarray(0, 64);

    if (header.includes('OpusHead') || header.includes('vorbis')) return stdout;
  } catch (error) {
    throwIfVideoAborted(signal);
    const code = (error as NodeJS.ErrnoException).code;

    if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw audioTooLarge();
    if (code === 'ENOENT') {
      throw new VideoGenerationFailure('video_validation_unavailable', 503, 'WebM audio references require ffmpeg on this server.');
    }
  }

  throw new VideoGenerationFailure('invalid_video_options', 422, 'Use a WebM recording with Opus or Vorbis audio, or choose WAV or MP3.');
}

export async function prepareMetaAudio(references: ResolvedVideoReference[], remaining: number, signal: AbortSignal) {
  const clips: Array<{ bytes: Uint8Array; mimeType: string }> = [];
  let available = Math.min(remaining, META_VIDEO_REFERENCE_LIMITS.maxAudioBytes);

  for (const reference of references) {
    throwIfVideoAborted(signal);
    if (available <= 0) throw audioTooLarge();

    const input = inlineReferenceBytes(reference);
    const webm = reference.mimeType === 'audio/webm';
    const bytes = webm ? await toOgg(input, available, signal) : input;

    available -= bytes.byteLength;
    if (available < 0) throw audioTooLarge();
    clips.push({ bytes, mimeType: webm ? 'audio/ogg' : reference.mimeType });
  }

  return clips;
}
