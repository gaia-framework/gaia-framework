import type { Transport } from '../transport/index.js';
import { createApiClientError } from './AuthClient.js';
import type { SubagentMutationOptions, SubagentsRequestOptions } from './SubagentsClient.js';
import type {
  AgentTeamsCapabilities, TeamAssignment, TeamAssignmentReceipt, TeamBoard, TeamDecision,
  TeamEdit, TeamEventsPage, TeamPlan, TeamPreset, TeamPresetSpec, TeamTask,
} from '../models/subagents/AgentTeams.js';

export type * from '../models/subagents/AgentTeams.js';

/** One board per root Run. Retry a mutation with the original request body and idempotency key. */
export class AgentTeamsClient {
  constructor(private readonly transport: Transport) {}

  capabilities(options?: SubagentsRequestOptions): Promise<AgentTeamsCapabilities> {
    return this.read('/agent-teams', options);
  }

  createPreset(preset: TeamPresetSpec, options: SubagentMutationOptions): Promise<TeamPreset> {
    return this.mutate('/agent-teams', 'POST', options, preset);
  }

  updatePreset(id: string, preset: TeamPresetSpec & { expectedRevision: number }, options: SubagentMutationOptions): Promise<TeamPreset> {
    return this.mutate(`/agent-teams/${encodeURIComponent(id)}`, 'PUT', options, preset);
  }

  deletePreset(id: string, expectedRevision: number, options: SubagentMutationOptions): Promise<void> {
    return this.mutate(`/agent-teams/${encodeURIComponent(id)}?expectedRevision=${encodeURIComponent(expectedRevision)}`, 'DELETE', options);
  }

  create(parentRunId: string, plan: TeamPlan, options: SubagentMutationOptions): Promise<TeamBoard> {
    return this.mutate(this.path(parentRunId), 'POST', options, plan);
  }

  get(parentRunId: string, options?: SubagentsRequestOptions): Promise<TeamBoard> {
    return this.read(this.path(parentRunId), options);
  }

  edit(parentRunId: string, edit: TeamEdit, options: SubagentMutationOptions): Promise<TeamBoard> {
    return this.mutate(`${this.path(parentRunId)}/edits`, 'POST', options, edit);
  }

  getTask(parentRunId: string, key: string, options?: SubagentsRequestOptions): Promise<TeamTask> {
    return this.read(`${this.path(parentRunId)}/tasks/${encodeURIComponent(key)}`, options);
  }

  assign(parentRunId: string, key: string, assignment: TeamAssignment, options: SubagentMutationOptions): Promise<TeamAssignmentReceipt> {
    return this.mutate(`${this.path(parentRunId)}/tasks/${encodeURIComponent(key)}/attempts`, 'POST', options, assignment);
  }

  decide(parentRunId: string, key: string, decision: TeamDecision, options: SubagentMutationOptions): Promise<TeamBoard> {
    return this.mutate(`${this.path(parentRunId)}/tasks/${encodeURIComponent(key)}/decisions`, 'POST', options, decision);
  }

  events(parentRunId: string, options?: SubagentsRequestOptions & { after?: number; limit?: number }): Promise<TeamEventsPage> {
    return this.read(`${this.path(parentRunId)}/events${this.query(options)}`, options);
  }

  private path(parentRunId: string) {
    return `/runs/${encodeURIComponent(parentRunId)}/team`;
  }

  private query(options?: { after?: number; limit?: number }) {
    const query = new URLSearchParams();
    if (options?.after !== undefined) query.set('after', String(options.after));
    if (options?.limit !== undefined) query.set('limit', String(options.limit));
    return query.size ? `?${query}` : '';
  }

  private async read<T>(path: string, options?: SubagentsRequestOptions): Promise<T> {
    const response = await this.transport.request(path, {
      method: 'GET', headers: options?.headers, signal: options?.signal,
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Unable to load the agent team');
    return response.json();
  }

  private async mutate<T>(path: string, method: 'POST' | 'PUT' | 'DELETE', options: SubagentMutationOptions, body?: unknown): Promise<T> {
    if (!options?.idempotencyKey?.trim()) throw new Error('An idempotency key is required');
    const headers = new Headers(options.headers);
    headers.set('Idempotency-Key', options.idempotencyKey);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    const response = await this.transport.request(path, {
      method, signal: options.signal, headers: Object.fromEntries(headers),
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }, options.token);
    if (!response.ok) throw await createApiClientError(response, 'Unable to update the agent team');
    return response.status === 204 ? undefined as T : response.json();
  }
}
