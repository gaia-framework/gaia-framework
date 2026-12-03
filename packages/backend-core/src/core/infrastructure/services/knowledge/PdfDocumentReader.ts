import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import {
  DOCUMENT_MAX_CHARACTERS,
  DOCUMENT_MAX_PAGES,
  DocumentFailure,
  type ExtractedDocument,
} from '../../../domain/models/knowledge/KnowledgeDocument.js';

export interface PdfReadResult extends ExtractedDocument {
  pageCount: number;
}

export async function readPdfInWorker(
  bytes: Uint8Array,
  signal: AbortSignal,
  mode: 'text' | 'pageCount',
): Promise<PdfReadResult> {
  signal.throwIfAborted();

  const compiled = new URL('./PdfTextWorker.js', import.meta.url);
  const worker = new Worker(
    existsSync(compiled) ? compiled : new URL('./PdfTextWorker.ts', import.meta.url),
    {
      workerData: { bytes, mode, maxPages: DOCUMENT_MAX_PAGES, maxCharacters: DOCUMENT_MAX_CHARACTERS },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    },
  );

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, result?: PdfReadResult) => {
      if (settled) return;

      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      void worker.terminate();

      if (error) reject(error);
      else resolve(result!);
    };
    const aborted = () =>
      finish(new DocumentFailure('document_cancelled', 'Document processing cancelled.', 408));
    const timer = setTimeout(
      () => finish(new DocumentFailure('document_timeout', 'PDF extraction timed out.', 504)),
      60_000,
    );

    worker.once('error', () =>
      finish(new DocumentFailure('document_invalid_pdf', 'Could not read this PDF.')),
    );
    worker.once('exit', () =>
      finish(new DocumentFailure('document_invalid_pdf', 'PDF extraction ended without a result.')),
    );
    worker.once('message', (value: PdfReadResult & { errorCode?: string }) => {
      if (value.errorCode) finish(new DocumentFailure(value.errorCode, 'Could not extract this PDF.'));
      else finish(undefined, value);
    });
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
  });
}
