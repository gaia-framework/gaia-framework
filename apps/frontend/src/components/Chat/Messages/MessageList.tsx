import { ConversationSources } from './ConversationSources';
import { ServicesContext } from '../../../contexts/ServicesContext';
import { AnswerHistoryProvider } from '../InteractiveAnswer/AnswerHistory';
import React, { useState, useEffect, useRef, useMemo, useCallback, useSyncExternalStore } from 'react';
import Message, { type MessageContentAnnotation } from './Message';
import { SubagentsPanel, type SubagentPanelNavigation } from '../Subagents/SubagentsPanel';
import UseImageForEditButton from './UseImageForEditButton';
import PaintedSelectionOverlay from './PaintedSelectionOverlay';
import { RunDock } from '../Companion/RunDock';
import { collapseMs } from '../Companion/activity';
import TypingIndicator from './TypingIndicator';
import ToolApprovalMessage from '../Tools/ToolApprovalMessage';
import type {
  ChatContentItem as MessageContentItem,
  ChatMessage,
  SentImageEditSelection,
  RealtimeApprovalSession,
  RunFailureNotice as RunFailureNoticeModel,
} from '../../../types';
import type { PendingRunApproval, RunDto } from '@gaia-framework/browser-sdk';
import ImageModal from '../../Modals/ImageModal';
import CircularProgress from '@mui/material/CircularProgress';
import { normalizeImageUrl } from '../../../utils/imageUtils';
import './MessageList.css';
import RunFailureNotice from '../Runs/RunFailureNotice';
import { MediaDeliveryRecoveryGate } from '../../../utils/MediaDeliveryRecoveryGate';
import { hasRenderableToolContent, isInteractiveAnswer } from '../../../utils/toolPresentation';
import { createRunFailureNotice } from '../../../utils/runMessageUtils';
import { voiceTaskPresentation } from '../../../services/voice/VoiceTaskPresentation';
import type { PresentedVoiceRequest } from '../../../services/voice/VoiceRequestPresentation';
import { VoicePendingRequestCard } from '../Voice/VoicePendingRequests';
import type { PendingConversationRun } from '../../../contexts/RunActivityContext';
import { runStatusAnchors } from '../../../utils/runStatusAnchors';
import { InspectRunButton, RunStatusRow } from '../Runs/RunStatusRow';
import { RunInspectionHost } from '../Runs/RunInspectionHost';
import { RunExecutionRecoveryNotice } from '../Runs/RunExecutionRecoveryNotice';
import { hasViewableWebSources } from '../../../utils/messageWebSources';
type MessageListProps = {
  conversationId?: string;
  showSubagents?: boolean;
  collapseLongUserMessages?: boolean;
  activeRunId?: string;
  subagentParentRuns?: RunDto[];
  messages: ChatMessage[];
  /** Timeline annotations keep the complete transcript together for media and realtime ordering. */
  beforeMessage?: (message: ChatMessage, index: number) => React.ReactNode;
  messageHeader?: (message: ChatMessage, index: number) => React.ReactNode;
  messageContentAnnotations?: (message: ChatMessage, index: number) => ReadonlyMap<MessageContentItem, MessageContentAnnotation>;
  focusedMessageId?: string;
  /** Restore navigation focus without replaying its visual attention cue. */
  highlightFocusedMessage?: boolean;
  runs?: RunDto[];
  pendingRun?: PendingConversationRun;
  voiceRequests?: PresentedVoiceRequest[];
  onVoiceRequestsChanged?: () => void;
  runFailures?: RunFailureNoticeModel[];
  onRetryRun?: (failure: RunFailureNoticeModel) => void;
  pendingApproval?: PendingRunApproval | null;
  showTypingIndicator?: boolean;
  showReasoningText?: boolean;
  showToolInvocations?: boolean;
  showRunStatusAndDuration?: boolean;
  onApprovalDecision?: (decision: 'approve' | 'reject') => void | Promise<void>;
  realtimeApprovalSession?: RealtimeApprovalSession | null;
  onRefreshMediaUrl?: (mediaId: string) => Promise<string | undefined>;
};

const hasVisibleMessageContent = (message: ChatMessage, showReasoningText = true, showToolInvocations = true) => {
  const hasText = message.content.some((item) => item.type === 'text' && Boolean(item.text?.trim()));
  const hasMedia = message.content.some((item) => item.type !== 'text'
    && (showReasoningText || item.type !== 'reasoning_text') && hasRenderableToolContent(item, showToolInvocations));

  const canReplaySpokenEntry = message.role === 'assistant' && message.voice?.kind === 'spoken'
    && message.voice.sessionId && message.realtime?.source?.entryId;
  return Boolean(canReplaySpokenEntry) || hasText || hasMedia || hasViewableWebSources(message) || (showReasoningText && Boolean(message.reasoningText?.trim()));
};

const isImageContentItem = (item: MessageContentItem): item is MessageContentItem & { type: 'image'; url: string } => (
  item.type === 'image' && typeof item.url === 'string'
);

type GalleryImage = MessageContentItem & { type: 'image'; url: string };

function sentSelection(message: ChatMessage, image: GalleryImage | undefined, index: number): SentImageEditSelection | undefined {
  return message.role === 'user' && index === 0 && image?.mediaId && 'editSelection' in image ? image.editSelection : undefined;
}

const needsPrivateImageDelivery = (image: GalleryImage) => {
  if (!image.mediaId || !/^https?:/i.test(image.url)) return false;

  let url: URL;

  try { url = new URL(image.url); } catch { return false; }

  const mimeType = 'mimeType' in image ? image.mimeType : undefined;
  const supported = mimeType ? ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)
    : /\.(png|jpe?g|webp|gif)$/i.test(url.pathname);

  return supported && url.origin !== window.location.origin;
};

const canUseImageForEdit = (image: MessageContentItem & { type: 'image'; url: string }) => {
  const mimeType = 'mimeType' in image ? image.mimeType : undefined;
  return mimeType ? mimeType !== 'image/gif' : !/^data:image\/gif/i.test(image.url) && !/\.gif(?:$|[?#])/i.test(image.url);
};

const hasToolInvocationContent = (message: ChatMessage, showToolInvocations: boolean) => (
  message.content.some((item) => item.type === 'tool_invocation' && hasRenderableToolContent(item, showToolInvocations))
);

const getRealtimeTimelineItemId = (message: ChatMessage) => message.realtime?.source?.timelineItemId;

const isWaitingForRealtimePredecessor = (
  message: ChatMessage,
  realtimeMessagesByTimelineItemId: Map<string, ChatMessage>,
  showReasoningText: boolean,
) => {
  if (!message.realtimePreviousItemId) {
    return false;
  }

  const previousMessage = realtimeMessagesByTimelineItemId.get(message.realtimePreviousItemId);
  // Tool visibility is a presentation preference, not a readiness condition. A hidden
  // completed/failed tool must not suppress the following assistant answer indefinitely.
  return Boolean(previousMessage && !hasVisibleMessageContent(previousMessage, showReasoningText, true));
};

interface PendingImageLoad {
  key: string;
  url: string;
}

const collectPendingImageLoads = (
  messages: ChatMessage[],
  loadedImages: Set<string>,
  loadingImages: Record<string, boolean>,
): PendingImageLoad[] => {
  const pendingImages: PendingImageLoad[] = [];

  for (const [messageIndex, message] of messages.entries()) {
    const imageContents = message.content.filter(isImageContentItem);
    for (const [imageIndex, image] of imageContents.entries()) {
      const key = getImageKey(message, messageIndex, image, imageIndex);
      if (image.url && !loadedImages.has(key) && loadingImages[key] === undefined) {
        pendingImages.push({ key, url: image.url });
      }
    }
  }

  return pendingImages;
};

const getImageKey = (
  message: ChatMessage,
  messageIndex: number,
  image: MessageContentItem & { type: 'image'; url: string },
  imageIndex: number,
) => {
  let messageIdentity = `local:${messageIndex}`;

  if (message.renderKey) messageIdentity = `render:${message.renderKey}`;
  else if (message.id) messageIdentity = `persisted:${message.id}`;
  else if (message.sequence != null) messageIdentity = `sequence:${message.sequence}`;
  // The upload already has its durable media ID before history adds a content ID.
  const contentIdentity = image.mediaId ? `${image.mediaId}:${imageIndex}` : image.contentItemId ?? imageIndex;

  return `${messageIdentity}:image:${contentIdentity}`;
};

const getMessageKey = (message: ChatMessage, localMessageOccurrences: Map<string, number>) => {
  // An answer may be usable before the final transcript replaces the
  // streaming message. Its invocation survives that change of message id.
  if (message.role === 'assistant') {
    const answer = message.content.find(isInteractiveAnswer);
    if (answer?.type === 'tool_invocation' && answer.toolInvocationId) {
      const key = 'interactive:' + answer.toolInvocationId;
      const occurrence = localMessageOccurrences.get(key) ?? 0;
      localMessageOccurrences.set(key, occurrence + 1);
      return key + ':' + occurrence;
    }
  }

  if (message.renderKey) return `render:${message.renderKey}`;

  if (message.id) {
    return `persisted:${message.id}`;
  }

  if (message.sequence !== undefined && message.sequence !== null) {
    return `sequence:${message.sequence}`;
  }

  const localKeyPrefix = `local:${message.role}`;
  const occurrence = localMessageOccurrences.get(localKeyPrefix) ?? 0;

  localMessageOccurrences.set(localKeyPrefix, occurrence + 1);

  return `${localKeyPrefix}:${occurrence}`;
};

function addDeadlineFailures(
  runs: readonly RunDto[],
  failuresByRun: Map<string, RunFailureNoticeModel>,
  lastMessageByRun: Map<string, number>,
  messageById: ReadonlyMap<string, number>,
) {
  for (const run of runs) {
    if (run.status !== 'failed' || run.errorCode !== 'execution_deadline_exceeded') continue;

    const anchor = lastMessageByRun.get(run.id) ?? messageById.get(run.resultMessageId ?? '') ?? messageById.get(run.triggerMessageId ?? '');
    if (anchor === undefined) continue;

    lastMessageByRun.set(run.id, anchor);
    if (!failuresByRun.has(run.id)) failuresByRun.set(run.id, createRunFailureNotice(run.id, run));
  }
}

function addSubagentFailures(
  parentRuns: readonly RunDto[],
  failuresByRun: Map<string, RunFailureNoticeModel>,
  visibleParentIds: ReadonlySet<string>,
  conversationId?: string,
) {
  for (const run of parentRuns) {
    if (run.status !== 'failed' || run.parentRunId || failuresByRun.has(run.id)) continue;
    if (conversationId && run.conversationId !== conversationId) continue;
    if (visibleParentIds.has(run.id)) failuresByRun.set(run.id, createRunFailureNotice(run.id, run));
  }
}

function messageContainerProps(
  message: ChatMessage,
  showToolInvocations: boolean,
  focusedMessageId: string | undefined,
  highlightFocusedMessage: boolean,
) {
  const imageOnly = message.role === 'user' && message.content.some(isImageContentItem)
    && message.content.every(item => isImageContentItem(item) || item.type === 'text' && !item.text.trim());
  const taskResult = message.voice?.kind === 'task_result';
  const focused = Boolean(message.id && message.id === focusedMessageId);
  const className = [
    'message-container',
    message.role,
    imageOnly ? 'image-only-message-container' : '',
    message.voice?.kind === 'spoken' ? 'voice-caption-container' : '',
    taskResult ? 'voice-task-result-container' : '',
    hasToolInvocationContent(message, showToolInvocations) ? 'tool-activity-message-container' : '',
    focused ? 'message-container--inspection-focus' : '',
    focused && highlightFocusedMessage ? 'message-container--inspection-highlight' : '',
  ].filter(Boolean).join(' ');

  const containerProps = {
    className,
    'data-message-id': message.id,
    tabIndex: focused ? -1 : undefined,
    ...(taskResult && { role: 'region', 'aria-label': 'Voice task result' }),
  };
  return { imageOnly, containerProps };
}

const MessageList: React.FC<MessageListProps> = ({ conversationId, messages, beforeMessage, messageHeader, messageContentAnnotations, focusedMessageId, highlightFocusedMessage = true, runs = [], pendingRun, showSubagents = false, collapseLongUserMessages = false, activeRunId, subagentParentRuns = [], voiceRequests = [], onVoiceRequestsChanged, runFailures = [], onRetryRun, pendingApproval, showTypingIndicator = false, showReasoningText = true, showToolInvocations = true, showRunStatusAndDuration = true, onApprovalDecision, realtimeApprovalSession, onRefreshMediaUrl }) => {
  const experience = React.useContext(ServicesContext)?.runChatService?.experience;
  const messageElements = useRef(new Map<string, HTMLDivElement>());
  const appliedMessageFocus = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!focusedMessageId) { appliedMessageFocus.current = undefined; return; }

    if (appliedMessageFocus.current === focusedMessageId) return;

    const target = messageElements.current.get(focusedMessageId);

    if (!target) return;

    appliedMessageFocus.current = focusedMessageId;
    const instructions = target.querySelector<HTMLDetailsElement>('details.subagent-assignment-message');

    if (instructions) instructions.open = true;

    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'start' });
  }, [focusedMessageId, messages]);
  // A launcher moves from active work to its saved answer when the parent settles.
  // Keep navigation here so that move does not close the selected worker pane.
  const [panelNavigation, setPanelNavigation] = useState<Record<string, SubagentPanelNavigation>>({});

  useEffect(() => { setPanelNavigation({}); }, [conversationId]);
  const renderSubagents = (runId: string, active = false) => <div className="message-task-activity" key={runId}><SubagentsPanel
    parentRunId={runId} active={active} navigation={panelNavigation[runId] ?? { expanded: false, selected: null }}
    onNavigate={navigation => setPanelNavigation(current => ({
      ...Object.fromEntries(Object.entries(current).map(([id, state]) => [id,
        navigation.expanded && id !== runId ? { ...state, expanded: false } : state])),
      [runId]: navigation,
    }))} /></div>;

  const inspectedByResult = useMemo(() => new Map(
    runs.flatMap(run => run.resultMessageId ? [[run.resultMessageId, run.id] as const] : []),
  ), [runs]);
  const parentByResult = new Map(subagentParentRuns.flatMap(run => run.resultMessageId ? [[run.resultMessageId, run.id] as const] : []));
  const runForMessage = (message: ChatMessage) => message.runId ?? (message.id ? parentByResult.get(message.id) : undefined);
  const lastVisibleMessageByParent = new Map<string, number>();
  messages.forEach((message, index) => {
    if (message.role !== 'assistant' || !hasVisibleMessageContent(message, showReasoningText, showToolInvocations)) return;
    const runId = runForMessage(message);
    if (runId) lastVisibleMessageByParent.set(runId, index);
  });
  // Failed/cancelled parents may have no saved result to anchor. Keep this fallback
  // bounded separately from canonical result-message matching.
  const unanchoredParentRuns = subagentParentRuns.filter(run => !run.resultMessageId
    && run.id !== activeRunId && !lastVisibleMessageByParent.has(run.id)).slice(0, 20);
  const renderQuestions = (messageId?: string) => voiceRequests.filter(({ request }) => {
    const anchor = request.question?.messageId ?? request.originMessageId;
    return messageId ? anchor === messageId : !messages.some(message => message.id === anchor);
  }).map(({ sessionId, request }) => <VoicePendingRequestCard key={request.id} sessionId={sessionId} request={request}
    changed={onVoiceRequestsChanged ?? (() => {})} questionInCaption={!!messageId && request.question?.messageId === messageId} />);
  const presentedVoiceResults = useSyncExternalStore(voiceTaskPresentation.subscribe, voiceTaskPresentation.getSnapshot);
  const [selectedImage, setSelectedImage] = useState<{
    src: string; crossOrigin?: 'anonymous'; selection?: SentImageEditSelection;
  } | null>(null);
  const [loadingImages, setLoadingImages] = useState<Record<string, boolean>>({});
  const [loadedImages, setLoadedImages] = useState<Set<string>>(new Set());
  const [refreshedMediaUrls, setRefreshedMediaUrls] = useState<Record<string, string>>({});
  const [unavailablePreviews, setUnavailablePreviews] = useState<Set<string>>(new Set());
  const [decisionInFlight, setDecisionInFlight] = useState<{ approvalRequestId: string; decision: 'approve' | 'reject'; request: object } | null>(null);
  const submittedApprovals = useRef(new Map<string, object>());

  useEffect(() => {
    if (!pendingApproval) {
      submittedApprovals.current.clear();
      setDecisionInFlight(null);
    }
  }, [pendingApproval]);

  const loadingTimeouts = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const mediaRecoveryGate = useRef(new MediaDeliveryRecoveryGate());

  // Resolve managed storage images before embedding them: a successful Azure GET can
  // still be rejected by browser CORS. Reuse GAIA's authorized, deduplicated delivery.
  useEffect(() => {
    if (!onRefreshMediaUrl) return;

    let cancelled = false;
    const ids = new Set<string>();
    for (const message of messages) {
      const images = message.content.filter(isImageContentItem);
      for (const image of images) {
        if (image.mediaId && needsPrivateImageDelivery(image)) ids.add(image.mediaId);
      }
      const selection = sentSelection(message, images[0], 0);
      if (selection && !selection.maskUrl.startsWith('data:image/png;')) ids.add(selection.maskMediaId);
    }

    for (const mediaId of ids) {
      if (refreshedMediaUrls[mediaId] || unavailablePreviews.has(mediaId)) continue;
      void onRefreshMediaUrl(mediaId).then(url => {
        if (cancelled) return;
        if (url) setRefreshedMediaUrls(previous => ({ ...previous, [mediaId]: url }));
        else setUnavailablePreviews(previous => new Set(previous).add(mediaId));
      }).catch(() => {
        if (!cancelled) setUnavailablePreviews(previous => new Set(previous).add(mediaId));
      });
    }

    return () => { cancelled = true; };
  }, [messages, onRefreshMediaUrl, refreshedMediaUrls, unavailablePreviews]);

  const currentDecisionInFlight = decisionInFlight && pendingApproval && decisionInFlight.approvalRequestId === pendingApproval.approvalRequestId
    ? decisionInFlight.decision
    : null;

  const handleApprovalDecision = async (decision: 'approve' | 'reject') => {
    if (!pendingApproval || !onApprovalDecision || submittedApprovals.current.has(pendingApproval.approvalRequestId)) {
      return;
    }

    const { approvalRequestId } = pendingApproval;
    const request = {};

    submittedApprovals.current.set(approvalRequestId, request);
    setDecisionInFlight({ approvalRequestId, decision, request });

    try {
      await onApprovalDecision?.(decision);
    } catch {
      if (submittedApprovals.current.get(approvalRequestId) === request) submittedApprovals.current.delete(approvalRequestId);
      setDecisionInFlight(current => current?.request === request ? null : current);
    }
  };

  const handleImageLoad = useCallback((imgKey: string, mediaId?: string) => {
    clearTimeout(loadingTimeouts.current[imgKey]);
    mediaRecoveryGate.current.markDeliveryReady(mediaId);
    setLoadingImages((prevState) => ({
      ...prevState,
      [imgKey]: false,
    }));
    setLoadedImages((prev) => new Set(prev).add(imgKey));
  }, []);

  const handleImageError = useCallback((imgKey: string, failedUrl: string, mediaId?: string) => {
    clearTimeout(loadingTimeouts.current[imgKey]);
    setLoadingImages((prevState) => ({
      ...prevState,
      [imgKey]: false,
    }));

    if (mediaId && onRefreshMediaUrl && mediaRecoveryGate.current.beginRecovery(mediaId)) {
      void onRefreshMediaUrl(mediaId).then(url => {
        if (!url || url === failedUrl) {
          mediaRecoveryGate.current.markRecoveryFailed(mediaId);
          return;
        }

        setLoadedImages(previous => {
          const next = new Set(previous);

          next.delete(imgKey);

          return next;
        });
        setLoadingImages(previous => ({ ...previous, [imgKey]: true }));
        setRefreshedMediaUrls(previous => ({ ...previous, [mediaId]: url }));
      }).catch(() => mediaRecoveryGate.current.markRecoveryFailed(mediaId));
    }
  }, [onRefreshMediaUrl]);

  const markImageLoadTimedOut = (imgKey: string) => {
    setLoadingImages((prevState) => ({ ...prevState, [imgKey]: false }));
  };

  useEffect(() => {
    const currentLoadingTimeouts = loadingTimeouts.current;
    const newLoadingImages: Record<string, boolean> = {};

    collectPendingImageLoads(messages, loadedImages, loadingImages).forEach(({ key, url }) => {
      newLoadingImages[key] = true;
      currentLoadingTimeouts[key] = setTimeout(() => markImageLoadTimedOut(key), 10000);

      if (url.startsWith('data:image')) {
        const img = new Image();

        img.onload = () => handleImageLoad(key);
        img.onerror = () => handleImageError(key, url);
        img.src = url;
      }
    });

    if (Object.keys(newLoadingImages).length > 0) {
      setLoadingImages((prevState) => ({ ...prevState, ...newLoadingImages }));
    }

    return () => {
      Object.values(currentLoadingTimeouts).forEach(clearTimeout);
    };
  }, [messages, loadedImages, loadingImages, handleImageError, handleImageLoad]);

  const getMaskUrl = (selection?: SentImageEditSelection) => {
    if (!selection) return undefined;
    if (!onRefreshMediaUrl || selection.maskUrl.startsWith('data:image/png;')) return selection.maskUrl;
    return refreshedMediaUrls[selection.maskMediaId];
  };

  const handleCloseModal = () => {
    setSelectedImage(null);
  };

  const realtimeMessagesByTimelineItemId = useMemo(() => {
    const indexedMessages = new Map<string, ChatMessage>();

    messages.forEach((message) => {
      const timelineItemId = getRealtimeTimelineItemId(message);
      if (timelineItemId && !indexedMessages.has(timelineItemId)) {
        indexedMessages.set(timelineItemId, message);
      }
    });

    return indexedMessages;
  }, [messages]);

  const localMessageOccurrences = new Map<string, number>();
  const parkedRuns = [...new Map(runs.filter(run => run.status === 'running' && ['waiting_for_recovery', 'waiting_for_budget'].includes(run.statusDetail ?? ''))
    .map(run => [run.id, run])).values()];
  const pendingRunParked = pendingRun ? parkedRuns.some(run => run.id === pendingRun.runId) : parkedRuns.length > 0;
  const dock = React.useContext(RunDock);
  const companion = dock && dock.conversationId === conversationId && !pendingRunParked && !beforeMessage ? dock : null;
  const displayTypingIndicator = showTypingIndicator && !pendingRunParked && !companion;
  const statusAnchors = runStatusAnchors(messages, runs, message => (
    !isWaitingForRealtimePredecessor(message, realtimeMessagesByTimelineItemId, showReasoningText)
    && (Boolean(message.isStreaming) || hasVisibleMessageContent(message, showReasoningText, showToolInvocations))
  ));
  const pendingStatus = statusAnchors.unanchored.find(run => run.id === pendingRun?.runId);
  const typingStatus = displayTypingIndicator && showRunStatusAndDuration
    ? pendingStatus ?? [...statusAnchors.rows.values()].find(run =>
      run.id === pendingRun?.runId && (run.status === 'queued' || run.status === 'running'))
    : undefined;
  const typingMessageIndex = displayTypingIndicator && !typingStatus ? messages.findIndex(message =>
    message.role === 'assistant' && message.isStreaming && !hasVisibleMessageContent(message, showReasoningText, showToolInvocations)) : -1;
  const anchored = companion && [...statusAnchors.rows.values()].find(run => run.id === companion.runId);
  const history = companion?.closing && showRunStatusAndDuration && anchored;
  const companionSlot = companion && (
    <div className="run-companion-slot" key={companion.runId} data-closing={companion.closing}
      data-status={showRunStatusAndDuration}
      style={{ '--collapse-time': collapseMs + 'ms' } as React.CSSProperties}>
      <div className="run-companion-mount" inert={companion.closing}>
        <div ref={companion.mount} />
        {showRunStatusAndDuration && !companion.closing && !anchored?.resultMessageId &&
          <InspectRunButton runId={companion.runId} />}
      </div>
      {history && <RunStatusRow run={history} />}
    </div>
  );
  const renderRunStatus = (run?: RunDto) => run && (run.id === companion?.runId ? companionSlot : showRunStatusAndDuration && (
    <React.Fragment key={run.id}>
      <RunStatusRow run={run} pending={pendingRun?.runId === run.id ? pendingRun : undefined} />
      {run === typingStatus && <TypingIndicator />}
    </React.Fragment>
  ));
  const anchoredFailures = new Map<number, RunFailureNoticeModel[]>();
  const unanchoredFailures: RunFailureNoticeModel[] = [];

  const lastMessageByRun = new Map<string, number>();
  const messageById = new Map<string, number>();
  messages.forEach((message, index) => {
    const parentRunId = runForMessage(message);
    if (parentRunId) lastMessageByRun.set(parentRunId, index);
    if (message.id) messageById.set(message.id, index);
  });
  const failuresByRun = new Map(runFailures.map(failure => [failure.runId, failure]));
  statusAnchors.unanswered.forEach((unanswered, index) => {
    for (const run of unanswered) lastMessageByRun.set(run.id, index);
  });
  addDeadlineFailures(runs, failuresByRun, lastMessageByRun, messageById);

  if (showSubagents) {
    const visibleParentIds = new Set([...lastVisibleMessageByParent.keys(), ...unanchoredParentRuns.map(run => run.id)]);
    addSubagentFailures(subagentParentRuns, failuresByRun, visibleParentIds, conversationId);
  }

  failuresByRun.forEach((failure) => {
    const anchorIndex = lastMessageByRun.get(failure.runId) ?? -1;
    if (anchorIndex === -1) {
      unanchoredFailures.push(failure);
      return;
    }

    anchoredFailures.set(anchorIndex, [
      ...(anchoredFailures.get(anchorIndex) ?? []),
      failure,
    ]);
  });

  const renderFailures = (failures: RunFailureNoticeModel[] | undefined) => failures?.map((failure) => (
    <RunFailureNotice key={failure.runId} failure={failure} onRetry={onRetryRun} />
  ));

  return (
    <AnswerHistoryProvider messages={messages} conversation={conversationId}>
      {messages.map((message, messageIndex) => {
        const messageKey = getMessageKey(message, localMessageOccurrences);
        const parentRunId = runForMessage(message);
        const failuresAfterMessage = anchoredFailures.get(messageIndex);
        const statusRow = renderRunStatus(statusAnchors.rows.get(messageIndex));
        const prelude = beforeMessage?.(message, messageIndex);
        const header = messageHeader?.(message, messageIndex);

        if (message.voice?.kind === 'task_result' && message.id && presentedVoiceResults.has(message.id)) {
          return <React.Fragment key={messageKey}>{prelude}{header}{renderFailures(failuresAfterMessage)}</React.Fragment>;
        }

        if (isWaitingForRealtimePredecessor(message, realtimeMessagesByTimelineItemId, showReasoningText)) {
          return <React.Fragment key={messageKey}>{prelude}{header}{renderFailures(failuresAfterMessage)}</React.Fragment>;
        }

        if (!hasVisibleMessageContent(message, showReasoningText, showToolInvocations)) {
          return (
            <React.Fragment key={messageKey}>
              {statusRow}{prelude}{header}
              {messageIndex === typingMessageIndex && !parkedRuns.some(run => run.id === message.runId) && <TypingIndicator />}
              {renderFailures(failuresAfterMessage)}
            </React.Fragment>
          );
        }

        const { imageOnly, containerProps } = messageContainerProps(message, showToolInvocations, focusedMessageId, highlightFocusedMessage);
        const messageImages = message.content.filter(isImageContentItem);
        const imagesOutsideBody = message.role !== 'assistant' || message.voice?.kind === 'task_result';
        const renderImages = (images: typeof messageImages) => (
          <div className="image-gallery" key={getImageKey(message, messageIndex, images[0], messageImages.indexOf(images[0]))}>
            {images.map((image) => {
              const imgIndex = messageImages.indexOf(image);
              const imgKey = getImageKey(message, messageIndex, image, imgIndex);
              const privateDelivery = onRefreshMediaUrl && needsPrivateImageDelivery(image);
              const source = image.mediaId ? refreshedMediaUrls[image.mediaId] : undefined;
              const imageUrl = source ? normalizeImageUrl(source) : privateDelivery ? undefined : normalizeImageUrl(image.url);
              const previewUnavailable = Boolean(privateDelivery && image.mediaId && unavailablePreviews.has(image.mediaId));
              const selection = sentSelection(message, image, imgIndex);
              const maskUrl = getMaskUrl(selection);

              return (
                <div key={imgKey} className="image-selection">
                  <div className="image-wrapper">
                    {!previewUnavailable && loadingImages[imgKey] !== false && (
                      <div className="spinner-container">
                        <CircularProgress className="spinner" />
                      </div>
                    )}
                    {previewUnavailable && <small role="status">Image preview unavailable.</small>}
                    {imageUrl && (
                      <button type="button" className="gallery-image-button"
                        aria-label={`Open attachment ${imgIndex + 1}${selection ? ' with painted selection' : ''}`}
                        onClick={() => setSelectedImage({ src: imageUrl, crossOrigin: image.mediaId ? 'anonymous' : undefined, selection })}>
                        <img
                          crossOrigin={image.mediaId ? 'anonymous' : undefined}
                          src={imageUrl}
                          alt={`attachment-${imgIndex}`}
                          onLoad={() => handleImageLoad(imgKey, image.mediaId)}
                          onError={() => handleImageError(imgKey, imageUrl, image.mediaId)}
                          className="gallery-image"
                        />
                        {maskUrl && <PaintedSelectionOverlay maskUrl={maskUrl} />}
                      </button>
                    )}
                  </div>
                  {selection && <small className="sent-image-selection-caption">
                    {unavailablePreviews.has(selection.maskMediaId) ? 'Selection preview unavailable' : 'Painted selection'}
                  </small>}
                  {message.role === 'assistant' && canUseImageForEdit(image) && <UseImageForEditButton mediaId={image.mediaId} />}
                </div>
              );
            })}
          </div>
        );

        const activity = showSubagents && parentRunId && lastVisibleMessageByParent.get(parentRunId) === messageIndex
          ? renderSubagents(parentRunId, activeRunId === parentRunId)
          : undefined;

        const messageBody = imageOnly ? null : (
          <Message
            message={message}
            inspectionConversationId={conversationId}
            inspectionRunId={message.id ? inspectedByResult.get(message.id) : undefined}
            contentAnnotations={messageContentAnnotations?.(message, messageIndex)}
            showReasoningText={showReasoningText}
            showToolInvocations={showToolInvocations}
            onToolApprovalDecision={realtimeApprovalSession?.id === message.realtime?.source?.sessionId ? realtimeApprovalSession?.decide : undefined}
            renderImages={imagesOutsideBody ? undefined : renderImages}
            activity={activity}
            collapseContent={message.voice?.kind === 'task_result'}
          />
        );

        const collapseAssignment = collapseLongUserMessages && message.role === 'user'
          && message.content.some(item => item.type === 'text' && item.text.length > 280);
        const attachments = imagesOutsideBody && messageImages.length > 0 && renderImages(messageImages);

        return (
          <React.Fragment key={messageKey}>
            {statusRow}
            {prelude}
            <div {...containerProps} ref={element => {
                if (element && parentRunId && message.role === 'assistant' && experience?.tracking(parentRunId)) {
                  const text = message.content.some(item => item.type === 'text' && item.text.trim());
                  if (text || hasVisibleMessageContent(message, showReasoningText, showToolInvocations))
                    experience.visible(element, parentRunId, 'first_activity');
                  if (text) experience.visible(element, parentRunId, 'first_text');
                  // The terminal event can identify the saved message before the Run list refreshes.
                  if (!message.isStreaming && message.id && (experience.isResult(parentRunId, message.id)
                    || runs.some(run => run.id === parentRunId && run.status === 'completed' && run.resultMessageId === message.id))) {
                    experience.visible(element, parentRunId, 'final_render');
                  }
                }
                if (!message.id) return;
                if (element) messageElements.current.set(message.id, element);
                else messageElements.current.delete(message.id);
              }}>
              {header}
              {collapseAssignment ? <details className="subagent-assignment-message">
                <summary>View assignment</summary>
                {attachments}
                {messageBody}
              </details> : <>
                {attachments}
                {messageBody}
              </>}
              {!!message.conversationSources?.length &&
                <ConversationSources message={message} origin={conversationId} />}
              {renderQuestions(message.id)}
            </div>
            {showRunStatusAndDuration && statusAnchors.unanswered.get(messageIndex)?.map(run =>
              run.id !== companion?.runId && <RunStatusRow key={run.id} run={run} showInspect />)}
            {renderFailures(failuresAfterMessage)}
          </React.Fragment>
        );
      })}
      {showSubagents && activeRunId && !lastVisibleMessageByParent.has(activeRunId) && (
        <div className="message-container assistant message-activity-placeholder">{renderSubagents(activeRunId, true)}</div>
      )}
      {showSubagents && unanchoredParentRuns.map(run => <div className="message-container assistant message-activity-placeholder" key={run.id}>
        {renderSubagents(run.id)}
      </div>)}
      {renderRunStatus(pendingStatus)}
      {!anchored && companion && pendingStatus?.id !== companion.runId && companionSlot}
      {renderFailures(unanchoredFailures)}
      {parkedRuns.map(run => <RunExecutionRecoveryNotice key={run.id} run={run} />)}
      {renderQuestions()}
      {pendingApproval && (
        <ToolApprovalMessage
          pendingApproval={pendingApproval}
          decisionInFlight={currentDecisionInFlight}
          onApprovalDecision={handleApprovalDecision}
        />
      )}
      {displayTypingIndicator && !typingStatus && typingMessageIndex < 0 && <TypingIndicator />}
      {selectedImage && (
        <ImageModal show onClose={handleCloseModal} imageSrc={selectedImage.src}
          crossOrigin={selectedImage.crossOrigin} maskUrl={getMaskUrl(selectedImage.selection)} />
      )}
    </AnswerHistoryProvider>
  );
};

export default React.memo(function ConversationMessageList(props: MessageListProps) {
  // Revoked private media URLs and an open preview belong to the previous conversation.
  return <RunInspectionHost key={props.conversationId}><MessageList {...props} /></RunInspectionHost>;
});
