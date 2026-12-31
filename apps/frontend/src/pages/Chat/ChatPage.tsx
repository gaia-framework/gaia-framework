import {env as codeEnvironment} from '../../config/env';
import { hasViewableWebSources } from '../../utils/messageWebSources';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ReviewCompanionRun } from '../../components/Chat/Companion/RunDock';
import { FiBookOpen, FiCalendar, FiFileText, FiFolder } from 'react-icons/fi';
import { toast } from 'react-toastify';
import MessageList from '../../components/Chat/Messages/MessageList';
import { ConversationSubagents } from '../../components/Chat/Subagents/ConversationSubagents';
import { SubagentSessionNotice } from '../../components/Chat/Subagents/SubagentSessionNotice';
import RunRecoveryNotice from '../../components/Chat/Runs/RunRecoveryNotice';
import { ChatWorkspaceDesktop } from '../../components/Chat/ChatWorkspaceDesktop';
import { useMessages } from '../../hooks/useMessages';
import { useConversationImageRecovery } from '../../hooks/useConversationImageRecovery';
import { useSubagentParentRuns } from '../../hooks/useSubagentParentRuns';
import { useServices } from '../../hooks/useServices';
import { useVoiceRequestHistory } from '../../hooks/voice/useVoiceRequestHistory';
import { useConversation } from '../../hooks/useConversation';
import { useRunActivity } from '../../hooks/useRunActivity';
import { useConversationRuns } from '../../hooks/useConversationRuns';
import { useSettings } from '../../hooks/useSettings';
import { useConversationWindow } from './useConversationWindow';
import { conversationSourceAccess } from '../../contexts/conversationSourceAccess';
import './ChatPage.css';
import InputArea from '../../components/Chat/InputArea/InputArea';
import { useVoiceCallDock } from '../../components/Chat/Voice/VoiceCallShell';
import logger from '../../utils/logger';
import type { ChatContentItem as MessageContentItem, ChatMessage } from '../../types';
import type { PendingConversationRun } from '../../contexts/RunActivityContext';
import {
  buildRecoveredRunMessageContent,
  getSavedMessageMetadata,
  getRecoveredMessageMetadata,
  getRunResponseMetadata,
  createRunFailureNotice,
  formatStoppedOutput,
  getResultMessageContent,
  getTextContent,
  retainIntermediateContent,
} from '../../utils/runMessageUtils';
import { retainToolContent } from '../../utils/toolPresentation';
import { applyAcknowledgedToolApproval, getApprovalToolInvocationIds, mergeToolInvocation } from '../../utils/toolInvocationState';

const inflightConversationMessageLoads = new Map<string, Promise<ChatMessage[]>>();
const CHAT_MESSAGE_DEBUG_PREFIX = '[ChatMessages]';
const ChatCode = React.lazy(() => import('../Code/conversation/ChatCode'));
const CHAT_MESSAGE_DEBUG_ENABLED = import.meta.env.VITE_DEBUG_CHAT_MESSAGES === 'true';
const CHAT_MESSAGE_DEBUG_MESSAGE_LIMIT = 12;

const logChatMessagesDebug = (event: string, payload: Record<string, unknown>) => {
  if (!CHAT_MESSAGE_DEBUG_ENABLED) {
    return;
  }

  logger.debug(CHAT_MESSAGE_DEBUG_PREFIX, event, payload);
};

const summarizeMessage = (message: ChatMessage, index: number) => ({
  index,
  role: message.role,
  id: message.id ?? null,
  sequence: message.sequence ?? null,
  isStreaming: message.isStreaming ?? false,
  content: normalizeMessageContent(message.content).map((item) => ({
    type: item.type,
    text: item.text ? item.text.slice(0, 80) : undefined,
    toolInvocationId: item.type === 'tool_invocation' ? item.toolInvocationId ?? null : undefined,
    status: item.type === 'tool_invocation' ? item.status ?? null : undefined,
  })),
});

const summarizeMessages = (messagesForConversation: ChatMessage[]) => (
  messagesForConversation
    .slice(Math.max(0, messagesForConversation.length - CHAT_MESSAGE_DEBUG_MESSAGE_LIMIT))
    .map((message, offset) => summarizeMessage(
      message,
      messagesForConversation.length > CHAT_MESSAGE_DEBUG_MESSAGE_LIMIT
        ? messagesForConversation.length - CHAT_MESSAGE_DEBUG_MESSAGE_LIMIT + offset
        : offset,
    ))
);

const summarizeMessageDebugSnapshot = (messagesForConversation: ChatMessage[]) => ({
  count: messagesForConversation.length,
  omittedCount: Math.max(0, messagesForConversation.length - CHAT_MESSAGE_DEBUG_MESSAGE_LIMIT),
  latestMessages: summarizeMessages(messagesForConversation),
});

const getConversationLoadKey = (conversationId: string, includeIntermediate: boolean) => {
  return `${conversationId}:${includeIntermediate ? 'with-intermediate' : 'conversation-only'}`;
};

const hasPersistedConversationMessages = (messagesForConversation: ChatMessage[]) => {
  return messagesForConversation.some((message) => message.role === 'user' || (message.role === 'assistant' && !message.isStreaming));
};

const normalizeMessageContent = (content: unknown) => {
  if (typeof content === 'string') {
    return [{
      type: 'text',
      text: content.trim(),
      url: '',
      toolInvocationId: '',
      toolId: '',
      functionName: '',
      status: '',
      displayArguments: null,
      displayResult: null,
    }];
  }

  if (!Array.isArray(content)) {
    return [];
  }

  return content.map((item) => ({
    type: item.type,
    text: item.text?.trim() ?? '',
    // Delivery signatures rotate; only canonical media identity participates in reconciliation.
    url: item.mediaId ? '' : item.url ?? '',
    ...(item.mediaId ? { mediaId: item.mediaId } : {}),
    ...(item.type === 'image' && item.editSelection ? { maskMediaId: item.editSelection.maskMediaId } : {}),
    toolInvocationId: item.toolInvocationId ?? '',
    toolId: item.toolId ?? '',
    functionName: item.functionName ?? '',
    status: item.status ?? '',
    displayArguments: item.displayArguments ?? null,
    displayResult: item.displayResult ?? null,
  }));
};

const areEquivalentMessageContents = (left: ChatMessage['content'], right: ChatMessage['content']) => {
  return JSON.stringify(normalizeMessageContent(left)) === JSON.stringify(normalizeMessageContent(right));
};

const getRealtimeSourceMetadata = (message: ChatMessage) => message.realtime?.source;

const isSameRealtimeSourceMessage = (localMessage: ChatMessage, fetchedMessage: ChatMessage) => {
  const localSource = getRealtimeSourceMetadata(localMessage);
  const fetchedSource = getRealtimeSourceMetadata(fetchedMessage);

  if (!localSource || !fetchedSource) {
    return false;
  }

  if (localMessage.role !== fetchedMessage.role) {
    return false;
  }

  if (localSource.entryId && localSource.sessionId && localSource.sessionId === fetchedSource.sessionId
    && localSource.entryId === fetchedSource.entryId) return true;

  return Boolean(
    localSource.timelineItemId
    && fetchedSource.timelineItemId
    && localSource.timelineItemId === fetchedSource.timelineItemId
  );
};

const getNormalizedContentText = (item: MessageContentItem) => (
  'text' in item && typeof item.text === 'string' ? item.text.replace(/\s+/g, ' ').trim() : ''
);

const isTextContentRepresented = (item: MessageContentItem, content: MessageContentItem[]) => {
  const text = getNormalizedContentText(item);

  if (!text) {
    return true;
  }

  const contentItemId = 'contentItemId' in item ? item.contentItemId : undefined;

  return content.some((otherItem) => {
    if (otherItem.type !== item.type) {
      return false;
    }

    if (contentItemId && (!('contentItemId' in otherItem) || otherItem.contentItemId !== contentItemId)) {
      return false;
    }

    const otherText = getNormalizedContentText(otherItem);

    if (!otherText) {
      return false;
    }

    return otherText === text || otherText.includes(text) || text.includes(otherText);
  });
};

const isToolInvocationRepresented = (item: MessageContentItem, content: MessageContentItem[]) => {
  if (item.type !== 'tool_invocation') {
    return false;
  }

  return content.some((otherItem) => (
    otherItem.type === 'tool_invocation'
    && (
      (item.toolInvocationId && otherItem.toolInvocationId === item.toolInvocationId)
      || (item.contentItemId && otherItem.contentItemId === item.contentItemId)
    )
  ));
};

const isSameToolInvocation = (left: MessageContentItem, right: MessageContentItem) => (
  left.type === 'tool_invocation'
  && right.type === 'tool_invocation'
  && Boolean(
    (left.toolInvocationId && right.toolInvocationId && left.toolInvocationId === right.toolInvocationId)
    || (left.contentItemId && right.contentItemId && left.contentItemId === right.contentItemId)
  )
);

const settleSupersededApprovalMessages = (messages: ChatMessage[]) => {
  const owners: Array<{ content: MessageContentItem[]; index: number }> = [];

  return messages.map(message => {
    const content: MessageContentItem[] = [];

    message.content.forEach(item => {
      const owner = message.role === 'assistant' && item.type === 'tool_invocation'
        ? owners.find(candidate => isSameToolInvocation(candidate.content[candidate.index], item))
        : undefined;
      const existing = owner?.content[owner.index];

      if (owner && existing?.type === 'tool_invocation' && item.type === 'tool_invocation') {
        owner.content[owner.index] = mergeToolInvocation(existing, item);
      } else {
        if (message.role === 'assistant' && item.type === 'tool_invocation') owners.push({ content, index: content.length });

        content.push(item);
      }
    });

    return { ...message, content };
  }).filter(message => message.content.length > 0 || hasViewableWebSources(message));
};

const isStreamingAssistantRepresentedByFetchedMessage = (localMessage: ChatMessage, fetchedMessage: ChatMessage) => {
  if (localMessage.role !== 'assistant' || !localMessage.isStreaming || fetchedMessage.role !== 'assistant') {
    return false;
  }

  const visibleLocalContent = localMessage.content.filter((item) => {
    if (item.type === 'text' || item.type === 'intermediate_text' || item.type === 'reasoning_text') {
      return Boolean(getNormalizedContentText(item));
    }

    return item.type === 'tool_invocation';
  });

  if (visibleLocalContent.length === 0 && !localMessage.reasoningText?.trim()) {
    return false;
  }

  const contentIsRepresented = visibleLocalContent.every((item) => {
    if (item.type === 'text' || item.type === 'intermediate_text' || item.type === 'reasoning_text') {
      return isTextContentRepresented(item, fetchedMessage.content);
    }

    return isToolInvocationRepresented(item, fetchedMessage.content);
  });

  if (!contentIsRepresented) {
    return false;
  }

  const transientReasoning = localMessage.reasoningText?.trim();

  if (!transientReasoning) {
    return true;
  }

  return fetchedMessage.content.some((item) => (
    item.type === 'reasoning_text'
    && getNormalizedContentText(item).length > 0
    && getNormalizedContentText(item).includes(transientReasoning.replace(/\s+/g, ' '))
  ));
};

export const filterDisplayContent = (
  messages: ChatMessage[],
  options: { showIntermediateMessages?: boolean; showReasoningText?: boolean; showToolInvocations?: boolean },
) => {
  const reconciledMessages = settleSupersededApprovalMessages(messages);

  if (options.showIntermediateMessages && options.showReasoningText !== false && options.showToolInvocations !== false) {
    return reconciledMessages;
  }

  return reconciledMessages.map((message) => ({
      ...message,
      content: message.content.filter((item) => (
        retainIntermediateContent(item, options.showIntermediateMessages)
        && (options.showReasoningText !== false || item.type !== 'reasoning_text')
        && retainToolContent(item, options.showToolInvocations !== false)
      )),
    }));
};

const retainLiveCaption = (fetched: ChatMessage, local: ChatMessage, item: ChatMessage['content'][number]) => {
  if (item.type !== 'text' || fetched.voice?.kind !== 'spoken' || local.voice?.kind !== 'spoken'
    || fetched.voice.sessionId !== local.voice.sessionId || fetched.role !== local.role
    || !(fetched.id && fetched.id === local.id || isSameRealtimeSourceMessage(fetched, local))) return item;

  const localText = local.content.filter(candidate => candidate.type === 'text');
  const fetchedText = fetched.content.filter(candidate => candidate.type === 'text');
  const latest = localText[0];

  // A canonical Live entry appends provider fragments in delivery order. History
  // persistence can lag the pushed caption; an exact prefix cannot supersede it.
  // Different text remains authoritative, as do all fetched media and metadata.
  return localText.length === 1 && fetchedText.length === 1 && latest?.type === 'text'
    && latest.text.length > item.text.length && latest.text.startsWith(item.text)
    ? { ...item, text: latest.text } : item;
};

const retainMessagePresentation = (fetched: ChatMessage, local: ChatMessage): ChatMessage => ({
  ...fetched,
  ...(fetched.id && fetched.id === local.id && fetched.webSources === undefined && local.webSources
    ? { webSources: local.webSources } : {}),
  ...(local.renderKey ? { renderKey: local.renderKey } : {}),
  content: Array.isArray(fetched.content) && Array.isArray(local.content) ? fetched.content.map(item => {
    if (item.type !== 'image' || !item.mediaId) return retainLiveCaption(fetched, local, item);

    const preview = local.content.find(candidate => candidate.type === 'image'
      && candidate.mediaId === item.mediaId && candidate.url.startsWith('data:image/'));
    // Uploaded bytes already represent this immutable media ID. Keep them for this
    // page; history remains authoritative for content, metadata and remote URLs.
    return preview?.type === 'image' ? { ...item, url: preview.url } : item;
  }) : fetched.content,
});

export const mergeFetchedMessages = (
  fetchedMessages: ChatMessage[],
  localMessages: ChatMessage[],
  latestConversationSequence?: number,
) => {
  if (localMessages.length === 0) {
    return fetchedMessages;
  }

  const localTools = settleSupersededApprovalMessages(localMessages)
    .filter(message => message.role === 'assistant').flatMap(message => message.content);

  fetchedMessages = fetchedMessages.map(message => message.role !== 'assistant' ? message : {
    ...message,
    content: message.content.map(item => {
      const existing = localTools.find(local => isSameToolInvocation(local, item));

      return existing?.type === 'tool_invocation' && item.type === 'tool_invocation'
        ? mergeToolInvocation(existing, item)
        : item;
    }),
  });

  const mergedMessages: ChatMessage[] = [];
  const pendingLocalMessages: ChatMessage[] = [];
  let nextFetchedIndex = 0;
  const latestFetchedSequence = getLatestPersistedSequence(fetchedMessages);
  const latestLocalPersistedSequence = getLatestPersistedSequence(localMessages);
  const fetchedHistoryIsCurrent = latestConversationSequence === undefined
    || latestFetchedSequence === undefined
    || latestFetchedSequence >= latestConversationSequence;

  logChatMessagesDebug('mergeFetchedMessages:start', {
    fetchedCount: fetchedMessages.length,
    localCount: localMessages.length,
    latestConversationSequence: latestConversationSequence ?? null,
    latestFetchedSequence: latestFetchedSequence ?? null,
    latestLocalPersistedSequence: latestLocalPersistedSequence ?? null,
    fetchedHistoryIsCurrent,
    fetchedMessages: summarizeMessages(fetchedMessages),
    localMessages: summarizeMessages(localMessages),
  });

  const isTransientLocalMessage = (message: ChatMessage) => (
    !message.id
    && (message.sequence === undefined || message.sequence === null)
  );

  const canMatchByContent = (localMessage: ChatMessage, fetchedMessage: ChatMessage) => {
    if (localMessage.id && fetchedMessage.id && localMessage.id !== fetchedMessage.id) {
      return false;
    }

    if (!isTransientLocalMessage(localMessage)) {
      return true;
    }

    if (!fetchedHistoryIsCurrent) {
      return false;
    }

    if (latestLocalPersistedSequence !== undefined) {
      return fetchedMessage.sequence !== undefined
        && fetchedMessage.sequence !== null
        && fetchedMessage.sequence > latestLocalPersistedSequence;
    }

    if (localMessage.role !== 'user') {
      return true;
    }

    return fetchedMessages.length <= localMessages.length;
  };

  const findFetchedMatchIndex = (localMessage: ChatMessage) => {
    const metadataMatchIndex = fetchedMessages.findIndex((fetchedMessage, index) => (
      index >= nextFetchedIndex
      && isSameRealtimeSourceMessage(localMessage, fetchedMessage)
    ));

    if (metadataMatchIndex !== -1) {
      return metadataMatchIndex;
    }

    if (localMessage.id) {
      const idMatchIndex = fetchedMessages.findIndex((fetchedMessage, index) => (
        index >= nextFetchedIndex
        && fetchedMessage.id === localMessage.id
      ));

      if (idMatchIndex !== -1) {
        return idMatchIndex;
      }
    }

    return fetchedMessages.findIndex((fetchedMessage, index) => (
      index >= nextFetchedIndex
      && fetchedMessage.role === localMessage.role
      && canMatchByContent(localMessage, fetchedMessage)
      && areEquivalentMessageContents(fetchedMessage.content, localMessage.content)
    ));
  };

  const hasMergedMessage = (candidate: ChatMessage) => {
    const matches = (message: ChatMessage) => Boolean(candidate.id && message.id === candidate.id)
      || isSameRealtimeSourceMessage(candidate, message);

    return mergedMessages.some(matches) || pendingLocalMessages.some(matches);
  };

  const flushPendingLocalMessages = () => {
    if (pendingLocalMessages.length === 0) {
      return;
    }

    mergedMessages.push(...pendingLocalMessages);
    pendingLocalMessages.length = 0;
  };

  const appendFetchedThrough = (targetFetchedIndex: number, matchedLocal?: ChatMessage) => {
    while (nextFetchedIndex <= targetFetchedIndex && nextFetchedIndex < fetchedMessages.length) {
      const fetched = fetchedMessages[nextFetchedIndex];

      mergedMessages.push(nextFetchedIndex === targetFetchedIndex && matchedLocal
        ? retainMessagePresentation(fetched, matchedLocal)
        : fetched);
      nextFetchedIndex += 1;
    }
  };

  localMessages.forEach((localMessage) => {
    if (isTransientLocalMessage(localMessage) && localMessage.role === 'assistant' && localMessage.isStreaming) {
      const representedFetchedIndex = fetchedMessages.findIndex((fetchedMessage, index) => (
        index >= nextFetchedIndex
        && isStreamingAssistantRepresentedByFetchedMessage(localMessage, fetchedMessage)
      ));

      if (representedFetchedIndex !== -1) {
        flushPendingLocalMessages();
        appendFetchedThrough(representedFetchedIndex, localMessage);

        return;
      }
    }

    const fetchedIndex = findFetchedMatchIndex(localMessage);

    if (fetchedIndex !== -1) {
      flushPendingLocalMessages();
      appendFetchedThrough(fetchedIndex, localMessage);

      return;
    }

    if (!hasMergedMessage(localMessage)) {
      pendingLocalMessages.push(localMessage);
    }
  });

  appendFetchedThrough(fetchedMessages.length - 1);
  flushPendingLocalMessages();

  logChatMessagesDebug('mergeFetchedMessages:done', {
    mergedCount: mergedMessages.length,
    mergedMessages: summarizeMessages(mergedMessages),
  });

  return mergedMessages;
};

const hasVisibleStreamingAssistant = (messagesForConversation: ChatMessage[], showReasoningText = true) => {
  return messagesForConversation.some((message) => {
    if (message.role !== 'assistant' || !message.isStreaming) {
      return false;
    }

    const hasVisibleContent = message.content.some((item) => {
      if (item.type === 'text' || item.type === 'intermediate_text') {
        return Boolean(item.text?.trim());
      }

      if (item.type === 'reasoning_text') {
        return showReasoningText && Boolean(item.text?.trim());
      }

      return item.type === 'tool_invocation';
    });

    return hasVisibleContent || (showReasoningText && Boolean(message.reasoningText?.trim()));
  });
};

const hasAssistantResponseAfterLatestUser = (messagesForConversation: ChatMessage[]) => {
  const latestUserIndex = [...messagesForConversation]
    .map((message, index) => ({ message, index }))
    .reverse()
    .find(({ message }) => message.role === 'user')?.index ?? -1;

  const latestStreamingAssistantIndex = [...messagesForConversation]
    .map((message, index) => ({ message, index }))
    .reverse()
    .find(({ message }) => message.role === 'assistant' && message.isStreaming)?.index ?? -1;

  return messagesForConversation.some((message, index) => (
    index > latestUserIndex
    && index > latestStreamingAssistantIndex
    && message.role === 'assistant'
    && !message.isStreaming
  ));
};

const getLatestPersistedSequence = (messagesForConversation: ChatMessage[]) => {
  return messagesForConversation.reduce<number | undefined>((latest, message) => {
    if (message.sequence === undefined || message.sequence === null) {
      return latest;
    }

    return latest === undefined ? message.sequence : Math.max(latest, message.sequence);
  }, undefined);
};

const needsPersistedRefresh = (
  messagesForConversation: ChatMessage[],
  latestConversationSequence?: number,
) => {
  if (!hasPersistedConversationMessages(messagesForConversation)) {
    return true;
  }

  const latestPersistedSequence = getLatestPersistedSequence(messagesForConversation);

  if (latestPersistedSequence === undefined || latestConversationSequence === undefined) {
    return false;
  }

  return latestConversationSequence > latestPersistedSequence;
};

const Chat: React.FC<{ search?: string; onExitSource?: () => void }> = ({ search, onExitSource }) => {
  const { conversationId } = useParams();
  const reviewRunId = React.useContext(ReviewCompanionRun);
  const [desktopMount, setDesktopMount] = useState<HTMLDivElement | null>(null);
  const chatContainerRef = useRef<HTMLDivElement>(null);
  const loadedConversationIdsRef = useRef<Set<string>>(new Set());
  const loadedConversationHistoryModesRef = useRef<Map<string, boolean>>(new Map());
  const appliedConversationMessageLoadsRef = useRef<Set<Promise<ChatMessage[]> | ChatMessage[]>>(new Set());
  const recoveredApprovalLinksRef = useRef<Set<string>>(new Set());
  const approvalLinkSearch = search ?? '';
  const params = new URLSearchParams(approvalLinkSearch);
  const sourceId = params.get('messageId') || undefined;
  const origin = sourceId && params.get('fromChat') || undefined;
  const answer = sourceId && params.get('fromAnswer') || undefined;
  const [sourceUnavailable, setSourceUnavailable] = useState<string>();
  const {
    activeConversationId, currentConversation, markConversationActivity, markConversationRead,
    conversations, deletedConversationIds, conversationRecallEnabled, retryConversationLoad,
  } = useConversation();
  const {
    messages,
    setMessages,
    associateRunWithMessages = () => undefined,
    addStreamingAssistantMessage,
    updateStreamingAssistantMessage,
    updateStreamingAssistantContentItem,
    updateStreamingAssistantReasoning,
    completeStreamingAssistantMessage,
    discardStreamingAssistantMessage = () => undefined,
    markRunAssistantMessageIncomplete = () => undefined,
    addRunFailure = () => undefined,
    runFailures = new Map(),
    requestRunRetry = () => undefined,
  } = useMessages();
  const messagesRef = useRef(messages);
  const { messageService, runChatService } = useServices();
  const {
    pendingRuns = new Map<string, PendingConversationRun>(),
    setPendingRunApproval,
    clearPendingRun,
    recoverPendingRun,
    isConversationWaiting,
  } = useRunActivity();
  const { settings } = useSettings();
  const approvalRequestsRef = useRef(new Map<string, {
    controller: AbortController;
    conversationId: string;
    runId: string;
    approval: NonNullable<PendingConversationRun['pendingApproval']>;
    retryAfterRecovery: boolean;
  }>());
  const approvalScopeRef = useRef({ activeConversationId, pendingRuns, runChatService, setPendingRunApproval });

  approvalScopeRef.current = { activeConversationId, pendingRuns, runChatService, setPendingRunApproval };
  useEffect(() => {
    const requests = approvalRequestsRef.current;

    return () => {
      requests.forEach(({ controller, conversationId, runId }) => {
        controller.abort();

        const scope = approvalScopeRef.current;
        const run = scope.pendingRuns.get(conversationId);

        if (scope.runChatService === runChatService && run?.runId === runId && !run.pendingApproval) {
          scope.setPendingRunApproval(conversationId, runId, null, { expectedApprovalRequestId: null, recoveryState: 'detached' });
        }
      });
      requests.clear();
    };
  }, [activeConversationId, runChatService]);

  const voice = useVoiceCallDock();
  const current = currentConversation?.id === activeConversationId && (!conversationId || conversationId === activeConversationId)
    ? currentConversation : undefined;
  const deleted = !!conversationId && !!deletedConversationIds?.has(conversationId);
  const paged = !deleted && !!current?.messagePagingSupported && typeof messageService.getPage === 'function';
  const needsSummary = !!conversationId && !current && typeof messageService.getPage === 'function';
  const historyBlocked = deleted || needsSummary;
  const sourceAccess = useMemo(() => conversationSourceAccess(
    conversations, deletedConversationIds, conversationRecallEnabled, activeConversationId, current?.fresh,
  ), [conversations, deletedConversationIds, conversationRecallEnabled, activeConversationId, current?.fresh]);
  const blockedSource = !!(origin || answer) && (!origin || !answer || !paged || !sourceAccess.allows(origin));
  const viewport = useConversationWindow({
    id: paged && !blockedSource ? current?.id : undefined,
    target: sourceId,
    origin,
    answer,
    revision: current?.latestMessageSequence,
    hasUnread: current?.hasUnread,
    service: messageService,
    container: chatContainerRef,
    discardLatest: id => {
      setMessages(previous => {
        if (!previous.has(id)) return previous;
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
    },
    updateLatest: (page, through) => {
      if (!activeConversationId) return;
      setMessages(previous => {
        const next = new Map(previous);
        const ids = new Set(page.map(row => row.id));
        const local = (previous.get(activeConversationId) ?? []).filter(row =>
          !row.sequence || ids.has(row.id) || row.sequence > (through ?? 0));
        next.set(activeConversationId, mergeFetchedMessages(page, local, through));
        return next;
      });
    },
    acknowledge: through => {
      if (current?.hasUnread) void markConversationRead(current.id, through);
    },
  });
  // Only an accepted local send should take a reader out of a historical window.
  // A background response or an admission for a page already left must not move them.
  const viewedRoute = useRef<string | undefined>(undefined);
  const routeKey = JSON.stringify([activeConversationId, search]);
  React.useLayoutEffect(() => {
    viewedRoute.current = routeKey;
    return () => { viewedRoute.current = undefined; };
  }, [routeKey]);
  const followAcceptedMessage = () => {
    if (viewedRoute.current !== routeKey) return;
    if (sourceId) onExitSource?.();
    else if (paged && !viewport.following) viewport.latest();
  };

  const activeMessages = useMemo(() => {
    if (!activeConversationId || historyBlocked || blockedSource) return [];
    const tail = messages.get(activeConversationId) ?? [];
    const rows = viewport.history ?? (viewport.prefix.length ? [...viewport.prefix, ...tail] : tail);
    return filterDisplayContent(sourceAccess.visibleMessages(rows), settings);
  }, [activeConversationId, messages, settings, viewport.history, viewport.prefix, sourceAccess, historyBlocked, blockedSource]);
  const activePendingRun = activeConversationId ? pendingRuns.get(activeConversationId) : undefined;
  const [subagentInspectorOpen, setSubagentInspectorOpen] = useState(false);
  const subagentHistory = useSubagentParentRuns(activeConversationId, activePendingRun?.runId,
    currentConversation?.id === activeConversationId ? currentConversation.latestMessageSequence : undefined);
  const conversationRuns = useConversationRuns(activeConversationId, runChatService, activePendingRun);
  const isActiveRunCancelling = activePendingRun?.statusDetail === 'cancelling';
  const pendingApproval = activePendingRun?.pendingApproval ?? null;
  const pendingApprovalForDisplay = activePendingRun?.recoveryState === 'attached' ? pendingApproval : null;
  const voiceRequests = useVoiceRequestHistory(activeConversationId ?? undefined, activeMessages);
  const showTypingIndicator = activeMessages.length > 0
    && activePendingRun?.recoveryState !== 'detached' && activePendingRun?.recoveryState !== 'restoring'
    && !isActiveRunCancelling
    && isConversationWaiting(activeConversationId)
    && !pendingApproval
    && !hasVisibleStreamingAssistant(activeMessages, settings.showReasoningText !== false)
    && !hasAssistantResponseAfterLatestUser(activeMessages);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    if (!activeConversationId) {
      return;
    }

    logChatMessagesDebug('render:activeMessages', {
      conversationId: activeConversationId,
      pendingApproval: pendingApproval ? {
        approvalRequestId: pendingApproval.approvalRequestId,
        gatedToolCallCount: pendingApproval.gatedToolCalls.length,
      } : null,
      showTypingIndicator,
      activeMessages: summarizeMessageDebugSnapshot(activeMessages),
      storedMessages: summarizeMessageDebugSnapshot(messages.get(activeConversationId) || []),
    });
  }, [activeConversationId, activeMessages, messages, pendingApproval, showTypingIndicator]);

  const handleApprovalDecision = useCallback(async (decision: 'approve' | 'reject') => {
    if (!activeConversationId || !activePendingRun?.pendingApproval) {
      return;
    }

    const { runId } = activePendingRun;
    const { approvalRequestId } = activePendingRun.pendingApproval;
    const approvalToolInvocationIds = getApprovalToolInvocationIds(
      messagesRef.current.get(activeConversationId) ?? [], runId, approvalRequestId,
    );
    const currentScope = approvalScopeRef.current;

    if (currentScope.activeConversationId !== activeConversationId
      || currentScope.runChatService !== runChatService
      || currentScope.pendingRuns.get(activeConversationId)?.runId !== runId
      || currentScope.pendingRuns.get(activeConversationId)?.pendingApproval?.approvalRequestId !== approvalRequestId) return;

    const requestKey = `${activeConversationId}:${runId}:${approvalRequestId}`;
    const previousRequest = approvalRequestsRef.current.get(requestKey);

    if (previousRequest && (!previousRequest.retryAfterRecovery || previousRequest.approval === activePendingRun.pendingApproval)) return;

    const controller = new AbortController();
    const request = { controller, conversationId: activeConversationId, runId, approval: activePendingRun.pendingApproval, retryAfterRecovery: false };

    approvalRequestsRef.current.set(requestKey, request);

    const isCurrent = () => !controller.signal.aborted
      && approvalScopeRef.current.activeConversationId === activeConversationId
      && approvalScopeRef.current.runChatService === runChatService
      && approvalScopeRef.current.pendingRuns.get(activeConversationId)?.runId === runId;
    let decisionRecorded = false;
    let confirmedPending = false;
    // An unacknowledged request may already have reached the server. Recovery,
    // not the captured approval object, decides whether it becomes actionable again.
    setPendingRunApproval(activeConversationId, runId, null, { expectedApprovalRequestId: approvalRequestId });

    logChatMessagesDebug('approvalDecision:start', {
      conversationId: activeConversationId,
      runId,
      approvalRequestId,
      decision,
      messages: summarizeMessages(messagesRef.current.get(activeConversationId) || []),
    });

    try {
      if (previousRequest?.retryAfterRecovery) {
        const confirmation = await runChatService.recoverRun(runId, { signal: controller.signal });

        if (!isCurrent()) return;

        const latestApproval = approvalScopeRef.current.pendingRuns.get(activeConversationId)?.pendingApproval;

        if (latestApproval && latestApproval.approvalRequestId !== approvalRequestId) return;

        if (confirmation.snapshot.status !== 'running'
          || confirmation.snapshot.statusDetail !== 'waiting_for_approval'
          || confirmation.snapshot.pendingApproval?.status !== 'pending'
          || confirmation.snapshot.pendingApproval?.approvalRequestId !== approvalRequestId) {
          setPendingRunApproval(activeConversationId, runId, null, { expectedApprovalRequestId: null, recoveryState: 'detached' });

          return;
        }
      }

      let decisionError: unknown;

      try {
        if (decision === 'approve') {
          await runChatService.approveRunApproval(runId, approvalRequestId);
        } else {
          await runChatService.rejectRunApproval(runId, approvalRequestId);
        }

        decisionRecorded = true;
      } catch (error) {
        decisionError = error;
      }

      if (!isCurrent()) return;

      if (decisionRecorded && approvalToolInvocationIds.size > 0) {
        setMessages(current => {
          const next = new Map(current);

          next.set(activeConversationId, applyAcknowledgedToolApproval(
            current.get(activeConversationId) ?? [], approvalToolInvocationIds, approvalRequestId, decision,
          ));

          return next;
        });
      }

      logChatMessagesDebug('approvalDecision:approvalCleared', {
        conversationId: activeConversationId,
        runId,
        messages: summarizeMessages(messagesRef.current.get(activeConversationId) || []),
      });

      const recovery = await runChatService.recoverRun(runId, { signal: controller.signal });

      if (!isCurrent()) return;

      if (!decisionRecorded && recovery.snapshot.pendingApproval?.approvalRequestId === approvalRequestId
        && recovery.snapshot.pendingApproval.status === 'pending'
        && recovery.snapshot.status === 'running' && recovery.snapshot.statusDetail === 'waiting_for_approval') {
        confirmedPending = true;
        setPendingRunApproval(activeConversationId, runId, recovery.snapshot.pendingApproval, { expectedApprovalRequestId: null });

        throw decisionError ?? new Error('Approval decision is still pending');
      }

      const recoveredApproval = recovery.snapshot.pendingApproval;

      if (recoveredApproval && (recoveredApproval.approvalRequestId === approvalRequestId || recoveredApproval.status !== 'pending')) {
        recovery.snapshot = { ...recovery.snapshot, pendingApproval: null };
      }

      logChatMessagesDebug('approvalDecision:recovered', {
        conversationId: activeConversationId,
        runId,
        finalStatus: recovery.finalStatus,
        snapshotStatus: recovery.snapshot.status,
        snapshotStatusDetail: recovery.snapshot.statusDetail ?? null,
        partialMessage: recovery.snapshot.partialMessage ?? null,
        resultMessageId: recovery.snapshot.resultMessageId ?? recovery.run?.resultMessageId ?? null,
        messages: summarizeMessages(messagesRef.current.get(activeConversationId) || []),
      });

      const getDisplayContent = (content: MessageContentItem[]) => content.filter((item) => (
        retainIntermediateContent(item, settings.showIntermediateMessages)
        && (settings.showReasoningText !== false || item.type !== 'reasoning_text')
        && retainToolContent(item, settings.showToolInvocations !== false)
      ));

      addStreamingAssistantMessage(activeConversationId);
      associateRunWithMessages(activeConversationId, runId, recovery.run.triggerMessageId);

      const partialMessage = recovery.snapshot.partialMessage;
      const orderedContentItems = Array.isArray(partialMessage?.contentItems) ? partialMessage.contentItems : [];
      let streamedText = getTextContent(orderedContentItems);
      const streamedTextByContentItemId = new Map<string, string>();

      for (const contentItem of orderedContentItems) {
        if (contentItem.type === 'text') {
          streamedTextByContentItemId.set(
            typeof contentItem.contentItemId === 'string' ? contentItem.contentItemId : 'gaia_text_1',
            contentItem.text ?? '',
          );
        }
      }

      let streamedIntermediateText = '';
      let streamedReasoning = '';
      const streamedReasoningByContentItemId = new Map<string, string>();

      for (const contentItem of orderedContentItems) {
        if (contentItem.type === 'reasoning_text' && typeof contentItem.contentItemId === 'string') {
          streamedReasoningByContentItemId.set(contentItem.contentItemId, contentItem.text ?? '');
        }
      }

      let completedMessageContent: { type: string; text?: string; url?: string }[] | undefined;
      let completedMessageId = partialMessage?.messageId ?? undefined;

      for (const contentItem of orderedContentItems) {
        if (contentItem.type === 'text') {
          updateStreamingAssistantMessage(activeConversationId, contentItem.text ?? '', {
            contentType: 'text',
            contentItemId: typeof contentItem.contentItemId === 'string' ? contentItem.contentItemId : undefined,
          });
        } else if ((contentItem.type === 'tool_invocation' && retainToolContent(contentItem, settings.showToolInvocations !== false))
          || (contentItem.type === 'intermediate_text' && retainIntermediateContent(contentItem, settings.showIntermediateMessages))
          || (contentItem.type === 'reasoning_text' && settings.showReasoningText !== false)) {
          updateStreamingAssistantContentItem(activeConversationId, contentItem);
        }
      }

      if (recovery.finalStatus === 'completed'
        || recovery.finalStatus === 'cancelled'
        || recovery.finalStatus === 'failed') {
        const recoveredContent = buildRecoveredRunMessageContent(recovery);
        const resultContent = getResultMessageContent(recovery.result);
        const canonicalContent = getDisplayContent(resultContent.length > 0 ? resultContent : recoveredContent ?? []);
        const messageId = recovery.result?.message?.id ?? recovery.run.resultMessageId ?? completedMessageId;

        if (canonicalContent && (canonicalContent.length > 0 || hasViewableWebSources(getRecoveredMessageMetadata(recovery)))) {
          completeStreamingAssistantMessage(
            canonicalContent,
            activeConversationId,
            {
              ...(messageId ? { messageId } : {}),
              runId,
              ...getRecoveredMessageMetadata(recovery),
              ...(typeof recovery.result?.message?.sequence === 'number'
                ? { sequence: recovery.result.message.sequence }
                : {}),
              ...(recovery.finalStatus === 'failed' ? { isIncomplete: true } : {}),
            },
          );

          if (recovery.finalStatus !== 'failed') {
            markConversationActivity(
              activeConversationId,
              'assistant_message',
              undefined,
              recovery.result?.message?.sequence,
            );
          }
        } else {
          discardStreamingAssistantMessage(activeConversationId);
        }

        if (recovery.finalStatus === 'failed') {
          addRunFailure(activeConversationId, createRunFailureNotice(runId, {
            ...recovery.run,
            ...recovery.snapshot,
            ...recovery.result,
          }));
        }

        clearPendingRun(activeConversationId, { runId, expectedApprovalRequestId: null });

        return;
      }

      if (recovery.snapshot.pendingApproval) {
        setPendingRunApproval(activeConversationId, runId, recovery.snapshot.pendingApproval, { expectedApprovalRequestId: null });

        return;
      }

      const continuation = await runChatService.continueRunFromRecovery(recovery.snapshot, {
        onMessageDelta: async (delta, data) => {
          if (!isCurrent()) return;

          const contentItemId = typeof data?.contentItemId === 'string' ? data.contentItemId : 'gaia_text_1';
          const nextTextContentItemText = `${streamedTextByContentItemId.get(contentItemId) ?? ''}${delta}`;

          streamedTextByContentItemId.set(contentItemId, nextTextContentItemText);
          streamedText += delta;
          updateStreamingAssistantMessage(activeConversationId, nextTextContentItemText, {
            contentType: 'text',
            contentItemId,
          });
        },
        onIntermediateMessageDelta: async (delta, data: any) => {
          if (!isCurrent()) return;

          if (!retainIntermediateContent({ type: 'intermediate_text', contentItemId: data?.contentItemId }, settings.showIntermediateMessages) || !delta) {
            return;
          }

          streamedIntermediateText += delta;
          updateStreamingAssistantMessage(activeConversationId, data?.text ?? streamedIntermediateText, {
            contentType: 'intermediate_text',
            contentItemId: data?.contentItemId,
          });
        },
        onReasoningDelta: async (delta, data) => {
          if (!isCurrent()) return;

          if (settings.showReasoningText === false) {
            return;
          }

          const contentItemId = typeof data?.contentItemId === 'string' ? data.contentItemId : undefined;

          if (contentItemId) {
            const reasoningText = `${streamedReasoningByContentItemId.get(contentItemId) ?? ''}${delta}`;

            streamedReasoningByContentItemId.set(contentItemId, reasoningText);
            updateStreamingAssistantContentItem(activeConversationId, { type: 'reasoning_text', contentItemId, text: reasoningText });

            return;
          }

          streamedReasoning += delta;
          updateStreamingAssistantReasoning(activeConversationId, streamedReasoning);
        },
        onReasoningDone: async (reasoningText, data) => {
          if (!isCurrent()) return;

          if (settings.showReasoningText === false || !reasoningText) {
            return;
          }

          updateStreamingAssistantContentItem(activeConversationId, { type: 'reasoning_text', contentItemId: data?.contentItemId, text: reasoningText });

          if (typeof data?.contentItemId === 'string') {
            streamedReasoningByContentItemId.set(data.contentItemId, reasoningText);
          }

          streamedReasoning = '';
          updateStreamingAssistantReasoning(activeConversationId, '');
        },
        onToolInvocationUpdated: async (toolInvocation) => {
          if (!isCurrent()) return;
          if (toolInvocation?.type === 'tool_invocation' && retainToolContent(toolInvocation, settings.showToolInvocations !== false)) {
            updateStreamingAssistantContentItem(activeConversationId, toolInvocation);
          }
        },
        onMessageCompleted: async (data) => {
          if (!isCurrent()) return;

          const content = data?.message?.content;

          completedMessageId = data?.message?.id ?? completedMessageId;

          if (Array.isArray(content)) {
            const displayContent = getDisplayContent(content);

            completedMessageContent = displayContent;

            if (!displayContent.length && !hasViewableWebSources(data?.message)) {
              return;
            }

            logChatMessagesDebug('approvalDecision:onMessageCompleted', {
              conversationId: activeConversationId,
              runId,
              messageId: data?.message?.id ?? null,
              sequence: data?.message?.sequence ?? null,
              content,
              messagesBeforeComplete: summarizeMessages(messagesRef.current.get(activeConversationId) || []),
            });
            completeStreamingAssistantMessage(displayContent, activeConversationId, {
              messageId: completedMessageId,
              runId,
              ...getSavedMessageMetadata(data?.message),
              ...(typeof data?.message?.sequence === 'number' ? { sequence: data.message.sequence } : {}),
            });
            markConversationActivity(activeConversationId, 'assistant_message', undefined, data?.message?.sequence);
          }
        },
        onIntermediateMessageCompleted: async (data) => {
          if (!isCurrent()) return;

          const content = data?.message?.content;

          if (Array.isArray(content)) {
            content
              .filter((item: any) => (item?.type === 'intermediate_text' || item?.type === 'text')
                && retainIntermediateContent({ ...item, type: 'intermediate_text' }, settings.showIntermediateMessages))
              .forEach((item: any) => updateStreamingAssistantMessage(activeConversationId, item.text ?? '', {
                contentType: 'intermediate_text',
                contentItemId: item.contentItemId,
                skipIfIntermediateTextAlreadyRepresented: true,
              }));
            streamedIntermediateText = '';
          }
        },
        onApprovalRequired: async (approval) => {
          if (isCurrent() && approval.approvalRequestId !== approvalRequestId) {
            setPendingRunApproval(activeConversationId, runId, approval, { expectedApprovalRequestId: null });
          }
        },
        onApprovalApproved: async (data) => {
          if (isCurrent() && typeof data?.approvalRequestId === 'string') {
            setPendingRunApproval(activeConversationId, runId, null, { expectedApprovalRequestId: data.approvalRequestId });
          }
        },
        onApprovalRejected: async (data) => {
          if (isCurrent() && typeof data?.approvalRequestId === 'string') {
            setPendingRunApproval(activeConversationId, runId, null, { expectedApprovalRequestId: data.approvalRequestId });
          }
        },
      }, { signal: controller.signal });

      if (!isCurrent()) return;

      logChatMessagesDebug('approvalDecision:continuationDone', {
        conversationId: activeConversationId,
        runId,
        finalStatus: continuation.finalStatus,
        resultMessageId: continuation.resultMessageId ?? null,
        resultSequence: continuation.result?.message?.sequence ?? null,
        content: continuation.content,
        messages: summarizeMessages(messagesRef.current.get(activeConversationId) || []),
      });

      if (continuation.result?.message?.sequence !== undefined && continuation.result?.message?.sequence !== null) {
        markConversationActivity(
          activeConversationId,
          'assistant_message',
          undefined,
          continuation.result.message.sequence,
        );
      }

      if (continuation.finalStatus === 'waiting_for_approval' && continuation.pendingApproval) {
        if (continuation.pendingApproval.approvalRequestId !== approvalRequestId) {
          setPendingRunApproval(activeConversationId, runId, continuation.pendingApproval, { expectedApprovalRequestId: null });
        }

        return;
      }

      const continuationDisplayContent = getDisplayContent(continuation.content);
      const hasContinuationSources = hasViewableWebSources(getRunResponseMetadata(continuation));
      const continuationFailed = continuation.finalStatus === 'failed' || continuation.finalStatus === 'error';

      if (continuationFailed) {
        const partialText = streamedText || continuation.text;

        if (completedMessageContent?.length && !continuationDisplayContent.length && !hasContinuationSources) {
          markRunAssistantMessageIncomplete(
            activeConversationId,
            runId,
            continuation.resultMessageId ?? completedMessageId,
          );
        } else if (continuationDisplayContent.length > 0 || hasContinuationSources) {
          completeStreamingAssistantMessage(continuationDisplayContent, activeConversationId, {
            messageId: continuation.resultMessageId ?? completedMessageId,
            runId,
            ...getRunResponseMetadata(continuation),
            ...(typeof continuation.result?.message?.sequence === 'number' ? { sequence: continuation.result.message.sequence } : {}),
            isIncomplete: true,
          });
        } else if (partialText.trim()) {
          completeStreamingAssistantMessage(
            [{ type: 'text', contentItemId: 'gaia_text_1', text: partialText }],
            activeConversationId,
            { isIncomplete: true },
          );
        } else {
          discardStreamingAssistantMessage(activeConversationId);
        }

        addRunFailure(
          activeConversationId,
          createRunFailureNotice(
            runId,
            continuation.terminalPayload ?? continuation.result ?? {},
          ),
        );
      } else if (continuation.finalStatus === 'completed' && (continuationDisplayContent.length > 0 || hasContinuationSources)) {
        completeStreamingAssistantMessage(continuationDisplayContent, activeConversationId, {
          messageId: continuation.resultMessageId ?? undefined,
          runId,
          ...getRunResponseMetadata(continuation),
          ...(typeof continuation.result?.message?.sequence === 'number' ? { sequence: continuation.result.message.sequence } : {}),
        });
        markConversationActivity(activeConversationId, 'assistant_message', undefined, continuation.result?.message?.sequence);
      } else if (!completedMessageContent?.length && continuation.finalStatus === 'completed') {
        discardStreamingAssistantMessage(activeConversationId);
      } else if (continuation.finalStatus === 'cancelled') {
        if (!continuationDisplayContent.length && !hasContinuationSources && !(continuation.text || streamedText).trim()) {
          discardStreamingAssistantMessage(activeConversationId);
          clearPendingRun(activeConversationId, { runId, expectedApprovalRequestId: null });

          return;
        }

        completeStreamingAssistantMessage(continuationDisplayContent.length || hasContinuationSources ? continuationDisplayContent : [
          { type: 'text', text: formatStoppedOutput(continuation.text || streamedText) },
        ], activeConversationId, {
          messageId: continuation.resultMessageId ?? undefined,
          runId,
          ...getRunResponseMetadata(continuation),
          ...(typeof continuation.result?.message?.sequence === 'number' ? { sequence: continuation.result.message.sequence } : {}),
        });
      }

      clearPendingRun(activeConversationId, { runId, expectedApprovalRequestId: null });
      logChatMessagesDebug('approvalDecision:clearedPendingRun', {
        conversationId: activeConversationId,
        runId,
        messages: summarizeMessages(messagesRef.current.get(activeConversationId) || []),
      });
    } catch (error) {
      if (!isCurrent()) return;

      logger.error(decisionRecorded ? 'Approval recorded; failed to recover run' : 'Failed to confirm approval decision', error);
      toast.error(confirmedPending
        ? 'Approval is still pending. Please try again.'
        : decisionRecorded
          ? 'Approval decision recorded, but run recovery failed.'
          : 'Could not confirm the approval decision. Reconnect to recover the run.');

      if (confirmedPending) throw error;

      request.retryAfterRecovery = !decisionRecorded;
      setPendingRunApproval(activeConversationId, runId, null, { expectedApprovalRequestId: null, recoveryState: 'detached' });
    } finally {
      if ((confirmedPending || controller.signal.aborted) && approvalRequestsRef.current.get(requestKey) === request) {
        approvalRequestsRef.current.delete(requestKey);
      }
    }
  }, [
    activeConversationId,
    activePendingRun,
    addStreamingAssistantMessage,
    associateRunWithMessages,
    clearPendingRun,
    completeStreamingAssistantMessage,
    discardStreamingAssistantMessage,
    addRunFailure,
    markConversationActivity,
    markRunAssistantMessageIncomplete,
    runChatService,
    setMessages,
    setPendingRunApproval,
    settings.showIntermediateMessages,
    settings.showReasoningText,
    settings.showToolInvocations,
    updateStreamingAssistantContentItem,
    updateStreamingAssistantMessage,
    updateStreamingAssistantReasoning,
  ]);

  const handleRefreshMediaUrl = useConversationImageRecovery(activeConversationId);

  // Only the explicit Review link targets the request. Never focus an
  // approval button or move the viewport on ordinary history visits.
  const reviewing = !!activePendingRun && reviewRunId === activePendingRun.runId;
  useEffect(() => {
    if (!reviewing || !pendingApprovalForDisplay || sourceId) return;
    const frame = requestAnimationFrame(() => {
      const card = chatContainerRef.current?.querySelector('.approval-message-container');
      card?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [reviewing, pendingApprovalForDisplay, sourceId]);

  useEffect(() => {
    const container = chatContainerRef.current;

    if (!container || sourceId || (paged && !viewport.following)) {
      return;
    }

    if (container.scrollHeight - container.clientHeight > 1) {
      container.scrollTop = container.scrollHeight;
    }
  }, [messages, sourceId, paged, viewport.following]);

  useEffect(() => {
    const resolveReadThroughSequence = (latestPersistedSequence?: number) => {
      const latestConversationSequence = currentConversation?.id === activeConversationId
        ? currentConversation.latestMessageSequence ?? undefined
        : undefined;

      if (latestPersistedSequence === undefined) {
        return latestConversationSequence;
      }

      if (latestConversationSequence === undefined) {
        return latestPersistedSequence;
      }

      return Math.max(latestPersistedSequence, latestConversationSequence);
    };

    const fetchMessages = async () => {
      if (paged || historyBlocked || origin || answer) return;
      try {
        if (!activeConversationId) {
          return;
        }

        // Load canonical progress even when diagnostic intermediates are hidden.
        const includeIntermediate = true;
        const existingMessages = messagesRef.current.get(activeConversationId) || [];
        const hasActivePendingRun = Boolean(activePendingRun?.runId);
        const hasLoadedPersistedMessages = hasPersistedConversationMessages(existingMessages);
        const loadedIncludeIntermediate = loadedConversationHistoryModesRef.current.get(activeConversationId) === true;
        const shouldLoadIntermediateMessages = !loadedIncludeIntermediate
          && (!hasActivePendingRun || settings.showIntermediateMessages === true);
        const latestConversationSequence = currentConversation?.id === activeConversationId
          ? currentConversation.latestMessageSequence ?? undefined
          : undefined;
        const shouldRefreshPersistedMessages = existingMessages.length > 0
          && needsPersistedRefresh(existingMessages, latestConversationSequence);

        const needsSource = Boolean(sourceId && !existingMessages.some((item) => item.id === sourceId));
        if (!needsSource && hasActivePendingRun && hasLoadedPersistedMessages && !shouldLoadIntermediateMessages) {
          return;
        }

        if (!needsSource && existingMessages.length > 0 && !shouldRefreshPersistedMessages && !shouldLoadIntermediateMessages) {
          loadedConversationIdsRef.current.add(activeConversationId);

          const readThroughSequence = resolveReadThroughSequence(getLatestPersistedSequence(existingMessages));

          if (!sourceId && currentConversation?.id === activeConversationId && currentConversation.hasUnread && readThroughSequence !== undefined) {
            void markConversationRead(activeConversationId, readThroughSequence);
          }

          return;
        }

        if (!needsSource && loadedConversationIdsRef.current.has(activeConversationId) && !shouldRefreshPersistedMessages && !shouldLoadIntermediateMessages) {
          return;
        }

        logger.log(`Active convo id, getting messages by conversation id ${activeConversationId}...`);

        const loadKey = getConversationLoadKey(activeConversationId, includeIntermediate);
        const inflightLoad = inflightConversationMessageLoads.get(loadKey)
          ?? (includeIntermediate
            ? messageService.getMessagesByConversationId(activeConversationId, { includeIntermediate: true })
            : messageService.getMessagesByConversationId(activeConversationId));

        if (!inflightConversationMessageLoads.has(loadKey)) {
          inflightConversationMessageLoads.set(loadKey, inflightLoad);
        }

        const newMessages = await inflightLoad;
        if (sourceId) setSourceUnavailable(newMessages.some((item) => item.id === sourceId) ? undefined : activeConversationId + '/' + sourceId);

        inflightConversationMessageLoads.delete(loadKey);

        if (appliedConversationMessageLoadsRef.current.has(inflightLoad)) {
          return;
        }

        const currentMessagesAfterLoad = messagesRef.current.get(activeConversationId) || [];
        const alreadyAppliedEquivalentLoad = loadedConversationIdsRef.current.has(activeConversationId)
          && (!includeIntermediate || loadedConversationHistoryModesRef.current.get(activeConversationId) === true)
          && !needsPersistedRefresh(currentMessagesAfterLoad, latestConversationSequence);

        if (!needsSource && alreadyAppliedEquivalentLoad) {
          return;
        }

        appliedConversationMessageLoadsRef.current.add(inflightLoad);

        loadedConversationIdsRef.current.add(activeConversationId);

        if (includeIntermediate) {
          loadedConversationHistoryModesRef.current.set(activeConversationId, true);
        } else if (!loadedConversationHistoryModesRef.current.has(activeConversationId)) {
          loadedConversationHistoryModesRef.current.set(activeConversationId, false);
        }

        setMessages((prevMessages) => {
          const updatedMessages = new Map(prevMessages);
          const currentMessagesForConversation = updatedMessages.get(activeConversationId) || [];
          const mergedMessages = mergeFetchedMessages(newMessages || [], currentMessagesForConversation, latestConversationSequence);

          logChatMessagesDebug('fetchMessages:mergeApplied', {
            conversationId: activeConversationId,
            includeIntermediate,
            hasActivePendingRun,
            latestConversationSequence: latestConversationSequence ?? null,
            fetchedMessages: summarizeMessages(newMessages || []),
            localMessages: summarizeMessages(currentMessagesForConversation),
            mergedMessages: summarizeMessages(mergedMessages),
          });
          updatedMessages.set(activeConversationId, mergedMessages);

          return updatedMessages;
        });

        const readThroughSequence = resolveReadThroughSequence(getLatestPersistedSequence(newMessages || []));

        if (!sourceId && currentConversation?.id === activeConversationId && currentConversation.hasUnread && readThroughSequence !== undefined) {
          void markConversationRead(activeConversationId, readThroughSequence);
        }
      } catch (error) {
        if (activeConversationId) {
          inflightConversationMessageLoads.delete(getConversationLoadKey(activeConversationId, true));
        }

        logger.error("Failed to fetch messages: ", error);
      }
    };

    void fetchMessages();
  }, [
    paged,
    historyBlocked,
    origin,
    answer,
    conversationId,
    sourceId,
    activeConversationId,
    currentConversation?.id,
    currentConversation?.latestMessageSequence,
    currentConversation?.hasUnread,
    setMessages,
    messageService,
    markConversationRead,
    activePendingRun?.runId,
    settings.showIntermediateMessages,
    settings.showReasoningText,
    settings.showToolInvocations,
  ]);

  useEffect(() => {
    if (!activeConversationId) {
      return;
    }

    const searchParams = new URLSearchParams(approvalLinkSearch);
    const runId = searchParams.get('runId');
    const approvalRequestId = searchParams.get('approvalRequestId');

    if (!runId) {
      return;
    }

    const recoveryKey = `${activeConversationId}:${runId}:${approvalRequestId ?? ''}`;

    if (recoveredApprovalLinksRef.current.has(recoveryKey)) {
      return;
    }

    recoveredApprovalLinksRef.current.add(recoveryKey);

    const recoverApprovalLink = async () => {
      try {
        const recovery = await runChatService.recoverRun(runId);

        if (recovery.snapshot.status === 'running' && recovery.snapshot.statusDetail === 'waiting_for_approval' && recovery.snapshot.pendingApproval) {
          if (!approvalRequestId || recovery.snapshot.pendingApproval.approvalRequestId === approvalRequestId) {
            setPendingRunApproval(activeConversationId, runId, recovery.snapshot.pendingApproval);
          }
        }
      } catch (error) {
        logger.warn('Failed to recover approval notification link', error);
      }
    };

    void recoverApprovalLink();
  }, [activeConversationId, approvalLinkSearch, runChatService, setPendingRunApproval]);

  const showWelcome = !activeConversationId && !conversationId && !voice?.showing;

  return (
    <ConversationSubagents conversationId={activeConversationId ?? undefined} parents={subagentHistory.parentRuns}
      activeRunId={activePendingRun?.runId} messages={activeMessages} historyAuthenticationRequired={subagentHistory.authenticationRequired}
      onRetryHistory={subagentHistory.retry} onInspectionChange={setSubagentInspectorOpen}>
    <div className="chat-desktop-layout">
      <div className={showWelcome ? 'main-wrapper chat-start' : 'main-wrapper'}>
        {voice && <div style={{ display: 'contents' }} ref={voice.setSlot} />}
        <div className="chat-container" ref={chatContainerRef} onScroll={viewport.onScroll}>
          <div className="chat-content">
            {showWelcome && (
              <div className="chat-welcome">
                <img src={`${import.meta.env.BASE_URL}gaia-mark.svg`} width="84" height="84" alt="" />
                <h1>How can I help?</h1>
              </div>
            )}
            {subagentHistory.authenticationRequired && !subagentInspectorOpen && <SubagentSessionNotice conversationId={activeConversationId ?? undefined} onRetry={subagentHistory.retry} />}
            {subagentHistory.error && !subagentHistory.authenticationRequired && <div role="status" className="alert alert-warning">
              Unable to recover subagent activity. <button type="button" className="btn btn-link btn-sm" onClick={subagentHistory.retry}>Retry</button>
            </div>}
            {historyBlocked && <div className="history-actions">
              {deleted ? <span role="alert">This conversation is no longer available.</span>
                : retryConversationLoad ? <div role="alert">Could not load this conversation.{' '}
                  <button onClick={retryConversationLoad} type="button">Retry</button>
                </div> : <span role="status">Checking access…</span>}
            </div>}
            {paged && <div className="history-actions">
              {viewport.error ? <div role="alert">{viewport.error}{' '}
                <button onClick={viewport.latest} type="button">Reload</button>
              </div> : viewport.before && <button type="button" disabled={viewport.busy}
                onClick={() => void viewport.load('before')}>Load earlier messages</button>}
              {viewport.busy && <span role="status">Loading messages…</span>}
            </div>}
            {sourceId && activeConversationId && <div className="chat-source-notice">
              {!historyBlocked && <span role="status">{viewport.error || blockedSource || sourceUnavailable === activeConversationId + '/' + sourceId
                ? 'The cited message is no longer available in this conversation.' : 'Viewing a cited source message.'}</span>}
              {origin && answer
                ? <Link to={'/conversations/' + encodeURIComponent(origin) + '?messageId=' + encodeURIComponent(answer)} replace>Back to answer</Link>
                : <Link to={'/conversations/' + encodeURIComponent(activeConversationId)} replace>Return to latest</Link>}
            </div>}
            {activeConversationId && (
              <MessageList
                focusedMessageId={sourceId}
                conversationId={activeConversationId}
                showSubagents
                activeRunId={activePendingRun?.runId}
                subagentParentRuns={subagentHistory.parentRuns}
                messages={activeMessages}
                runs={conversationRuns}
                pendingRun={activePendingRun}
                voiceRequests={voiceRequests.requests}
                onVoiceRequestsChanged={voiceRequests.refresh}
                runFailures={runFailures.get(activeConversationId) ?? []}
                onRetryRun={(failure) => requestRunRetry(activeConversationId, failure)}
                pendingApproval={pendingApprovalForDisplay}
                showTypingIndicator={showTypingIndicator}
                showReasoningText={settings.showReasoningText !== false}
                showToolInvocations={settings.showToolInvocations !== false}
                showRunStatusAndDuration={settings.showRunStatusAndDuration !== false}
                onApprovalDecision={handleApprovalDecision}
                realtimeApprovalSession={voice?.approvalSession ?? null}
                onRefreshMediaUrl={handleRefreshMediaUrl}
              />
            )}
            {paged && !sourceId && !viewport.error && !viewport.following && <div className="history-actions history-jump">
              <button type="button" onClick={viewport.latest}>Jump to latest ↓</button>
            </div>}
            {paged && viewport.after && <div className="history-actions">
              <button type="button" disabled={viewport.busy}
                onClick={() => void viewport.load('after')}>Load newer messages</button>
            </div>}
            {voice?.showing && conversationId && activeConversationId === conversationId && !sourceId &&
              <div style={{ display: 'contents' }} ref={voice.setCaptionSlot} />}
            {activeConversationId && activePendingRun?.recoveryState === 'detached' && recoverPendingRun && (
              <RunRecoveryNotice key={`${activeConversationId}:${activePendingRun.runId}`}
                onRecover={() => recoverPendingRun(activeConversationId, activePendingRun.runId)} />
            )}
          </div>
        </div>

        <InputArea routeConversationId={conversationId ?? null} onMessageAccepted={followAcceptedMessage}
          aboveInput={codeEnvironment.CODE_PREVIEW && (activeConversationId || showWelcome) && !sourceId && !current?.projectId && !current?.assistantId && !historyBlocked && (
            <React.Suspense fallback={null}>
              <ChatCode key={activeConversationId ?? 'new'} origin={activeConversationId ?? ''} messages={activeMessages} activeRunId={activePendingRun?.runId} />
            </React.Suspense>
          )}
          onVoiceCallRequest={voice?.requestCall} voiceCallActive={voice?.active}
          desktopActions={activeConversationId && <ChatWorkspaceDesktop key={activeConversationId} conversationId={activeConversationId}
            messages={activeMessages} runs={conversationRuns} mount={desktopMount} />} />
        {showWelcome && (
          <nav className="chat-shortcuts" aria-label="Start with">
            <Link to="/prompts"><FiFileText aria-hidden="true" /> Browse prompts</Link>
            <Link to="/projects"><FiFolder aria-hidden="true" /> Projects</Link>
            <Link to="/knowledge"><FiBookOpen aria-hidden="true" /> Knowledge</Link>
            <Link to="/tasks"><FiCalendar aria-hidden="true" /> Tasks</Link>
          </nav>
        )}
      </div>
      <div className="chat-desktop-mount" ref={setDesktopMount} />
    </div>
    </ConversationSubagents>
  );
};

export default Chat;
