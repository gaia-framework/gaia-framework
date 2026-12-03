import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import ToolApprovalContent from './ToolApprovalContent';

type ToolApprovalMessageProps = {
  pendingApproval: PendingRunApproval;
  decisionInFlight: 'approve' | 'reject' | null;
  onApprovalDecision: (decision: 'approve' | 'reject') => void;
};

const ToolApprovalMessage: React.FC<ToolApprovalMessageProps> = ({
  pendingApproval,
  decisionInFlight,
  onApprovalDecision,
}) => {
  return (
    <div className="message-container assistant approval-message-container">
      <div className="message assistant approval-message">
        <ToolApprovalContent
          pendingApproval={pendingApproval}
          decisionInFlight={decisionInFlight}
          onApprovalDecision={onApprovalDecision}
        />
      </div>
    </div>
  );
};

export default ToolApprovalMessage;
