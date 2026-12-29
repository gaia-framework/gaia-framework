import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { inject, injectable, unmanaged } from 'inversify';
import CoreTypes from '../../../di/types.js';
import type { VoiceRecordingService, VoiceRecordingUpdate } from '../../../../domain/ports/speech/VoiceRecordingService.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { ContentMediaService } from '../../../../domain/ports/services/media/ContentMediaService.js';
import type { ConfigService } from '@gaia-framework/config';
import { VoiceRecordingWriter } from './VoiceRecordingWriter.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DEFAULT_VOICE_SPOOL, finalizeVoiceRecording, removeVoiceSpool, type VoiceSpoolManifest } from './VoiceRecordingFinalizer.js';
import { VoiceSpoolBudget } from './VoiceSpoolBudget.js';

@injectable()
export class GaiaVoiceRecordingService implements VoiceRecordingService {
  private readonly spool: VoiceSpoolBudget;
  private readonly activeRecorders = new Set<string>();
  private readonly finalizers = new Set<Promise<void>>();
  private readonly finalizationAbort = new AbortController();
  private recoveryCursor = '';
  private clipRecoveryCursor = '';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.ContentMediaService) private readonly media: ContentMediaService,
    @inject(CoreTypes.VoiceSessionRepository) private readonly sessions: VoiceSessionRepository,
    @unmanaged() spool?: VoiceSpoolBudget
  ) {
    this.spool = spool ?? new VoiceSpoolBudget(
      config.getOptionalString('ai.speech.live.recordingSpoolDirectory') ?? DEFAULT_VOICE_SPOOL,
      config.getOptionalNumber('ai.speech.live.recordingTotalSpoolBytes') ?? 268_435_456
    );
  }

  create(session: VoiceSessionRecord, changed: (update: VoiceRecordingUpdate) => void) {
    const storageEnabled = this.config.getOptionalBoolean('objectStorage.enabled') ?? false;
    const identity = this.recordingIdentity(session);
    this.activeRecorders.add(identity);
    const writer = new VoiceRecordingWriter(session, {
      assistantEnabled: storageEnabled,
      fullCallAllowed: storageEnabled
        && (this.config.getOptionalBoolean('ai.speech.live.fullCallRecordingEnabled') ?? false),
      segmentMs: this.config.getOptionalNumber('ai.speech.live.recordingSegmentMs') ?? 60_000,
      maxPendingBytes: this.config.getOptionalNumber('ai.speech.live.recordingSpoolBytes') ?? 16_777_216,
      spoolDirectory: this.spool.root,
      spoolBudget: this.spool,
      signal: this.finalizationAbort.signal,
    }, this.media, this.sessions, changed);

    return {
      append: writer.append.bind(writer),
      setFullCallEnabled: writer.setFullCallEnabled.bind(writer),
      close: (atMs: number) => {
        const pending = writer.close(atMs).finally(() => {
          this.activeRecorders.delete(identity);
          this.finalizers.delete(pending);
        });
        this.finalizers.add(pending);

        return pending;
      },
    };
  }

  private recordingIdentity(session: VoiceSessionRecord): string {
    return `${session.sessionId}:${session.epoch}:${session.generation}`;
  }

  async drain(signal: AbortSignal): Promise<void> {
    const abort = () => this.finalizationAbort.abort(signal.reason);

    signal.addEventListener('abort', abort, { once: true });

    try {
      if (signal.aborted)
        abort();

      await Promise.allSettled([...this.finalizers]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  async recover(now: number, signal?: AbortSignal): Promise<{ recovered: number; failed: number }> {
    await this.spool.initialize();

    let recovered = 0;
    let failed = 0;
    const entries = (await fs.readdir(this.spool.root, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && entry.name.startsWith('segment-'))
      .sort((a, b) => compareOrdinalStrings(a.name, b.name));
    const afterCursor = entries.findIndex(entry => entry.name > this.recoveryCursor);
    const start = afterCursor < 0 ? 0 : afterCursor;
    const batch = entries.slice(start, start + 1_000);

    for (const entry of batch) {
      signal?.throwIfAborted();
      this.recoveryCursor = entry.name;
      const directory = path.join(this.spool.root, entry.name);

      try {
        const file = path.join(directory, 'manifest.json');
        const stat = await fs.lstat(file);

        if (!stat.isFile() || stat.size > 65_536)
          throw new Error('Invalid spool manifest');

        const manifest = JSON.parse(await fs.readFile(file, 'utf8')) as VoiceSpoolManifest;

        if (!manifest.session?.sessionId || !manifest.segment?.id || ![1, 2].includes(manifest.segment.channels)
          || manifest.segment.sessionId !== manifest.session.sessionId || manifest.segment.epoch !== manifest.session.epoch)
          throw new Error('Invalid spool identity');
        // End Call releases the database lease before encoding/uploads finish. Never race our own writer.
        if (this.activeRecorders.has(this.recordingIdentity(manifest.session)))
          continue;

        const current = await this.sessions.find(manifest.session.sessionId, manifest.session.userId);

        // A missing row is not proof of deletion: another deployment or disposable
        // acceptance database may share this machine. Retention must establish ownership.
        if (!current) {
          if (await this.sessions.wasDeleted(manifest.session.sessionId)) {
            const bytes = await this.trackBytes(directory);

            await removeVoiceSpool(directory);

            this.spool.release(bytes);
            recovered++;
          }

          continue;
        }

        if (current && current.generation === manifest.session.generation && current.leaseExpiresAt > now)
          continue;
        if (current.mediaGeneration !== undefined
          && await this.sessions.mediaFinalizationOwned(current.sessionId, manifest.session.generation, now))
          continue;

        const bytes = await this.trackBytes(directory);

        await finalizeVoiceRecording(directory, manifest, this.media, this.sessions, !manifest.finalize, signal);

        this.spool.release(bytes);
        recovered++;
      } catch {
        failed++;
      }
    }

    const clips = await this.recoverClipSpool(now, signal);

    return { recovered: recovered + clips.recovered, failed: failed + clips.failed };
  }

  private async recoverClipSpool(now: number, signal?: AbortSignal): Promise<{ recovered: number; failed: number }> {
    const directories = (await fs.readdir(this.spool.root, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && entry.name.startsWith('clip-')).map(entry => entry.name).sort();
    const start = Math.max(0, directories.findIndex(name => name > this.clipRecoveryCursor));
    let recovered = 0;
    let failed = 0;

    for (const name of directories.slice(start, start + 1000)) {
      signal?.throwIfAborted();
      this.clipRecoveryCursor = name;
      const directory = path.join(this.spool.root, name);

      try {
        const manifestPath = path.join(directory, 'clip-manifest.json');
        const stat = await fs.lstat(manifestPath);

        if (!stat.isFile() || stat.size > 65536)
          throw new Error('Invalid clip spool manifest');

        const { session } = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as { session: VoiceSessionRecord };

        if (!session?.sessionId || !session.userId || !Number.isSafeInteger(session.generation))
          throw new Error('Invalid clip spool identity');

        const current = await this.sessions.find(session.sessionId, session.userId);

        if (!current && !await this.sessions.wasDeleted(session.sessionId))
          continue;
        if (current && (current.generation === session.generation && current.leaseExpiresAt > now
          || await this.sessions.mediaFinalizationOwned(session.sessionId, session.generation, now)))
          continue;

        const file = path.join(directory, 'message.wav');
        const wav = await fs.lstat(file).catch(error => {
          if (error.code === 'ENOENT') {
            return undefined;
          }

          throw error;
        });

        if (wav && !wav.isFile())
          throw new Error('Invalid clip spool audio');

        await fs.rm(file, { force: true });
        await fs.rm(manifestPath);
        await fs.rmdir(directory);

        this.spool.release(wav?.size ?? 0);
        recovered++;
      } catch {
        failed++;
      }
    }

    return { recovered, failed };
  }

  private async trackBytes(directory: string): Promise<number> {
    let bytes = 0;

    for (const track of ['input.pcm', 'output.pcm']) {
      try {
        bytes += (await fs.lstat(path.join(directory, track))).size;
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          throw error;
      }
    }

    return bytes;
  }
}
