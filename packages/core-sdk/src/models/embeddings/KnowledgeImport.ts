export interface KnowledgeImport {
  id: string;
  sourceName: string | null;
  chunkCount: number;
  createdAt: string;
}

export interface KnowledgeImportPage {
  items: KnowledgeImport[];
  hasMore: boolean;
}
