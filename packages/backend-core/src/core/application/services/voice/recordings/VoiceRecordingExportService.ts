import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { MediaRepository } from '../../../../domain/ports/repositories/media/MediaRepository.js';
import type { ObjectStorageService } from '../../../../domain/ports/services/storage/ObjectStorageService.js';
import type { VoiceRecordingSegment } from '../../../../domain/models/voice/VoiceSession.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

export interface VoiceRecordingExport {
  fileName: string;
  manifest: {
    version: 1;
    sessionId: string;
    conversationId: string;
    createdAt: string;
    snapshot: true;
    timing: 'epoch_relative';
    outputProvenance: 'generated';
    playback: 'recorded_intervals_only';
    complete: boolean;
    recordings: Array<VoiceRecordingSegment & { file?: string }>;
  };
  read(segment: VoiceRecordingSegment): Promise<Buffer>;
  release(): void;
}

/** Immutable export snapshot of GAIA-owned segments; reads one bounded media object at a time. */
@injectable()
export class VoiceRecordingExportService {
  private readonly readers = new Set<string>();

  constructor(
    @inject(CoreTypes.VoiceSessionRepository) private readonly sessions: VoiceSessionRepository,
    @inject(CoreTypes.MediaRepository) private readonly media: MediaRepository,
    @inject(CoreTypes.ObjectStorageService) private readonly storage: ObjectStorageService
  ) {}

  async open(
    sessionId: string,
    userId: string,
    kind: 'assistant' | 'full_call',
    signal: AbortSignal
  ): Promise<VoiceRecordingExport> {
    const session = await this.sessions.find(sessionId, userId);

    if (!session)
      throw new AppError(404, 'Voice session not found.');
    if (this.readers.has(userId) || this.readers.size >= 4)
      throw new AppError(429, 'A recording export is already in progress.');

    this.readers.add(userId);

    try {
      signal.throwIfAborted();
      const segments = (await this.sessions.recordings(sessionId, userId)).filter(item => item.kind === kind)
        .sort((a, b) => a.epoch - b.epoch || a.index - b.index || a.id.localeCompare(b.id));

      if (!segments.length)
        throw new AppError(404, 'No recordings are available for this selection.');
      if (segments.length > 10_000)
        throw new AppError(413, 'This recording exceeds the export segment limit.');

      const recordings = segments.map((segment, index) => ({
        ...segment,
        file: segment.mediaId
          && ['available', 'partial'].includes(segment.status) ? `audio/${String(index + 1).padStart(5, '0')}-epoch-${segment.epoch}.wav` : undefined
      }));

      if (Buffer.byteLength(JSON.stringify(recordings)) > 4_194_304)
        throw new AppError(413, 'This recording exceeds the export metadata limit.');

      let released = false;

      return {
        fileName: `gaia-voice-${sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}-${kind}.zip`,
        manifest: {
          version: 1,
          sessionId,
          conversationId: session.conversationId,
          createdAt: new Date().toISOString(),
          snapshot: true,
          timing: 'epoch_relative',
          outputProvenance: 'generated',
          playback: 'recorded_intervals_only',
          complete: session.status === 'closed'
            && recordings.every(item => !item.sourceOnly && item.status === 'available'
              && item.gaps.length === 0
              && item.file),
          recordings
        },
        read: segment => this.read(sessionId, userId, segment, signal),
        release: () => {
          if (!released) {
            released = true;
            this.readers.delete(userId);
          }
        },
      };
    } catch (error) {
      this.readers.delete(userId);

      throw error;
    }
  }

  private async read(
    sessionId: string,
    userId: string,
    segment: VoiceRecordingSegment,
    signal: AbortSignal
  ): Promise<Buffer> {
    signal.throwIfAborted();

    if (!await this.sessions.find(sessionId, userId))
      throw new AppError(404, 'Voice session not found.');

    const media = segment.mediaId && await this.media.findByIdForUser(segment.mediaId, userId);
    const maximum = 5_760_044;

    if (!media || media.status !== 'ready' || media.type !== 'audio' || media.mimeType !== 'audio/wav'
      || media.origin !== 'realtime_audio' || media.fileSize < 44 || media.fileSize > maximum) {
      throw new AppError(503, 'A recording segment is unavailable. Refresh before exporting again.');
    }

    const bytes = await this.storage.getObject({ key: media.key, bucket: media.bucket }, {
      maxBytes: maximum,
      abortSignal: AbortSignal.any([signal, AbortSignal.timeout(30_000)])
    });
    signal.throwIfAborted();

    if (bytes.length !== media.fileSize || bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF'
      || bytes.toString('ascii', 8, 16) !== 'WAVEfmt ' || bytes.readUInt16LE(22) !== segment.channels
      || bytes.readUInt32LE(24) !== segment.sampleRate || bytes.readUInt32LE(40) !== bytes.length - 44) {
      throw new AppError(503, 'A recording segment failed validation.');
    }

    return bytes;
  }
}
