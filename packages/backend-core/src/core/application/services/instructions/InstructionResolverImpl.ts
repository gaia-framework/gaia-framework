import type { ProjectRepository } from '../../../domain/ports/repositories/conversations/ProjectRepository.js';
import { inject, injectable } from 'inversify';
import type { UserInstructionService } from '../../../../shared/application/services/users/UserInstructionService.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { GaiaPromptTemplates } from '../../../domain/models/prompts/GaiaPromptTemplates.js';
import type { AssistantService } from '../../../domain/services/assistants/AssistantService.js';
import type { ConversationService } from '../../../domain/services/conversations/ConversationService.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { InstructionResolver, ResolveInstructionInput } from './InstructionResolver.js';

function normalize(value?: string | null): string | undefined {
  return value?.trim() || undefined;
}

function compose(...parts: Array<string | null | undefined>): string | undefined {
  const normalized = parts.map(normalize).filter((part): part is string => Boolean(part));
  return normalized.length > 0 ? normalized.join('\n\n') : undefined;
}

@injectable()
export class InstructionResolverImpl implements InstructionResolver {
  constructor(
    @inject(CoreTypes.ConversationService)
    private readonly conversations: ConversationService,
    @inject(CoreTypes.AssistantService)
    private readonly assistants: AssistantService,
    @inject(SharedTypes.UserInstructionService)
    private readonly userInstructions: UserInstructionService,
    @inject(CoreTypes.GaiaPromptTemplates)
    private readonly promptTemplates: GaiaPromptTemplates,
    @inject(CoreTypes.ProjectRepository)
    private readonly projects?: ProjectRepository,
  ) {}

  async resolveConversationPersonalizationSnapshot(
    userId: string,
    conversationInstructions?: string | null,
  ): Promise<string | null> {
    const explicitPersonalization = normalize(conversationInstructions);
    if (explicitPersonalization) return explicitPersonalization;
    return normalize((await this.userInstructions.get(userId)).instructions) ?? null;
  }

  async resolve(input: ResolveInstructionInput): Promise<string | undefined> {
    const conversation = input.resolvedConversation !== undefined
      ? input.resolvedConversation
      : input.conversationId
        ? await this.conversations.getConversationById(input.conversationId)
        : null;
    const assistantInstructions = await this.resolveAssistantInstructions(
      input.userId,
      conversation?.assistantId,
      input.resolvedAssistant,
    );
    const customization = await this.resolveCustomization(
      input,
      conversation?.instructions,
      conversation !== null,
    );
    const projectInstructions = await this.resolveProjectInstructions(input.userId, conversation?.projectId);
    const base = assistantInstructions ?? (!customization ? this.promptTemplates.defaultSystemMessage : undefined);

    return compose(base, projectInstructions, customization)
      ?? this.promptTemplates.defaultSystemMessage;
  }

  private async resolveProjectInstructions(userId: string, projectId?: string | null): Promise<string | undefined> {
    if (!projectId) return undefined;

    const project = await this.projects?.get(projectId, userId);
    if (!project) throw new Error('Project not found or unavailable');

    return normalize(project.instructions);
  }

  private async resolveAssistantInstructions(
    userId: string,
    assistantId?: string,
    resolvedAssistant?: ResolveInstructionInput['resolvedAssistant'],
  ): Promise<string | undefined> {
    if (!assistantId) return undefined;
    if (resolvedAssistant !== undefined) {
      if (resolvedAssistant?.id !== assistantId) {
        throw new Error(`Assistant with ID ${assistantId} not found`);
      }
      return normalize(resolvedAssistant.instructions);
    }
    const assistant = await this.assistants.getAssistantForUser(assistantId, userId);
    if (!assistant) throw new Error(`Assistant with ID ${assistantId} not found`);
    return normalize(assistant.instructions);
  }

  private async resolveCustomization(
    input: ResolveInstructionInput,
    conversationInstructions?: string | null,
    hasConversation = false,
  ): Promise<string | undefined> {
    const prompt = normalize(input.renderedPrompt);
    if (prompt) return prompt;

    const explicit = normalize(input.explicitInstructions);
    if (explicit) return explicit;

    const conversationCustomization = normalize(conversationInstructions);
    if (conversationCustomization) return conversationCustomization;

    if (hasConversation) return undefined;
    if (input.useUserInstructions === false) return undefined;
    return normalize((await this.userInstructions.get(input.userId)).instructions);
  }
}
