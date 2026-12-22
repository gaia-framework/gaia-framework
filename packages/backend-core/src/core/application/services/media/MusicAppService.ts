import { observeMediaCost } from '../../../../shared/utils/diagnostics/CostObservations.js';
import type { ConfigService } from '@gaia-framework/config';
import { mediaStage } from '../../../../shared/utils/diagnostics/MediaStages.js';
import { inject, injectable, optional } from 'inversify';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { MediaRepository } from '../../../domain/ports/repositories/media/MediaRepository.js';
import type { ObjectStorageService } from '../../../domain/ports/services/storage/ObjectStorageService.js';
import type { MediaFormatPolicy } from '../../../domain/ports/services/media/MediaFormatPolicy.js';
import type { MusicRequest } from '../../../domain/models/media/MusicRequest.js';
import type { MusicProviderRegistry } from '../../../domain/services/media/MusicProviderRegistry.js';
import { MusicGenerationFailure, type MusicGenerationModelInfo } from '../../../domain/ports/ai/music/MusicGenerationProvider.js';
import type { MediaUploadService } from './MediaUploadService.js';
import { inspectChatAudio } from './ChatAudio.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

@injectable()
export class MusicAppService {
  constructor(
    @inject(CoreTypes.MusicProviderRegistry) private readonly registry: MusicProviderRegistry,
    @inject(CoreTypes.MediaRepository) private readonly media: MediaRepository,
    @inject(CoreTypes.ObjectStorageService) private readonly storage: ObjectStorageService,
    @inject(CoreTypes.MediaFormatPolicy) private readonly formats: MediaFormatPolicy,
    @inject(CoreTypes.MediaUploadService) private readonly uploads: MediaUploadService,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
  ) {}

  models() {
    return this.registry.models();
  }

  async generate(userId: string, request: MusicRequest, signal?: AbortSignal) {
    const { model, provider } = this.registry.select(request.model);
    const format = request.format ?? model.capabilities.formats[0];
    if (!model.capabilities.formats.includes(format)) {
      throw new MusicGenerationFailure('music_format_unsupported', 400, 'Choose a supported audio format.');
    }

    signal?.throwIfAborted();
    const source = await this.source(userId, model, request, signal);
    const timeout = AbortSignal.timeout(300_000);
    const providerSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const result = await mediaStage('music', 'provider', () => provider.generateMusic({
      model: model.id, prompt: request.prompt, format, ...source, signal: providerSignal,
    }), providerSignal);
    observeMediaCost(this.config, 'music', model.id);

    // Once the provider has completed, save even if the client has disconnected.
    try {
      return await mediaStage('music', 'save', async () => {
        const buffer = Buffer.from(result.bytes);
        const audio = await this.formats.validate('audio', result.mimeType, buffer);
        if (audio.extension !== format) throw new Error('Unexpected response format');
        const duration = await measure(buffer, audio.mimeType, 360);
        const contentHash = createHash('sha256').update(buffer).digest('hex');
        return this.uploads.store({
          userId, buffer, ...audio, type: 'audio', contentHash, duration,
          fileName: contentHash, displayFileName: `Music-${contentHash.slice(0, 8)}.${format}`,
          path: `users/${userId}/generated-music/${randomUUID()}`,
          origin: 'generated', referenceState: 'independent', listedAt: new Date(),
          generationModel: model.id, prompt: request.prompt,
          metadata: {
            music: true, editable: !!result.continuation && model.capabilities.editing,
            ...(result.songText && { songText: result.songText }),
            ...(result.continuation && { musicContinuation: result.continuation }),
          },
        });
      });
    } catch {
      throw new MusicGenerationFailure('music_save_failed', 502,
        'Generation completed but saving failed. Do not repeat automatically.', true);
    }
  }

  private async source(userId: string, model: MusicGenerationModelInfo, request: MusicRequest, signal?: AbortSignal) {
    const id = request.referenceMediaId ?? request.editMediaId;
    if (!id) return {};
    const media = await this.media.findByIdForUser(id, userId);
    if (!media || media.status !== 'ready' || media.type !== 'audio') {
      throw new MusicGenerationFailure('music_source_unavailable', 404, 'Choose a saved audio track you can access.');
    }

    const caps = model.capabilities;
    if (request.editMediaId) {
      const continuation = media.metadata?.musicContinuation;
      if (!caps.editing || media.origin !== 'generated' || media.generationModel !== model.id ||
          typeof continuation !== 'string' || !continuation) {
        throw new MusicGenerationFailure('music_edit_unavailable', 400, 'Choose an editable song from this model.');
      }
      return { continuation };
    }

    const mimeType = media.mimeType;
    if (!caps.audioReference || !['audio/mpeg', 'audio/wav'].includes(mimeType)) {
      throw new MusicGenerationFailure('music_reference_format', 415, 'Choose an instrumental MP3 or WAV.');
    }
    if (media.fileSize > caps.maxReferenceBytes) {
      throw new MusicGenerationFailure('music_reference_too_large', 413, 'This reference exceeds the model upload limit.');
    }
    const bytes = await this.storage.getObject({ key: media.key, bucket: media.bucket },
      { maxBytes: caps.maxReferenceBytes, abortSignal: signal });
    const seconds = await measure(bytes, mimeType, caps.maxReferenceSeconds, signal);
    if (seconds < caps.minReferenceSeconds) {
      throw new MusicGenerationFailure('music_reference_too_short', 422, `Choose at least ${caps.minReferenceSeconds} seconds of instrumental music.`);
    }
    return { reference: { bytes, mimeType } };
  }
}

async function measure(bytes: Uint8Array, mimeType: string, maxSeconds: number, signal?: AbortSignal) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-music-'));
  const path = join(directory, 'track');
  try {
    await writeFile(path, bytes, { signal, mode: 0o600 });
    return (await inspectChatAudio(path, mimeType, maxSeconds, signal)).duration;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof AppError && error.statusCode === 503) {
      throw new MusicGenerationFailure('music_inspection_unavailable', 503, 'Audio inspection is unavailable on this server.');
    }
    throw new MusicGenerationFailure('music_reference_invalid', 422,
      `Choose a readable instrumental track up to ${maxSeconds} seconds long.`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
