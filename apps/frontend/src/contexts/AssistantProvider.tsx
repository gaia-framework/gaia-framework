import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import React, { useEffect, useMemo, useState } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router-dom';
import type { Assistant } from '@gaia-framework/browser-sdk';
import { useAuth } from '../hooks';
import { useConversation } from '../hooks/useConversation';
import { useServices } from '../hooks/useServices';
import logger from '../utils/logger';
import { AssistantContext } from './AssistantContext';

interface ProviderProps {
  children: React.ReactNode;
}

export const AssistantProvider: React.FC<ProviderProps> = ({ children }) => {
  const [assistants, setAssistants] = useState<Assistant[]>([]);
  const { accessToken, useCookies } = useAuth();
  const { activeConversationId, conversations, currentConversation } = useConversation();

  const { assistantService } = useServices();
  const location = useLocation();
  const navigate = useNavigate();
  const routeMatch = matchPath('/conversations/:conversationId', location.pathname);
  const isConversationRoute = Boolean(routeMatch?.params.conversationId);

  const draftAssistantId = useMemo(() => {
    if (location.pathname !== '/') {
      return null;
    }

    const searchParams = new URLSearchParams(location.search);
    return searchParams.get('assistant');
  }, [location.pathname, location.search]);

  const conversationAssistantId = useMemo(() => {
    if (!isConversationRoute) {
      return null;
    }

    return (
      (currentConversation?.id === activeConversationId ? currentConversation?.assistantId : undefined) ??
      conversations.find((conversation) => conversation.id === activeConversationId)?.assistantId ??
      null
    );
  }, [activeConversationId, conversations, currentConversation, isConversationRoute]);

  const activeAssistantId = conversationAssistantId ?? draftAssistantId;
  const currentAssistant = useMemo(
    () => assistants.find((assistant) => assistant.id === activeAssistantId) ?? null,
    [assistants, activeAssistantId]
  );

  useEffect(() => {
    logger.log(`ActiveAssistantId useEffect: ${activeAssistantId}`);
  }, [activeAssistantId]);

  useEffect(() => {
    let isCancelled = false;

    const loadAssistants = async () => {
      if (accessToken || useCookies) {
        try {
          const response = await assistantService.getAssistants();
          if (response && !isCancelled) {
            const mappedData = response.assistants.map((item: any) => ({
              id: item.id,
              name: item.name,
              description: item.description,
              instructions: item.instructions,
              createdAt: item.createdAt,
              createdBy: item.createdBy,
              model: item.model,
              tools: item.tools,
              delegation: item.delegation,
              voiceDelegationMode: item.voiceDelegationMode,
            }));

            mappedData.sort((a: any, b: any) => {
              return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
            });

            setAssistants(mappedData);
          }
        } catch (error) {
          logger.log("Error finding assistants: " + error);
        }
      } else if (!isCancelled) {
        setAssistants([]);
      }
    };

    void loadAssistants();

    return () => {
      isCancelled = true;
    };
  }, [accessToken, useCookies, assistantService]);

  const setActiveAssistant = (id: string | null) => {
    logger.log(`Setting active assistant id in context: ${id}`);

    const nextSearchParams = new URLSearchParams();

    if (id) {
      nextSearchParams.set('assistant', id);
    }

    navigate({
      pathname: '/',
      search: nextSearchParams.toString() ? `?${nextSearchParams.toString()}` : '',
    });
  };

  const resetActiveAssistant = () => {
    if (isConversationRoute) {
      return;
    }

    if (location.pathname !== '/' || draftAssistantId) {
      navigate({ pathname: '/', search: '' });
    }
  };

  const addAssistant = async (
    name: string,
    model: string,
    description: string,
    instructions: string,
    tools?: string[],
    delegation?: DelegationSettings,
    voiceDelegationMode?: Assistant['voiceDelegationMode'],
  ) => {
    const assistant = await assistantService.createAssistant(
      name,
      description,
      model,
      instructions,
      tools,
      delegation,
      voiceDelegationMode,
    );

    setAssistants(prevAssistants => {
      return [...prevAssistants, {
        id: assistant.id,
        name: assistant.name,
        description: assistant.description,
        instructions: assistant.instructions,
        createdAt: assistant.createdAt,
        createdBy: assistant.createdBy,
        model: assistant.model,
        tools: assistant.tools,
        delegation: assistant.delegation,
        voiceDelegationMode: assistant.voiceDelegationMode,
      }];
    });
  };

  const removeAssistant = async (id: string) => {
    await assistantService.deleteAssistant(id);

    setAssistants(prevAssistants => {
      return prevAssistants.filter(assistant => assistant.id !== id);
    });
  };

  const updateAssistant = async (
    id: string,
    updates: {
      name: string;
      model: string;
      description: string;
      instructions: string;
      tools?: string[];
      delegation?: DelegationSettings;
      voiceDelegationMode?: Assistant['voiceDelegationMode'] | null;
    },
  ) => {
    const instructions = updates.instructions.trim();
    if (!instructions) {
      throw new Error('Assistant instructions are required');
    }

    const updated = await assistantService.updateAssistant(id, {
      name: updates.name,
      ...(updates.voiceDelegationMode !== undefined && { voiceDelegationMode: updates.voiceDelegationMode }),
      ...(updates.delegation ? { delegation: updates.delegation } : {}),
      description: updates.description,
      model: updates.model,
      instructions,
      ...(updates.tools !== undefined
        ? { tools: updates.tools.map(name => ({ name })) }
        : {}),
    });
    setAssistants(current => current.map(assistant => (
      assistant.id === id ? updated : assistant
    )));
  };

  return (
    <AssistantContext.Provider value={{
      assistants,
      activeAssistantId,
      currentAssistant,
      setActiveAssistant,
      addAssistant,
      removeAssistant,
      updateAssistant,
      resetActiveAssistant
    }}>
      {children}
    </AssistantContext.Provider>
  );
};
