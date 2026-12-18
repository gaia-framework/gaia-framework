import type { CognitiveMemoryStore } from '../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import type { SubagentRepository } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';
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
    @inject(CoreTypes.CognitiveMemoryStore) private readonly memory?: CognitiveMemoryStore,
    @inject(CoreTypes.SubagentRepository) private readonly workers?: SubagentRepository,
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
    if (captured && !sameContextScope({ ...captured, fresh: undefined }, selected)) {
      throw new AppError(409, 'Context scope changed. Start a new Run.');
    }
    if (!conversationId) return captured ?? (await this.memory?.chatDefault(userId)
      ? Object.freeze({ ...selected, fresh: true as const }) : selected);

    const conversation = await this.conversations.getConversationById(conversationId);
    if (conversation?.userId !== userId) throw new AppError(404, 'Conversation not found');

    if (conversation.purpose && conversation.purpose !== 'chat') {
      if (!captured) throw new AppError(409, 'Internal work requires its parent context scope.');
      if (this.workers) {
        const worker = await this.workers.getByConversationId(userId, conversationId);
        if (!worker) throw new AppError(409, 'Missing parent context scope.');
        if (worker.parentConversationId) {
          const parent = await this.conversations.getConversationById(worker.parentConversationId);
          if (!parent || parent.userId !== userId || !!parent.fresh !== !!captured.fresh || (parent.projectId ?? null) !== captured.projectId)
            throw new AppError(409, 'Parent conversation scope changed. Start a new Run.');
        }
      }
      return captured;
    }

    const projectScope = await this.forProject(userId, conversation.projectId);
    const current = conversation.fresh
      ? Object.freeze({ ...projectScope, fresh: true as const })
      : conversation.workUpdates === 'on_request'
        ? Object.freeze({ ...projectScope, workUpdates: 'on_request' as const })
        : projectScope;
    if (captured && !sameContextScope(captured, current)) {
      throw new AppError(409, 'Conversation scope changed. Start a new Run.');
    }
    return current;
  }
}
