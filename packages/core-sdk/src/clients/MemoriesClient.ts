import { createApiClientError } from "./AuthClient";
import {
  ClearMemoriesResult,
  ListMemoriesOptions,
  Memory,
  MemoryPage,
  UpdateMemoryInput,
} from "../models/memories/Memory";
import { Transport } from "../transport";
import { RequestOptions } from "../types";

export class MemoriesClient {
  constructor(private readonly transport: Transport) {}

  async list(options: ListMemoriesOptions = {}, requestOptions?: RequestOptions): Promise<MemoryPage> {
    const params = new URLSearchParams({ limit: String(options.limit ?? 50) });
    if (options.projectId !== undefined) params.set("projectId", options.projectId ?? "personal");
    if (options.query) params.set("query", options.query);
    if (options.cursor) params.set("cursor", options.cursor);
    const response = await this.transport.request(`/memories?${params}`, { method: "GET" }, requestOptions?.token);
    if (!response.ok) {
      throw await createApiClientError(response, `Failed to list memories: ${response.status}`);
    }
    return response.json();
  }

  async create(memory: string, projectId?: string, options?: RequestOptions): Promise<void> {
    const headers = new Headers(options?.headers);
    headers.set('Content-Type', 'application/json');

    const response = await this.transport.request('/memories', {
      method: 'POST', headers,
      body: JSON.stringify({ memory, projectId }), signal: options?.signal,
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to save memory');
  }

  async move(memoryId: string, projectId: string | null, options?: RequestOptions): Promise<void> {
    const headers = new Headers(options?.headers);
    headers.set('Content-Type', 'application/json');

    const response = await this.transport.request(`/memories/${encodeURIComponent(memoryId)}/project`, {
      method: 'PUT', headers,
      body: JSON.stringify({ projectId }), signal: options?.signal,
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to move memory');
  }

  async update(memoryId: string, input: UpdateMemoryInput, options?: RequestOptions): Promise<Memory> {
    const response = await this.transport.request(`/memories/${encodeURIComponent(memoryId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }, options?.token);
    if (!response.ok) {
      throw await createApiClientError(response, `Failed to update memory: ${response.status}`);
    }
    const data = await response.json();
    return data.memory;
  }

  async delete(memoryId: string, options?: RequestOptions): Promise<void> {
    const response = await this.transport.request(`/memories/${encodeURIComponent(memoryId)}`, {
      method: "DELETE",
    }, options?.token);
    if (!response.ok) {
      throw await createApiClientError(response, `Failed to delete memory: ${response.status}`);
    }
  }

  async clear(options?: RequestOptions, projectId?: string | null): Promise<ClearMemoriesResult> {
    const response = await this.transport.request(projectId === undefined ? "/memories" : `/memories?projectId=${encodeURIComponent(projectId ?? "personal")}`, { method: "DELETE" }, options?.token);
    if (!response.ok) {
      throw await createApiClientError(response, `Failed to clear memories: ${response.status}`);
    }
    return response.json();
  }
}
