/** One owner-scoped group of canonical knowledge chunks, independent of vector generations. */
export interface KnowledgeImport {
  id: string;
  sourceName: string | null;
  chunkCount: number;
  createdAt: Date;
}

export interface KnowledgeImportPage {
  items: KnowledgeImport[];
  hasMore: boolean;
}
