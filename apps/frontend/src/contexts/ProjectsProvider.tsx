import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Project } from '@gaia-framework/browser-sdk';
import { useServices } from '../hooks/useServices';
import { useAuth, useUserEvents } from '../hooks';
import { useConversation } from '../hooks/useConversation';
import { ProjectsContext } from './ProjectsContext';

export function ProjectsProvider({ children }: Readonly<{ children: ReactNode }>) {
  const { currentUser } = useAuth();

  return (
    <OwnedProjectsProvider key={currentUser?.id ?? 'signed-out'}>
      {children}
    </OwnedProjectsProvider>
  );
}

function OwnedProjectsProvider({ children }: Readonly<{ children: ReactNode }>) {
  const { projectsService } = useServices();
  const { conversations, setConversationProject } = useConversation();
  const { subscribe } = useUserEvents();
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);

    try {
      const result = await projectsService.list({ signal: controller.signal });
      if (controller.signal.aborted) return;

      setProjects(result);
      setError('');
    } catch {
      if (!controller.signal.aborted)
        setError('Unable to load projects. Try refreshing.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [projectsService]);

  useEffect(() => {
    void refresh();
    const unsubscribe = subscribe((event) => {
      if (event.type === 'project.updated') void refresh();
    });
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', onFocus);

    return () => {
      request.current?.abort();
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh, subscribe]);

  async function move(conversationId: string, projectId: string | null) {
    await projectsService.moveConversation(conversationId, projectId);
    setConversationProject(conversationId, projectId);
  }

  async function remove(project: Project) {
    await projectsService.delete(project.id);
    for (const conversation of conversations) {
      if (conversation.projectId === project.id)
        setConversationProject(conversation.id, null);
    }

    await refresh();
  }

  return (
    <ProjectsContext.Provider
      value={{ projects, loading, error, refresh, move, remove }}
    >
      {children}
    </ProjectsContext.Provider>
  );
}
