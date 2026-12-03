import { inject, injectable } from 'inversify';
import { v4 as uuid } from 'uuid';
import {
  ProjectError,
  type Project,
  type ProjectUpdate,
} from '../../../domain/models/projects/Project.js';
import type { ProjectRepository } from '../../../domain/ports/repositories/conversations/ProjectRepository.js';
import type { UserConversationEventPublisher } from '../../../domain/services/conversations/UserConversationEventPublisher.js';
import type { UserEventDispatcher } from '../../../domain/services/user-events/UserEventDispatcher.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../infrastructure/di/types.js';

@injectable()
export class ProjectAppService {
  constructor(
    @inject(CoreTypes.ProjectRepository)
    private readonly projects: ProjectRepository,
    @inject(CoreTypes.UserConversationEventPublisher)
    private readonly conversations: UserConversationEventPublisher,
    @inject(CoreTypes.UserEventDispatcher)
    private readonly events: UserEventDispatcher,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {}

  list(userId: string): Promise<Project[]> {
    return this.projects.list(userId);
  }

  async get(id: string, userId: string): Promise<Project> {
    const project = await this.projects.get(id, userId);
    if (!project) throw new ProjectError(404, 'Project not found');
    return project;
  }

  async create(
    userId: string,
    input: { name: string; instructions: string; defaultAssistantId?: string; memoryMode?: 'default' | 'project-only' },
  ): Promise<Project> {
    const now = new Date();
    const project: Project = {
      ...input,
      instructions: input.instructions.trim(),
      id: uuid(),
      userId,
      pinned: false,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    await this.projects.create(project);
    await this.publish(project.id, userId);
    return project;
  }

  async update(
    id: string,
    userId: string,
    input: ProjectUpdate,
  ): Promise<Project> {
    const project = await this.projects.update(id, userId, input);
    await this.publish(id, userId);
    return project;
  }

  async delete(id: string, userId: string): Promise<void> {
    const conversationIds = await this.projects.delete(id, userId);
    await this.publish(id, userId);
    for (const conversationId of conversationIds) {
      await this.conversations.publishConversationUpdated(
        conversationId,
        'updated',
        userId,
      );
    }
  }

  async move(
    conversationId: string,
    userId: string,
    projectId: string | null,
  ): Promise<void> {
    await this.projects.moveConversation(conversationId, userId, projectId);
    await this.conversations.publishConversationUpdated(
      conversationId,
      'updated',
      userId,
    );
  }

  private async publish(projectId: string, userId: string): Promise<void> {
    try {
      const now = new Date();
      await this.events.dispatch(
        {
          id: uuid(),
          userId,
          family: 'conversation',
          type: 'project.updated',
          aggregateType: 'project',
          aggregateId: projectId,
          payloadVersion: 1,
          payload: { projectId },
          occurredAt: now,
          createdAt: now,
        },
        { awaitDelivery: false },
      );
    } catch (error) {
      this.logger.warn(
        'Project notification unavailable; clients can reload projects',
        { projectId, error },
      );
    }
  }
}
