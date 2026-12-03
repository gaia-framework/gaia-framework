import { injectable } from 'inversify';
import type { DocumentExtractor } from '../../../domain/ports/services/knowledge/DocumentExtractor.js';
import type { ExtractedDocument } from '../../../domain/models/knowledge/KnowledgeDocument.js';
import { readPdfInWorker } from './PdfDocumentReader.js';

@injectable()
export class LocalDocumentExtractor implements DocumentExtractor {
  async extract(bytes: Uint8Array, signal: AbortSignal): Promise<ExtractedDocument> {
    const result = await readPdfInWorker(bytes, signal, 'text');

    return { pages: result.pages };
  }
}
