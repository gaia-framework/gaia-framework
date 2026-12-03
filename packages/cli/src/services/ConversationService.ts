import { GaiaFrameworkClient } from "@gaia-framework/node-sdk";
import { inject, injectable } from "inversify";
import TYPES from "../di/types.js";

@injectable()
export class ConversationService {
  constructor(
    @inject(TYPES.GaiaFrameworkClient) private readonly client: GaiaFrameworkClient
  ) {
  }

  async getConversations() {
    return this.client.conversations.getConversations();
  }

  async createConversation(
    title: string,
    model: string,
    instructions?: string,
  ) {
    return this.client.conversations.createConversation({
      title,
      model,
      instructions,
    });
  }

  async deleteConversation(id: string) {
    await this.client.conversations.deleteConversation(id);
  }

  async getConversationById(id: string) {
    return this.client.conversations.getConversationById(id);
  }

  async updateConversation(id: string, title: string, instructions?: string) {
    return this.client.conversations.updateConversation({
      conversationId: id,
      title,
      instructions
    });
  }
}