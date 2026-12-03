import {
  CreateEmbeddingParams,
  SearchEmbeddingsParams,
} from '../models/embeddings/requests/EmbeddingsRequests';
import type { SimilarEmbedding } from '../models/embeddings/Embedding';
import { CreateEmbeddingResponse } from '../models/embeddings/responses/EmbeddingsResponses';
import { Transport } from '../transport';
import { RequestOptions } from '../types';
import type { KnowledgeImportPage } from '../models/embeddings/KnowledgeImport';
import type { KnowledgeDocumentPage } from '../models/embeddings/KnowledgeDocument';

export class EmbeddingsClient {
  constructor(private readonly transport: Transport) {}

  async uploadDocument(
    file: Blob,
    filename: string,
    requestId?: string,
    options?: RequestOptions,
    projectId?: string,
  ): Promise<{ id: string }> {
    const body = new FormData();
    body.append('file', file, filename);
    if (requestId) body.append('requestId', requestId);
    if (projectId) body.append('projectId', projectId);

    const response = await this.transport.request(
      '/embeddings/documents',
      {
        method: 'POST',
        body,
        headers: options?.headers,
        signal: options?.signal,
      },
      options?.token,
    );

    await this.checkDocumentResponse(response);
    return response.json();
  }

  async listDocuments(offset = 0, limit = 20, options?: RequestOptions, projectId?: string | null): Promise<KnowledgeDocumentPage> {
    const query = new URLSearchParams({ offset: String(offset), limit: String(limit) });
    if (projectId !== undefined) query.set("projectId", projectId ?? "personal");
    const response = await this.transport.request(
      `/embeddings/documents?${query}`,
      {
        method: 'GET',
        headers: options?.headers,
        signal: options?.signal,
      },
      options?.token,
    );

    await this.checkDocumentResponse(response);
    return response.json();
  }

  async moveDocument(id: string, projectId: string | null, options?: RequestOptions): Promise<void> {
    const headers = new Headers(options?.headers);
    headers.set('Content-Type', 'application/json');

    const response = await this.transport.request(`/embeddings/documents/${encodeURIComponent(id)}/project`, {
      method: 'PUT', headers,
      body: JSON.stringify({ projectId }), signal: options?.signal,
    }, options?.token);
    await this.checkDocumentResponse(response);
  }

  async downloadDocument(id: string, options?: RequestOptions): Promise<Blob> {
    const response = await this.transport.request(
      `/embeddings/documents/${encodeURIComponent(id)}/content`,
      {
        method: 'GET',
        headers: options?.headers,
        signal: options?.signal,
      },
      options?.token,
    );

    await this.checkDocumentResponse(response);
    return response.blob();
  }

  async retryDocument(id: string, options?: RequestOptions): Promise<void> {
    const response = await this.transport.request(
      `/embeddings/documents/${encodeURIComponent(id)}/retry`,
      {
        method: 'POST',
        headers: options?.headers,
        signal: options?.signal,
      },
      options?.token,
    );

    await this.checkDocumentResponse(response);
  }

  async deleteDocument(id: string, options?: RequestOptions): Promise<void> {
    const response = await this.transport.request(
      `/embeddings/documents/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        headers: options?.headers,
        signal: options?.signal,
      },
      options?.token,
    );

    await this.checkDocumentResponse(response);
  }

  private async checkDocumentResponse(response: Response): Promise<void> {
    if (!response.ok) {
      const details = (await response.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(
        typeof details?.error === 'string'
          ? details.error
          : `Document operation failed (${response.status}).`,
      );
    }
  }

  async listImports(offset = 0, limit = 20, options?: RequestOptions): Promise<KnowledgeImportPage> {
    const query = new URLSearchParams({ offset: String(offset), limit: String(limit) });
    const response = await this.transport.request(
      `/embeddings/imports?${query}`,
      {
        method: 'GET',
        headers: options?.headers,
        signal: options?.signal,
      },
      options?.token,
    );

    if (!response.ok) {
      throw new Error(`Failed to list knowledge imports: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async deleteImport(id: string, options?: RequestOptions): Promise<void> {
    const response = await this.transport.request(
      `/embeddings/imports/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        headers: options?.headers,
        signal: options?.signal,
      },
      options?.token,
    );

    if (!response.ok) {
      throw new Error(`Failed to delete knowledge import: ${response.status} ${response.statusText}`);
    }
  }

  async createEmbedding(
    params: CreateEmbeddingParams,
    options?: RequestOptions,
  ): Promise<CreateEmbeddingResponse> {
    const body = { ...params };

    const response = await this.transport.request(
      '/embeddings',
      {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'Content-Type': 'application/json',
          ...(options?.headers ?? {}),
        },
        signal: options?.signal,
      },
      options?.token,
    );

    if (!response.ok) {
      throw new Error(`Failed to create embedding: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async search(params: SearchEmbeddingsParams, options?: RequestOptions): Promise<SimilarEmbedding[]> {
    const response = await this.transport.request(
      '/embeddings/search',
      {
        method: 'POST',
        body: JSON.stringify(params),
        headers: { 'Content-Type': 'application/json', ...(options?.headers ?? {}) },
        signal: options?.signal,
      },
      options?.token,
    );
    if (!response.ok)
      throw new Error(`Failed to search embeddings: ${response.status} ${response.statusText}`);
    return response.json() as Promise<SimilarEmbedding[]>;
  }
}
