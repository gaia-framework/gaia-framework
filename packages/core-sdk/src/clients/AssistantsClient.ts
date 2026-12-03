import type { Assistant, AssistantWire } from "../models/assistants/Assistant";
import { CreateAssistantParams, UpdateAssistantParams } from "../models/assistants/requests/AssistantsRequests";
import { GetAssistantsResponse } from "../models/assistants/responses/AssistantsResponses";
import { Transport } from "../transport";
import { RequestOptions } from "../types";

function fromWire({ externalId, tools, ...assistant }: AssistantWire): Assistant {
  return { ...assistant, ...(externalId != null && { externalId }), ...(tools != null && { tools }) };
}

export class AssistantsClient {
  constructor(private readonly transport: Transport) { }

  async getAssistants(options?: RequestOptions): Promise<GetAssistantsResponse> {
    const response = await this.transport.request('/assistants', {
      method: 'GET',
      headers: options?.headers,
      signal: options?.signal,
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to get assistants: ${response.status} ${response.statusText}`);
    }

    const payload: { assistants: AssistantWire[] } = await response.json();
    return { ...payload, assistants: payload.assistants.map(fromWire) };
  }

  async getAssistant(assistantId: string, options?: RequestOptions): Promise<Assistant> {
    const response = await this.transport.request(`/assistants/${encodeURIComponent(assistantId)}`, {
      method: 'GET',
      headers: options?.headers,
      signal: options?.signal,
    }, options?.token);
    if (!response.ok) throw new Error(`Failed to get assistant: ${response.status} ${response.statusText}`);
    const payload: { assistant: AssistantWire } | AssistantWire = await response.json();
    return fromWire('assistant' in payload ? payload.assistant : payload);
  }

  async createAssistant(params: CreateAssistantParams, options?: RequestOptions): Promise<Assistant> {
    const response = await this.transport.request('/assistants', {
      method: 'POST',
      signal: options?.signal,
      body: JSON.stringify(params),
      headers: {
        ...options?.headers,
        'Content-Type': 'application/json'
      }
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to create assistant: ${response.status} ${response.statusText}`);
    }

    return fromWire(await response.json());
  }

  async deleteAssistant(assistantId: string, options?: RequestOptions) {
    const response = await this.transport.request(`/assistants/${encodeURIComponent(assistantId)}`, {
      method: 'DELETE',
      headers: options?.headers,
      signal: options?.signal,
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to delete assistant: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async updateAssistant(
    assistantId: string,
    params: UpdateAssistantParams,
    options?: RequestOptions,
  ): Promise<Assistant> {
    const response = await this.transport.request(`/assistants/${encodeURIComponent(assistantId)}`, {
      method: 'PATCH',
      signal: options?.signal,
      body: JSON.stringify(params),
      headers: {
        ...options?.headers,
        'Content-Type': 'application/json',
      },
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to update assistant: ${response.status} ${response.statusText}`);
    }

    return fromWire(await response.json());
  }
}
