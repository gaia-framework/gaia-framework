import { codeToolLabel } from '../../../utils/codeChatTools';
import { AnswerHistory } from '../InteractiveAnswer/AnswerHistory';
import { useContext, useRef, useState } from 'react';
import Collapse from '@mui/material/Collapse';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import BuildCircleOutlinedIcon from '@mui/icons-material/BuildCircleOutlined';
import type { ToolInvocationContentItem } from '../../../types';
import ToolApprovalContent from './ToolApprovalContent';
import ToolInvocationDetails from './ToolInvocationDetails';
import ToolResultMedia, { type ImageResultKind } from './ToolResultMedia';
import { deskReviewId, hasRenderableToolContent, isInteractiveAnswer } from '../../../utils/toolPresentation';
import { FiArrowUpRight, FiInbox } from 'react-icons/fi';
import InteractiveAnswer from '../InteractiveAnswer/InteractiveAnswer';
import type { AppendedAnswer } from '../InteractiveAnswer/appendAnswers';

type ToolInvocationContentProps = {
  item: ToolInvocationContentItem;
  appended?: AppendedAnswer;
  fallbackId: string;
  parentRunId?: string;
  showDetails?: boolean;
  onApprovalDecision?: (approvalRequestId: string, decision: 'approve' | 'reject') => void | Promise<void>;
};

function getStatusLabel(status?: string) {
  switch (status) {
    case 'requires_approval':
      return 'Needs approval';
    case 'completed':
      return 'Completed';
    case 'cancelled':
      return 'Cancelled';
    case 'failed':
      return 'Failed';
    case 'rejected':
      return 'Rejected';
    case 'approved':
      return 'Approved';
    case 'denied':
      return 'Denied';
    case 'executing':
      return 'Running';
    case 'started':
    default:
      return 'Running';
  }
}

function hasDetails(item: ToolInvocationContentItem) {
  return Boolean(item.displayArguments || item.displayResult);
}

function getImageResultKind(item: ToolInvocationContentItem): ImageResultKind | undefined {
  if (item.status !== 'completed') return undefined;
  if (item.functionName === 'generate_image') return 'generated';
  if (item.functionName === 'layerize_image') return 'layered';
  if (item.functionName === 'edit_image') return 'edited';
  return undefined;
}

const ToolInvocationContent: React.FC<ToolInvocationContentProps> = ({ item, appended, fallbackId, showDetails = true, onApprovalDecision }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [decisionInFlight, setDecisionInFlight] = useState<{ approvalRequestId: string; decision: 'approve' | 'reject' } | null>(null);
  const submittedApprovals = useRef(new Set<string>());
  const [failedDecisionId, setFailedDecisionId] = useState<string>();
  const history = useContext(AnswerHistory);
  const toolInvocationId = item.toolInvocationId ?? fallbackId;
  const showDetailsToggle = hasDetails(item);
  const pendingApproval = item.pendingApproval;
  const hasApprovalControls = Boolean(pendingApproval && item.status === 'requires_approval' && onApprovalDecision);
  const imageResult = getImageResultKind(item);
  const musicResult = item.status === 'completed' && item.functionName === 'generate_music';
  const videoResult = item.status === 'completed' && item.functionName === 'generate_video';
  const reviewId = deskReviewId(item);

  const handleApprovalDecision = async (decision: 'approve' | 'reject') => {
    if (!pendingApproval || !onApprovalDecision || submittedApprovals.current.has(pendingApproval.approvalRequestId)) {
      return;
    }

    const { approvalRequestId } = pendingApproval;
    submittedApprovals.current.add(approvalRequestId);
    setFailedDecisionId(undefined);
    setDecisionInFlight({ approvalRequestId, decision });
    try {
      await onApprovalDecision(pendingApproval.approvalRequestId, decision);
    } catch {
      submittedApprovals.current.delete(approvalRequestId);
      setFailedDecisionId(approvalRequestId);
      setDecisionInFlight(current => current?.approvalRequestId === approvalRequestId ? null : current);
    }
  };

  if (!hasRenderableToolContent(item, showDetails)) return null;

  if (isInteractiveAnswer(item) && item.status === 'completed' && !pendingApproval) {
    if (appended && appended.calls[0] !== item) return null;
    return (
      <InteractiveAnswer
        key={JSON.stringify([history?.owner, toolInvocationId])}
        entry={history?.entries.get(item)}
        storage={history?.storage}
        result={appended?.result ?? item.displayResult}
        invocation={toolInvocationId}
        details={showDetails && showDetailsToggle && (appended?.calls ?? [item]).map(call => (
          <ToolInvocationDetails key={call.toolInvocationId} item={call} hideMedia />
        ))}
      />
    );
  }

  return (
    <div className="tool-invocation-block">
      {showDetails && <div className={`tool-invocation tool-invocation-${item.status ?? 'started'}`}>
        <BuildCircleOutlinedIcon fontSize="small" />
        <span className="tool-invocation-name">{codeToolLabel(item.functionName) ?? item.functionName ?? item.toolId ?? 'Tool'}</span>
        <span className="tool-invocation-status">{getStatusLabel(item.status)}</span>
        {showDetailsToggle && (
          <button
            type="button"
            className="tool-invocation-toggle"
            onClick={() => setIsExpanded((current) => !current)}
            aria-label={isExpanded ? 'Hide tool details' : 'Show tool details'}
            aria-expanded={isExpanded}
            aria-controls={`${toolInvocationId}-details`}
          >
            {isExpanded ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
          </button>
        )}
      </div>}
      {showDetails && showDetailsToggle && (
        <Collapse in={isExpanded}>
          <div id={`${toolInvocationId}-details`}>
            <ToolInvocationDetails item={item} hideMedia={imageResult !== undefined || videoResult || musicResult} />
          </div>
        </Collapse>
      )}
      {(imageResult || videoResult || musicResult) && (
        <ToolResultMedia value={item.displayResult} imageResult={imageResult} videoResult={videoResult} musicResult={musicResult} />
      )}
      {reviewId && <a className="desk-review-link" href={import.meta.env.BASE_URL + 'desk/' + reviewId}
        target="_blank" rel="noopener noreferrer" title="Open the latest version in a new tab">
        <FiInbox aria-hidden /> Review in Desk <FiArrowUpRight aria-hidden />
      </a>}
      {pendingApproval && (
        <div className="approval-message realtime-approval-message">
          <ToolApprovalContent
            pendingApproval={pendingApproval}
            decisionInFlight={decisionInFlight?.approvalRequestId === pendingApproval.approvalRequestId ? decisionInFlight.decision : null}
            onApprovalDecision={hasApprovalControls ? handleApprovalDecision : undefined}
          />
          {hasApprovalControls && failedDecisionId === pendingApproval.approvalRequestId && (
            <p role="alert">Could not submit your decision. Try again.</p>
          )}
        </div>
      )}
    </div>
  );
};

export default ToolInvocationContent;
