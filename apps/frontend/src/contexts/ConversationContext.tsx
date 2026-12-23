import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import React from 'react';
import type { Conversation, ConversationActivityType, UpdateConversationParams } from "@gaia-framework/browser-sdk";

interface ConversationContextValue {
  conversations: Conversation[];
  activeConversationId: string | null;
  setActiveConversation: (id: string | null) => Promise<void>;
  addConversation: (
    title: string,
    model: string,
    instructions?: string,
    assistantId?: string | null,
    options?: { activate?: boolean; fresh?: boolean; workUpdates?: 'inherit' | 'on_request'; delegation?: DelegationSettings; projectId?: string }
  ) => Promise<string>;
  setConversationProject: (id: string, projectId: string | null) => void;
  removeConversation: (id: string) => Promise<void>;
  updateConversation: (id: string, title: string, model: string, instructions?: string | null, delegation?: UpdateConversationParams['delegation'], fresh?: boolean, workUpdates?: 'inherit' | 'on_request') => void;
  markConversationActivity: (
    id: string,
    activityType?: ConversationActivityType,
    activityAt?: Date | string,
    latestMessageSequence?: number | null,
  ) => void;
  markConversationRead: (id: string, readThroughSequence?: number) => Promise<void>;
  isConversationActive: (id: string) => boolean;
  currentConversation: Conversation | null;
  resetConversation: () => void;
  startNewChat: () => void;
}

export const ConversationContext = React.createContext<ConversationContextValue | undefined>(undefined);
