import type { BlobLocation } from '../files/BlobLocation.js';
import type { CanonicalEmbeddingChunkWrite } from '../embeddings/EmbeddingProjectionWrite.js';

export const DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;
export const DOCUMENT_MAX_CHARACTERS = 1_000_000;
export const DOCUMENT_MAX_PAGES = 500;
export const DOCUMENT_DEADLINE_MS = 10 * 60 * 1000;
export const DOCUMENT_CLEANUP_LEASE_MS = 60_000;
export const DOCUMENT_CLEANUP_BUDGET_MS = 30_000;
export const DOCUMENT_CLEANUP_RETRY_MS = 60_000;

export type DocumentProvider = 'local' | 'azure';
export type DocumentStatus =
  'uploading' | 'queued' | 'extracting' | 'indexing' | 'ready' | 'failed' | 'deleting';

export interface DocumentPage {
  pageNumber: number;
  text: string;
}

export interface ExtractedDocument {
  pages: DocumentPage[];
}

export interface KnowledgeDocument {
  id: string;
  userId: string;
  projectId?: string | null;
  sourceName: string;
  contentType: string;
  byteLength: number;
  contentHash: string;
  location: BlobLocation;
  provider: DocumentProvider;
  status: DocumentStatus;
  errorCode: string | null;
  extracted: ExtractedDocument | null;
  leaseToken: string | null;
  leaseExpiresAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface KnowledgeDocumentSummary {
  projectId?: string | null;
  id: string;
  sourceName: string | null;
  status: DocumentStatus;
  errorCode: string | null;
  originalAvailable: boolean;
  provider: DocumentProvider | null;
  createdAt: string;
}

export interface PreparedDocumentEmbeddings {
  activeGenerationId: string;
  chunks: readonly CanonicalEmbeddingChunkWrite[];
}

export class DocumentFailure extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'DocumentFailure';
  }
}
