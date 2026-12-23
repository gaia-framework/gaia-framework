import { createApiClientError } from "./AuthClient";
import { Conversation, ConversationRecallPreference, ListConversationsResponse } from "../models/conversations/Conversation";
import { CreateConversationParams, MarkConversationReadParams, UpdateConversationParams } from "../models/conversations/requests/ConversationsRequests";
import { Transport } from "../transport";
import { RequestOptions } from "../types";

export interface ConversationsFilter {
  source?: string;
  sourceConversationId?: string;
}

export class ConversationsClient {
  constructor(private readonly transport: Transport) { }

  async setPin(
    conversationId: string,
    change: { pinned: boolean; pinRevision: number; clientMutationId?: string },
    options?: RequestOptions,
  ): Promise<Conversation> {
    const response = await this.transport.request(`/conversations/${encodeURIComponent(conversationId)}/pin`, {
      method: 'PUT',
      signal: options?.signal,
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      body: JSON.stringify(change),
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Could not update this pin.');
    return response.json();
  }

  async getConversations(filter?: ConversationsFilter, options?: RequestOptions): Promise<ListConversationsResponse> {
    let query = '';
    if (filter) {
      const searchParams = new URLSearchParams();
      if (filter.source) {
        searchParams.set('source', filter.source);
      }
      if (filter.sourceConversationId) {
        searchParams.set('sourceConversationId', filter.sourceConversationId);
      }

      const paramString = searchParams.toString();
      if (paramString) {
        query = `?${paramString}`;
      }
    }

    const response = await this.transport.request(`/conversations${query}`, {
      method: 'GET',
      signal: options?.signal,
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to get conversations: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async getRecallPreference(options?: RequestOptions): Promise<ConversationRecallPreference> {
    const response = await this.transport.request('/conversations/recall/preferences', {
      method: 'GET',
      signal: options?.signal,
    }, options?.token);
    if (!response.ok) {
      throw new Error(`Failed to get conversation recall preference: ${response.status} ${response.statusText}`);
    }
    return response.json();
  }

  async updateRecallPreference(enabled: boolean, options?: RequestOptions): Promise<ConversationRecallPreference> {
    const response = await this.transport.request('/conversations/recall/preferences', {
      method: 'PATCH',
      signal: options?.signal,
      body: JSON.stringify({ enabled }),
      headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    }, options?.token);
    if (!response.ok) {
      throw new Error(`Failed to update conversation recall preference: ${response.status} ${response.statusText}`);
    }
    return response.json();
  }

  async createConversation(params: CreateConversationParams, options?: RequestOptions): Promise<Conversation> {
    const body = {
      title: params.title,
      projectId: params.projectId,
      model: params.model,
      ...(params.instructions && { instructions: params.instructions }),
      ...(params.workUpdates !== undefined && { workUpdates: params.workUpdates }),
      ...(params.fresh !== undefined ? { fresh: params.fresh } : {}),
      ...(params.delegation ? { delegation: params.delegation } : {}),
      assistantId: params.assistantId === '' ? undefined : params.assistantId,
      ...(params.source && { source: params.source }),
      ...(params.sourceConversationId && { sourceConversationId: params.sourceConversationId }),
    };

    const response = await this.transport.request('/conversations', {
      method: 'POST',
      signal: options?.signal,
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json',
        ...(options?.headers || {}),
      }
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to create conversation: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async getConversationById(conversationId: string, options?: RequestOptions) {
    const response = await this.transport.request(`/conversations/${conversationId}`, {
      method: 'GET',
      signal: options?.signal,
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to get conversation: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async updateConversation(params: UpdateConversationParams, options?: RequestOptions) {
    const body = {
      ...Object.fromEntries(
        Object.entries(params).filter(([_, value]) => value !== undefined)
      )
    };

    const response = await this.transport.request(`/conversations/${params.conversationId}`, {
      method: 'PUT',
      signal: options?.signal,
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json'
      }
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to update conversation: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async updateConversationModel(conversationId: string, model: string, options?: RequestOptions) {
    const body = { model };

    const response = await this.transport.request(`/conversations/${conversationId}/model`, {
      method: 'PATCH',
      signal: options?.signal,
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json'
      }
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to update conversation model: ${response.status} ${response.statusText}`);
    }
  }

  async deleteConversation(conversationId: string, options?: RequestOptions) {
    const response = await this.transport.request(`/conversations/${conversationId}`, {
      method: 'DELETE',
      signal: options?.signal,
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to delete conversation: ${response.status} ${response.statusText}`);
    }
    
    return response.json();
  }

  async clearConversationContext(conversationId: string, options?: RequestOptions) {
    const response = await this.transport.request(`/conversations/${conversationId}/clear`, {
      method: 'POST',
      signal: options?.signal,
      headers: {
        'Content-Type': 'application/json',
      }
    }, options?.token);

    if (!response.ok) {
      throw new Error('Failed to clear conversation context');
    }
  }

  async markConversationRead(
    conversationId: string,
    params?: MarkConversationReadParams,
    options?: RequestOptions,
  ) {
    const response = await this.transport.request(`/conversations/${conversationId}/read`, {
      method: 'POST',
      signal: options?.signal,
      body: JSON.stringify({
        ...(params?.readThroughSequence !== undefined ? { readThroughSequence: params.readThroughSequence } : {}),
      }),
      headers: {
        'Content-Type': 'application/json',
      }
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to mark conversation as read: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }
}
