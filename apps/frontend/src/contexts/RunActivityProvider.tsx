import { hasViewableWebSources } from '../utils/messageWebSources';
import React, { useEffect, useRef, useState } from 'react';
import { useConversation } from '../hooks/useConversation';
import logger from '../utils/logger';
import { useMessages } from '../hooks/useMessages';
import { useServices } from '../hooks/useServices';
import { useSettings } from '../hooks/useSettings';
import type { RecoverRunResponse } from '../services/RunChatService';
import { buildRecoveredRunMessageContent, createRunFailureNotice, getResultMessageContent, getSavedMessageMetadata, getRecoveredMessageMetadata, getRunResponseMetadata, retainIntermediateContent } from '../utils/runMessageUtils';
import { RunActivityContext, type PendingConversationRun } from './RunActivityContext';
import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import type { ChatMessage, MessageContentItem } from '../types';
import { retainToolContent } from '../utils/toolPresentation';

const STORAGE_KEY = 'gaia.pendingConversationRuns';
const APPROVAL_RECOVERY_INTERVAL_MS = 2000;

const loadPendingRunsFromStorage = (): Map<string, PendingConversationRun> => {
  if (typeof window === 'undefined') {
    return new Map();
  }

  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);

    if (!raw) {
      return new Map();
    }

    const parsed = JSON.parse(raw) as Record<string, PendingConversationRun>;

    return new Map(
      Object.entries(parsed).map(([conversationId, record]) => [
        conversationId,
        {
          ...record,
          conversationId,
          recoveryState: 'restoring',
        },
      ]),
    );
  } catch (error) {
    logger.warn('Failed to load pending conversation runs from session storage', error);
    return new Map();
  }
};

const serializePendingRuns = (pendingRuns: Map<string, PendingConversationRun>) => {
  return JSON.stringify(Object.fromEntries(pendingRuns.entries()));
};

const getDisplayContent = (
  content: MessageContentItem[],
  options: { showIntermediateMessages?: boolean; showReasoningText?: boolean; showToolInvocations?: boolean },
) => content.filter((item) => (
  retainIntermediateContent(item, options.showIntermediateMessages)
  && (options.showReasoningText !== false || item.type !== 'reasoning_text')
  && retainToolContent(item, options.showToolInvocations !== false)
));

const getNormalizedContentText = (item: { type: string; text?: string }) => (
  typeof item.text === 'string' ? item.text.replace(/\s+/g, ' ').trim() : ''
);

const hasFinalTextContent = (content: Array<{ type: string; text?: string }>) => (
  content.some((item) => item.type === 'text' && Boolean(getNormalizedContentText(item)))
);

const isTextContentRepresented = (
  item: { type: string; text?: string; contentItemId?: string },
  content: Array<{ type: string; text?: string; contentItemId?: string }>,
) => {
  const text = getNormalizedContentText(item);

  if (!text) {
    return true;
  }

  return content.some((otherItem) => {
    if (otherItem.type !== item.type) {
      return false;
    }

    if (item.contentItemId && otherItem.contentItemId !== item.contentItemId) {
      return false;
    }

    const otherText = getNormalizedContentText(otherItem);

    return Boolean(otherText) && (otherText === text || otherText.includes(text) || text.includes(otherText));
  });
};

const isToolInvocationRepresented = (
  item: { type: string; toolInvocationId?: string; contentItemId?: string },
  content: Array<{ type: string; toolInvocationId?: string; contentItemId?: string }>,
) => {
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

const isContentRepresented = (
  expectedContent: Array<{ type: string; text?: string; contentItemId?: string; toolInvocationId?: string }>,
  candidateContent: Array<{ type: string; text?: string; contentItemId?: string; toolInvocationId?: string }>,
) => expectedContent.every((item) => {
  if (item.type === 'text' || item.type === 'intermediate_text' || item.type === 'reasoning_text') {
    return isTextContentRepresented(item, candidateContent);
  }

  if (item.type === 'tool_invocation') {
    return isToolInvocationRepresented(item, candidateContent);
  }

  return true;
});

const isRecoveredOutputAlreadyInHistory = (
  recovery: RecoverRunResponse,
  messagesForConversation: ChatMessage[],
) => {
  const assistantMessages = messagesForConversation.filter((message) => message.role === 'assistant' && !message.isStreaming);

  if (assistantMessages.length === 0) {
    return false;
  }

  const savedMessageId = [
    recovery.result?.message?.id,
    recovery.run.resultMessageId,
    recovery.snapshot.resultMessageId,
    recovery.snapshot.partialMessage?.messageId,
  ].find((messageId): messageId is string => typeof messageId === 'string' && messageId.length > 0);

  const savedMetadata = getRecoveredMessageMetadata(recovery);
  const hasSavedMetadata = (message: ChatMessage) => (
    (savedMetadata.webSources === undefined || JSON.stringify(message.webSources) === JSON.stringify(savedMetadata.webSources))
    && (savedMetadata.voice === undefined || JSON.stringify(message.voice) === JSON.stringify(savedMetadata.voice))
  );

  if (savedMessageId) {
    const savedMessage = assistantMessages.find(message => message.id === savedMessageId);

    return savedMessage ? hasSavedMetadata(savedMessage) : false;
  }

  const partialContent = Array.isArray(recovery.snapshot.partialMessage?.contentItems)
    ? recovery.snapshot.partialMessage.contentItems
    : [];

  if (partialContent.length === 0) {
    return false;
  }

  const latestAssistant = assistantMessages[assistantMessages.length - 1];

  return hasSavedMetadata(latestAssistant) && hasFinalTextContent(latestAssistant.content) && isContentRepresented(partialContent, latestAssistant.content);
};

type DeferredRecoveredRun = {
  runId: string;
  recovery: RecoverRunResponse;
};

export const RunActivityProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [pendingRuns, setPendingRuns] = useState<Map<string, PendingConversationRun>>(() => loadPendingRunsFromStorage());
  const pendingRunsRef = useRef(pendingRuns);
  const activeRecoveryControllersRef = useRef<Map<string, AbortController>>(new Map());
  const recoveringConversationIdsRef = useRef<Set<string>>(new Set());
  const hydratedRunPreviewRef = useRef<Map<string, string>>(new Map());
  const restoreDiscoveredRunRef = useRef<(conversationId: string, runId: string, recovery: RecoverRunResponse) => void>(() => {});
  const deferredRecoveredRunsRef = useRef<Map<string, DeferredRecoveredRun>>(new Map());
  const reconcileConversationRef = useRef<(conversationId: string) => Promise<void>>(async () => {});
  const recoverDetachedRunsRef = useRef<() => void>(() => {});
  const markAllPendingRunsDetachedRef = useRef<() => void>(() => {});
  const { runChatService } = useServices();
  const { settings } = useSettings();
  const { activeConversationId, markConversationActivity } = useConversation();
  const activeConversationIdRef = useRef(activeConversationId);
  const {
    messages,
    associateRunWithMessages = () => undefined,
    addStreamingAssistantMessage,
    updateStreamingAssistantMessage,
    updateStreamingAssistantContentItem,
    updateStreamingAssistantReasoning,
    completeStreamingAssistantMessage,
    discardStreamingAssistantMessage = () => undefined,
    markRunAssistantMessageIncomplete = () => undefined,
    addRunFailure = () => undefined,
  } = useMessages();
  const messagesRef = useRef(messages);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    pendingRunsRef.current = pendingRuns;
  }, [pendingRuns]);

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  const hasLoadedConversationMessages = (conversationId: string) => {
    return (messagesRef.current.get(conversationId)?.length ?? 0) > 0;
  };

  const cancelRecoveryLifecycle = (conversationId: string) => {
    const controller = activeRecoveryControllersRef.current.get(conversationId);

    if (controller) {
      controller.abort();
      activeRecoveryControllersRef.current.delete(conversationId);
    }
  };

  const persistPendingRuns = (nextPendingRuns: Map<string, PendingConversationRun>) => {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      if (nextPendingRuns.size === 0) {
        window.sessionStorage.removeItem(STORAGE_KEY);

        return;
      }

      window.sessionStorage.setItem(STORAGE_KEY, serializePendingRuns(nextPendingRuns));
    } catch (error) {
      logger.warn('Failed to persist pending conversation runs to session storage', error);
    }
  };

  const updatePendingRuns = (updater: (current: Map<string, PendingConversationRun>) => Map<string, PendingConversationRun>) => {
    setPendingRuns((current) => {
      const nextPendingRuns = updater(current);

      persistPendingRuns(nextPendingRuns);
      pendingRunsRef.current = nextPendingRuns;

      return nextPendingRuns;
    });
  };

  const clearPendingRun = (conversationId: string, options?: { runId?: string; expectedApprovalRequestId?: string | null }) => {
    const currentRun = pendingRunsRef.current.get(conversationId);

    if ((options?.runId && currentRun?.runId !== options.runId)
      || (options?.expectedApprovalRequestId !== undefined
        && (currentRun?.pendingApproval?.approvalRequestId ?? null) !== options.expectedApprovalRequestId)) return;

    cancelRecoveryLifecycle(conversationId);
    hydratedRunPreviewRef.current.delete(conversationId);
    deferredRecoveredRunsRef.current.delete(conversationId);

    updatePendingRuns((current) => {
      const existing = current.get(conversationId);

      if (!existing) {
        return current;
      }

      if (options?.runId && existing.runId !== options.runId) {
        return current;
      }

      if (options?.expectedApprovalRequestId !== undefined
        && (existing.pendingApproval?.approvalRequestId ?? null) !== options.expectedApprovalRequestId) return current;

      const nextPendingRuns = new Map(current);

      nextPendingRuns.delete(conversationId);

      return nextPendingRuns;
    });
  };

  const setRecoveryState = (
    conversationId: string,
    recoveryState: PendingConversationRun['recoveryState'],
    options?: { runId?: string },
  ) => {
    updatePendingRuns((current) => {
      const existing = current.get(conversationId);

      if (!existing) {
        return current;
      }

      if (options?.runId && existing.runId !== options.runId) {
        return current;
      }

      if (existing.recoveryState === recoveryState) {
        return current;
      }

      const nextPendingRuns = new Map(current);

      nextPendingRuns.set(conversationId, {
        ...existing,
        recoveryState,
      });

      return nextPendingRuns;
    });
  };

  const setPendingRunApproval = (
    conversationId: string,
    runId: string,
    pendingApproval: PendingRunApproval | null,
    options?: { expectedApprovalRequestId: string | null; recoveryState?: PendingConversationRun['recoveryState'] },
  ) => {
    updatePendingRuns((current) => {
      const existing = current.get(conversationId);

      if (!existing && (!pendingApproval || !runId)) {
        return current;
      }

      if (existing && existing.runId !== runId) {
        return current;
      }

      if (options && (!existing || (existing.pendingApproval?.approvalRequestId ?? null) !== options.expectedApprovalRequestId)) {
        return current;
      }

      const nextPendingRuns = new Map(current);

      nextPendingRuns.set(conversationId, {
        conversationId,
        runId,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        recoveryState: options?.recoveryState ?? existing?.recoveryState ?? (document.hidden ? 'detached' : 'attached'),
        statusDetail: existing?.statusDetail ?? null,
        pendingApproval,
      });

      return nextPendingRuns;
    });
  };
  const setPendingRunApprovalRef = useRef(setPendingRunApproval);

  useEffect(() => {
    setPendingRunApprovalRef.current = setPendingRunApproval;
  });

  useEffect(() => {
    if (
      !activeConversationId
      || typeof window === 'undefined'
      || pendingRunsRef.current.has(activeConversationId)
    ) {
      return;
    }

    const conversationId = activeConversationId;
    const controller = new AbortController();

    const recoverColdRun = async () => {
      try {
        const activeRun = await runChatService.findLatestActiveRun(conversationId, {
          signal: controller.signal,
        });

        if (controller.signal.aborted || !activeRun || pendingRunsRef.current.has(conversationId)) {
          return;
        }

        const recovery = await runChatService.recoverRun(activeRun.id, {
          signal: controller.signal,
        });

        if (
          controller.signal.aborted
          || activeConversationIdRef.current !== conversationId
          || pendingRunsRef.current.has(conversationId)
          || (recovery.finalStatus !== 'queued' && recovery.finalStatus !== 'running')
        ) {
          return;
        }

        restoreDiscoveredRunRef.current(conversationId, activeRun.id, recovery);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }

        logger.warn(`Failed to discover an active Run for conversation ${conversationId}`, error);
      }
    };

    void recoverColdRun();

    return () => {
      controller.abort();
    };
  }, [activeConversationId, runChatService]);

  const hydrateRecoveredPreview = (conversationId: string, runId: string, recovery: RecoverRunResponse) => {
    const partialMessage = recovery.snapshot.partialMessage;

    if (!partialMessage) {
      return;
    }

    const hydratedRunId = hydratedRunPreviewRef.current.get(conversationId);

    if (hydratedRunId !== runId) {
      if (partialMessage.voice) addStreamingAssistantMessage(conversationId, {
        messageId: partialMessage.messageId ?? undefined, voice: partialMessage.voice,
      });
      else addStreamingAssistantMessage(conversationId);

      hydratedRunPreviewRef.current.set(conversationId, runId);
    }

    const orderedContentItems = Array.isArray(partialMessage.contentItems) ? partialMessage.contentItems : [];

    if (orderedContentItems.length) {
      for (const contentItem of orderedContentItems) {
        if ((contentItem.type === 'reasoning_text' && settings.showReasoningText === false)
          || !retainIntermediateContent(contentItem, settings.showIntermediateMessages)
          || !retainToolContent(contentItem, settings.showToolInvocations !== false)) {
          continue;
        }

        if (contentItem.type === 'text') {
          updateStreamingAssistantMessage(conversationId, contentItem.text ?? '', {
            contentType: 'text',
            contentItemId: typeof contentItem.contentItemId === 'string' ? contentItem.contentItemId : undefined,
          });
        } else {
          updateStreamingAssistantContentItem(conversationId, contentItem);
        }
      }
    }

    associateRunWithMessages(conversationId, runId, recovery.run.triggerMessageId);
  };

  useEffect(() => {
    restoreDiscoveredRunRef.current = (conversationId, runId, recovery) => {
      hydrateRecoveredPreview(conversationId, runId, recovery);

      if (recovery.snapshot.pendingApproval) {
        setPendingRunApproval(conversationId, runId, recovery.snapshot.pendingApproval);

        return;
      }

      // Reuse this snapshot when attaching the existing recovery event stream.
      deferredRecoveredRunsRef.current.set(conversationId, { runId, recovery });
      updatePendingRuns(current => {
        if (current.has(conversationId)) return current;

        const next = new Map(current);

        next.set(conversationId, {
          conversationId,
          runId,
          createdAt: new Date().toISOString(),
          recoveryState: 'restoring',
          pendingApproval: null,
        });

        return next;
      });
    };
  });

  const activePendingRun = activeConversationId ? pendingRuns.get(activeConversationId) : undefined;

  useEffect(() => {
    const approvalRequestId = activePendingRun?.pendingApproval?.approvalRequestId;

    if (!activeConversationId || !activePendingRun || !approvalRequestId
      || activePendingRun.recoveryState !== 'attached') return;

    const conversationId = activeConversationId;
    const { runId } = activePendingRun;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let recoveryFailed = false;
    const isCurrent = () => {
      const current = pendingRunsRef.current.get(conversationId);

      return !controller.signal.aborted && activeConversationIdRef.current === conversationId
        && current?.runId === runId && current.recoveryState === 'attached'
        && current.pendingApproval?.approvalRequestId === approvalRequestId;
    };

    const checkApproval = async () => {
      if (!isCurrent()) return;

      try {
        if (!document.hidden) {
          const recovery = await runChatService.recoverRun(runId, { signal: controller.signal });

          if (!isCurrent()) return;

          recoveryFailed = false;

          const pendingApproval = recovery.snapshot.pendingApproval?.status === 'pending'
            ? recovery.snapshot.pendingApproval : null;
          const stillPending = (recovery.finalStatus === 'queued' || recovery.finalStatus === 'running')
            && pendingApproval?.status === 'pending' && pendingApproval.approvalRequestId === approvalRequestId;

          if (!stillPending) {
            deferredRecoveredRunsRef.current.set(conversationId, {
              runId, recovery: { ...recovery, snapshot: { ...recovery.snapshot, pendingApproval } },
            });
            setPendingRunApprovalRef.current(conversationId, runId, pendingApproval, {
              expectedApprovalRequestId: approvalRequestId, recoveryState: 'detached',
            });

            return;
          }
        }
      } catch (error) {
        if (!isCurrent()) return;

        if (!recoveryFailed) logger.warn(`Failed to refresh approval for run ${runId}`, error);

        recoveryFailed = true;
      }

      if (isCurrent()) timer = setTimeout(() => { void checkApproval(); }, APPROVAL_RECOVERY_INTERVAL_MS);
    };

    timer = setTimeout(() => { void checkApproval(); }, APPROVAL_RECOVERY_INTERVAL_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [activeConversationId, activePendingRun, runChatService]);

  useEffect(() => {
    markAllPendingRunsDetachedRef.current = () => {
      activeRecoveryControllersRef.current.forEach((controller) => {
        controller.abort();
      });
      activeRecoveryControllersRef.current.clear();

      updatePendingRuns((current) => {
        let changed = false;
        const nextPendingRuns = new Map(current);

        nextPendingRuns.forEach((record, conversationId) => {
          if (record.recoveryState !== 'detached') {
            changed = true;
            nextPendingRuns.set(conversationId, {
              ...record,
              recoveryState: 'detached',
            });
          }
        });

        return changed ? nextPendingRuns : current;
      });
    };
  });

  useEffect(() => {
    reconcileConversationRef.current = async (conversationId: string) => {
      if (typeof window === 'undefined' || document.hidden) {
        return;
      }

      const record = pendingRunsRef.current.get(conversationId);

      if (!record || record.recoveryState === 'attached') {
        return;
      }

      if (recoveringConversationIdsRef.current.has(conversationId)) {
        return;
      }

      recoveringConversationIdsRef.current.add(conversationId);

      let recovery: RecoverRunResponse | null = null;
      let lifecycleController: AbortController | undefined;
      const isCurrentRecovery = () => lifecycleController !== undefined
        && !lifecycleController.signal.aborted
        && activeRecoveryControllersRef.current.get(conversationId) === lifecycleController
        && pendingRunsRef.current.get(conversationId)?.runId === record.runId;

      try {
        cancelRecoveryLifecycle(conversationId);
        lifecycleController = new AbortController();
        activeRecoveryControllersRef.current.set(conversationId, lifecycleController);

        const deferredRecovery = deferredRecoveredRunsRef.current.get(conversationId);
        const recoveryKey = 'recovery:' + record.runId;
        if (deferredRecovery?.runId !== record.runId) {
          runChatService.experience?.forget(recoveryKey);
          runChatService.experience?.start(recoveryKey, ['caught_up']);
        }

        recovery = deferredRecovery?.runId === record.runId
          ? deferredRecovery.recovery
          : await runChatService.recoverRun(record.runId, {
              signal: lifecycleController.signal,
            });

        if (!isCurrentRecovery()) return;

        if (!hasLoadedConversationMessages(conversationId)) {
          deferredRecoveredRunsRef.current.set(conversationId, {
            runId: record.runId,
            recovery,
          });

          return;
        }

        deferredRecoveredRunsRef.current.delete(conversationId);
        runChatService.experience?.finish(recoveryKey, 'caught_up');

        const messagesForConversation = messagesRef.current.get(conversationId) ?? [];

        if (recovery.finalStatus !== 'queued' && recovery.finalStatus !== 'running'
          && !recovery.snapshot.pendingApproval && isRecoveredOutputAlreadyInHistory(recovery, messagesForConversation)) {
          if (recovery.finalStatus === 'failed') {
            associateRunWithMessages(conversationId, record.runId, recovery.run.triggerMessageId);
            markRunAssistantMessageIncomplete(conversationId, record.runId,
              recovery.result?.message?.id ?? recovery.run.resultMessageId ?? recovery.snapshot.resultMessageId ?? undefined);
            addRunFailure(conversationId, createRunFailureNotice(record.runId, {
              ...recovery.run, ...recovery.snapshot, ...recovery.result,
            }));
          }

          clearPendingRun(conversationId, { runId: record.runId });

          return;
        }

        associateRunWithMessages(conversationId, record.runId, recovery.run.triggerMessageId);

        if (recovery.finalStatus === 'queued' || recovery.finalStatus === 'running') {
          const recovered = recovery;

          if (recovered.snapshot.statusDetail === 'cancelling' || recovered.run.statusDetail === 'cancelling') {
            markPendingRunCancelling(conversationId, record.runId);
          }

          hydrateRecoveredPreview(conversationId, record.runId, recovered);

          if (recovered.snapshot.pendingApproval) {
            setPendingRunApproval(conversationId, record.runId, recovered.snapshot.pendingApproval);
            setRecoveryState(conversationId, 'attached', { runId: record.runId });

            return;
          }

          setRecoveryState(conversationId, 'attached', { runId: record.runId });

          let completedMessageContent: { type: string; text?: string; url?: string }[] | undefined;
          let completedMessageId = recovered.snapshot.partialMessage?.messageId ?? undefined;
          const recoveredTextByContentItemId = new Map<string, string>();
          const recoveredReasoningByContentItemId = new Map<string, string>();

          for (const contentItem of recovered.snapshot.partialMessage?.contentItems ?? []) {
            if (contentItem.type === 'text') {
              recoveredTextByContentItemId.set(
                typeof contentItem.contentItemId === 'string' ? contentItem.contentItemId : 'gaia_text_1',
                contentItem.text ?? '',
              );
            } else if (contentItem.type === 'reasoning_text' && typeof contentItem.contentItemId === 'string') {
              recoveredReasoningByContentItemId.set(contentItem.contentItemId, contentItem.text ?? '');
            }
          }

          let recoveredIntermediateText = '';
          let recoveredReasoningText = '';

          const continuation = await runChatService.continueRunFromRecovery(
            recovered.snapshot,
            {
              onMessageDelta: async (delta, data, sequence) => {
                if (!isCurrentRecovery() || !delta) {
                  return;
                }

                const contentItemId = typeof data?.contentItemId === 'string' ? data.contentItemId : 'gaia_text_1';
                const recoveredText = `${recoveredTextByContentItemId.get(contentItemId) ?? ''}${delta}`;

                recoveredTextByContentItemId.set(contentItemId, recoveredText);
                updateStreamingAssistantMessage(conversationId, recoveredText, {
                  contentType: 'text',
                  contentItemId,
                  receivedSequence: sequence,
                });
              },
              onIntermediateMessageDelta: async (delta, data: any, sequence) => {
                if (!isCurrentRecovery() || !retainIntermediateContent({ type: 'intermediate_text', contentItemId: data?.contentItemId }, settings.showIntermediateMessages) || !delta) {
                  return;
                }

                recoveredIntermediateText += delta;
                updateStreamingAssistantMessage(conversationId, data?.text ?? recoveredIntermediateText, {
                  contentType: 'intermediate_text',
                  contentItemId: data?.contentItemId,
                  receivedSequence: sequence,
                });
              },
              onToolInvocationUpdated: async (toolInvocation, _data, sequence) => {
                if (isCurrentRecovery() && toolInvocation?.type === 'tool_invocation' && retainToolContent(toolInvocation, settings.showToolInvocations !== false)) {
                  updateStreamingAssistantContentItem(conversationId, toolInvocation, { receivedSequence: sequence });
                }
              },
              onReasoningDelta: async (reasoningDelta, data, sequence) => {
                if (!isCurrentRecovery() || settings.showReasoningText === false || !reasoningDelta) {
                  return;
                }

                const contentItemId = typeof data?.contentItemId === 'string' ? data.contentItemId : undefined;

                if (contentItemId) {
                  const reasoningText = `${recoveredReasoningByContentItemId.get(contentItemId) ?? ''}${reasoningDelta}`;

                  recoveredReasoningByContentItemId.set(contentItemId, reasoningText);
                  updateStreamingAssistantContentItem(conversationId, { type: 'reasoning_text', contentItemId, text: reasoningText }, { receivedSequence: sequence });

                  return;
                }

                recoveredReasoningText += reasoningDelta;
                updateStreamingAssistantReasoning(conversationId, recoveredReasoningText);
              },
              onReasoningDone: async (reasoningText, data, sequence) => {
                if (!isCurrentRecovery() || settings.showReasoningText === false || !reasoningText) {
                  return;
                }

                updateStreamingAssistantContentItem(conversationId, { type: 'reasoning_text', contentItemId: data?.contentItemId, text: reasoningText }, { receivedSequence: sequence });

                if (typeof data?.contentItemId === 'string') {
                  recoveredReasoningByContentItemId.set(data.contentItemId, reasoningText);
                }

                recoveredReasoningText = '';
                updateStreamingAssistantReasoning(conversationId, '');
              },
              onMessageCompleted: async (data) => {
                if (!isCurrentRecovery()) return;

                const content = data?.message?.content;

                completedMessageId = data?.message?.id ?? completedMessageId;

                if (Array.isArray(content)) {
                  const displayContent = getDisplayContent(content, settings);

                  completedMessageContent = displayContent;

                  if (!displayContent.length && !hasViewableWebSources(data?.message)) {
                    return;
                  }

                  completeStreamingAssistantMessage(displayContent, conversationId, {
                    messageId: completedMessageId,
                    runId: record.runId,
                    ...getSavedMessageMetadata(data?.message),
                    ...(typeof data?.message?.sequence === 'number' ? { sequence: data.message.sequence } : {}),
                  });
                  markConversationActivity(conversationId, 'assistant_message', undefined, data?.message?.sequence);
                }
              },
              onIntermediateMessageCompleted: async (data) => {
                if (!isCurrentRecovery()) return;

                const content = data?.message?.content;

                if (Array.isArray(content)) {
                  content
                    .filter((item: any) => (item?.type === 'intermediate_text' || item?.type === 'text')
                      && retainIntermediateContent({ ...item, type: 'intermediate_text' }, settings.showIntermediateMessages))
                    .forEach((item: any) => updateStreamingAssistantMessage(conversationId, item.text ?? '', {
                      contentType: 'intermediate_text',
                      contentItemId: item.contentItemId,
                      skipIfIntermediateTextAlreadyRepresented: true,
                    }));
                  recoveredIntermediateText = '';
                }
              },
              onApprovalRequired: async (approval) => {
                if (!isCurrentRecovery()) return;
                setPendingRunApproval(conversationId, record.runId, approval);
              },
              onApprovalApproved: async (data) => {
                if (isCurrentRecovery() && typeof data?.approvalRequestId === 'string') {
                  setPendingRunApproval(conversationId, record.runId, null, { expectedApprovalRequestId: data.approvalRequestId });
                }
              },
              onApprovalRejected: async (data) => {
                if (isCurrentRecovery() && typeof data?.approvalRequestId === 'string') {
                  setPendingRunApproval(conversationId, record.runId, null, { expectedApprovalRequestId: data.approvalRequestId });
                }
              },
            },
            {
              signal: lifecycleController.signal,
            },
          );

          if (!isCurrentRecovery()) return;

          if (continuation.result?.message?.sequence !== undefined && continuation.result?.message?.sequence !== null) {
            markConversationActivity(
              conversationId,
              'assistant_message',
              undefined,
              continuation.result.message.sequence,
            );
          }

          if (continuation.finalStatus === 'waiting_for_approval' && continuation.pendingApproval) {
            setPendingRunApproval(conversationId, record.runId, continuation.pendingApproval);

            return;
          }

          const canonicalResultContent = getResultMessageContent(continuation.result);
          const canonicalCompletedContent = getDisplayContent(canonicalResultContent.length > 0
            ? canonicalResultContent
            : continuation.content, settings);

          const hasContinuationSources = hasViewableWebSources(getRunResponseMetadata(continuation));
          const continuationFailed = continuation.finalStatus === 'failed' || continuation.finalStatus === 'error';

          if (continuationFailed) {
            const content = continuation.content.length ? continuation.content : buildRecoveredRunMessageContent({
              run: {
                id: continuation.runId,
                conversationId: continuation.conversationId,
                status: 'failed',
                resultMessageId: continuation.resultMessageId ?? null,
                errorMessage: null,
              },
              snapshot: {
                ...recovered.snapshot,
                status: 'failed',
                resultMessageId: continuation.resultMessageId ?? recovered.snapshot.resultMessageId ?? null,
              },
              result: continuation.result,
              finalStatus: 'failed',
            });
            const messageId = continuation.result?.message?.id ?? continuation.resultMessageId ?? completedMessageId;

            const displayContent = getDisplayContent(canonicalResultContent.length
              ? canonicalResultContent : content ?? [], settings);

            if (completedMessageContent?.length && !displayContent.length && !hasContinuationSources) {
              markRunAssistantMessageIncomplete(conversationId, record.runId, messageId);
            } else if (displayContent.length > 0 || hasContinuationSources) {
              completeStreamingAssistantMessage(
                displayContent,
                conversationId,
                {
                  ...(messageId ? { messageId } : {}),
                  runId: record.runId,
                  ...getRunResponseMetadata(continuation),
                  ...(typeof continuation.result?.message?.sequence === 'number' ? { sequence: continuation.result.message.sequence } : {}),
                  isIncomplete: true,
                },
              );
            } else {
              discardStreamingAssistantMessage(conversationId);
            }

            addRunFailure(
              conversationId,
              createRunFailureNotice(record.runId, continuation.terminalPayload ?? continuation.result ?? {}),
            );
          } else if (continuation.finalStatus === 'completed' && (canonicalCompletedContent.length > 0 || hasContinuationSources)) {
            const messageId = continuation.result?.message?.id ?? continuation.resultMessageId ?? completedMessageId;

            completeStreamingAssistantMessage(
              canonicalCompletedContent,
              conversationId,
              {
                ...(messageId ? { messageId } : {}),
                runId: record.runId,
                ...getRunResponseMetadata(continuation),
                ...(typeof continuation.result?.message?.sequence === 'number' ? { sequence: continuation.result.message.sequence } : {}),
              },
            );
            markConversationActivity(
              conversationId,
              'assistant_message',
              undefined,
              continuation.result?.message?.sequence,
            );
          } else if (!completedMessageContent?.length || continuation.result?.message || continuation.webSources) {
            const terminalStatus: 'completed' | 'cancelled' | 'failed' =
              continuation.finalStatus === 'completed' || continuation.finalStatus === 'cancelled'
                ? continuation.finalStatus
                : 'failed';
            const content = continuation.content.length > 0 || hasContinuationSources || continuation.finalStatus === 'completed'
              ? continuation.content
              : buildRecoveredRunMessageContent({
                run: {
                  id: continuation.runId,
                  conversationId: continuation.conversationId,
                  status: terminalStatus,
                    resultMessageId: continuation.resultMessageId ?? null,
                    errorMessage: null,
                  },
                  snapshot: {
                    ...recovered.snapshot,
                    status: terminalStatus,
                    resultMessageId: continuation.resultMessageId ?? recovered.snapshot.resultMessageId ?? null,
                },
                result: continuation.result,
                finalStatus: terminalStatus,
              });

            const resultContent = getResultMessageContent(continuation.result);
            const displayContent = getDisplayContent(resultContent.length ? resultContent : content ?? [], settings);

            if (displayContent.length > 0 || hasContinuationSources) {
              const messageId = continuation.result?.message?.id ?? continuation.resultMessageId ?? completedMessageId;

              completeStreamingAssistantMessage(
                displayContent,
                conversationId,
                {
                  ...(messageId ? { messageId } : {}),
                  runId: record.runId,
                  ...getRunResponseMetadata(continuation),
                  ...(typeof continuation.result?.message?.sequence === 'number' ? { sequence: continuation.result.message.sequence } : {}),
                  ...(terminalStatus === 'failed' ? { isIncomplete: true } : {}),
                },
              );

              if (terminalStatus !== 'failed') {
                markConversationActivity(
                  conversationId,
                  'assistant_message',
                  undefined,
                  continuation.result?.message?.sequence,
                );
              }
            } else discardStreamingAssistantMessage(conversationId);
          }

          associateRunWithMessages(conversationId, record.runId, recovered.run.triggerMessageId);
          clearPendingRun(conversationId, { runId: record.runId });

          return;
        }

        const content = buildRecoveredRunMessageContent(recovery);
        const displayContent = getDisplayContent(getResultMessageContent(recovery.result).length
          ? getResultMessageContent(recovery.result) : content ?? [], settings);

        if (displayContent.length || hasViewableWebSources(getRecoveredMessageMetadata(recovery))) {
          const messageId = recovery.result?.message?.id ?? recovery.run.resultMessageId ?? undefined;

          completeStreamingAssistantMessage(
            displayContent,
            conversationId,
            {
              ...(messageId ? { messageId } : {}),
              runId: record.runId,
              ...getRecoveredMessageMetadata(recovery),
              ...(typeof recovery.result?.message?.sequence === 'number' ? { sequence: recovery.result.message.sequence } : {}),
              ...(recovery.finalStatus === 'failed' ? { isIncomplete: true } : {}),
            },
          );

          if (recovery.finalStatus !== 'failed') {
            markConversationActivity(
            conversationId,
              'assistant_message',
              undefined,
              recovery.result?.message?.sequence,
            );
          }
        }

        if (!displayContent.length && !hasViewableWebSources(getRecoveredMessageMetadata(recovery))) discardStreamingAssistantMessage(conversationId);

        if (recovery.finalStatus === 'failed') {
          addRunFailure(conversationId, createRunFailureNotice(record.runId, {
            ...recovery.run,
            ...recovery.snapshot,
            ...recovery.result,
        }));
      }

      associateRunWithMessages(conversationId, record.runId, recovery.run.triggerMessageId);
      clearPendingRun(conversationId, { runId: record.runId });
    } catch (error) {
      if (!isCurrentRecovery() || (error instanceof DOMException && error.name === 'AbortError')) {
        return;
      }

      logger.warn(`Failed to reconcile run ${record.runId} for conversation ${conversationId}`, error);

      if (!recovery) {
        setRecoveryState(conversationId, 'detached', { runId: record.runId });
        return;
      }

      try {
        const terminalRun = await runChatService.waitForTerminalRun(record.runId, {
          signal: lifecycleController?.signal,
        });

        if (!isCurrentRecovery()) return;

        const terminalRecovery: RecoverRunResponse = {
          run: terminalRun.run,
          snapshot: {
            ...recovery.snapshot,
            status: terminalRun.finalStatus,
            resultMessageId: terminalRun.run.resultMessageId ?? recovery.snapshot.resultMessageId ?? null,
            errorMessage: terminalRun.run.errorMessage ?? recovery.snapshot.errorMessage ?? null,
            errorCode: terminalRun.run.errorCode ?? recovery.snapshot.errorCode ?? null,
            errorRetryable: terminalRun.run.errorRetryable ?? recovery.snapshot.errorRetryable ?? null,
          },
            result: terminalRun.result,
            finalStatus: terminalRun.finalStatus,
          };

          const content = buildRecoveredRunMessageContent(terminalRecovery);
          const resultContent = getResultMessageContent(terminalRecovery.result);
          const displayContent = getDisplayContent(resultContent.length ? resultContent : content ?? [], settings);

          if (displayContent.length || hasViewableWebSources(getRecoveredMessageMetadata(terminalRecovery))) {
            const messageId = terminalRecovery.result?.message?.id
              ?? terminalRecovery.run.resultMessageId
              ?? terminalRecovery.snapshot.partialMessage?.messageId
              ?? undefined;

            completeStreamingAssistantMessage(
              displayContent,
              conversationId,
              {
                ...(messageId ? { messageId } : {}),
                runId: record.runId,
                ...getRecoveredMessageMetadata(terminalRecovery),
                ...(typeof terminalRecovery.result?.message?.sequence === 'number' ? { sequence: terminalRecovery.result.message.sequence } : {}),
                ...(terminalRecovery.finalStatus === 'failed' ? { isIncomplete: true } : {}),
              },
            );

            if (terminalRecovery.finalStatus !== 'failed') {
              markConversationActivity(
              conversationId,
                'assistant_message',
                undefined,
                terminalRecovery.result?.message?.sequence,
              );
            }
          }

          if (!displayContent.length && !hasViewableWebSources(getRecoveredMessageMetadata(terminalRecovery))) discardStreamingAssistantMessage(conversationId);

          if (terminalRecovery.finalStatus === 'failed') {
            addRunFailure(conversationId, createRunFailureNotice(record.runId, {
              ...terminalRecovery.run,
              ...terminalRecovery.snapshot,
              ...terminalRecovery.result,
          }));
        }

        associateRunWithMessages(conversationId, record.runId, terminalRecovery.run.triggerMessageId);
        clearPendingRun(conversationId, { runId: record.runId });
      } catch (fallbackError) {
        if (!isCurrentRecovery() || (fallbackError instanceof DOMException && fallbackError.name === 'AbortError')) {
          return;
        }

        logger.warn(`Failed to settle run ${record.runId} after continuation error`, fallbackError);
        setRecoveryState(conversationId, 'detached', { runId: record.runId });
      }
    } finally {
      if (activeRecoveryControllersRef.current.get(conversationId) === lifecycleController
        && (lifecycleController?.signal.aborted || !pendingRunsRef.current.has(conversationId))) {
        activeRecoveryControllersRef.current.delete(conversationId);
      }
      recoveringConversationIdsRef.current.delete(conversationId);
    }
    };
  });

  useEffect(() => {
    recoverDetachedRunsRef.current = () => {
      if (typeof window === 'undefined' || document.hidden) {
        return;
      }

      if (!activeConversationId) {
        return;
      }

      const record = pendingRunsRef.current.get(activeConversationId);

      if (record && record.recoveryState !== 'attached') {
        void reconcileConversationRef.current(activeConversationId);
      }
    };
  });

  useEffect(() => {
    if (
      pendingRuns.size === 0
      || !activeConversationId
      || typeof window === 'undefined'
      || document.hidden
    ) {
      return;
    }

    recoverDetachedRunsRef.current();
  }, [pendingRuns, activeConversationId, runChatService, messages]);

  useEffect(() => {
    const activeRecoveryControllers = activeRecoveryControllersRef.current;

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        recoverDetachedRunsRef.current();
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) {
        return;
      }

      recoverDetachedRunsRef.current();
    };

    const handlePageHide = () => {
      markAllPendingRunsDetachedRef.current();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('pagehide', handlePageHide);
      activeRecoveryControllers.forEach((controller) => {
        controller.abort();
      });
      activeRecoveryControllers.clear();
    };
  }, []);

  const registerPendingRun = (conversationId: string, runId: string) => {
    updatePendingRuns((current) => {
      const existing = current.get(conversationId);
      const nextPendingRuns = new Map(current);

      nextPendingRuns.set(conversationId, {
        conversationId,
        runId,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        recoveryState: document.hidden ? 'detached' : 'attached',
        statusDetail: existing?.runId === runId ? existing.statusDetail ?? null : null,
        pendingApproval: existing?.runId === runId ? existing.pendingApproval ?? null : null,
      });

      return nextPendingRuns;
    });
  };

  const markPendingRunCancelling = (conversationId: string, runId: string) => {
    updatePendingRuns((current) => {
      const existing = current.get(conversationId);

      if (!existing || existing.runId !== runId) {
        return current;
      }

      if (existing.statusDetail === 'cancelling' && existing.recoveryState === 'attached') {
        return current;
      }

      const nextPendingRuns = new Map(current);

      nextPendingRuns.set(conversationId, {
        ...existing,
        statusDetail: 'cancelling',
        recoveryState: 'attached',
      });

      return nextPendingRuns;
    });
  };

  const isConversationWaiting = (conversationId: string | null | undefined) => {
    if (!conversationId) {
      return false;
    }

    return pendingRuns.has(conversationId);
  };

  const recoverPendingRun = async (conversationId: string, runId: string) => {
    if (activeConversationIdRef.current !== conversationId
      || pendingRunsRef.current.get(conversationId)?.runId !== runId) return;

    await reconcileConversationRef.current(conversationId);
  };

  return (
    <RunActivityContext.Provider
      value={{
        pendingRuns,
        registerPendingRun,
        markPendingRunCancelling,
        setPendingRunApproval,
        clearPendingRun,
        recoverPendingRun,
        isConversationWaiting,
      }}
    >
      {children}
    </RunActivityContext.Provider>
  );
};
