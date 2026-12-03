import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import CompletedToolCallCard from './CompletedToolCallCard';
import GatedToolCallCard from './GatedToolCallCard';
import { isCompleteGmailSendPreview } from '../gmailSendPreviewPolicy';
import { isCalendarMutationTool, isCompleteCalendarPreview } from '../calendarPreviewPolicy';
import { getPersonalMemoryPreview, isPersonalMemoryApproval } from '../personalMemoryPreviewPolicy';

type ToolApprovalContentProps = {
  pendingApproval: PendingRunApproval;
  compactHeading?: boolean;
  decisionInFlight?: 'approve' | 'reject' | null;
  onApprovalDecision?: (decision: 'approve' | 'reject') => void;
};

function hasToolIdentity(value: unknown): value is PendingRunApproval['gatedToolCalls'][number] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const call = value as Record<string, unknown>;

  return typeof call.toolName === 'string' && call.toolName.length > 0 && call.toolName === call.toolName.trim()
    && typeof call.providerCallId === 'string' && call.providerCallId.length > 0 && call.providerCallId === call.providerCallId.trim()
    && typeof call.summary === 'string';
}

const ToolApprovalContent: React.FC<ToolApprovalContentProps> = ({
  pendingApproval,
  compactHeading = false,
  decisionInFlight = null,
  onApprovalDecision,
}) => {
  const suppliedCalls: unknown[] = Array.isArray(pendingApproval.gatedToolCalls) ? pendingApproval.gatedToolCalls : [];
  const gatedToolCalls = suppliedCalls.filter(hasToolIdentity);
  const incompleteEnvelope = gatedToolCalls.length === 0 || gatedToolCalls.length !== suppliedCalls.length
    || new Set(gatedToolCalls.map(call => call.providerCallId)).size !== gatedToolCalls.length;
  const hasMultipleGatedCalls = gatedToolCalls.length > 1;
  const incompleteEmail = gatedToolCalls.some(call => (
    (call.toolName === 'gmail_send' || call.toolName === 'outlook_send') && (
      Boolean(call.displayArguments?.redactions.length)
      || !isCompleteGmailSendPreview(call.requestedPayloadPreview)
    )
  ));
  const incompleteCalendar = gatedToolCalls.some(call => (
    isCalendarMutationTool(call.toolName) && (Boolean(call.displayArguments?.redactions.length)
      || Boolean(call.displayArguments?.collapsed.length)
      || !isCompleteCalendarPreview(call.requestedPayloadPreview, call.toolName))
  ));
  const incompletePersonalMemory = gatedToolCalls.some(call =>
    isPersonalMemoryApproval(call) && !getPersonalMemoryPreview(call));

  return (
    <>
      {!compactHeading && <>
        <div className="approval-message__label">Tool approval required</div>
        <div className="approval-message__summary">{pendingApproval.summary}</div>
        <div className="approval-message__section-label">Action needed</div>
      </>}
      {incompleteEnvelope && <div role="alert">The action details are incomplete. Reject this request and ask GAIA to prepare it again.</div>}
      <div className="approval-message__tools">
        {gatedToolCalls.map((toolCall) => (
          <GatedToolCallCard
            key={toolCall.providerCallId}
            toolCall={toolCall}
            compactArguments={hasMultipleGatedCalls}
            openByDefault={!hasMultipleGatedCalls}
          />
        ))}
      </div>
      {pendingApproval.completedToolCalls && pendingApproval.completedToolCalls.length > 0 && (
        <details className="approval-message__completed" open={!hasMultipleGatedCalls}>
          <summary>Already completed</summary>
          <div className="approval-message__tools">
            {pendingApproval.completedToolCalls.map((toolCall) => (
              <CompletedToolCallCard
                key={toolCall.providerCallId}
                toolCall={toolCall}
                openByDefault={!hasMultipleGatedCalls && pendingApproval.completedToolCalls?.length === 1}
              />
            ))}
          </div>
        </details>
      )}
      {onApprovalDecision && (
        <div className="approval-message__actions">
          <button type="button" disabled={decisionInFlight !== null} onClick={() => onApprovalDecision('reject')}>
            {decisionInFlight === 'reject' ? 'Rejecting...' : 'Reject'}
          </button>
          <button type="button" disabled={decisionInFlight !== null || incompleteEnvelope || incompleteEmail || incompleteCalendar || incompletePersonalMemory} onClick={() => onApprovalDecision('approve')}>
            {decisionInFlight === 'approve' ? 'Approving...' : 'Approve'}
          </button>
        </div>
      )}
    </>
  );
};

export default ToolApprovalContent;
