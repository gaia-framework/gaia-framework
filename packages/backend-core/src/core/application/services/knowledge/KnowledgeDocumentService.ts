import type { ContextScopeResolver } from '../../../domain/ports/services/ContextScopeResolver.js';
import { createHash, randomUUID } from 'node:crypto';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import type { ObjectStorageService } from '../../../domain/ports/services/storage/ObjectStorageService.js';
import type { KnowledgeDocumentRepository } from '../../../domain/ports/repositories/knowledge/KnowledgeDocumentRepository.js';
import {
  DOCUMENT_DEADLINE_MS,
  DOCUMENT_MAX_BYTES,
  DocumentFailure,
  type KnowledgeDocument,
  type DocumentProvider,
} from '../../../domain/models/knowledge/KnowledgeDocument.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import { waitForSharedPromise } from '../../../../shared/runtime/waitForSharedPromise.js';

@injectable()
export class KnowledgeDocumentService {
  constructor(
    @inject(CoreTypes.KnowledgeDocumentRepository) private readonly documents: KnowledgeDocumentRepository,
    @inject(CoreTypes.ObjectStorageService) private readonly storage: ObjectStorageService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes?: ContextScopeResolver,
  ) {}

  async upload(
    userId: string,
    name: string,
    bytes: Buffer,
    requestId?: string,
    signal?: AbortSignal,
    projectId?: string | null,
  ): Promise<string> {
    await this.scopes!.forProject(userId, projectId);
    const timeout = AbortSignal.timeout(DOCUMENT_DEADLINE_MS);
    const uploadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

    try {
      // Keep the operation's cleanup continuation alive if storage settles after this caller leaves.
      return await waitForSharedPromise(
        this.storeUpload(userId, name, bytes, requestId, uploadSignal, projectId),
        uploadSignal,
      );
    } catch (error) {
      if (uploadSignal.aborted)
        throw new DocumentFailure('document_upload_failed', 'Document upload did not complete.', 503);
      throw error;
    }
  }

  private async storeUpload(
    userId: string,
    name: string,
    bytes: Buffer,
    requestId: string | undefined,
    uploadSignal: AbortSignal,
    projectId?: string | null,
  ): Promise<string> {
    uploadSignal.throwIfAborted();
    this.ensureWorkerEnabled();
    const contentType = this.validateFile(name, bytes);
    const provider =
      contentType === 'application/pdf'
        ? (this.config.getOptional<DocumentProvider>('knowledge.extraction.provider') ?? 'local')
        : 'local';
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const id = requestId ?? randomUUID();
    const options = {
      // A reused request ID must never reuse an original that stale cleanup may still delete.
      path: `knowledge/${userId}/${id}/${randomUUID()}`,
      fileName: 'original',
      extension: name.split('.').pop()!.toLowerCase(),
      contentType,
      contentHash,
      abortSignal: uploadSignal,
    };
    const location = this.storage.resolveObjectLocation(options);
    const now = Date.now();
    const document: KnowledgeDocument = {
      id,
      userId,
      projectId: projectId ?? null,
      sourceName: name,
      contentType,
      byteLength: bytes.length,
      contentHash,
      location,
      provider,
      status: 'uploading',
      errorCode: null,
      extracted: null,
      leaseToken: null,
      leaseExpiresAt: now + DOCUMENT_DEADLINE_MS + 60_000,
      createdAt: now,
      updatedAt: now,
    };
    const created = await this.documents.create(document);

    if (!created) {
      uploadSignal.throwIfAborted();
      const existing = await this.documents.get(userId, id);
      uploadSignal.throwIfAborted();
      if (
        !existing ||
        existing.contentHash !== contentHash ||
        existing.sourceName !== name ||
        existing.status === 'deleting' ||
        (existing.projectId ?? null) !== (projectId ?? null)
      ) {
        throw new DocumentFailure('document_conflict', 'This upload ID is already in use.', 409);
      }
      if (existing.status === 'uploading')
        throw new DocumentFailure(
          'document_upload_pending',
          'The previous upload is still pending. Refresh before retrying.',
          409,
        );
      return id;
    }

    try {
      uploadSignal.throwIfAborted();
      await this.storage.ensureObject(location, bytes, options);
      uploadSignal.throwIfAborted();
      if (!(await this.documents.queue(userId, id, location))) {
        throw new Error('document_upload_superseded');
      }

      return id;
    } catch {
      await this.documents.failUpload(document);
      throw new DocumentFailure('document_upload_failed', 'Document upload did not complete.', 503);
    }
  }

  async list(userId: string, offset: number, limit: number, projectId?: string | null) {
    if (projectId) await this.scopes!.forProject(userId, projectId);
    return this.documents.list(userId, offset, limit, projectId);
  }

  async move(userId: string, id: string, projectId: string | null): Promise<void> {
    await this.scopes!.forProject(userId, projectId);
    if (!(await this.documents.move(userId, id, projectId)))
      throw new DocumentFailure('document_not_found', 'Document not found.', 404);
  }

  async download(
    userId: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<{ document: KnowledgeDocument; bytes: Buffer }> {
    const timeout = AbortSignal.timeout(DOCUMENT_DEADLINE_MS);
    const downloadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

    try {
      downloadSignal.throwIfAborted();
      const document = await waitForSharedPromise(this.documents.get(userId, id), downloadSignal);
      downloadSignal.throwIfAborted();
      if (!document || document.status === 'deleting' || document.status === 'uploading') {
        throw new DocumentFailure('document_not_found', 'Original document not found.', 404);
      }

      const bytes = await waitForSharedPromise(
        this.storage.getObject(document.location, {
          maxBytes: DOCUMENT_MAX_BYTES,
          abortSignal: downloadSignal,
        }),
        downloadSignal,
      );
      downloadSignal.throwIfAborted();
      if (
        bytes.length !== document.byteLength ||
        createHash('sha256').update(bytes).digest('hex') !== document.contentHash
      ) {
        throw new DocumentFailure('document_integrity', 'The saved original could not be verified.', 503);
      }
      return { document, bytes };
    } catch (error) {
      if (downloadSignal.aborted)
        throw new DocumentFailure('document_download_failed', 'Document download did not complete.', 503);
      throw error;
    }
  }

  async retry(userId: string, id: string): Promise<void> {
    this.ensureWorkerEnabled();
    if (!(await this.documents.get(userId, id)))
      throw new DocumentFailure('document_not_found', 'Document not found.', 404);
    if (!(await this.documents.retry(userId, id)))
      throw new DocumentFailure('document_not_failed', 'Only failed documents can be retried.', 409);
  }

  delete(userId: string, id: string): Promise<boolean> {
    return this.documents.requestDeletion(userId, id);
  }

  private ensureWorkerEnabled(): void {
    if (
      this.config.getOptionalBoolean('ai.embeddings.indexing.enabled') === false ||
      this.config.getOptionalString('ai.embeddings.indexing.hostMode') === 'disabled'
    ) {
      throw new DocumentFailure(
        'document_processing_disabled',
        'The embedding worker must be enabled for document ingestion.',
        503,
      );
    }
  }

  private validateFile(name: string, bytes: Buffer): string {
    const invalidName =
      !name ||
      name.length > 255 ||
      /[/\\]/.test(name) ||
      [...name].some((character) => character.codePointAt(0)! < 32);
    if (invalidName)
      throw new DocumentFailure('document_filename', 'Use a filename of up to 255 characters without paths.');
    if (!bytes.length || bytes.length > DOCUMENT_MAX_BYTES)
      throw new DocumentFailure('document_size', 'Choose a nonempty document up to 20 MiB.', 413);

    if (/\.pdf$/i.test(name)) {
      if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-')
        throw new DocumentFailure('document_invalid_pdf', 'The file is not a PDF.');
      return 'application/pdf';
    }
    if (!/\.(txt|md)$/i.test(name))
      throw new DocumentFailure('document_type', 'Choose PDF, Markdown or plain text.', 415);

    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (text.includes('\0') || !text.trim()) throw new Error('invalid_text');
    } catch {
      throw new DocumentFailure('document_invalid_text', 'Use a nonempty UTF-8 text document.');
    }
    return /\.md$/i.test(name) ? 'text/markdown' : 'text/plain';
  }
}
