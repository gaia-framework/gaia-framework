import { useContext } from 'react';
import { ServicesContext } from '../../../contexts/ServicesContext';
import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import CompletedToolCallCard from './CompletedToolCallCard';
import GatedToolCallCard from './GatedToolCallCard';
import { reviewableTools } from './toolApprovalPolicy';
import { useMailScheduleReview, type MailScheduleReview } from './useMailScheduleReview';

type ToolApprovalContentProps = {
  pendingApproval: PendingRunApproval;
  compactHeading?: boolean;
  scheduleReview?: MailScheduleReview;
  decisionInFlight?: 'approve' | 'reject' | null;
  onApprovalDecision?: (decision: 'approve' | 'reject') => void;
};

const ToolApprovalContent: React.FC<ToolApprovalContentProps> = ({
  pendingApproval,
  compactHeading = false,
  scheduleReview,
  decisionInFlight = null,
  onApprovalDecision,
}) => {
  const experience = useContext(ServicesContext)?.runChatService?.experience;
  const { gatedToolCalls, incompleteEnvelope, canApprove } = reviewableTools(pendingApproval);
  const chatReview = useMailScheduleReview(scheduleReview ? undefined : pendingApproval);
  const schedules = scheduleReview ?? chatReview;
  const hasMultipleGatedCalls = gatedToolCalls.length > 1;

  return (
    <>
      {!compactHeading && <>
        <div className="approval-message__label">Tool approval required</div>
        <div className="approval-message__summary">{pendingApproval.summary}</div>
        <div className="approval-message__section-label">Action needed</div>
      </>}
      {incompleteEnvelope && <div role="alert">The action details are incomplete. Reject this request and ask GAIA to prepare it again.</div>}
      <div className="approval-message__tools" ref={element => {
        if (element) experience?.visible(element, 'approval:' + pendingApproval.approvalRequestId, 'approval_visible');
      }}>
        {gatedToolCalls.map((toolCall) => (
          <GatedToolCallCard
            key={toolCall.providerCallId}
            toolCall={toolCall}
            scheduleReview={schedules}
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
        <div key={pendingApproval.approvalRequestId} className="approval-message__actions">
          <button type="button" disabled={decisionInFlight !== null} onClick={() => onApprovalDecision('reject')}>
            {decisionInFlight === 'reject' ? 'Rejecting...' : 'Reject'}
          </button>
          <button type="button" disabled={decisionInFlight !== null || !canApprove || !schedules.ready} onClick={() => onApprovalDecision('approve')}>
            {decisionInFlight === 'approve' ? 'Approving...' : 'Approve'}
          </button>
        </div>
      )}
    </>
  );
};

export default ToolApprovalContent;
