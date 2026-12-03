import type {
  ExtractedDocument,
  KnowledgeDocument,
  KnowledgeDocumentSummary,
  PreparedDocumentEmbeddings,
} from '../../../models/knowledge/KnowledgeDocument.js';
import type { BlobLocation } from '../../../models/files/BlobLocation.js';

export interface KnowledgeDocumentRepository {
  move(userId: string, id: string, projectId: string | null): Promise<boolean>;
  create(document: KnowledgeDocument): Promise<boolean>;
  get(userId: string, id: string): Promise<KnowledgeDocument | null>;
  list(
    userId: string,
    offset: number,
    limit: number,
    projectId?: string | null,
  ): Promise<{ items: KnowledgeDocumentSummary[]; hasMore: boolean }>;
  queue(userId: string, id: string, location: BlobLocation): Promise<boolean>;
  failUpload(document: KnowledgeDocument): Promise<void>;
  retry(userId: string, id: string): Promise<boolean>;
  requestDeletion(userId: string, id: string): Promise<boolean>;
  claim(now: number, leaseMs: number): Promise<KnowledgeDocument | null>;
  isLeaseActive(document: KnowledgeDocument): Promise<boolean>;
  saveExtraction(document: KnowledgeDocument, extracted: ExtractedDocument): Promise<boolean>;
  complete(
    document: KnowledgeDocument,
    embeddings: PreparedDocumentEmbeddings,
    signal?: AbortSignal,
  ): Promise<boolean>;
  fail(document: KnowledgeDocument, code: string): Promise<void>;
  claimDeletion(now: number, leaseMs: number): Promise<KnowledgeDocument | null>;
  finishDeletion(document: KnowledgeDocument): Promise<void>;
  deferDeletion(document: KnowledgeDocument, retryAt: number): Promise<void>;
}
