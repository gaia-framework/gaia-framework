import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import type { VoiceRecordingSegment, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { ContentMediaService } from '../../../../domain/ports/services/media/ContentMediaService.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import { encodeVoiceWav } from './VoiceWavEncoder.js';

export const DEFAULT_VOICE_SPOOL = path.join(os.tmpdir(), 'gaia-voice-recordings');

export interface VoiceSpoolManifest {
  session: VoiceSessionRecord;
  segment: VoiceRecordingSegment;
  finalize?: boolean
}

export async function writeVoiceSpoolManifest(directory: string, manifest: VoiceSpoolManifest): Promise<void> {
  await fs.writeFile(path.join(directory, 'manifest.pending'), JSON.stringify(manifest));

  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(path.join(directory, 'manifest.pending'), path.join(directory, 'manifest.json'));

      return;
    }
    catch (error) {
      // Windows readers/scanners can briefly deny replacement. Keep the prior
      // atomic manifest intact; permanent errors still fail archival explicitly.
      const code = (error as NodeJS.ErrnoException).code;

      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '') || attempt >= 3)
        throw error;

      await delay(25 * 2 ** attempt);
    }
  }
}

/** Reads only one bounded segment. Long calls remain a manifest of immutable media objects. */
export async function finalizeVoiceRecording(
  directory: string,
  manifest: VoiceSpoolManifest,
  media: ContentMediaService,
  sessions: VoiceSessionRepository,
  interrupted = false,
  signal?: AbortSignal
): Promise<VoiceRecordingSegment | undefined> {
  signal?.throwIfAborted();
  const { session, segment } = manifest;

  if (await discardDeletedRecording(directory, session.sessionId, sessions))
    return;

  const existing = (await sessions.recordings(session.sessionId, session.userId)).find(item => item.id === segment.id);

  if (existing?.mediaId) {
    await removeVoiceSpool(directory);

    return existing;
  }
  // Degradation may have reached the database after the last successful manifest write.
  if (existing?.status === 'partial') {
    segment.status = 'partial';
    const known = new Set(segment.gaps.map(gap => JSON.stringify(gap)));
    segment.gaps.push(...existing.gaps.filter(gap => !known.has(JSON.stringify(gap))));
  }

  const { wav, samples } = await encodeVoiceWav(directory, segment.channels);
  signal?.throwIfAborted();

  if (await discardDeletedRecording(directory, session.sessionId, sessions))
    return;

  if (samples && !segment.mediaId) {
    const stored = await media.storeBinaryMedia({ type: 'audio', data: wav, mimeType: 'audio/wav' }, {
      userId: session.userId,
      conversationId: session.conversationId,
      scope: `voice/${session.sessionId}/${segment.id}`,
      origin: 'realtime_audio',
      listed: false,
      requiresReference: true,
      abortSignal: signal,
    });
    segment.mediaId = stored.mediaId;

    await writeVoiceSpoolManifest(directory, manifest);
  }

  // A deletion during upload leaves pending media eligible for normal orphan cleanup.
  if (await discardDeletedRecording(directory, session.sessionId, sessions))
    return;

  if (interrupted) {
    segment.endMs = segment.startMs + samples / 24;
    segment.gaps.push({
      startMs: segment.endMs,
      endMs: segment.endMs,
      track: 'output',
      reason: 'interrupted_finalization'
    });
  }

  segment.status = interrupted || segment.status === 'partial' ? 'partial' : 'available';

  await sessions.saveRecording(session, segment);
  await removeVoiceSpool(directory);

  return segment;
}

async function discardDeletedRecording(
  directory: string,
  sessionId: string,
  sessions: VoiceSessionRepository
): Promise<boolean> {
  if (!await sessions.wasDeleted(sessionId))
    return false;

  await removeVoiceSpool(directory);

  return true;
}

export async function removeVoiceSpool(directory: string): Promise<void> {
  // Only known leaf files are removed. Never follow a directory or manifest-supplied path.
  for (const name of ['input.pcm', 'output.pcm', 'manifest.json', 'manifest.pending'])
    await fs.rm(path.join(directory, name), { force: true });

  await fs.rmdir(directory);
}
