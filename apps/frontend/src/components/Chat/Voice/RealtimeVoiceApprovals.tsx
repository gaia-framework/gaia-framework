import { useMessages } from '../../../hooks/useMessages';
import type { ToolInvocationContentItem } from '../../../types';
import ToolInvocationContent from '../Tools/ToolInvocationContent';

interface RealtimeVoiceApprovalsProps {
  readonly conversationId: string;
  readonly sessionId: string;
  readonly onDecision: (approvalRequestId: string, decision: 'approve' | 'reject') => void;
}

export default function RealtimeVoiceApprovals({ conversationId, sessionId, onDecision }: RealtimeVoiceApprovalsProps) {
  const { messages } = useMessages();
  const pending = (messages.get(conversationId) ?? [])
    .filter(message => message.realtime?.source?.sessionId === sessionId)
    .flatMap(message => message.content)
    .filter((item): item is ToolInvocationContentItem => item.type === 'tool_invocation'
      && item.status === 'requires_approval' && item.pendingApproval?.status === 'pending');

  if (!pending.length) return null;

  return <section aria-label="Pending tool approvals">
    {pending.map(item => <ToolInvocationContent key={item.toolInvocationId} item={item}
      fallbackId={item.toolInvocationId} showDetails={false} onApprovalDecision={onDecision} />)}
  </section>;
}
