import { createContext, useContext } from 'react';
import type { Project } from '@gaia-framework/browser-sdk';

export interface ProjectsState {
  projects: Project[];
  loading: boolean;
  error: string;
  refresh: () => Promise<void>;
  move: (conversationId: string, projectId: string | null) => Promise<void>;
  remove: (project: Project) => Promise<void>;
}

export const ProjectsContext = createContext<ProjectsState | null>(null);

export function useProjects(): ProjectsState {
  const context = useContext(ProjectsContext);
  if (!context) throw new Error('ProjectsProvider is required');

  return context;
}
