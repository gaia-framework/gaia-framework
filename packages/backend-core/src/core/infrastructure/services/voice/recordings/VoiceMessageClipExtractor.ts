import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { VoiceClipExtractor } from '../../../../domain/ports/speech/VoiceClipExtractor.js';
import type { VoiceMessageClip } from '../../../../domain/models/voice/VoiceMessageClip.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { MediaRepository } from '../../../../domain/ports/repositories/media/MediaRepository.js';
import type { ContentMediaService } from '../../../../domain/ports/services/media/ContentMediaService.js';
import type { ObjectStorageService } from '../../../../domain/ports/services/storage/ObjectStorageService.js';
import type { VoiceSpoolBudget } from './VoiceSpoolBudget.js';
import { settleVoiceClipTail } from '../../../../domain/services/voice/VoiceClipTail.js';

const MAX_CLIP_BYTES = 24_000 * 2 * 300;

/** Extracts one source segment at a time. No concatenated long-call PCM is retained in memory. */
export class VoiceMessageClipExtractor implements VoiceClipExtractor {
  constructor(
    private readonly sessions: VoiceSessionRepository,
    private readonly media: MediaRepository,
    private readonly storage: ObjectStorageService,
    private readonly content: ContentMediaService,
    private readonly spool: VoiceSpoolBudget
  ) {}

  async extract(
    session: VoiceSessionRecord,
    clip: VoiceMessageClip,
    signal: AbortSignal
  ): Promise<VoiceMessageClip & { mediaId: string }> {
    signal.throwIfAborted();
    const length = (clip.endSample - clip.startSample) * 2;

    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_CLIP_BYTES)
      throw new Error('Voice message exceeds clip capacity');

    await this.spool.initialize();

    this.spool.reserve(length + 44);
    let directory: string | undefined;

    try {
      directory = await fs.mkdtemp(path.join(this.spool.root, 'clip-'));

      await fs.writeFile(
        path.join(directory, 'clip-manifest.json'),
        JSON.stringify({
          session,
          clipId: clip.id,
          entryId: clip.entryId,
          revision: clip.revision
        })
      );

      const file = path.join(directory, 'message.wav');
      const handle = await fs.open(file, 'wx+');

      try {
        // Sparse gaps remain silence and are explicitly reported in clip coverage, never claimed as speech.
        await handle.truncate(44 + length);
        await handle.writeFile(wavHeader(length));

        const recordings = await this.sessions.recordings(session.sessionId, session.userId);

        signal.throwIfAborted();

        const segments = [...new Set(clip.sources.map(source => source.segmentId))].map(segmentId => {
          const segment = recordings.find(item => item.id === segmentId && item.epoch === clip.epoch);

          if (!segment?.mediaId || segment.timing !== 'provider_timestamp' || segment.channels !== 1)
            throw new Error('Timed archive is unavailable');

          return { id: segmentId, mediaId: segment.mediaId };
        });
        const mediaIds = [...new Set(segments.map(segment => segment.mediaId))];
        const archives = new Map((mediaIds.length
          ? await this.media.findByIdsForUser(mediaIds, session.userId) : []).map(media => [media.id, media]));

        // Batch metadata only; keep audio downloads and writes bounded to one segment.
        for (const segment of segments) {
          signal.throwIfAborted();
          const segmentId = segment.id;
          const media = archives.get(segment.mediaId);

          if (!media || media.status !== 'ready')
            throw new Error('Timed archive media is unavailable');

          const wav = await this.storage.getObject({ bucket: media.bucket, key: media.key }, { maxBytes: 2_880_044, abortSignal: signal });
          const pcm = readMonoVoiceWav(wav);

          for (const source of clip.sources.filter(item => item.segmentId === segmentId)) {
            const from = source.offsetSamples * 2;
            const bytes = (source.endSample - source.startSample) * 2;

            if (from < 0 || from + bytes > pcm.byteLength)
              throw new Error('Timed archive does not cover the requested samples');

            let offset = 0;

            while (offset < bytes) {
              const result = await handle.write(pcm, from + offset, bytes - offset, 44 + (source.startSample - clip.startSample) * 2 + offset);

              if (!result.bytesWritten)
                throw new Error('Clip spool write failed');

              offset += result.bytesWritten;
            }
          }
        }
      } finally {
        await handle.close();
      }

      signal.throwIfAborted();
      const wav = await fs.readFile(file);
      const refined = settleVoiceClipTail(clip, readMonoVoiceWav(wav));
      const refinedBytes = (refined.endSample - refined.startSample) * 2;
      wavHeader(refinedBytes).copy(wav);
      const fingerprint = createHash('sha256').update(JSON.stringify([refined.id, refined.revision, refined.sources, refined.gaps])).digest('hex');
      const stored = await this.content.storeBinaryMedia({ type: 'audio', data: wav.subarray(0, 44 + refinedBytes), mimeType: 'audio/wav' }, {
        userId: session.userId,
        conversationId: session.conversationId,
        scope: `voice/${session.sessionId}/clip/${fingerprint}`,
        origin: 'realtime_audio',
        listed: false,
        requiresReference: true,
        abortSignal: signal,
      });

      if (!stored.mediaId)
        throw new Error('Voice clip has no durable media identity');

      return { ...refined, mediaId: stored.mediaId };
    } finally {
      if (directory) {
        await fs.rm(path.join(directory, 'message.wav'), { force: true });
        await fs.rm(path.join(directory, 'clip-manifest.json'), { force: true });
        await fs.rmdir(directory);
      }

      this.spool.release(length + 44);
    }
  }
}

export function wavHeader(dataLength: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(dataLength + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24000, 24);
  header.writeUInt32LE(48000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataLength, 40);

  return header;
}

export function readMonoVoiceWav(wav: Buffer): Buffer {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE'
    || wav.readUInt32LE(4) + 8 !== wav.length)
    throw new Error('Invalid archive WAV');

  let format = false;
  let pcm: Buffer | undefined;

  for (let cursor = 12; cursor + 8 <= wav.length;) {
    const size = wav.readUInt32LE(cursor + 4);
    const end = cursor + 8 + size;

    if (end > wav.length)
      throw new Error('Truncated archive WAV');

    const kind = wav.toString('ascii', cursor, cursor + 4);

    if (kind === 'fmt ')
      format = size >= 16 && wav.readUInt16LE(cursor + 8) === 1
        && wav.readUInt16LE(cursor + 10) === 1
        && wav.readUInt32LE(cursor + 12) === 24000 && wav.readUInt16LE(cursor + 20) === 2 && wav.readUInt16LE(cursor + 22) === 16;

    if (kind === 'data') {
      if (pcm || size % 2)
        throw new Error('Invalid archive PCM');

      pcm = wav.subarray(cursor + 8, end);
    }

    cursor = end + size % 2;
  }

  if (!format || !pcm)
    throw new Error('Archive must be mono PCM16LE at 24 kHz');

  return pcm;
}
