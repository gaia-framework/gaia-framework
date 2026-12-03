import type { ExtractedDocument } from '../../../models/knowledge/KnowledgeDocument.js';

export interface DocumentExtractor {
  extract(bytes: Uint8Array, signal: AbortSignal): Promise<ExtractedDocument>;
}
