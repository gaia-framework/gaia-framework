import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";

export class EmbeddingService {
  constructor(private readonly client: GaiaFrameworkClient) {
  }

  async createEmbedding(text: string, sourceName?: string, signal?: AbortSignal) {
    const response = await this.client.embeddings.createEmbedding({ text, sourceName }, { signal });
    return response.embeddings;
  }

  listImports(offset = 0, signal?: AbortSignal, projectId?: string | null) {
    return this.client.embeddings.listDocuments(offset, 20, { signal }, projectId);
  }

  deleteImport(id: string, signal?: AbortSignal) {
    return this.client.embeddings.deleteDocument(id, { signal });
  }

  uploadDocument(file: File, requestId: string, signal?: AbortSignal, projectId?: string) {
    return this.client.embeddings.uploadDocument(file, file.name, requestId, { signal }, projectId);
  }

  moveDocument(id: string, projectId: string | null) {
    return this.client.embeddings.moveDocument(id, projectId);
  }

  retryDocument(id: string, signal?: AbortSignal) {
    return this.client.embeddings.retryDocument(id, { signal });
  }

  downloadDocument(id: string, signal?: AbortSignal) {
    return this.client.embeddings.downloadDocument(id, { signal });
  }
}
