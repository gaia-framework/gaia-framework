import { inject, injectable } from 'inversify';
import type { ContextScopeResolver } from '../../../domain/ports/services/ContextScopeResolver.js';
import type { ConversationRepository } from '../../../domain/ports/repositories/conversations/ConversationRepository.js';
import type { ProjectRepository } from '../../../domain/ports/repositories/conversations/ProjectRepository.js';
import { PERSONAL_CONTEXT_SCOPE, sameContextScope, type ContextScope } from '../../../domain/models/projects/ContextScope.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import CoreTypes from '../../../infrastructure/di/types.js';

@injectable()
export class ContextScopeResolverImpl implements ContextScopeResolver {
  constructor(
    @inject(CoreTypes.ConversationRepository) private readonly conversations: ConversationRepository,
    @inject(CoreTypes.ProjectRepository) private readonly projects: ProjectRepository,
  ) {}

  async forProject(userId: string, projectId?: string | null): Promise<ContextScope> {
    if (!projectId) return PERSONAL_CONTEXT_SCOPE;

    const project = await this.projects.get(projectId, userId);
    if (!project) throw new AppError(404, 'Project not found');

    return Object.freeze({ version: 1, projectId, mode: project.memoryMode ?? 'default' });
  }

  async resolve(userId: string, conversationId?: string | null, captured?: ContextScope): Promise<ContextScope> {
    if (captured && (captured.version !== 1 || !['default', 'project-only'].includes(captured.mode)
      || (captured.mode === 'project-only' && !captured.projectId))) {
      throw new AppError(409, 'Invalid context scope. Start a new Run.');
    }

    const selected = await this.forProject(userId, captured?.projectId);
    if (captured && !sameContextScope(captured, selected)) {
      throw new AppError(409, 'Context scope changed. Start a new Run.');
    }
    if (!conversationId) return captured ?? selected;

    const conversation = await this.conversations.getConversationById(conversationId);
    if (conversation?.userId !== userId) throw new AppError(404, 'Conversation not found');

    if (conversation.purpose && conversation.purpose !== 'chat') {
      if (!captured) throw new AppError(409, 'Internal work requires its parent context scope.');
      return captured;
    }

    const current = await this.forProject(userId, conversation.projectId);
    if (captured && !sameContextScope(captured, current)) {
      throw new AppError(409, 'Conversation scope changed. Start a new Run.');
    }
    return current;
  }
}
