import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import { conversationTitleNumbers } from '../utils/conversationTitleNumbers';
import React, { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router-dom';
import { v4 as uuidv4 } from 'uuid';
import { useServices } from '../hooks/useServices';
import type { Conversation, ConversationActivityType, UpdateConversationParams } from "@gaia-framework/browser-sdk";
import { useAuth, useUserEvents } from '../hooks';
import type { UserEvent } from '../services/UserService';
import { voiceCallCoordinator } from '../services/voice/VoiceCallCoordinator';
import logger from '../utils/logger';
import { sortConversationsByActivity } from '../utils/conversationUtils';
import { ConversationContext } from './ConversationContext';

interface ProviderProps {
  children: React.ReactNode;
}

const CONVERSATION_REFRESH_DEBUG_PREFIX = '[ConversationRefresh]';
const CONVERSATION_REFRESH_DEBUG_ENABLED = import.meta.env.VITE_DEBUG_CONVERSATION_REFRESH === 'true';

const logConversationRefresh = (...args: unknown[]) => {
  if (!CONVERSATION_REFRESH_DEBUG_ENABLED) {
    return;
  }

  logger.debug(...args);
};

const createClientMutationId = () => {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  // The server accepts only UUID-shaped mutation IDs. This header is optional.
  return typeof globalThis.crypto?.getRandomValues === 'function'
    ? uuidv4({ random: crypto.getRandomValues(new Uint8Array(16)) })
    : undefined;
};

const mapConversationSummary = (
  item: Conversation,
  existing?: Conversation | null,
  source: 'projection' | 'snapshot' = 'projection',
): Conversation => {
  // Activity and private pins have independent revision clocks. A delayed pin
  // response can have the latest pin while its activity snapshot is stale.
  if (existing && Number(existing.summaryVersion ?? 0) > Number(item.summaryVersion ?? 0)) {
    return existing.pinRevision != null && Number(item.pinRevision ?? -1) > Number(existing.pinRevision)
      ? { ...existing, pinRevision: item.pinRevision, pinnedAt: item.pinnedAt } : existing;
  }
  // Only partial events may omit both capabilities without withdrawing them.
  const partial = source === 'projection' && item.messagePagingSupported == null;
  const keepPin = item.pinRevision == null
    ? partial
    : Number(item.pinRevision) < Number(existing?.pinRevision ?? 0);
  const pin = keepPin ? existing : item;
  return {
    pinRevision: pin?.pinRevision,
    pinnedAt: pin?.pinnedAt,
    messagePagingSupported: partial ? existing?.messagePagingSupported : item.messagePagingSupported,
    id: item.id,
    title: item.title,
    createdAt: item.createdAt,
    lastActivityAt: item.lastActivityAt,
    lastActivityType: item.lastActivityType,
    summaryVersion: item.summaryVersion ?? existing?.summaryVersion ?? null,
    lastReadMessageSequence: item.lastReadMessageSequence,
    latestMessageSequence: item.latestMessageSequence,
    hasUnread: item.hasUnread,
    model: item.model,
    userId: item.userId,
    settings: item.settings,
    instructions: item.instructions,
    assistantId: item.assistantId,
    projectId: item.projectId,
    fresh: item.fresh ?? existing?.fresh,
    workUpdates: item.workUpdates,
    delegation: item.delegation,
    tools: item.tools,
    source: item.source,
    sourceConversationId: item.sourceConversationId,
  };
};

function mergeListSnapshot(item: Conversation, current?: Conversation | null, initial?: Conversation | null) {
  const mapped = mapConversationSummary(item, current, 'snapshot');
  // The server reads chat metadata and participant versions separately. If the
  // row changed during the request, a matching version cannot undo that change.
  if (!current || current === initial || Number(item.summaryVersion ?? 0) !== Number(current.summaryVersion ?? 0)) {
    return mapped;
  }
  return {
    ...current,
    pinRevision: mapped.pinRevision,
    pinnedAt: mapped.pinnedAt,
    messagePagingSupported: mapped.messagePagingSupported,
  };
}

function applyPinResult(item: Conversation, result: Conversation) {
  // A pin result has no authority over settings or a subsequent feature rollback.
  if (item.id !== result.id || item.userId !== result.userId || item.pinRevision == null) return item;
  if (result.pinRevision != null && Number(result.pinRevision) < Number(item.pinRevision)) return item;
  return { ...item, pinRevision: result.pinRevision, pinnedAt: result.pinnedAt };
}

export const ConversationProvider: React.FC<ProviderProps> = ({ children }) => {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const titleNumbers = useMemo(() => conversationTitleNumbers(conversations), [conversations]);
  const [conversationRecallEnabled, setConversationRecallEnabled] = useState<boolean>();
  const [deletedConversationIds, setDeletedConversationIds] = useState<ReadonlySet<string>>(() => new Set());
  const deletions = useRef(deletedConversationIds);
  const { accessToken, useCookies } = useAuth();
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const [currentConversation, setCurrentConversation] = useState<Conversation | null>(null);
  const inflightReadSequencesRef = useRef<Map<string, number>>(new Map());
  const acknowledgedReadSequencesRef = useRef<Map<string, number>>(new Map());
  const pendingCreateMutationIdsRef = useRef<Set<string>>(new Set());
  const listRequest = useRef(0);
  const refreshTimerRef = useRef<number | null>(null);
  const acknowledgedRouteActivationRef = useRef<string | null>(null);

  const { conversationService } = useServices();
  const { subscribe, setHydrationCursor } = useUserEvents();
  const location = useLocation();
  const navigate = useNavigate();
  const routeMatch = matchPath('/conversations/:conversationId', location.pathname);
  const routeConversationId = routeMatch?.params.conversationId ?? null;
  const [failedRouteId, setFailedRouteId] = useState<string | null>(null);
  const routeLoadFailed = routeConversationId !== null && failedRouteId === routeConversationId;
  const routedConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === routeConversationId) ?? null,
    [conversations, routeConversationId]
  );

  useEffect(() => {
    logConversationRefresh(`ActiveConvoId useEffect: ${activeConversationId}`);
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  const applyFetchedConversations = useEffectEvent((
    data: Conversation[], initial: Conversation[], initialCurrent: Conversation | null,
  ) => {
    // A realtime update can land in the same render batch as an older HTTP
    // snapshot. Compare against the queued state, including private pin changes.
    const visible = data.filter(item => !item.id || !deletions.current.has(item.id));
    const atStart = new Map(initial.map(chat => [chat.id, chat]));
    setConversations(previous => {
      const byId = new Map(previous.map(chat => [chat.id, chat]));
      const merged = visible.map(item => mergeListSnapshot(item, byId.get(item.id), atStart.get(item.id)));
      if (previous !== initial) {
        // Chats added while the request was in flight may predate its response
        // but postdate its database snapshot. Preserve only those additions.
        const known = new Set(merged.map(chat => chat.id));
        for (const chat of previous) {
          if (!atStart.has(chat.id) && !known.has(chat.id)) merged.push(chat);
        }
      }
      return sortConversationsByActivity(merged);
    });

    const preferredId = routeConversationId ?? activeConversationIdRef.current ?? currentConversation?.id;
    const refreshed = preferredId && visible.find(item => item.id === preferredId);
    if (refreshed) {
      setCurrentConversation(previous => mergeListSnapshot(
        refreshed, previous?.id === preferredId ? previous : null, initialCurrent,
      ));
    }
  });

  const refreshConversations = useEffectEvent(async (reason = 'unknown') => {
    if (!accessToken && !useCookies) {
      return;
    }

    const request = ++listRequest.current;
    const initial = conversations;
    try {
      logConversationRefresh(`${CONVERSATION_REFRESH_DEBUG_PREFIX} executing refresh`, {
        reason,
        routeConversationId,
        activeConversationId: activeConversationIdRef.current,
        currentConversationId: currentConversation?.id ?? null,
      });

      const response = await conversationService.getConversations();
      if (response && request === listRequest.current) {
        setHydrationCursor('conversation', response.continuation?.userEvents?.cursor ?? 0);
        applyFetchedConversations(response.conversations, initial, currentConversation);
        logConversationRefresh(`${CONVERSATION_REFRESH_DEBUG_PREFIX} refresh completed`, {
          reason,
          conversationCount: response.conversations.length,
        });
      }
    } catch (error) {
      if (request !== listRequest.current) return;
      logger.error('Error finding conversations: ' + error);
      setHydrationCursor('conversation', 0);
    }
  });

  const getConversationSnapshot = (id: string) => {
    const conversationFromList = conversations.find((conversation) => conversation.id === id) ?? null;
    return conversationFromList ?? (currentConversation?.id === id ? currentConversation : null);
  };

  const upsertConversationSummary = (item: any, reason = 'unknown') => {
    if (!item?.id || deletions.current.has(item.id)) {
      return;
    }

    const existingConversation = getConversationSnapshot(item.id);
    const existingSummaryVersion = existingConversation?.summaryVersion ?? null;
    const incomingSummaryVersion = item.summaryVersion ?? null;

    if (
      existingSummaryVersion !== null
      && existingSummaryVersion !== undefined
      && incomingSummaryVersion !== null
      && incomingSummaryVersion !== undefined
      && Number(existingSummaryVersion) > Number(incomingSummaryVersion)
      && Number(item.pinRevision ?? -1) <= Number(existingConversation?.pinRevision ?? -1)
    ) {
      logConversationRefresh(`${CONVERSATION_REFRESH_DEBUG_PREFIX} ignoring stale projection`, {
        conversationId: item.id,
        reason,
        existingSummaryVersion,
        incomingSummaryVersion,
      });
      return;
    }

    if (
      existingSummaryVersion !== null
      && existingSummaryVersion !== undefined
      && (incomingSummaryVersion === null || incomingSummaryVersion === undefined)
    ) {
      logConversationRefresh(`${CONVERSATION_REFRESH_DEBUG_PREFIX} ignoring non-versioned projection because a newer authoritative summary already exists`, {
        conversationId: item.id,
        reason,
        existingSummaryVersion,
      });
      return;
    }

    setConversations((prevConversations) => {
      const existingIndex = prevConversations.findIndex((conversation) => conversation.id === item.id);
      const nextConversation = mapConversationSummary(
        item,
        existingIndex >= 0 ? prevConversations[existingIndex] : null,
      );

      const updatedConversations = existingIndex >= 0
        ? prevConversations.map((conversation, index) => index === existingIndex ? nextConversation : conversation)
        : [...prevConversations, nextConversation];

      return sortConversationsByActivity(updatedConversations);
    });

    setCurrentConversation((prevConversation) => {
      if (prevConversation?.id !== item.id) {
        return prevConversation;
      }

      return mapConversationSummary(item, prevConversation);
    });

    logConversationRefresh(`${CONVERSATION_REFRESH_DEBUG_PREFIX} applied projection`, {
      conversationId: item.id,
      reason,
      summaryVersion: incomingSummaryVersion,
    });
  };

  const recordDeletion = (id: string) => {
    // Deletion is final. Ignore late events even before React commits this render.
    if (deletions.current.has(id)) return;
    deletions.current = new Set(deletions.current).add(id);
    setDeletedConversationIds(deletions.current);
  };

  const removeConversationFromState = (conversationId: string, reason = 'unknown') => {
    recordDeletion(conversationId);
    voiceCallCoordinator.conversationDeleted(conversationId);
    setConversations((prevConversations) => prevConversations.filter((conversation) => conversation.id !== conversationId));

    if (currentConversation?.id === conversationId) {
      setCurrentConversation(null);
    }

    if (activeConversationIdRef.current === conversationId) {
      setActiveConversationId(null);
      setCurrentConversation(null);

      if (routeConversationId === conversationId) {
        navigate('/');
      }
    }

    logConversationRefresh(`${CONVERSATION_REFRESH_DEBUG_PREFIX} removed conversation from projection`, {
      conversationId,
      reason,
    });
  };

  const applyConversationEventProjection = useEffectEvent((event: UserEvent) => {
    if (event.type === 'conversation.deleted') {
      const payload = event.payload as Extract<UserEvent['payload'], { reason: 'deleted' }>;
      removeConversationFromState(payload.conversationId, `user-event:${event.type}:${payload.reason}`);
      return true;
    }

    if (event.type !== 'conversation.metadata.updated') {
      return false;
    }

    const { conversationId, reason, summary, origin } = event.payload as Extract<
      UserEvent['payload'],
      { reason: 'created' | 'updated' | 'activity' | 'read_state' }
    >;

    if (!summary) {
      logConversationRefresh(`${CONVERSATION_REFRESH_DEBUG_PREFIX} missing projection summary, falling back to refresh`, {
        conversationId,
        reason,
      });
      return false;
    }

    const matchedPendingCreate = Boolean(
      origin?.clientMutationId
      && pendingCreateMutationIdsRef.current.has(origin.clientMutationId),
    );

    if (matchedPendingCreate && origin?.clientMutationId) {
      pendingCreateMutationIdsRef.current.delete(origin.clientMutationId);
    }

    logConversationRefresh(`${CONVERSATION_REFRESH_DEBUG_PREFIX} applying event projection`, {
      conversationId,
      reason,
      summaryVersion: summary.summaryVersion ?? null,
      matchedPendingCreate,
      origin: origin ?? null,
    });

    upsertConversationSummary(summary, `user-event:${event.type}:${reason}`);
    return true;
  });

  const scheduleConversationRefresh = useEffectEvent((delayMs = 120, reason = 'unknown') => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }

    logConversationRefresh(`${CONVERSATION_REFRESH_DEBUG_PREFIX} scheduling refresh`, {
      delayMs,
      reason,
      routeConversationId,
      activeConversationId: activeConversationIdRef.current,
      currentConversationId: currentConversation?.id ?? null,
    });

    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      void refreshConversations(reason);
    }, delayMs);
  });

  const invalidateList = React.useCallback(() => { listRequest.current++; }, []);
  useEffect(() => {
    void refreshConversations('initial-load');
    return invalidateList;
  }, [accessToken, useCookies, conversationService, invalidateList]);

  useEffect(() => {
    if (!accessToken && !useCookies) {
      return;
    }

    const unsubscribe = subscribe(async (event) => {
      if (applyConversationEventProjection(event)) {
        return;
      }

      if (event.type.startsWith('conversation.')) {
        scheduleConversationRefresh(120, `user-event:${event.type}`);
      }
    });

    return () => {
      unsubscribe();

      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [accessToken, useCookies, subscribe]);

  useEffect(() => {
    let isCancelled = false;

    const syncConversationFromRoute = async () => {
      if (!routeLoadFailed) setFailedRouteId(null);
      if (!routeConversationId) {
        setActiveConversationId(null);
        setCurrentConversation(null);
        return;
      }

      setActiveConversationId(routeConversationId);

      if (currentConversation?.id === routeConversationId) {
        return;
      }

      if (routedConversation) {
        setFailedRouteId(null);
        setCurrentConversation(routedConversation);
        return;
      }

      if (routeLoadFailed || deletions.current.has(routeConversationId)) return;

      try {
        const conversation = await conversationService.getConversationById(routeConversationId);
        if (conversation?.id !== routeConversationId) throw new Error('Conversation unavailable.');

        if (!isCancelled && !deletions.current.has(routeConversationId)) {
          logConversationRefresh(`Setting current conversation from route: ${JSON.stringify(conversation)}`);
          setCurrentConversation(conversation);
        }
      } catch (error) {
        if (!isCancelled) {
          logger.error(`Error finding conversation ${routeConversationId}: ${error}`);
          setFailedRouteId(routeConversationId);
          setCurrentConversation(null);
        }
      }
    };

    void syncConversationFromRoute();

    return () => {
      isCancelled = true;
    };
  }, [routeConversationId, conversationService, currentConversation?.id, routedConversation, routeLoadFailed]);

  const setActiveConversation = async (id: string | null) => {
    logger.log(`Setting active conversation id in context: ${id}`);

    if (id) {
      setActiveConversationId(id);

      if (location.pathname !== `/conversations/${id}`) {
        navigate(`/conversations/${id}`);
      }
    } else {
      setActiveConversationId(null);
      setCurrentConversation(null);

      if (routeConversationId || location.pathname === '/conversations') {
        navigate('/');
      }
    }
  };

  const resetConversation = () => {
    setActiveConversationId(null);
    setCurrentConversation(null);

    if (routeConversationId) {
      navigate('/');
    }
  };

  const startNewChat = () => {
    setActiveConversationId(null);
    setCurrentConversation(null);

    // Publish the navigation even at root so pending voice creation can cancel.
    navigate('/', { replace: location.pathname === '/' });
  };

  const markConversationActivity = (
    id: string,
    activityType?: ConversationActivityType,
    activityAt: Date | string = new Date(),
    latestMessageSequence?: number | null,
  ) => {
    const normalizedActivityAt = activityAt instanceof Date ? activityAt : new Date(activityAt);

    setConversations((prevConversations) => {
      const updatedConversations = prevConversations.map((conversation) => {
        if (conversation.id !== id) {
          return conversation;
        }

        const previousActivityAt = conversation.lastActivityAt
          ? new Date(conversation.lastActivityAt).getTime()
          : 0;
        const nextActivityAt = normalizedActivityAt.getTime();

        if (previousActivityAt > nextActivityAt) {
          return conversation;
        }

        const resolvedLatestMessageSequence = latestMessageSequence ?? conversation.latestMessageSequence ?? null;
        const resolvedLastReadMessageSequence = conversation.lastReadMessageSequence ?? null;

        return {
          ...conversation,
          lastActivityAt: normalizedActivityAt,
          ...(resolvedLatestMessageSequence !== null ? { latestMessageSequence: resolvedLatestMessageSequence } : {}),
          ...(resolvedLastReadMessageSequence !== null ? { lastReadMessageSequence: resolvedLastReadMessageSequence } : {}),
          ...(resolvedLatestMessageSequence !== null
            ? { hasUnread: resolvedLatestMessageSequence > (resolvedLastReadMessageSequence ?? 0) }
            : {}),
          ...(activityType ? { lastActivityType: activityType } : {}),
        };
      });

      return sortConversationsByActivity(updatedConversations);
    });

    setCurrentConversation((prevConversation) => {
      if (!prevConversation || prevConversation.id !== id) {
        return prevConversation;
      }

      const previousActivityAt = prevConversation.lastActivityAt
        ? new Date(prevConversation.lastActivityAt).getTime()
        : 0;
      const nextActivityAt = normalizedActivityAt.getTime();

      if (previousActivityAt > nextActivityAt) {
        return prevConversation;
      }

      const resolvedLatestMessageSequence = latestMessageSequence ?? prevConversation.latestMessageSequence ?? null;
      const resolvedLastReadMessageSequence = prevConversation.lastReadMessageSequence ?? null;

      return {
        ...prevConversation,
        lastActivityAt: normalizedActivityAt,
        ...(resolvedLatestMessageSequence !== null ? { latestMessageSequence: resolvedLatestMessageSequence } : {}),
        ...(resolvedLastReadMessageSequence !== null ? { lastReadMessageSequence: resolvedLastReadMessageSequence } : {}),
        ...(resolvedLatestMessageSequence !== null
          ? { hasUnread: resolvedLatestMessageSequence > (resolvedLastReadMessageSequence ?? 0) }
          : {}),
        ...(activityType ? { lastActivityType: activityType } : {}),
      };
    });
  };

  const applyConversationReadState = (
    id: string,
    readThroughSequence?: number | null,
  ) => {
    const normalizeConversation = (conversation: Conversation) => {
      if (conversation.id !== id) {
        return conversation;
      }

      const currentReadSequence = conversation.lastReadMessageSequence ?? null;
      const candidateReadSequence = readThroughSequence ?? conversation.latestMessageSequence ?? currentReadSequence;
      const resolvedReadSequence = candidateReadSequence === null || candidateReadSequence === undefined
        ? currentReadSequence
        : Math.max(currentReadSequence ?? 0, candidateReadSequence);

      return {
        ...conversation,
        lastReadMessageSequence: resolvedReadSequence,
        hasUnread: conversation.latestMessageSequence !== undefined && conversation.latestMessageSequence !== null
          ? conversation.latestMessageSequence > (resolvedReadSequence ?? 0)
          : false,
      };
    };

    setConversations((prevConversations) => prevConversations.map(normalizeConversation));
    setCurrentConversation((prevConversation) => prevConversation ? normalizeConversation(prevConversation) : prevConversation);
  };

  const resolveReadThroughSequence = (id: string, readThroughSequence?: number | null) => {
    const conversationFromList = conversations.find((conversation) => conversation.id === id) ?? null;
    const conversationSnapshot = conversationFromList ?? (currentConversation?.id === id ? currentConversation : null);
    const latestKnownSequence = conversationSnapshot?.latestMessageSequence ?? null;

    if (readThroughSequence === null || readThroughSequence === undefined) {
      return latestKnownSequence ?? undefined;
    }

    if (latestKnownSequence === null || latestKnownSequence === undefined) {
      return readThroughSequence;
    }

    return conversationSnapshot?.messagePagingSupported ? readThroughSequence : Math.max(readThroughSequence, latestKnownSequence);
  };

  const markConversationRead = async (id: string, readThroughSequence?: number) => {
    const resolvedReadThroughSequence = resolveReadThroughSequence(id, readThroughSequence ?? null);

    if (resolvedReadThroughSequence === undefined) {
      return;
    }

    const conversationSnapshot = getConversationSnapshot(id);
    const acknowledgedSequence = acknowledgedReadSequencesRef.current.get(id);
    if (acknowledgedSequence !== undefined && acknowledgedSequence >= resolvedReadThroughSequence) {
      return;
    }

    const inflightSequence = inflightReadSequencesRef.current.get(id);
    if (inflightSequence !== undefined && inflightSequence >= resolvedReadThroughSequence) {
      return;
    }

    const snapshotReadSequence = conversationSnapshot?.lastReadMessageSequence;
    if (
      conversationSnapshot?.hasUnread === false
      && snapshotReadSequence !== null
      && snapshotReadSequence !== undefined
      && Number(snapshotReadSequence) >= Number(resolvedReadThroughSequence)
    ) {
      return;
    }

    inflightReadSequencesRef.current.set(id, resolvedReadThroughSequence);

    try {
      const result = await conversationService.markConversationRead(id, resolvedReadThroughSequence);
      const confirmedReadSequence = result.lastReadMessageSequence ?? resolvedReadThroughSequence;
      acknowledgedReadSequencesRef.current.set(
        id,
        Math.max(acknowledgedReadSequencesRef.current.get(id) ?? 0, confirmedReadSequence),
      );

      if (inflightReadSequencesRef.current.get(id) === resolvedReadThroughSequence) {
        inflightReadSequencesRef.current.delete(id);
      }

      applyConversationReadState(id, confirmedReadSequence);
    } catch (error) {
      if (inflightReadSequencesRef.current.get(id) === resolvedReadThroughSequence) {
        inflightReadSequencesRef.current.delete(id);
      }
      logger.error(`Error marking conversation ${id} as read: ${error}`);
    }
  };

  const acknowledgeRouteConversation = useEffectEvent((id: string, latestMessageSequence: number) => {
    void markConversationRead(id, latestMessageSequence);
  });

  useEffect(() => {
    if (!routeConversationId) {
      acknowledgedRouteActivationRef.current = null;
      return;
    }

    if (
      currentConversation?.id !== routeConversationId
      || currentConversation.messagePagingSupported
      || new URLSearchParams(location.search).has('messageId')
      || acknowledgedRouteActivationRef.current === routeConversationId
    ) {
      return;
    }

    acknowledgedRouteActivationRef.current = routeConversationId;
    if (currentConversation.hasUnread && currentConversation.latestMessageSequence !== null
      && currentConversation.latestMessageSequence !== undefined) {
      acknowledgeRouteConversation(routeConversationId, currentConversation.latestMessageSequence);
    }
  }, [
    routeConversationId,
    currentConversation?.id,
    location.search,
    currentConversation?.messagePagingSupported,
    currentConversation?.hasUnread,
    currentConversation?.latestMessageSequence,
  ]);

  const setConversationPin = async (chat: Conversation) => {
    if (!chat.id || chat.pinRevision == null) return;
    const id = chat.id;
    const apply = (next: Conversation) => {
      if (next.id !== id) return;
      const change = (item: Conversation) => applyPinResult(item, next);
      setConversations(items => items.map(change));
      setCurrentConversation(item => item && change(item));
    };
    try {
      apply(await conversationService.setPin(id, !chat.pinnedAt, chat.pinRevision, createClientMutationId()));
    } catch (error) {
      // A timeout can arrive after the write committed on another device.
      const current = await conversationService.getConversations();
      const server = current.conversations.find(item => item.id === id);
      if (server) apply(server);
      if (server?.pinRevision == null || Boolean(server.pinnedAt) === Boolean(chat.pinnedAt)) throw error;
    }
  };

  const isConversationActive = (id: string) => activeConversationIdRef.current === id;

  const addConversation = async (
    title: string,
    model: string,
    instructions?: string,
    assistantId?: string | null,
    options?: { activate?: boolean; fresh?: boolean; workUpdates?: 'inherit' | 'on_request'; delegation?: DelegationSettings; projectId?: string }
  ) => {
    logger.log(`Creating conversation with model: ${model}`);
    const clientMutationId = createClientMutationId();
    if (clientMutationId) pendingCreateMutationIdsRef.current.add(clientMutationId);

    try {
      const creationOptions: [delegation?: DelegationSettings, projectId?: string, fresh?: boolean, workUpdates?: 'inherit' | 'on_request'] =
        options?.workUpdates !== undefined ? [options.delegation, options.projectId, options.fresh, options.workUpdates]
        : options?.fresh !== undefined
        ? [options.delegation, options.projectId, options.fresh] : options?.projectId
        ? [options.delegation, options.projectId]
        : options?.delegation ? [options.delegation] : [];
      const data = await conversationService.createConversation(title, model, instructions, assistantId, clientMutationId,
        ...creationOptions);
      upsertConversationSummary(data, 'local-create-response');

      logger.log(`Setting active conversation after adding convo: ${JSON.stringify(data)}}`);
      if (options?.activate !== false) await setActiveConversation(data.id);

      if (clientMutationId) {
        window.setTimeout(() => {
          pendingCreateMutationIdsRef.current.delete(clientMutationId);
        }, 10000);
      }

      return data.id;
    } catch (error) {
      if (clientMutationId) pendingCreateMutationIdsRef.current.delete(clientMutationId);
      throw error;
    }
  };

  const removeConversation = async (id: string) => {
    try {
      await conversationService.deleteConversation(id);
      recordDeletion(id);
      voiceCallCoordinator.conversationDeleted(id);

      if (id === activeConversationId) {
        resetConversation();
      }

      setConversations(prevConversations => {
        return prevConversations.filter(conversation => conversation.id !== id);
      });
    } catch (error) {
      logger.error("Error deleting conversation: ", error);
      throw error;
    }
  };

  const updateConversation = (id: string, title: string, model: string, instructions?: string | null, delegation?: UpdateConversationParams['delegation'], fresh?: boolean, workUpdates?: 'inherit' | 'on_request') => {
    const hydratedInstructions = instructions ?? undefined;
    const applySettings = (conversation: Conversation): Conversation => {
      if (conversation.id !== id) return conversation;
      const updated = { ...conversation, title, model, instructions: hydratedInstructions };
      if (fresh !== undefined) updated.fresh = fresh;
      if (workUpdates !== undefined) updated.workUpdates = workUpdates;
      if (delegation === null) delete updated.delegation;
      else if (delegation !== undefined) updated.delegation = delegation;
      return updated;
    };
    setCurrentConversation(current => current ? applySettings(current) : current);
    setConversations(current => current.map(applySettings));
  };

  return (
    <ConversationContext.Provider value={{
      conversations,
      titleNumbers,
      deletedConversationIds,
      conversationRecallEnabled,
      setConversationRecallEnabled,
      activeConversationId,
      retryConversationLoad: routeLoadFailed ? () => setFailedRouteId(null) : undefined,
      setActiveConversation,
      addConversation,
      setConversationProject: (id, projectId) => {
        setConversations(current => current.map(chat => chat.id === id ? { ...chat, projectId } : chat));
        setCurrentConversation(current => current?.id === id ? { ...current, projectId } : current);
      },
      removeConversation,
      updateConversation,
      setConversationPin,
      markConversationActivity,
      markConversationRead,
      isConversationActive,
      currentConversation,
      resetConversation,
      startNewChat
    }}>
      {children}
    </ConversationContext.Provider>
  );
};
