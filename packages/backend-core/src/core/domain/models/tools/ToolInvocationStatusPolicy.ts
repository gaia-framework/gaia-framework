import type { ToolInvocationContentItem, ToolInvocationStatus } from '../messages/Message.js';

const ranks: Record<ToolInvocationStatus, number> = {
  started: 1, requires_approval: 2, approved: 3, executing: 4,
  completed: 5, failed: 5, rejected: 5, denied: 5, cancelled: 5,
};

export function acceptsToolInvocationStatus(current: ToolInvocationStatus, incoming: ToolInvocationStatus): boolean {
  if (current === incoming) return true;
  if (current === 'executing' && incoming === 'cancelled')
    return false;
  if ((current === 'approved' || current === 'executing') && (incoming === 'rejected' || incoming === 'denied')) return false;
  return ranks[current] < 5 && ranks[incoming] >= ranks[current];
}

export function allowedPriorToolInvocationStatuses(incoming: ToolInvocationStatus): ToolInvocationStatus[] {
  return (Object.keys(ranks) as ToolInvocationStatus[]).filter(current => acceptsToolInvocationStatus(current, incoming));
}

export function mergeToolInvocationContent(
  current: ToolInvocationContentItem,
  incoming: ToolInvocationContentItem,
): ToolInvocationContentItem {
  if (!acceptsToolInvocationStatus(current.status, incoming.status)) return current;
  const merged = { ...current, ...incoming };
  if (!incoming.displayArguments && current.displayArguments) merged.displayArguments = current.displayArguments;
  if (!incoming.displayResult && current.displayResult) merged.displayResult = current.displayResult;
  if (incoming.status !== 'requires_approval') delete merged.pendingApproval;
  else if (!incoming.pendingApproval && current.pendingApproval) merged.pendingApproval = current.pendingApproval;
  return merged;
}
