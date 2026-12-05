import { spawn } from 'node:child_process';
import { SpeechRecognitionError } from '../../../domain/errors/SpeechRecognitionError.js';
import { transcriptionRejection } from '../../../domain/services/media/TranscriptionPolicy.js';
import { normalizeTranscriptionFailure, transcriptionFailure } from '../../ai/speech/stt/TranscriptionHttp.js';

const MAX_PCM_BYTES = 600 * 24_000 * 2;
let activeDecoders = 0;

/** Decode to bounded raw PCM, then write a finite RIFF header (pipe WAV headers have unknown lengths). */
export async function decodeTranscriptionWav(audio: Buffer, abortSignal: AbortSignal): Promise<Buffer> {
  if (!audio.length || audio.length > 262_144_000) throw transcriptionRejection('Invalid audio upload size.');
  if (activeDecoders >= 2) {
    throw new SpeechRecognitionError({
      code: 'speech_audio_converters_busy',
      category: 'provider_unavailable',
      message: 'Audio converters are busy. Try again shortly.',
      retryable: true,
      statusCode: 503,
    });
  }

  const signal = AbortSignal.any([abortSignal, AbortSignal.timeout(30_000)]);
  if (signal.aborted) throw normalizeTranscriptionFailure(signal.reason, signal);
  activeDecoders++;
  try {
    const pcm = await collectPcm(audio, signal);
    return pcmToWav(pcm);
  } finally { activeDecoders--; }
}

function collectPcm(audio: Buffer, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const process = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-max_alloc', '67108864', '-protocol_whitelist', 'pipe',
      '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-ac', '1', '-ar', '24000',
      '-threads', '1', '-t', '600.1', '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1'],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const chunks: Buffer[] = []; let size = 0; let failure: Error | undefined;
    const stop = (error: Error) => { failure ??= error; process.kill(); };
    const abort = () => stop(normalizeTranscriptionFailure(signal.reason, signal));
    signal.addEventListener('abort', abort, { once: true });
    process.on('error', () => stop(transcriptionFailure(503)));
    process.stdin.on('error', () => { /* Exit status or signal decides the sanitized failure. */ });
    process.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_PCM_BYTES) stop(transcriptionRejection('Audio conversion supports recordings up to ten minutes.'));
      else chunks.push(chunk);
    });
    process.once('close', code => {
      signal.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (code !== 0 || !size || size % 2) reject(transcriptionRejection('Audio could not be decoded into supported PCM.'));
      else resolve(Buffer.concat(chunks, size));
    });
    if (signal.aborted) abort();
    else process.stdin.end(audio);
  });
}

export function pcmToWav(pcm: Buffer): Buffer {
  if (!pcm.length || pcm.length % 2 || pcm.length > MAX_PCM_BYTES) throw transcriptionRejection('Invalid PCM audio length.');
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(pcm.length + 36, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24000, 24); header.writeUInt32LE(48000, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
