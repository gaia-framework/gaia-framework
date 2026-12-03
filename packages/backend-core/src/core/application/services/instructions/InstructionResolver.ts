import type { Assistant } from '../../../domain/models/assistants/Assistant.js';
import type { Conversation } from '../../../domain/models/conversation/Conversation.js';

export interface ResolveInstructionInput {
  userId: string;
  conversationId?: string | null;
  renderedPrompt?: string | null;
  explicitInstructions?: string | null;
  useUserInstructions?: boolean;
  resolvedAssistant?: Pick<Assistant, 'id' | 'instructions'> | null;
  resolvedConversation?: Pick<Conversation, 'assistantId' | 'instructions' | 'projectId'> | null;
}

export interface InstructionResolver {
  resolveConversationPersonalizationSnapshot(
    userId: string,
    conversationInstructions?: string | null,
  ): Promise<string | null>;
  resolve(input: ResolveInstructionInput): Promise<string | undefined>;
}
