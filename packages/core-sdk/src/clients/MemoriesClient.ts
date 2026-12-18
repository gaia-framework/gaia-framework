import { createApiClientError } from "./AuthClient";
import {
  ClearMemoriesResult,
  LearnedMemory,
  MemoryLearningPreference,
  ListMemoriesOptions,
  Memory,
  MemoryPage,
  UpdateMemoryInput,
} from "../models/memories/Memory";
import { Transport } from "../transport";
import { RequestOptions } from "../types";

export class MemoriesClient {
  constructor(private readonly transport: Transport) {}

  async getChatDefault(options?: RequestOptions): Promise<{ fresh: boolean; workUpdatesSupported?: boolean }> {
    const response = await this.transport.request('/memories/chat-default', { method: 'GET', signal: options?.signal }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to read Fresh chat default');
    return response.json();
  }

  async setChatDefault(fresh: boolean, options?: RequestOptions): Promise<{ fresh: boolean }> {
    const response = await this.transport.request('/memories/chat-default', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fresh }), signal: options?.signal }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to update Fresh chat default');
    return response.json();
  }

  async getLearning(options?: RequestOptions): Promise<MemoryLearningPreference> {
    const response = await this.transport.request('/memories/learning', { method: 'GET', signal: options?.signal }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to read learning preference');
    return response.json();
  }

  async setLearning(enabled: boolean, options?: RequestOptions): Promise<MemoryLearningPreference> {
    const response = await this.transport.request('/memories/learning', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }), signal: options?.signal }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to update learning preference');
    return response.json();
  }

  async organize(projectId:string|null, options?:RequestOptions):Promise<{queued:number}> {
    const response = await this.transport.request('/memories/organize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({projectId}),signal:options?.signal},options?.token);
    if (!response.ok) throw await createApiClientError(response,'Failed to organize memories');
    return response.json();
  }

  async listLearned(filter: { kind?: LearnedMemory['kind']; query?: string; limit?:number;cursor?:string } = {}, options?: RequestOptions): Promise<{ memories: LearnedMemory[];nextCursor?:string }> {
    const params = new URLSearchParams();
    if(filter.limit!==undefined) params.set('limit',String(filter.limit));
    if(filter.cursor) params.set('cursor',filter.cursor);
    if (filter.kind) params.set('kind', filter.kind);
    if (filter.query) params.set('query', filter.query);
    const response = await this.transport.request('/memories/learned' + (params.size ? '?' + params : ''), { method: 'GET', signal: options?.signal }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to load learned memories');
    return response.json();
  }

  async revisions(id:string, options?:RequestOptions):Promise<{revisions:{content:string;sequence:number;recordedAt:string}[]}> {
    const response = await this.transport.request('/memories/'+encodeURIComponent(id)+'/revisions',{method:'GET',signal:options?.signal},options?.token);
    if (!response.ok) throw await createApiClientError(response,'Failed to read memory revisions');
    return response.json();
  }

  async manageLearned(id:string, changes:{content?:string;pinned?:boolean;state?:'open'|'completed'|'cancelled'}, options?:RequestOptions):Promise<{id:string}> {
    const response = await this.transport.request('/memories/learned/'+encodeURIComponent(id),{method:'PATCH',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(changes),signal:options?.signal},options?.token);
    if (!response.ok) throw await createApiClientError(response,'Failed to change learned memory');
    return response.json();
  }

  async forgetLearned(id: string, options?: RequestOptions): Promise<void> {
    const response = await this.transport.request('/memories/learned/' + encodeURIComponent(id), { method: 'DELETE', signal: options?.signal }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to forget learned memory');
  }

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
