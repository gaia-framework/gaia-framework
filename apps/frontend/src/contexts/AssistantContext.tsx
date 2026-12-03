import { createContext } from 'react';
import type { Assistant } from '@gaia-framework/browser-sdk';

interface AssistantContextValue {
  assistants: Assistant[];
  activeAssistantId: string | null;
  currentAssistant: Assistant | null;
  setActiveAssistant: (id: string | null) => void;
  addAssistant: (
    name: string,
    model: string,
    description: string,
    instructions: string,
    tools?: string[],
    delegation?: { enabled: boolean },
    voiceDelegationMode?: Assistant['voiceDelegationMode'],
  ) => Promise<void>;
  removeAssistant: (id: string) => Promise<void>;
  updateAssistant: (
    id: string,
    updates: {
      name: string;
      model: string;
      description: string;
      instructions: string;
      tools?: string[];
      delegation?: { enabled: boolean };
      voiceDelegationMode?: Assistant['voiceDelegationMode'] | null;
    },
  ) => Promise<void>;
  resetActiveAssistant: () => void;
}

export const AssistantContext = createContext<AssistantContextValue | undefined>(undefined);
