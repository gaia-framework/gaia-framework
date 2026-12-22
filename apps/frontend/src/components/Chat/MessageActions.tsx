import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import StopIcon from '@mui/icons-material/Stop';
import CheckIcon from '@mui/icons-material/Check';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import { CircularProgress, Tooltip } from '@mui/material';
import type { ChatMessage } from '../../types';
import { hasViewableWebSources } from '../../utils/messageWebSources';
import { MessageMoreActions } from './MessageMoreActions';

interface MessageActionsProps {
  readonly message: ChatMessage;
  readonly inspectionConversationId?: string;
  readonly inspectionRunId?: string;
  readonly showOriginalActions: boolean;
  readonly hasAssistantTextContent: boolean;
  readonly hasRecordedAudio: boolean;
  readonly isVoiceTaskResult: boolean;
  readonly sessionId?: string;
  readonly playbackDescription?: string;
  readonly playbackLabel: string;
  readonly playbackActive: boolean;
  readonly playbackLoading: boolean;
  readonly copied: boolean;
  readonly onReadAloud: () => void;
  readonly onCopy: () => void;
}

export function getMessagePlaybackLabel(active: boolean, loading: boolean, recordedAudio: boolean, liveCaption: boolean): string {
  if (active) return loading ? 'Cancel audio loading' : 'Stop playback';

  if (recordedAudio) return 'Play voice recording';

  return liveCaption ? 'Play original call audio' : 'Read Aloud';
}

function PlaybackIcon({ loading, active }: Readonly<{ loading: boolean; active: boolean }>) {
  if (loading) return <CircularProgress size={14} color="inherit" aria-hidden="true" />;

  return active ? <StopIcon /> : <VolumeUpIcon />;
}

export function MessageActions(props: MessageActionsProps) {
  const { message, showOriginalActions, hasAssistantTextContent, hasRecordedAudio, isVoiceTaskResult,
    sessionId, playbackLabel, playbackActive, playbackLoading, copied, onReadAloud, onCopy } = props;
  const hasSources = hasViewableWebSources(message);
  const hasOriginalContent = hasAssistantTextContent || hasRecordedAudio || Boolean(props.playbackDescription);
  const runId = message.isStreaming ? undefined : props.inspectionRunId;
  const showActions = showOriginalActions || (!message.isStreaming && hasSources);

  if (message.role !== 'assistant' || (!runId && (!showActions || (!hasOriginalContent && !hasSources)))) return null;

  const showContentActions = showOriginalActions && hasOriginalContent;
  const copyLabel = copied ? 'Copied' : 'Copy';

  return <div className="action-buttons">
    {showContentActions && !isVoiceTaskResult && <Tooltip title={playbackLabel}>
      <button type="button" className="read-aloud-button" aria-label={playbackLabel} aria-describedby={props.playbackDescription} aria-pressed={playbackActive} onClick={onReadAloud}>
        <PlaybackIcon loading={playbackLoading} active={playbackActive} />
      </button>
    </Tooltip>}
    {showContentActions && <Tooltip title={copyLabel}>
      <button type="button" className="copy-button" aria-label={copyLabel} onClick={onCopy} disabled={!hasAssistantTextContent}>
        {copied ? <CheckIcon /> : <ContentCopyIcon />}
      </button>
    </Tooltip>}
    <MessageMoreActions
      conversationId={props.inspectionConversationId || message.conversationId}
      runId={runId}
      webSources={message.webSources}
      sessionId={sessionId}
      entryId={message.realtime?.source?.entryId ?? undefined}
    />
  </div>;
}
