export interface KnowledgeDocumentSummary {
  id: string;
  projectId?: string | null;
  sourceName: string | null;
  status: 'uploading' | 'queued' | 'extracting' | 'indexing' | 'ready' | 'failed' | 'deleting';
  errorCode: string | null;
  originalAvailable: boolean;
  provider: 'local' | 'azure' | null;
  createdAt: string;
}

export interface KnowledgeDocumentPage {
  items: KnowledgeDocumentSummary[];
  hasMore: boolean;
}
