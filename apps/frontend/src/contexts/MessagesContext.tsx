import React, { createContext } from 'react';
import type { ChatMessage, Image, RunFailureNotice } from '../types';

interface CompleteAssistantMessageOptions {
  runId?: string;
  conversationSources?: Exclude<ChatMessage['conversationSources'], undefined>;
  webSources?: Exclude<ChatMessage['webSources'], undefined>;
  voice?: Exclude<ChatMessage['voice'], undefined>;
  messageId?: string;
  sequence?: number;
  contentType?: 'text' | 'intermediate_text';
  contentItemId?: string;
  sessionId?: string;
  entryId?: string;
  entryIndex?: number;
  previousEntryId?: string | null;
  timelineItemId?: string;
  previousItemId?: string | null;
  turnId?: string;
  receivedSequence?: number;
  isIncomplete?: boolean;
}

interface StreamingAssistantMessageOptions {
  messageId?: string;
  voice?: Exclude<ChatMessage['voice'], undefined>;
  renderKey?: string;
  contentType?: 'text' | 'intermediate_text';
  contentItemId?: string;
  skipIfIntermediateTextAlreadyRepresented?: boolean;
  sessionId?: string;
  entryId?: string;
  entryIndex?: number;
  previousEntryId?: string | null;
  timelineItemId?: string;
  previousItemId?: string | null;
  turnId?: string;
  receivedSequence?: number;
}

interface AddUserMessageOptions {
  messageId?: string;
  renderKey?: string;
  sequence?: number;
  contentItemId?: string;
  sessionId?: string;
  entryId?: string;
  entryIndex?: number;
  previousEntryId?: string | null;
  timelineItemId?: string;
  previousItemId?: string | null;
  turnId?: string;
  receivedSequence?: number;
}

interface RegisterRealtimeMessageItemOptions {
  sequence?: number;
  messageId?: string;
  voice?: Exclude<ChatMessage['voice'], undefined>;
  sessionId?: string;
  entryId?: string;
  entryIndex?: number;
  previousEntryId?: string | null;
  timelineItemId?: string;
  previousItemId?: string | null;
  contentItemId?: string;
  turnId?: string;
  receivedSequence?: number;
}

interface MessagesContextValue {
  messages: Map<string, ChatMessage[]>;
  runFailures?: Map<string, RunFailureNotice[]>;
  retryDraft?: { conversationId: string; text: string } | null;
  registerRealtimeMessageItem: (activeConversationId: string, role: 'user' | 'assistant', options: RegisterRealtimeMessageItemOptions) => void;
  removeRealtimeMessageItem: (activeConversationId: string, options: RegisterRealtimeMessageItemOptions) => void;
  addUserMessage: (content: string, activeConversationId: string, images?: Image[], options?: AddUserMessageOptions) => void;
  reconcileUserMessageIdentity: (content: string, activeConversationId: string, messageId: string) => void;
  associateRunWithMessages: (activeConversationId: string, runId: string, triggerMessageId?: string | null) => void;
  addAssistantMessage: (botResponse: ChatMessage['content'], activeConversationId: string) => void;
  completeStreamingAssistantMessage: (
    botResponse: ChatMessage['content'],
    activeConversationId: string,
    options?: CompleteAssistantMessageOptions
  ) => void;
  setMessages: React.Dispatch<React.SetStateAction<Map<string, ChatMessage[]>>>;
  addStreamingAssistantMessage: (activeConversationId: string, options?: StreamingAssistantMessageOptions) => void;
  updateStreamingAssistantMessage: (activeConversationId: string, text: string, options?: StreamingAssistantMessageOptions) => void;
  updateStreamingAssistantContentItem: (activeConversationId: string, contentItem: ChatMessage['content'][number], options?: StreamingAssistantMessageOptions) => void;
  removeStreamingFlagFromAssistantMessage: (activeConversationId: string) => void;
  discardStreamingAssistantMessage?: (activeConversationId: string) => void;
  markRunAssistantMessageIncomplete: (activeConversationId: string, runId: string, messageId?: string | null) => void;
  updateStreamingAssistantReasoning: (activeConversationId: string, reasoning: string) => void;
  addRunFailure?: (activeConversationId: string, failure: RunFailureNotice) => void;
  clearRunFailure?: (activeConversationId: string, runId: string) => void;
  requestRunRetry?: (activeConversationId: string, failure: RunFailureNotice) => void;
  consumeRetryDraft?: () => void;
}

export const MessagesContext = createContext<MessagesContextValue | undefined>(undefined);
