export interface Project {
  id: string;
  userId: string;
  name: string;
  instructions: string;
  memoryMode?: 'default' | 'project-only';
  defaultAssistantId?: string;
  pinned: boolean;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectUpdate {
  memoryMode?: 'project-only';
  name?: string;
  instructions?: string;
  defaultAssistantId?: string | null;
  pinned?: boolean;
  expectedRevision: number;
}

export class ProjectError extends Error {
  constructor(
    public readonly status: 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'ProjectError';
  }
}
