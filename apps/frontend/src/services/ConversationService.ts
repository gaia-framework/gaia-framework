import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";
import type { Conversation, UpdateConversationParams } from "@gaia-framework/browser-sdk";

export interface ConversationListResponse {
  conversations: Conversation[];
  continuation?: {
    userEvents?: {
      cursor?: number;
    };
  };
}

export class ConversationService {
  constructor(private readonly client: GaiaFrameworkClient) {
  }

  async getConversations(): Promise<ConversationListResponse> {
    return this.client.conversations.getConversations() as Promise<ConversationListResponse>;
  }

  async setPin(id: string, pinned: boolean, pinRevision: number, clientMutationId?: string) {
    return this.client.conversations.setPin(id, { pinned, pinRevision, clientMutationId });
  }

  async getRecallPreference() {
    return this.client.conversations.getRecallPreference();
  }

  async updateRecallPreference(enabled: boolean) {
    return this.client.conversations.updateRecallPreference(enabled);
  }

  async createConversation(
    title: string,
    model: string,
    instructions?: string,
    assistantId?: string | null,
    clientMutationId?: string,
    delegation?: DelegationSettings,
    projectId?: string,
    fresh?: boolean,
    workUpdates?: 'inherit' | 'on_request',
  ) {
    return this.client.conversations.createConversation(
      {
        title,
        model,
        instructions,
        assistantId,
        ...(workUpdates !== undefined && { workUpdates }),
      ...(fresh !== undefined ? { fresh } : {}),
        ...(projectId ? { projectId } : {}),
        ...(delegation ? { delegation } : {}),
      },
      {
        ...(clientMutationId ? { headers: { 'Client-Mutation-Id': clientMutationId } } : {}),
      },
    );
  }

  async deleteConversation(id: string) {
    await this.client.conversations.deleteConversation(id);
  }

  async getConversationById(id: string) {
    return this.client.conversations.getConversationById(id);
  }

  updateConversation(id: string, title: string, instructions?: string | null, model?: string, delegation?: UpdateConversationParams['delegation'], fresh?: boolean, workUpdates?: 'inherit' | 'on_request') {
    return this.client.conversations.updateConversation({
      conversationId: id,
      title,
      instructions,
      model,
      ...(workUpdates !== undefined && { workUpdates }),
      ...(fresh !== undefined ? { fresh } : {}),
      ...(delegation !== undefined ? { delegation } : {}),
    });
  }

  async updateConversationModel(id: string, model: string) {
    return this.client.conversations.updateConversationModel(id, model);
  }

  async markConversationRead(id: string, readThroughSequence?: number) {
    return this.client.conversations.markConversationRead(id, {
      ...(readThroughSequence !== undefined ? { readThroughSequence } : {}),
    });
  }
}
