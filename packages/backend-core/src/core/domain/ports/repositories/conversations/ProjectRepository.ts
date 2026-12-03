import type {
  Project,
  ProjectUpdate,
} from '../../../models/projects/Project.js';

export interface ProjectRepository {
  list(userId: string): Promise<Project[]>;
  get(id: string, userId: string): Promise<Project | null>;
  create(project: Project): Promise<void>;
  update(id: string, userId: string, input: ProjectUpdate): Promise<Project>;
  delete(id: string, userId: string): Promise<string[]>;
  moveConversation(
    conversationId: string,
    userId: string,
    projectId: string | null,
  ): Promise<void>;
}
