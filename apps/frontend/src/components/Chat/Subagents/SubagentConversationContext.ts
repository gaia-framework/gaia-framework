import { createContext, useContext } from 'react';
import type { RunDto, SubagentDto, TeamSummary } from '@gaia-framework/browser-sdk';

export interface SubagentTaskGroup {
  run: RunDto;
  title: string;
  workers: SubagentDto[];
  team?: TeamSummary;
  teamMode?: boolean;
  error?: string;
  authenticationRequired?: boolean;
}

export interface SubagentTaskGroupsActivity {
  conversationId?: string;
  groups: SubagentTaskGroup[];
  retry: () => void;
}

export interface SubagentConversationNavigation {
  groups: SubagentTaskGroup[];
  expanded: boolean;
  embedded?: boolean;
  open: (parentRunId?: string) => void;
}

export const SubagentConversationContext = createContext<SubagentConversationNavigation | undefined>(undefined);
export const useSubagentConversation = () => useContext(SubagentConversationContext);
