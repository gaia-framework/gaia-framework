import { Transport } from "../transport";
import { RequestOptions } from "../types";

export class MessagesClient {
  constructor(private readonly transport: Transport) {}

  async getMessagesByConversationId(
    conversationId: string,
    options?: RequestOptions & { includeIntermediate?: boolean },
  ) {
    const searchParams = new URLSearchParams();
    if (options?.includeIntermediate) {
      searchParams.set('includeIntermediate', 'true');
    }

    const query = searchParams.toString();
    const response = await this.transport.request(`/conversations/${conversationId}/messages${query ? `?${query}` : ''}`, { 
      method: 'GET' 
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to get messages by conversation id: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }
}