import type { MessageContentInput } from '../models/messages/Message.js';
import type { Transport } from '../transport/index.js';
import { createApiClientError } from './AuthClient.js';
import type { RunDto } from './RunsClient.js';

export type { DelegationSettings } from '../models/subagents/DelegationSettings.js';

/** A worker-authored update persisted independently from its final result. */
export interface SubagentReportDto {
  id: string;
  subagentId: string;
  childRunId: string;
  parentRunId: string;
  sequence: number;
  message: string;
  createdAt: string;
}

export interface SubagentDto {
  id: string;
  /** Stable worker name; absent only on servers predating named subagents. */
  name?: string;
  /** Originating task; each assignment Run carries its actual parentRunId. */
  parentRunId: string;
  /** Conversation retaining this worker across parent tasks. */
  parentConversationId?: string;
  /** Durable worker-authored updates, returned by getSubagent. */
  reports?: SubagentReportDto[];
  rootRunId: string;
  conversationId: string;
  assistantId?: string | null;
  state: 'open' | 'closing' | 'closed';
  /** Bounded plain-text preview of the current or latest assignment. */
  task?: string;
  /** Full original accepted assignment (up to 32,000 characters), returned by getSubagent only. */
  assignment?: string;
  latestUpdate?: string;
  currentRunStatus?: RunDto['status'];
  currentRunStatusDetail?: RunDto['statusDetail'];
  latestRunStatus?: RunDto['status'];
  latestRunStatusDetail?: RunDto['statusDetail'];
  lastActivityAt?: string;
  model?: string;
  instructions?: string;
  sharedContext?: 'assignment';
  closedAt?: string | null;
  currentRunId?: string | null;
  latestRunId?: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface SubagentsRequestOptions {
  token?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** Retain this key when retrying the same user operation after a lost response. */
export interface SubagentMutationOptions extends SubagentsRequestOptions {
  idempotencyKey: string;
}

export interface ListSubagentsOptions extends SubagentsRequestOptions {
  cursor?: string;
  limit?: number;
}

export interface ListSubagentsResponse {
  teamMode?: boolean;
  team?: import('../models/subagents/AgentTeams.js').TeamSummary;
  subagents: SubagentDto[];
  nextCursor?: string;
}

export interface ListSubagentRunsResponse {
  runs: RunDto[];
  nextCursor?: string;
}

export class SubagentsClient {
  constructor(private readonly transport: Transport) {}

  spawnSubagent(parentRunId: string, params: { name: string; task: string; assistantId?: string }, options: SubagentMutationOptions): Promise<SubagentDto> {
    return this.request(`/runs/${encodeURIComponent(parentRunId)}/subagents`, 'POST', this.requireMutationOptions(options), params);
  }

  listSubagents(parentRunId: string, options?: ListSubagentsOptions): Promise<ListSubagentsResponse> {
    return this.request(`/runs/${encodeURIComponent(parentRunId)}/subagents${this.query(options)}`, 'GET', options);
  }

  getSubagent(subagentId: string, options?: SubagentsRequestOptions): Promise<SubagentDto> {
    return this.request(`/subagents/${encodeURIComponent(subagentId)}`, 'GET', options);
  }

  /** Pass the active parentRunId to reuse a worker in the same parent conversation. */
  createRun(subagentId: string, params: { content: MessageContentInput[]; parentRunId?: string }, options: SubagentMutationOptions): Promise<RunDto> {
    return this.request(`/subagents/${encodeURIComponent(subagentId)}/runs`, 'POST', this.requireMutationOptions(options), params);
  }

  listRuns(subagentId: string, options?: ListSubagentsOptions): Promise<ListSubagentRunsResponse> {
    return this.request(`/subagents/${encodeURIComponent(subagentId)}/runs${this.query(options)}`, 'GET', options);
  }

  closeSubagent(subagentId: string, options?: SubagentsRequestOptions): Promise<SubagentDto> {
    return this.request(`/subagents/${encodeURIComponent(subagentId)}/close`, 'POST', options);
  }

  private requireMutationOptions(options: SubagentMutationOptions): SubagentMutationOptions {
    if (!options?.idempotencyKey?.trim()) throw new Error('An idempotency key is required');
    return options;
  }

  private query(options?: ListSubagentsOptions): string {
    const query = new URLSearchParams();
    if (options?.cursor) query.set('cursor', options.cursor);
    if (options?.limit !== undefined) query.set('limit', String(options.limit));
    return query.size ? `?${query}` : '';
  }

  private async request<T>(path: string, method: string, options?: SubagentsRequestOptions | SubagentMutationOptions, body?: unknown): Promise<T> {
    const mutation = options && 'idempotencyKey' in options ? options.idempotencyKey : undefined;
    if (mutation !== undefined && !mutation.trim()) throw new Error('An idempotency key is required');
    const response = await this.transport.request(path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...options?.headers,
        ...(mutation !== undefined ? { 'Idempotency-Key': mutation } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: options?.signal,
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Unable to complete subagent request');
    return response.json();
  }
}
