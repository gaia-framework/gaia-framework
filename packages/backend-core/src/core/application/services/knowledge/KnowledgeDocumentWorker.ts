import { createHash } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { KnowledgeDocumentRepository } from '../../../domain/ports/repositories/knowledge/KnowledgeDocumentRepository.js';
import type { ObjectStorageService } from '../../../domain/ports/services/storage/ObjectStorageService.js';
import type { DocumentExtractor } from '../../../domain/ports/services/knowledge/DocumentExtractor.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import {
  DOCUMENT_DEADLINE_MS,
  DOCUMENT_CLEANUP_LEASE_MS,
  DOCUMENT_CLEANUP_BUDGET_MS,
  DOCUMENT_CLEANUP_RETRY_MS,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_MAX_CHARACTERS,
  DOCUMENT_MAX_PAGES,
  DocumentFailure,
  type ExtractedDocument,
  type KnowledgeDocument,
} from '../../../domain/models/knowledge/KnowledgeDocument.js';
import { DocumentEmbeddingPreparation } from './DocumentEmbeddingPreparation.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import { waitForSharedPromise } from '../../../../shared/runtime/waitForSharedPromise.js';

@injectable()
export class KnowledgeDocumentWorker {
  constructor(
    @inject(CoreTypes.KnowledgeDocumentRepository) private readonly documents: KnowledgeDocumentRepository,
    @inject(CoreTypes.ObjectStorageService) private readonly storage: ObjectStorageService,
    @inject(CoreTypes.LocalDocumentExtractor) private readonly local: DocumentExtractor,
    @inject(CoreTypes.AzureDocumentExtractor) private readonly azure: DocumentExtractor,
    @inject(CoreTypes.DocumentEmbeddingPreparation) private readonly embeddings: DocumentEmbeddingPreparation,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {}

  async runCycle(shutdown: AbortSignal): Promise<void> {
    await this.cleanup(shutdown);
    if (shutdown.aborted) return;

    const signal = AbortSignal.any([shutdown, AbortSignal.timeout(DOCUMENT_DEADLINE_MS)]);
    try {
      const document = await waitForSharedPromise(
        this.documents.claim(Date.now(), DOCUMENT_DEADLINE_MS + 60_000),
        signal,
      );
      signal.throwIfAborted();
      if (document) await this.processDocument(document, signal);
    } catch (error) {
      if (!signal.aborted) throw error;
      this.logger.warn('Knowledge document cycle interrupted');
    }
  }

  private async processDocument(document: KnowledgeDocument, parent: AbortSignal): Promise<void> {
    const cancelled = new AbortController();
    const signal = AbortSignal.any([parent, cancelled.signal]);
    let checking = false;
    const cancellationTimer = setInterval(() => {
      if (checking) return;

      checking = true;
      void this.documents
        .isLeaseActive(document)
        .then((active) => {
          if (!active) cancelled.abort();
        })
        .catch(() => cancelled.abort())
        .finally(() => {
          checking = false;
        });
    }, 1000);
    try {
      const extracted = document.extracted ?? (await this.extract(document, signal));
      signal.throwIfAborted();
      this.validateExtraction(extracted);
      if (!(await waitForSharedPromise(this.documents.saveExtraction(document, extracted), signal))) return;

      signal.throwIfAborted();
      const prepared = await waitForSharedPromise(
        this.embeddings.prepare({ ...document, extracted }, signal),
        signal,
      );
      signal.throwIfAborted();
      await waitForSharedPromise(this.documents.complete(document, prepared, signal), signal);
    } catch (error) {
      await this.recordFailure(document, error, signal);
    } finally {
      clearInterval(cancellationTimer);
    }
  }

  private async recordFailure(document: KnowledgeDocument, error: unknown, signal: AbortSignal): Promise<void> {
    const code = this.failureCode(error, signal);
    try {
      await waitForSharedPromise(this.documents.fail(document, code), signal);
    } catch (error_) {
      if (!signal.aborted) throw error_;
      // Failure persistence is best-effort after cancellation; an unsettled lease recovers as interrupted.
    }

    this.logger.warn('Knowledge document processing failed', { code });
  }

  private failureCode(error: unknown, signal: AbortSignal): string {
    if (signal.aborted) return 'processing_interrupted';

    return error instanceof DocumentFailure ? error.code : 'document_indexing_failed';
  }

  private async extract(document: KnowledgeDocument, signal: AbortSignal): Promise<ExtractedDocument> {
    signal.throwIfAborted();
    const bytes = await waitForSharedPromise(
      this.storage.getObject(document.location, { maxBytes: DOCUMENT_MAX_BYTES, abortSignal: signal }),
      signal,
    );
    signal.throwIfAborted();
    if (createHash('sha256').update(bytes).digest('hex') !== document.contentHash) {
      throw new DocumentFailure('document_integrity', 'The saved document failed verification.');
    }
    if (document.contentType !== 'application/pdf') {
      return { pages: [{ pageNumber: 1, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }] };
    }

    return waitForSharedPromise(
      (document.provider === 'azure' ? this.azure : this.local).extract(bytes, signal),
      signal,
    );
  }

  private validateExtraction(result: ExtractedDocument): void {
    if (!result.pages?.length || result.pages.length > DOCUMENT_MAX_PAGES) {
      throw new DocumentFailure('document_page_limit', 'Document must contain between 1 and 500 pages.');
    }
    let characters = 0;
    for (const page of result.pages) {
      if (!Number.isSafeInteger(page.pageNumber) || page.pageNumber < 1 || typeof page.text !== 'string') {
        throw new DocumentFailure('document_provider_output', 'Invalid extraction result.');
      }
      characters += page.text.length;
    }
    if (!result.pages.some((page) => page.text.trim()))
      throw new DocumentFailure('document_no_text', 'No readable text was found.');
    if (characters > DOCUMENT_MAX_CHARACTERS)
      throw new DocumentFailure('document_too_much_text', 'Split this document into smaller files.');
  }

  private async cleanup(shutdown: AbortSignal): Promise<void> {
    const signal = AbortSignal.any([shutdown, AbortSignal.timeout(DOCUMENT_CLEANUP_BUDGET_MS)]);

    try {
      // Bound the entire batch so stalled cleanup cannot starve document processing or shutdown.
      for (let count = 0; count < 20; count++) {
        signal.throwIfAborted();
        const document = await waitForSharedPromise(
          this.documents.claimDeletion(Date.now(), DOCUMENT_CLEANUP_LEASE_MS),
          signal,
        );
        if (!document) return;

        await this.cleanupDocument(document, signal);
      }
    } catch (error) {
      if (!signal.aborted) throw error;
      // Keep the receipt/lease for recovery; never report an uncertain storage deletion as complete.
      if (!shutdown.aborted) this.logger.warn('Knowledge document cleanup timed out; receipts retained');
    }
  }

  private async cleanupDocument(document: KnowledgeDocument, signal: AbortSignal): Promise<void> {
    try {
      signal.throwIfAborted();
      const exists = await waitForSharedPromise(
        this.storage.objectExists(document.location, { abortSignal: signal }),
        signal,
      );
      signal.throwIfAborted();
      if (exists) {
        await waitForSharedPromise(
          this.storage.deleteObject(document.location, { abortSignal: signal }),
          signal,
        );
      }

      signal.throwIfAborted();
      await waitForSharedPromise(this.documents.finishDeletion(document), signal);
    } catch {
      signal.throwIfAborted();
      await waitForSharedPromise(
        this.documents.deferDeletion(document, Date.now() + DOCUMENT_CLEANUP_RETRY_MS),
        signal,
      );
      this.logger.warn('Knowledge document cleanup deferred');
    }
  }
}
