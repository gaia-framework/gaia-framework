import type { ChatMessage, ToolInvocationContentItem } from '../types';

export function getApprovalToolInvocationIds(messages: ChatMessage[], runId: string, approvalRequestId: string): Set<string> {
  const latestUserIndex = messages.findLastIndex(message => message.role === 'user');
  return new Set(messages.flatMap((message, index) => {
    if (message.role !== 'assistant' || (message.runId && message.runId !== runId)) return [];
    return message.content.filter((item): item is ToolInvocationContentItem => (
      item.type === 'tool_invocation' && item.status === 'requires_approval'
      && (item.pendingApproval
        ? item.pendingApproval.approvalRequestId === approvalRequestId
        : message.runId === runId || (latestUserIndex !== -1 && index > latestUserIndex))
    )).map(item => item.toolInvocationId);
  }));
}

export function applyAcknowledgedToolApproval(
  messages: ChatMessage[],
  toolInvocationIds: Set<string>,
  approvalRequestId: string,
  decision: 'approve' | 'reject',
): ChatMessage[] {
  return messages.map(message => message.role !== 'assistant' ? message : {
    ...message,
    content: message.content.map(item => {
      if (item.type !== 'tool_invocation' || !toolInvocationIds.has(item.toolInvocationId)
        || (item.pendingApproval && item.pendingApproval.approvalRequestId !== approvalRequestId)) return item;
      return mergeToolInvocation(item, { ...item, status: decision === 'approve' ? 'approved' : 'rejected' });
    }),
  });
}

const statusOrder: Record<string, number> = {
  started: 0,
  requires_approval: 1,
  approved: 2,
  executing: 3,
  completed: 4,
  failed: 4,
  rejected: 4,
  denied: 4,
  cancelled: 4,
};

export function mergeToolInvocation(
  existing: ToolInvocationContentItem,
  incoming: ToolInvocationContentItem,
): ToolInvocationContentItem {
  const currentOrder = statusOrder[existing.status ?? 'started'];
  const nextOrder = statusOrder[incoming.status ?? existing.status ?? 'started'];
  const isStaleUpdate = nextOrder < currentOrder
    || (existing.status === 'executing' && incoming.status === 'cancelled')
    || (currentOrder === 4 && incoming.status && incoming.status !== existing.status)
    || (['approved', 'executing'].includes(existing.status ?? '') && ['rejected', 'denied'].includes(incoming.status ?? ''));

  // Sparse lifecycle events enrich the original row without erasing its details.
  const merged = isStaleUpdate ? existing : {
    ...existing,
    ...Object.fromEntries(Object.entries(incoming).filter(([, value]) => value !== undefined)),
  };
  if (merged.status !== 'requires_approval' && 'pendingApproval' in merged) {
    const settled = { ...merged };
    delete settled.pendingApproval;
    return settled;
  }
  return merged;
}
