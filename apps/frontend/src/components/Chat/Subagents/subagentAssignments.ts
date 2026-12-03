import type { RunDto, SubagentDto, SubagentReportDto } from '@gaia-framework/browser-sdk';
import type { ChatMessage } from '../../../types';
import { retainSubagentName } from './subagentPresentation';

/** Parent observations can contain the same retained worker at different revisions. */
export function uniqueSubagents(workers: SubagentDto[]): SubagentDto[] {
  const result = new Map<string, SubagentDto>();
  const timestamp = (worker: SubagentDto) => Math.max(Date.parse(worker.updatedAt ?? '') || 0, Date.parse(worker.lastActivityAt ?? '') || 0);
  for (const worker of workers) {
    const previous = result.get(worker.id);
    const newer = !previous || worker.revision > previous.revision
      || (worker.revision === previous.revision && timestamp(worker) > timestamp(previous));
    if (!previous) result.set(worker.id, worker);
    else result.set(worker.id, newer ? retainSubagentName(worker, previous) : retainSubagentName(previous, worker));
  }
  return [...result.values()];
}

/** An assignment may only borrow content from its own canonical message identities. */
export function assignmentRecord(run: RunDto, messages: ChatMessage[], kind: 'request' | 'result'): ChatMessage | undefined {
  const id = kind === 'request' ? run.triggerMessageId : run.resultMessageId;
  if (!id) return undefined;
  return messages.find(item => item.id === id
    && (!item.conversationId || item.conversationId === run.conversationId)
    && (!item.runId || item.runId === run.id)
    && item.role === (kind === 'request' ? 'user' : 'assistant'));
}

export function assignmentMessage(run: RunDto, messages: ChatMessage[], kind: 'request' | 'result'): string | undefined {
  const message = assignmentRecord(run, messages, kind);
  return message?.content.map(item => item.type === 'text' && 'text' in item ? item.text ?? '' : '').join('\n').trim() || undefined;
}

export function assignmentStatus(run: RunDto): string {
  // Terminal status wins over a stale detail left by an interrupted checkpoint.
  const status = ['completed', 'failed', 'cancelled'].includes(run.status) ? run.status : run.statusDetail || run.status;
  return status.replaceAll('_', ' ').replace(/^./, value => value.toUpperCase());
}

/** Match the displayed status, giving terminal outcomes priority over stale details. */
export function assignmentStatusTone(run: RunDto): 'success' | 'danger' | 'warning' | 'info' | 'neutral' {
  if (run.status === 'completed') return 'success';

  if (run.status === 'failed') return 'danger';

  if (run.status === 'cancelled') return 'neutral';

  if (!run.statusDetail) return run.status === 'running' ? 'info' : 'neutral';

  if (['cancelling', 'waiting_for_approval', 'waiting_for_voice_context', 'waiting_for_recovery', 'waiting_for_budget'].includes(run.statusDetail)) return 'warning';

  if (['waiting_for_workspace', 'waiting_for_subagents'].includes(run.statusDetail)) return 'info';

  return 'neutral';
}

/** Filter by durable ownership, never by timestamps or the position of nearby work. */
export function assignmentActivity(run: RunDto, messages: ChatMessage[], reports: SubagentReportDto[]) {
  const request = assignmentRecord(run, messages, 'request');
  const result = assignmentRecord(run, messages, 'result');
  return {
    messages: messages.filter(message => (!message.conversationId || message.conversationId === run.conversationId)
      && (message.runId === run.id || message === request || message === result)),
    reports: reports.filter(report => report.childRunId === run.id && report.parentRunId === run.parentRunId
      && report.subagentId === run.subagentId),
  };
}

export function assignmentOutcome(run: RunDto, messages: ChatMessage[]): string {
  const result = assignmentMessage(run, messages, 'result');
  if (result) return result;
  if (run.errorMessage) return run.errorMessage;
  if (assignmentRecord(run, messages, 'result')) return 'Result includes media or tool output.';
  if (run.status === 'completed') return 'Result content unavailable.';
  if (run.status === 'cancelled') return 'Stopped before a final result was saved.';
  if (run.status === 'failed') return 'No final result was saved.';
  return run.status === 'queued' ? 'Waiting to start.' : 'Result will appear when the work finishes.';
}
