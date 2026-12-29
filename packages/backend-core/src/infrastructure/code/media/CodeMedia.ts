import { mkdtemp, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import type { MediaAppService } from '../../../core/application/services/media/MediaAppService.js';
import type { MediaRepository } from '../../../core/domain/ports/repositories/media/MediaRepository.js';
import type { ObjectStorageService } from '../../../core/domain/ports/services/storage/ObjectStorageService.js';
import type { MediaContentItem } from '../../../core/domain/models/messages/Message.js';
import Types from '../../../core/infrastructure/di/types.js';
import {
  checkAttachments,
  chunkSize,
  kindOf,
  mediaKinds,
  uploadPart,
  type CodeAttachment,
} from '../../../modules/code/domain/Attachments.js';
import { CodeError, requireCode, type Task } from '../../../modules/code/domain/Session.js';
import { AttachmentStore } from '../../../modules/code/infrastructure/persistence/AttachmentStore.js';
import type { StorageReplica } from '../../../modules/code/infrastructure/replication/StorageReplica.js';
import { AppError } from '../../../shared/types/errorTypes.js';
import { getActiveConfigService, getActiveContainer } from '../../runtime/runtimeContext.js';
import type { CodeReasoning } from '../runs/CodeReasoning.js';

function services() {
  const container = getActiveContainer();
  return {
    uploads: container.get<MediaAppService>(Types.MediaAppService),
    media: container.get<MediaRepository>(Types.MediaRepository),
    storage: container.get<ObjectStorageService>(Types.ObjectStorageService),
  };
}

export class CodeMediaError extends CodeError {}

/** Keep raw bytes out of Code history, tool inputs and the repository checkout. */
export class CodeMedia {
  readonly store: AttachmentStore;

  constructor(
    db: DatabaseSync,
    private readonly catalog: Pick<CodeReasoning, 'modelInfo'>,
    private readonly enabled = () => getActiveConfigService().getBoolean('objectStorage.enabled'),
    private readonly resolve = services,
  ) {
    this.store = new AttachmentStore(db);
  }

  async capabilities(models: string[]) {
    if (!this.enabled()) return {};
    const entries = await Promise.all(
      models.map(async (model) => {
        const info = await this.catalog.modelInfo(model).catch(() => undefined);
        return [model, mediaKinds(info)] as const;
      }),
    );
    return Object.fromEntries(entries.filter(([, kinds]) => kinds.length));
  }

  upload(
    owner: string,
    body: Record<string, unknown>,
    replica?: Pick<StorageReplica, 'stagePartialUpload' | 'write'>,
  ) {
    requireCode(this.enabled(), 'Enable media storage to upload attachments.', 409);
    const append = () => this.store.append(owner, body);
    if (!replica) return append();

    const { offset, bytes, attachment } = uploadPart(body);
    if (offset + bytes.length < attachment.size) return replica.stagePartialUpload(append);
    return replica.write(append);
  }

  async prepare(owner: string, ids: unknown, model: string) {
    requireCode(this.enabled(), 'Media storage is unavailable.', 409);
    const info = await this.catalog.modelInfo(model).catch(() => undefined);
    const files = this.store.select(owner, ids);
    checkAttachments(files, info);
    return files;
  }


  private async mediaItem(task: Task, actor: string, file: CodeAttachment, signal: AbortSignal): Promise<MediaContentItem> {
    signal.throwIfAborted();
    const item = this.store.find(task.owner, task.id, file.id);
    const type = kindOf(item.mimeType);
    let mediaId = item.media;
    if (!mediaId) {
      const saved = await this.persist(task.owner, actor, file, signal);
      requireCode(
        saved.type === type && saved.mimeType === item.mimeType && saved.fileSize === item.size,
      );
      mediaId = saved.id;
      this.store.complete(task.owner, task.id, file.id, mediaId);
    }
    return { type, mediaId };
  }
  async content(task: Task, files: CodeAttachment[], signal: AbortSignal) {
    const result: MediaContentItem[] = [];
    try {
      const actor = task.actor;
      requireCode(actor && this.enabled());
      checkAttachments(files, await this.catalog.modelInfo(task.model));
      for (const file of files) {
        result.push(await this.mediaItem(task, actor, file, signal));
      }
      return result;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof CodeError && [413, 422].includes(error.status)) {
        throw new CodeMediaError(error.status, error.message);
      }
      if (error instanceof AppError && error.statusCode === 413)
        throw new CodeMediaError(413, 'This attachment exceeds the media service limit.');
      if (error instanceof AppError && error.statusCode === 415)
        throw new CodeMediaError(415, 'The media service cannot read this file format.');
      if (
        !(error instanceof CodeError) &&
        (!(error instanceof AppError) || error.statusCode >= 500 || error.statusCode === 429)
      )
        throw new CodeMediaError(
          503,
          'The media service is temporarily unavailable. Retry the attachment later.',
        );
      throw new CodeMediaError(
        422,
        'Could not process the attachment. Check its format and media storage, then retry.',
      );
    }
  }

  private async persist(owner: string, actor: string, file: CodeAttachment, signal: AbortSignal) {
    const { uploads } = this.resolve();
    const { name: fileName, size, mimeType, id } = file;
    const type = kindOf(mimeType);

    if (type === 'image') {
      const bytes = Buffer.alloc(size);
      for (let offset = 0; offset < size;) {
        const part = this.store.part(owner, id, offset);
        part.copy(bytes, offset);
        offset += part.length;
      }
      return uploads.uploadImage(actor, { bytes, mimeType, fileName }, signal);
    }

    // Audio and video follow the Assistant's staged-file validation and
    // storage path. The client-supplied name is display metadata only.
    const dir = await mkdtemp(join(tmpdir(), 'gaia-code-upload-'));
    const path = join(dir, 'input');
    try {
      const handle = await open(path, 'wx', 0o600);
      try {
        for (let offset = 0; offset < size;) {
          signal.throwIfAborted();
          const part = this.store.part(owner, id, offset);
          await handle.writeFile(part, { signal });
          offset += part.length;
        }
      } finally {
        await handle.close();
      }
      const input = { path, size, fileName, mimeType };
      return await (type === 'video'
        ? uploads.uploadVideo(actor, input, signal)
        : uploads.uploadAudio(actor, input, signal));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async read(task: Task, id: string, position: unknown, signal?: AbortSignal) {
    const { actor, owner } = task;
    const item = this.store.find(owner, task.id, id);
    requireCode(typeof position === 'string' && /^(0|[1-9]\d*)$/.test(position));
    const start = Number(position);
    requireCode(Number.isSafeInteger(start) && start < item.size, 'Invalid file position.', 416);
    requireCode(this.enabled(), 'Media storage is disabled on this server.', 503);
    requireCode(actor && item.media, 'Attachment is still being prepared.', 409);
    const { media, storage } = this.resolve();
    const stored = await media.findByIdForUser(item.media, actor);
    requireCode(
        stored?.status === 'ready' &&
        stored.userId === actor &&
        stored.fileSize === item.size &&
        stored.mimeType === item.mimeType,
      'Attachment unavailable.',
      404,
    );
    const length = Math.min(item.size - start, chunkSize);
    const bytes = await storage.getObject(
      { bucket: stored.bucket, key: stored.key },
      { maxBytes: length, offset: start, abortSignal: signal },
    );
    requireCode(bytes.length === length, 'Incomplete attachment. Try again.', 502);
    const offset = start + length;
    return { data: bytes.toString('base64'), offset, done: offset === item.size };
  }
}
