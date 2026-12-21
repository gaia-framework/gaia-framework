import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";
import type { ChatMessage } from "../types";

export class MessageService {
  constructor(private readonly client: GaiaFrameworkClient) {
  }

  get interactiveState() {
    return this.client.messages;
  }

  async getMessagesByConversationId(conversationId: string, options?: { includeIntermediate?: boolean }): Promise<ChatMessage[]> {
    return this.client.messages.getMessagesByConversationId(conversationId, options);
  }
}
