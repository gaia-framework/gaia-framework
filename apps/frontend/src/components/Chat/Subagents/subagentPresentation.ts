import type { ChatMessage } from '../../../types';
import type { RunDto, RunRecoveryResponse, SubagentDto } from '@gaia-framework/browser-sdk';
import type { SubagentApprovalReceipt } from '../../../services/SubagentsService';
import { mergeToolInvocation } from '../../../utils/toolInvocationState';

/** Display identities come from the canonical pending transcript, not provider call IDs. */
export function subagentApprovalToolIdentities(messages: ChatMessage[], runId: string, requestId: string) {
  return messages.filter(message => message.runId === runId).flatMap(message => message.content)
    .flatMap(item => item.type === 'tool_invocation' && item.status === 'requires_approval'
      && (!item.pendingApproval || item.pendingApproval.approvalRequestId === requestId)
      ? [item.toolInvocationId, ...(item.contentItemId ? [item.contentItemId] : [])] : []);
}

export function matchesSubagentApproval(recovery: RunRecoveryResponse | undefined, receipt: SubagentApprovalReceipt | undefined) {
  return !!receipt && receipt.runId === recovery?.runId && receipt.requestId === recovery.pendingApproval?.approvalRequestId;
}

/** A detail snapshot is newer than the overview read that selected its Run. */
export function subagentInspectionActivity(worker: SubagentDto, recovery: RunRecoveryResponse | undefined, receipt?: SubagentApprovalReceipt) {
  if (!recovery || recovery.runId !== (worker.currentRunId || worker.latestRunId)) return subagentActivity(worker);

  const detail = recovery.statusDetail === 'waiting_for_approval' && recovery.pendingApproval?.status !== 'pending'
    ? undefined : recovery.statusDetail;
  const observed = worker.currentRunId
    ? { ...worker, currentRunStatus: recovery.status, currentRunStatusDetail: detail }
    : { ...worker, latestRunStatus: recovery.status, latestRunStatusDetail: detail };

  if (worker.state === 'open' && worker.currentRunId === recovery.runId && recovery.status === 'running' && recovery.pendingApproval?.status === 'pending'
    && matchesSubagentApproval(recovery, receipt))
    return { label: 'Confirming decision', tone: 'info', update: 'Decision recorded; waiting for Run updates' };

  return subagentActivity(observed);
}

export function subagentActivity(worker: SubagentDto) {
  const hasCurrentRun = !!worker.currentRunId;
  const status = hasCurrentRun ? worker.currentRunStatus : worker.latestRunStatus;
  const detail = hasCurrentRun ? worker.currentRunStatusDetail : worker.latestRunStatusDetail;

  if (worker.state === 'closing') return { label: 'Closing', tone: 'secondary', update: 'Stopping outstanding work' };

  if (worker.state === 'closed') return { label: 'Closed', tone: 'secondary', update: 'History and results are available' };

  switch (status) {
    case 'failed': return { label: 'Needs attention', tone: 'danger', update: 'The last Run failed; inspect its result' };
    case 'cancelled': return { label: 'Stopped', tone: 'secondary', update: 'Available for another assignment' };
    case 'completed': return { label: 'Completed', tone: 'success', update: 'Available for another assignment' };
    case 'queued': return { label: 'Queued', tone: 'info', update: 'Waiting for execution capacity' };
  }

  if (!hasCurrentRun) return { label: 'Ready', tone: 'secondary', update: 'Available for another assignment' };

  if (status === 'running' && detail === 'waiting_for_budget') return {
    label: 'Paused for budget',
    tone: 'warning',
    update: 'Saved work is retained. Review and extend the budget, then resume this Run.'
  };

  if (status === 'running' && detail === 'waiting_for_approval') return { label: 'Needs approval', tone: 'warning', update: 'Review the requested action' };

  if (status === 'running' && detail === 'cancelling') return { label: 'Stopping', tone: 'secondary', update: 'Finishing cancellation' };

  if (status === 'running' && detail === 'waiting_for_subagents') return { label: 'Waiting', tone: 'info', update: 'Waiting for delegated results' };

  return { label: 'Working', tone: 'primary', update: 'Working on the assignment' };
}

export function subagentTask(worker: SubagentDto) {
  return worker.task?.trim() || 'Subagent';
}

export function subagentRetentionNote(worker: SubagentDto) {
  if (worker.state !== 'open') return '';
  const active = worker.currentRunId && !['completed', 'failed', 'cancelled'].includes(worker.currentRunStatus ?? '');
  return active ? 'Reusable after the current assignment.'
    : 'Available for another assignment.';
}

/** Partial legacy projections may omit an identity already read from this worker. */
export function retainSubagentName(worker: SubagentDto, previous?: SubagentDto): SubagentDto {
  if (worker.name?.trim() || worker.id !== previous?.id || worker.conversationId !== previous.conversationId)
    return worker;

  return previous.name?.trim() ? { ...worker, name: previous.name } : worker;
}

/** Detail retains queued assignments; canonical messages support older backends. */
export function subagentAssignment(worker: SubagentDto, messages: ChatMessage[]) {
  if (worker.assignment?.trim()) return worker.assignment;

  const initialMessage = messages.find(message => message.role === 'user');
  const assignment = initialMessage?.content
    .flatMap(item => item.type === 'text' ? [item.text] : [])
    .join('\n\n');

  return assignment?.trim() ? assignment : subagentTask(worker);
}

/** A display heading only; the inspector retains the complete assignment. */
export function subagentTaskTitle(worker: SubagentDto) {
  if (worker.name?.trim()) return worker.name.trim();

  const task = subagentTask(worker).replace(/\s+/g, ' ');
  const firstSentence = task.match(/^.*?[.!?](?=\s|$)/u)?.[0] ?? task;
  return firstSentence.length > 112 ? `${firstSentence.slice(0, 109).trimEnd()}…` : firstSentence;
}

export function subagentAge(createdAt: string, now = Date.now()) {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return '';

  const minutes = Math.max(0, Math.floor((now - created) / 60_000));
  if (minutes < 1) return 'Created just now';
  if (minutes < 60) return `Created ${minutes} min ago`;

  return `Created ${Math.floor(minutes / 60)} hr ago`;
}

/** Assignment Run wall duration includes its queue and approval waits, never retained-worker age. */
export function subagentRunElapsed(run: Pick<RunDto, 'status' | 'createdAt' | 'completedAt'>, now = Date.now()) {
  const created = Date.parse(run.createdAt ?? '');
  const end = ['completed', 'failed', 'cancelled'].includes(run.status) ? Date.parse(run.completedAt ?? '') : now;
  if (!Number.isFinite(created) || !Number.isFinite(end) || end < created) return '';

  const totalSeconds = Math.floor((end - created) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds % 3600 / 60);
  const seconds = totalSeconds % 60;
  const parts = [hours ? `${hours}h` : '', minutes ? `${minutes}m` : '', seconds || !totalSeconds ? `${seconds}s` : ''];
  return `Run duration ${parts.filter(Boolean).join(' ')}`;
}

/** Recovery is authoritative for an active partial message; persisted terminal output wins. */
export function subagentTranscript(messages: ChatMessage[], recovery: RunRecoveryResponse | undefined, conversationId: string, receipt?: SubagentApprovalReceipt): ChatMessage[] {
  const timeline = mergeSubagentTranscript(messages, recovery, conversationId);
  if (!receipt) return timeline;

  return timeline.map(message => message.runId !== receipt.runId ? message : {
    ...message,
    content: message.content.map(item => item.type === 'tool_invocation' && item.status === 'requires_approval'
      && (!item.pendingApproval || item.pendingApproval.approvalRequestId === receipt.requestId)
      && (receipt.toolIdentities.includes(item.toolInvocationId) || !!item.contentItemId && receipt.toolIdentities.includes(item.contentItemId))
      ? { ...item, status: receipt.decision === 'approve' ? 'approved' : 'rejected', pendingApproval: undefined } : item),
  });
}

/** Saved messages can omit Run IDs; canonical recovery identities establish their ownership. */
function bindSubagentRun(messages: ChatMessage[], recovery: RunRecoveryResponse, conversationId: string): ChatMessage[] {
  const identities = new Set([recovery.partialMessage?.messageId, recovery.resultMessageId].filter(Boolean));
  const counts = new Map<string, number>();
  for (const message of messages) {
    if (message.id) counts.set(message.id, (counts.get(message.id) ?? 0) + 1);
  }

  const bound = messages.map(message => message.role === 'assistant' && !message.runId
    && (!message.conversationId || message.conversationId === conversationId)
    && !!message.id && identities.has(message.id) && counts.get(message.id) === 1
    ? { ...message, runId: recovery.runId } : message);

  return bound.some((message, index) => message !== messages[index]) ? bound : messages;
}

function mergeSubagentTranscript(messages: ChatMessage[], recovery: RunRecoveryResponse | undefined, conversationId: string): ChatMessage[] {
  if (!recovery || recovery.conversationId && recovery.conversationId !== conversationId) return messages;

  messages = bindSubagentRun(messages, recovery, conversationId);
  const partial = recovery?.partialMessage;
  if (!partial?.contentItems.length) return messages;

  const index = messages.findIndex(message => message.role === 'assistant'
    && (!message.runId || message.runId === recovery.runId)
    && (!message.conversationId || message.conversationId === conversationId) && (
    (partial.messageId && message.id === partial.messageId) || message.runId === recovery.runId
  ));
  if (index >= 0 && ['completed', 'failed', 'cancelled'].includes(recovery.status)) return messages;

  const live = {
    ...(index >= 0 ? messages[index] : {}),
    id: partial.messageId ?? undefined,
    role: 'assistant',
    conversationId,
    runId: recovery.runId,
    content: partial.contentItems.map(item => {
      if (item.type !== 'tool_invocation' || index < 0) return item;
      const saved = messages[index].content.find(previous => previous.type === 'tool_invocation'
        && (item.toolInvocationId ? previous.toolInvocationId === item.toolInvocationId
          : !!item.contentItemId && previous.contentItemId === item.contentItemId));
      return saved?.type === 'tool_invocation' ? mergeToolInvocation(saved, item) : item;
    }),
    isStreaming: recovery.status === 'running',
  } as ChatMessage;

  return index >= 0 ? messages.map((message, position) => position === index ? live : message) : [...messages, live];
}
