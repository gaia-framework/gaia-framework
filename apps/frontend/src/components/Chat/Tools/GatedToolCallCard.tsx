import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import ApprovalArguments from './ApprovalArguments';
import GmailSendPreview from '../GmailSendPreview';
import CalendarMutationPreview from '../CalendarMutationPreview';
import { isCalendarMutationTool } from '../calendarPreviewPolicy';
import PersonalMemoryPreview from '../PersonalMemoryPreview';
import { getPersonalMemoryPreview, isPersonalMemoryApproval } from '../personalMemoryPreviewPolicy';
import { isMailTracking, mailTrackingPreview } from './mailTrackingPreview';
import MailTrackingDetails from './MailTrackingDetails';
import type { MailScheduleReview } from './useMailScheduleReview';

type GatedToolCall = PendingRunApproval['gatedToolCalls'][number];

type GatedToolCallCardProps = {
  toolCall: GatedToolCall;
  scheduleReview: MailScheduleReview;
  compactArguments: boolean;
  openByDefault: boolean;
};

const getDisplayArguments = (toolCall: GatedToolCall) => {
  if (toolCall.toolName === 'gmail_send' || toolCall.toolName === 'outlook_send'
    || isPersonalMemoryApproval(toolCall) || isCalendarMutationTool(toolCall.toolName)) {
    return toolCall.requestedPayloadPreview === undefined ? null : {
      value: toolCall.requestedPayloadPreview,
      redactions: [],
      collapsed: [],
    };
  }

  if (toolCall.displayArguments) {
    return toolCall.displayArguments;
  }

  if (toolCall.requestedPayloadPreview !== undefined) {
    return {
      value: toolCall.requestedPayloadPreview,
      redactions: [],
      collapsed: [],
    };
  }

  return null;
};

const getArgumentCount = (toolCall: GatedToolCall) => {
  const displayArguments = getDisplayArguments(toolCall);

  if (!displayArguments) {
    return 0;
  }

  if (
    typeof displayArguments.value === 'object'
    && displayArguments.value !== null
    && !Array.isArray(displayArguments.value)
  ) {
    return Object.keys(displayArguments.value).length;
  }

  return 1;
};

const GatedToolCallCard: React.FC<GatedToolCallCardProps> = ({
  toolCall,
  scheduleReview,
  compactArguments,
  openByDefault,
}) => {
  const displayArguments = getDisplayArguments(toolCall);
  const argumentCount = getArgumentCount(toolCall);
  const isEmailSend = toolCall.toolName === 'gmail_send' || toolCall.toolName === 'outlook_send';
  const isCalendarWrite = isCalendarMutationTool(toolCall.toolName);
  const isPersonalMemory = isPersonalMemoryApproval(toolCall);
  const tracking = isMailTracking(toolCall.toolName);
  const preview = mailTrackingPreview(toolCall);
  const title = isPersonalMemory ? 'Save personal memory' : preview?.title ?? toolCall.toolName;

  return (
    <details className="approval-message__tool approval-message__tool--collapsible" open={openByDefault || isEmailSend || isCalendarWrite || isPersonalMemory || tracking}>
      <summary className="approval-message__tool-summary-toggle">
        <span className="approval-message__tool-chevron" aria-hidden="true" />
        <span className="approval-message__tool-summary-content">
          <span className="approval-message__meta">{title}</span>
          <span className="approval-message__tool-summary-inline">{toolCall.summary}</span>
        </span>
        {argumentCount > 0 && !isPersonalMemory && !tracking && (
          <span className="approval-message__tool-argument-count">
            {argumentCount} arg{argumentCount === 1 ? '' : 's'}
          </span>
        )}
      </summary>
      {isPersonalMemory && <PersonalMemoryPreview value={getPersonalMemoryPreview(toolCall)} />}
      {tracking && <MailTrackingDetails preview={preview} scheduleKey={scheduleReview.keyFor(toolCall)} confirm={scheduleReview.confirm} />}
      {!tracking && !isPersonalMemory && (isEmailSend ? <GmailSendPreview value={displayArguments?.value} /> : isCalendarWrite ? <CalendarMutationPreview value={displayArguments?.value} toolName={toolCall.toolName} /> : displayArguments && (
        <ApprovalArguments
          displayArguments={displayArguments}
          maxVisibleRows={compactArguments ? 5 : undefined}
        />
      ))}
    </details>
  );
};

export default GatedToolCallCard;
