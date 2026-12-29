import { querySuffix } from "./querySuffix";
import type { MessagePage, MessagePageQuery } from "../models/messages/Message";
import { Transport } from "../transport";
import { RequestOptions } from "../types";
import { createApiClientError } from "./AuthClient";

/** Only bounded control selections are persisted. An empty values map resets the answer. */
export interface InteractiveAnswerState {
  revision: number;
  values: Record<string, string>;
}

function stateId(id: string) {
  if (!id || id === '.' || id === '..') throw new Error('Invalid interactive answer identifier.');
  return encodeURIComponent(id);
}

export class MessagesClient {
  constructor(private readonly transport: Transport) {}

  private path(conversationId: string, messageId: string, invocationId: string) {
    return `/conversations/${stateId(conversationId)}/messages/${stateId(messageId)}/interactive-state/${stateId(invocationId)}`;
  }

  async getInteractiveState(
    conversationId: string,
    messageId: string,
    invocationId: string,
    options?: RequestOptions,
  ): Promise<InteractiveAnswerState> {
    const response = await this.transport.request(this.path(conversationId, messageId, invocationId), {
      method: 'GET',
      signal: options?.signal,
      headers: options?.headers,
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, 'Could not load interactive answer state.');
    return response.json();
  }

  /** Pass the last observed revision. On HTTP 409, reload before making a new edit. */
  async putInteractiveState(
    conversationId: string,
    messageId: string,
    invocationId: string,
    state: InteractiveAnswerState,
    options?: RequestOptions,
  ): Promise<InteractiveAnswerState> {
    const response = await this.transport.request(this.path(conversationId, messageId, invocationId), {
      method: 'PUT',
      signal: options?.signal,
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      body: JSON.stringify({ revision: state.revision, values: state.values }),
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, 'Could not save interactive answer state.');
    return response.json();
  }

  async getPage(
    conversationId: string,
    query: MessagePageQuery = {},
    options?: RequestOptions,
  ): Promise<MessagePage> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value != null) params.set(key, String(value));
    }
    const path = `/conversations/${stateId(conversationId)}/messages/page?${params}`;
    const response = await this.transport.request(path, {
      method: 'GET',
      headers: options?.headers,
      signal: options?.signal,
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Could not load chat history.');
    return response.json();
  }

  async getMessagesByConversationId(
    conversationId: string,
    options?: RequestOptions & { includeIntermediate?: boolean },
  ) {
    const searchParams = new URLSearchParams();
    if (options?.includeIntermediate) {
      searchParams.set('includeIntermediate', 'true');
    }

    const suffix = querySuffix(searchParams.toString());
    const response = await this.transport.request(`/conversations/${conversationId}/messages${suffix}`, {
      method: 'GET' 
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to get messages by conversation id: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }
}
