import React, { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './Message.css';
import type {
  ChatContentItem as MessageContentItem,
  ChatMessage,
  IntermediateTextContentItem,
  TextContentItem,
  ToolInvocationContentItem,
} from '../../../types';
import { useMessagePlayback } from '../../../hooks/audio/useMessagePlayback';
import { useServices } from '../../../hooks/useServices';
import useVoices from '../../../hooks/useVoices';
import CodeBlock from './CodeBlock';
import { Collapse } from '@mui/material';
import { useTheme } from '../../../hooks/useTheme';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ToolInvocationContent from '../Tools/ToolInvocationContent';
import { completedAnswer, messageAnswers } from '../InteractiveAnswer/appendAnswers';
import { MediaDeliveryRecoveryGate } from '../../../utils/MediaDeliveryRecoveryGate';
import { deskReviewId, hasRenderableToolContent } from '../../../utils/toolPresentation';
import { useVoiceRecordingPlayback } from '../../../hooks/audio/useVoiceRecordingPlayback';
import { getMessagePlaybackLabel, MessageActions } from '../MessageActions';
import { isTaskProgressContent } from '../../../utils/runMessageUtils';

import { IntegrationDownloadLink } from '../IntegrationDownloadLink';
import { IntegrationDownloadActions } from '../IntegrationDownloadActions';
import { integrationDownloadActions, integrationDownloadReference } from '../../../utils/downloadIntegrationFile';
import { config } from '../../../config/config';

export type MessageContentAnnotation = { before?: React.ReactNode; after?: React.ReactNode };

interface MessageProps {
  message: ChatMessage;
  inspectionConversationId?: string;
  inspectionRunId?: string;
  showReasoningText?: boolean;
  showToolInvocations?: boolean;
  onToolApprovalDecision?: (approvalRequestId: string, decision: 'approve' | 'reject') => void | Promise<void>;
  renderImages?: (images: NativeImageContentItem[]) => React.ReactNode;
  activity?: React.ReactNode;
  collapseContent?: boolean;
  contentAnnotations?: ReadonlyMap<MessageContentItem, MessageContentAnnotation>;
}

const MessageDisclosure = ({ collapsed, children }: { collapsed: boolean; children: React.ReactNode }) => collapsed
  ? <details className="voice-result-details"><summary>Task details</summary>{children}</details>
  : <>{children}</>;

type NativeImageContentItem = MessageContentItem & { type: 'image'; url: string };
type ImageContentGroup = { type: 'image_group'; images: NativeImageContentItem[] };
type RenderableContentItem =
  | TextContentItem
  | IntermediateTextContentItem
  | ToolInvocationContentItem
  | ImageContentGroup;

function isNativeImageContentItem(item: MessageContentItem): item is NativeImageContentItem {
  return item.type === 'image' && typeof item.url === 'string';
}

function getTextContentItems(message: ChatMessage) {
  return message.content.filter(
    (item): item is typeof item & { text: string } => item.type === 'text' && typeof item.text === 'string',
  );
}

function isRenderableTextOrTool(item: MessageContentItem, showReasoningText: boolean):
  item is TextContentItem | IntermediateTextContentItem | ToolInvocationContentItem {
  return ((item.type === 'text' || (showReasoningText && item.type === 'reasoning_text') || item.type === 'intermediate_text')
    && typeof item.text === 'string')
    || (item.type === 'tool_invocation' && item.functionName !== 'submit_tool_approval_decision');
}

function getRenderableContentItems(
  message: ChatMessage,
  showReasoningText: boolean,
  includeImages: boolean,
  limitedAt?: ToolInvocationContentItem,
): RenderableContentItem[] {
  const items: RenderableContentItem[] = [];
  let pastLimit = false;

  for (const item of message.content) {
    if (pastLimit && completedAnswer(item)) continue;
    if (item === limitedAt) pastLimit = true;
    if (includeImages && isNativeImageContentItem(item)) {
      const previous = items.at(-1);
      if (previous?.type === 'image_group') {
        previous.images.push(item);
      } else {
        items.push({ type: 'image_group', images: [item] });
      }
    } else if (isRenderableTextOrTool(item, showReasoningText)) {
      items.push(item);
    }
  }

  return items;
}

function isAudioContentItem(item: MessageContentItem): item is MessageContentItem & { type: 'audio'; url: string; urlExpiresAt?: string } {
  return item.type === 'audio' && typeof item.url === 'string';
}

type DownloadableMediaContentItem = MessageContentItem & {
  type: 'audio' | 'video' | 'document' | 'file';
  url: string;
  mediaId?: string;
  urlExpiresAt?: string;
};

function isDownloadableMediaContentItem(item: MessageContentItem): item is DownloadableMediaContentItem {
  return (item.type === 'audio' || item.type === 'video' || item.type === 'document' || item.type === 'file')
    && typeof item.url === 'string';
}

function attachmentMediaId(href?: string): string | undefined {
  if (!href?.startsWith('attachment://')) return undefined;

  const mediaId = href.slice('attachment://'.length);

  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mediaId)
    ? mediaId
    : undefined;
}

const MarkdownLinkContext = createContext<{
  content: ChatMessage['content'];
  downloadActionKeys: ReadonlySet<string>;
  refreshedMediaUrls: Record<string, string>;
  onDocumentDownload: (event: React.MouseEvent<HTMLAnchorElement>, item: DownloadableMediaContentItem) => void;
} | null>(null);

/** A stable component identity keeps downloads alive while the message updates. */
function MarkdownLink({ href, children, ...anchorProps }: MarkdownLinkProps) {
  delete anchorProps.node;

  const context = useContext(MarkdownLinkContext);
  const download = integrationDownloadReference(href, `${config.apiBaseUrl}${config.apiBasePath}`);

  if (download) {
    if (context?.downloadActionKeys.has(`${download.provider}:${download.id}`)) return <span>{children}</span>;

    return <IntegrationDownloadLink key={`${download.provider}:${download.id}`} provider={download.provider} downloadId={download.id}>{children}</IntegrationDownloadLink>;
  }

  const mediaId = attachmentMediaId(href);

  if (!mediaId) {
    if (href?.startsWith('attachment://')) return <span>{children}</span>;

    return <a {...anchorProps} href={href}>{children}</a>;
  }

  const item = context?.content.find(candidate =>
    isDownloadableMediaContentItem(candidate) && candidate.mediaId === mediaId,
  ) as DownloadableMediaContentItem | undefined;
  if (!item || !context) return <span>{children}</span>;

  return (
    <a
      href={context.refreshedMediaUrls[mediaId] ?? item.url}
      target="_blank"
      rel="noopener noreferrer"
      download
      onClick={event => context.onDocumentDownload(event, item)}
    >
      {children}
    </a>
  );
}

// MarkdownLink resolves attachment IDs using the message's authorized files.
const markdownUrlTransform = (url: string, key: string) =>
  key === 'href' && attachmentMediaId(url) ? url : defaultUrlTransform(url);

type MarkdownLinkProps = React.AnchorHTMLAttributes<HTMLAnchorElement> & ExtraProps;

interface MarkdownNode {
  type: string;
  children?: readonly MarkdownNode[];
  properties?: Record<string, unknown>;
}

function scopeFootnoteLabel(labelId: string) {
  return function transform(node: MarkdownNode) {
    if (node.properties?.id === 'footnote-label') {
      node.properties.id = labelId;
    }

    if (node.properties?.dataFootnoteRef === true) {
      node.properties.ariaDescribedBy = [labelId];
    }

    node.children?.forEach(transform);
  };
}

function MarkdownTable({ children }: Readonly<React.ComponentProps<'table'>>) {
  return (
    <div className="markdown-table-scroll" role="region" aria-label="Message table" tabIndex={0}>
      <table>{children}</table>
    </div>
  );
}

function MessageMarkdownBlock({ text, renderLink }: Readonly<{
  text: string;
  renderLink: (props: MarkdownLinkProps) => React.ReactElement;
}>) {
  const markdownId = useId().replaceAll(':', '-');
  const prefix = `user-content-${markdownId}-`;

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      remarkRehypeOptions={{ clobberPrefix: prefix }}
      rehypePlugins={[[scopeFootnoteLabel, `${prefix}footnote-label`]]}
      urlTransform={markdownUrlTransform}
      allowElement={node => node.tagName !== 'img' || Boolean(node.properties.src)}
      components={{
        code: CodeBlock,
        a: renderLink,
        table: MarkdownTable,
      }}
    >
      {text}
    </ReactMarkdown>
  );
}

function isToolInvocationContentItem(item: RenderableContentItem): item is ToolInvocationContentItem {
  return item.type === 'tool_invocation';
}

function isReasoningContentItem(item: RenderableContentItem): item is TextContentItem & { type: 'reasoning_text' } {
  return item.type === 'reasoning_text';
}

// Older resumed streams can reuse an ID. Give each occurrence its own toggle
// and keep it stable if an image or a tool is inserted before it.
function indexReasoningBlocks(items: RenderableContentItem[]) {
  const blocks = new Map<number, { key: string; ordinal: number }>();
  const occurrences = new Map<string, number>();
  items.forEach((item, index) => {
    if (!isReasoningContentItem(item)) return;
    const id = item.contentItemId ?? '';
    const occurrence = (occurrences.get(id) ?? 0) + 1;
    occurrences.set(id, occurrence);
    blocks.set(index, { key: `reasoning-${occurrence}-${id}`, ordinal: blocks.size + 1 });
  });
  return blocks;
}

const normalizeReasoningText = (text?: string) => (text ?? '').replace(/\s+/g, ' ').trim();

const isTransientReasoningRepresented = (
  reasoningText: string | undefined,
  contentItems: RenderableContentItem[],
) => {
  const normalizedReasoningText = normalizeReasoningText(reasoningText);

  if (!normalizedReasoningText) {
    return true;
  }

  return contentItems.some((item) => {
    if (!isReasoningContentItem(item)) {
      return false;
    }

    const itemText = normalizeReasoningText(item.text);

    if (!itemText) {
      return false;
    }

    return itemText === normalizedReasoningText
      || itemText.includes(normalizedReasoningText)
      || normalizedReasoningText.includes(itemText);
  });
};

function getTransientReasoningText(message: ChatMessage, items: RenderableContentItem[], showReasoningText: boolean) {
  if (!showReasoningText || isTransientReasoningRepresented(message.reasoningText, items)) return undefined;

  return message.reasoningText;
}

const COPIED_FEEDBACK_MS = 2000;

const Message: React.FC<MessageProps> = ({
  message,
  inspectionConversationId,
  inspectionRunId,
  showReasoningText = true,
  showToolInvocations = true,
  onToolApprovalDecision,
  renderImages,
  activity,
  collapseContent = false,
  contentAnnotations,
}) => {
  const { currentVoice, selectedSpeechModel } = useVoices();
  const playback = useMessagePlayback(message.id);
  const recordedAudio = message.role === 'assistant' && message.realtime?.source?.sessionId
    ? message.content.find(isAudioContentItem) : undefined;
  const isLiveCaption = message.voice?.kind === 'spoken';
  const isVoiceTaskResult = message.voice?.kind === 'task_result';
  const sessionId = isLiveCaption ? message.voice?.sessionId : undefined;
  const showOriginalActions = isLiveCaption || (!message.isStreaming && !message.isIncomplete);
  const transcriptId = useId();
  const callReplay = useVoiceRecordingPlayback(sessionId, message.realtime?.source?.entryId ?? undefined);
  const [expandedReasoningKeys, setExpandedReasoningKeys] = useState<Set<string>>(() => new Set());
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | undefined>(undefined);
  const { speechService, mediaService } = useServices();
  const [refreshedMediaUrls, setRefreshedMediaUrls] = useState<Record<string, string>>({});
  const mediaRefreshes = useRef(new Map<string, Promise<string | null>>());
  const mediaRecoveryGate = useRef(new MediaDeliveryRecoveryGate());

  useEffect(() => () => {
    if (copiedTimerRef.current !== undefined) {
      window.clearTimeout(copiedTimerRef.current);
    }
  }, []);

  const { theme } = useTheme();
  const textContentItems = getTextContentItems(message);
  const answers = React.useMemo(() => messageAnswers(message), [message]);
  const renderableContentItems = getRenderableContentItems(
    message,
    showReasoningText,
    message.role === 'assistant' && Boolean(renderImages),
    answers?.limitedAt,
  );

  const hasVisibleTaskResult = renderableContentItems.some(item =>
    isTaskProgressContent(item) || (isToolInvocationContentItem(item) && deskReviewId(item)));

  const handleReadAloud = () => {
    if (isLiveCaption && !recordedAudio)
      return callReplay.playing || callReplay.loading ? callReplay.stop() : callReplay.play();
    // A missing TTS selection is not a media-delivery failure. An active attempt
    // can still be stopped if voice settings changed since playback started.
    if (!recordedAudio && !currentVoice && playback.status === 'idle') return;

    return playback.toggle(async (signal) => {
      if (recordedAudio) {
        const { mediaId, url, urlExpiresAt } = recordedAudio;

        const source = mediaId && isExpiringSoon(urlExpiresAt)
          ? await refreshMediaUrl(mediaId) ?? url : (mediaId && refreshedMediaUrls[mediaId]) || url;

        return {
          source,
          onReady: () => mediaRecoveryGate.current.markDeliveryReady(mediaId),
          recover: mediaId ? (failedUrl: string) => refreshMediaUrl(mediaId, failedUrl) : undefined,
        };
      }

      if (!currentVoice) throw new Error('No speech voice selected');

      return {
        source: await speechService.synthesize(
          textContentItems[0].text,
          currentVoice.name,
          currentVoice.platform,
          undefined,
          selectedSpeechModel,
          signal
        )
      };
    });
  };

  const refreshMediaUrl = (mediaId: string, failedUrl?: string): Promise<string | null> => {
    if (failedUrl && !mediaRecoveryGate.current.beginRecovery(mediaId)) return Promise.resolve(null);

    const inFlight = mediaRefreshes.current.get(mediaId);

    if (inFlight) return inFlight;

    const refresh = mediaService.getMedia(mediaId)
      .then(media => {
        if (failedUrl && media.signedUrl === failedUrl) {
          mediaRecoveryGate.current.markRecoveryFailed(mediaId);

          return null;
        }

        setRefreshedMediaUrls(previous => ({ ...previous, [mediaId]: media.signedUrl }));

        return media.signedUrl;
      })
      .catch(() => {
        mediaRecoveryGate.current.markRecoveryFailed(mediaId);

        return null;
      })
      .finally(() => mediaRefreshes.current.delete(mediaId));

    mediaRefreshes.current.set(mediaId, refresh);

    return refresh;
  };

  const handleDocumentDownload = (event: React.MouseEvent<HTMLAnchorElement>, item: DownloadableMediaContentItem) => {
    if (!item.mediaId || !isExpiringSoon(item.urlExpiresAt)) return;

    event.preventDefault();

    const pendingWindow = window.open('about:blank', '_blank');

    if (pendingWindow) pendingWindow.opener = null;

    void refreshMediaUrl(item.mediaId).then(url => {
      if (url && pendingWindow) pendingWindow.location.replace(url);
      else pendingWindow?.close();
    });
  };

  const handleCopy = async () => {
    const text = textContentItems[0]?.text;

    if (!text) {
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }

    setCopied(true);

    if (copiedTimerRef.current !== undefined) {
      window.clearTimeout(copiedTimerRef.current);
    }

    copiedTimerRef.current = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
  };

  const hasAssistantTextContent = textContentItems.some((item) => item.text.trim().length > 0);
  const hasReplaySource = Boolean(recordedAudio || (sessionId && message.realtime?.source?.entryId));
  const transcriptIds = hasReplaySource ? renderableContentItems.flatMap((item, index) =>
    item.type === 'text' && item.text?.trim() ? [`${transcriptId}-${index}`] : []).join(' ') || transcriptId : undefined;
  const playbackActive = playback.status !== 'idle' || callReplay.playing || callReplay.loading;
  const playbackLabel = getMessagePlaybackLabel(playbackActive, playback.status === 'loading' || callReplay.loading, Boolean(recordedAudio), isLiveCaption);
  const transientReasoningText = getTransientReasoningText(message, renderableContentItems, showReasoningText);
  const reasoningBlocks = indexReasoningBlocks(renderableContentItems);
  const reasoningBlockCount = reasoningBlocks.size + (transientReasoningText ? 1 : 0);

  const toggleReasoningBlock = (reasoningKey: string) => {
    setExpandedReasoningKeys((currentKeys) => {
      const nextKeys = new Set(currentKeys);

      if (nextKeys.has(reasoningKey)) {
        nextKeys.delete(reasoningKey);
      } else {
        nextKeys.add(reasoningKey);
      }

      return nextKeys;
    });
  };

  const renderReasoningBlock = (text: string, reasoningKey: string, labelSuffix?: string) => {
    const isExpanded = expandedReasoningKeys.has(reasoningKey);
    const reasoningLabel = `Reasoning${labelSuffix ?? ''}`;
    const reasoningActionLabel = isExpanded ? `Hide ${reasoningLabel}` : `Show ${reasoningLabel}`;

    return (
      <div className="reasoning-container" key={reasoningKey}>
        <button
          type="button"
          className={`reasoning-toggle-btn ${theme} ${isExpanded ? 'is-expanded' : ''}`}
          onClick={() => toggleReasoningBlock(reasoningKey)}
          aria-expanded={isExpanded}
          aria-label={reasoningActionLabel}
          title={isExpanded ? 'Collapse reasoning' : 'Expand reasoning'}
        >
          <span>{isExpanded ? reasoningLabel : reasoningActionLabel}</span>
          {isExpanded ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
        </button>
        <Collapse in={isExpanded}>
          <div className="reasoning-text">
            <MessageMarkdownBlock text={text} renderLink={MarkdownLink} />
          </div>
        </Collapse>
      </div>
    );
  };

  const integrationDownloads = message.role === 'assistant'
    ? integrationDownloadActions(message.content, `${config.apiBaseUrl}${config.apiBasePath}`) : [];
  const downloadActionKeys = new Set(integrationDownloads.map(reference => `${reference.provider}:${reference.id}`));

  const renderTextContent = (item: TextContentItem | IntermediateTextContentItem, index: number) => (
    <div
      key={`${item.type}-${item.contentItemId ?? index}`}
      id={hasReplaySource && item.type === 'text' && item.text?.trim()
        ? `${transcriptId}-${index}` : undefined}
      className={[
        'message-content-item',
        `message-content-item--${item.type}`,
        item.type === 'intermediate_text' ? 'intermediate-content' : 'markdown',
      ].join(' ')}
    >
      <MessageMarkdownBlock text={item.text ?? ''} renderLink={MarkdownLink} />
    </div>
  );

  const renderContentItem = (item: RenderableContentItem, index: number) => {
    if (item.type === 'image_group') {
      return renderImages?.(item.images);
    }

    if (isReasoningContentItem(item)) {
      const block = reasoningBlocks.get(index)!;
      return renderReasoningBlock(item.text, block.key, reasoningBlockCount > 1 ? ` (${block.ordinal})` : undefined);
    }

    if (isToolInvocationContentItem(item)) {
      if (!hasRenderableToolContent(item, showToolInvocations)) return null;
      if (item === answers?.limitedAt) {
        return <p className="answer-limit">This reply reached its interactive limit. Ask for the rest in a separate message.</p>;
      }
      if (completedAnswer(item) && !answers?.documents.get(item)) return <small>This interactive answer is unavailable.</small>;
      return (
        <ToolInvocationContent
          key={String(item.toolInvocationId ?? `${item.type}-${index}`)}
          item={item}
          appended={answers?.groups.get(item)}
          fallbackId={`${item.type}-${index}`}
          parentRunId={message.runId}
          showDetails={showToolInvocations}
          onApprovalDecision={onToolApprovalDecision}
        />
      );
    }

    return renderTextContent(item, index);
  };

  const collapseDetails = collapseContent && !hasVisibleTaskResult;
  const actions = (
    <>
      {hasReplaySource && !hasAssistantTextContent && (
        <small id={transcriptId}>
          {recordedAudio ? 'No transcript is available for this recording.' : 'No transcript is available for this message.'}
        </small>
      )}
      <MessageActions
        inspectionConversationId={inspectionConversationId}
        inspectionRunId={inspectionRunId ?? message.runId} playbackDescription={transcriptIds} message={message} showOriginalActions={showOriginalActions} hasAssistantTextContent={hasAssistantTextContent}
        hasRecordedAudio={Boolean(recordedAudio)} isVoiceTaskResult={isVoiceTaskResult} sessionId={sessionId}
        playbackLabel={playbackLabel} playbackActive={playbackActive} playbackLoading={callReplay.loading}
        copied={copied} onReadAloud={handleReadAloud} onCopy={handleCopy} />
    </>
  );

  const body = (
    <div className={`message ${message.role}${isLiveCaption ? ' voice-caption' : ''}${isVoiceTaskResult ? ' voice-task-result' : ''}`}>
      <MessageDisclosure collapsed={collapseDetails}>
        {message.voice?.kind === 'task_result' && <small className="voice-task-result-label">Task result</small>}
        {renderableContentItems.map((item, index) => {
          // Preserve the gallery's own stable identity when text is hydrated
          // before an existing image group.
          if (item.type === 'image_group') return renderContentItem(item, index);

          const annotation = contentAnnotations?.get(item);
          const key = reasoningBlocks.get(index)?.key
            ?? (item.type === 'tool_invocation' ? item.toolInvocationId : item.contentItemId);

          return <React.Fragment key={key ?? `${item.type}-${index}`}>
            {annotation?.before}
            {renderContentItem(item, index)}
            {annotation?.after}
          </React.Fragment>;
        })}

        <IntegrationDownloadActions actions={integrationDownloads} />

        {transientReasoningText && renderReasoningBlock(
          transientReasoningText,
          'streaming-reasoning',
          reasoningBlockCount > 1 ? ` (${reasoningBlockCount})` : undefined,
        )}

        {message.isIncomplete && (
          <div className="message-incomplete-label">Incomplete response</div>
        )}

        {message.content.filter(isDownloadableMediaContentItem).map((item, index) => {
          const resolvedUrl = item.mediaId ? refreshedMediaUrls[item.mediaId] ?? item.url : item.url;
          const refresh = () => item.mediaId ? void refreshMediaUrl(item.mediaId, resolvedUrl) : undefined;
          const markReady = () => mediaRecoveryGate.current.markDeliveryReady(item.mediaId);

          if (item.type === 'audio') {
            if (item === recordedAudio) return null;
            return <audio className="chat-media-player" aria-label={`Audio attachment ${index + 1}`} key={item.contentItemId ?? item.mediaId ?? `audio-${index}`} controls preload="metadata" src={resolvedUrl} onLoadedMetadata={markReady} onError={refresh} />; // NOSONAR -- message media has no caption-track contract yet.
          }

          if (item.type === 'video') {
            return <video className="chat-media-player" aria-label={`Video attachment ${index + 1}`} key={item.contentItemId ?? item.mediaId ?? `video-${index}`} controls preload="metadata" src={resolvedUrl} onLoadedMetadata={markReady} onError={refresh} />; // NOSONAR -- message media has no caption-track contract yet.
          }

          const label = item.type === 'file' && 'fileName' in item && item.fileName
            ? `Download ${item.fileName}`
            : 'Download document';

          return <a key={item.contentItemId ?? item.mediaId ?? item.url} href={resolvedUrl} target="_blank" rel="noopener noreferrer" download onClick={event => handleDocumentDownload(event, item)}>{label}</a>;
        })}
        {collapseDetails && actions}
      </MessageDisclosure>

      {activity}
      {!collapseDetails && actions}
      {playback.error && <div className="message-playback-error" role="alert">{playback.error}</div>}
      {isLiveCaption && message.role === 'assistant' && !recordedAudio && <div className="voice-message-replay">
        {callReplay.notice && <small role="status" className={callReplay.loading ? 'visually-hidden' : undefined}>{callReplay.notice}</small>}
        <audio ref={callReplay.audio} hidden preload="none" aria-label="Original call audio"
          onEnded={callReplay.next} onError={callReplay.failed} />
        {callReplay.error && <div role="alert">{callReplay.error}</div>}
      </div>}
    </div>
  );

  return (
    <MarkdownLinkContext.Provider value={{ content: message.content, downloadActionKeys, refreshedMediaUrls, onDocumentDownload: handleDocumentDownload }}>
      {body}
    </MarkdownLinkContext.Provider>
  );
};

export default React.memo(Message);

const isExpiringSoon = (expiresAt?: string): boolean => {
  if (!expiresAt) return true;

  const expiry = new Date(expiresAt).getTime();

  return !Number.isFinite(expiry) || expiry <= Date.now() + 30_000;
};
