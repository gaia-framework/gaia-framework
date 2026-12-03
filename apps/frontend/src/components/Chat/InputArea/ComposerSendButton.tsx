import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded';
import StopIcon from '@mui/icons-material/Stop';

type ComposerSendButtonProps = Readonly<{
  voiceInput: { active: boolean; ready: boolean; busy: boolean };
  isWaitingForResponse: boolean;
  isStoppingRun: boolean;
  isActiveRunCancelling: boolean;
  isUpdatingConversationModel: boolean;
  draftBusy?: boolean;
  hasText: boolean;
  hasAttachments: boolean;
  onSend: () => void;
  onStop: () => void;
}>;

function isActionDisabled({ voiceInput, isWaitingForResponse, isStoppingRun,
  isActiveRunCancelling, isUpdatingConversationModel, draftBusy, hasText, hasAttachments }: ComposerSendButtonProps) {
  if (voiceInput.active) return !!draftBusy || !voiceInput.ready || voiceInput.busy || (!hasText && !hasAttachments);
  if (isWaitingForResponse) return isStoppingRun || isActiveRunCancelling;
  return !!draftBusy || !hasText || isUpdatingConversationModel;
}

export default function ComposerSendButton(props: ComposerSendButtonProps) {
  const { voiceInput, isWaitingForResponse, onSend, onStop } = props;
  const stopping = isWaitingForResponse && !voiceInput.active;
  const label = voiceInput.active ? 'Send to call' : isWaitingForResponse ? 'Stop response' : 'Send message';

  return (
    <button
      className={`send-action-button${stopping ? ' stop-button' : ''}`}
      onClick={stopping ? onStop : onSend}
      disabled={isActionDisabled(props)}
      aria-label={label}
      aria-busy={voiceInput.busy}
      title={label}
    >
      {voiceInput.busy ? <span className="spinner-border spinner-border-sm" aria-hidden="true" />
        : stopping ? <StopIcon /> : <ArrowUpwardRoundedIcon />}
    </button>
  );
}
