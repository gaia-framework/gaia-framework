export interface Project {
  id: string;
  userId: string;
  memoryMode?: 'default' | 'project-only';
  name: string;
  instructions: string;
  defaultAssistantId?: string;
  pinned: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectParams {
  defaultAssistantId?: string;
  memoryMode?: 'default' | 'project-only';
  name: string;
  instructions?: string;
}

export interface UpdateProjectParams {
  memoryMode?: 'project-only';
  name?: string;
  instructions?: string;
  defaultAssistantId?: string | null;
  pinned?: boolean;
  expectedRevision: number;
}
