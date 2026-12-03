import type { Assistant } from '@gaia-framework/browser-sdk';
import { useConversation } from '../../hooks/useConversation';
import useModels from '../../hooks/useModels';

export function useCreateProjectChat() {
  const { addConversation } = useConversation();
  const { selectedModel } = useModels();

  const createProjectChat = (projectId: string, assistant?: Assistant | null) =>
    addConversation('New chat', assistant?.model ?? selectedModel, undefined,
      assistant === null ? null : assistant?.id, { projectId });

  return { createProjectChat, canCreateChat: Boolean(selectedModel) };
}
