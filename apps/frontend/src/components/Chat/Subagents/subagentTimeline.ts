import type { RunDto, SubagentReportDto } from '@gaia-framework/browser-sdk';
import type { ChatContentItem, ChatMessage } from '../../../types';
import { assignmentRecord } from './subagentAssignments';

export type SubagentTimelineEntry = { kind: 'completion'; run: RunDto; unanchored: boolean; showStatus: boolean }
  | { kind: 'report'; report: SubagentReportDto };

const timestamp = (value?: string | Date | null) => value ? new Date(value).getTime() : Number.NaN;

export type SubagentContentEntries = { before: SubagentTimelineEntry[]; after: SubagentTimelineEntry[] };
const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;

function reportTool(report: SubagentReportDto, messages: ChatMessage[]): ChatContentItem | undefined {
  for (const message of messages) {
    if (message.role !== 'assistant' || message.runId && message.runId !== report.childRunId) continue;
    const tool = message.content.find(item => {
      if (item.type !== 'tool_invocation' || item.functionName !== 'subagent_report' || item.status !== 'completed' || item.pendingApproval) return false;
      const result = record(record(item.displayResult)?.value);
      return result?.id === report.id && result.childRunId === report.childRunId
        && result.parentRunId === report.parentRunId && result.subagentId === report.subagentId;
    });
    if (tool) return tool;
  }
}

function instructionIndex(run: RunDto, messages: ChatMessage[]) {
  const request = assignmentRecord(run, messages, 'request');
  return request ? messages.indexOf(request) : -1;
}

function completionPosition(run: RunDto, messages: ChatMessage[], runs: RunDto[]) {
  const result = assignmentRecord(run, messages, 'result');
  if (result) return { position: messages.indexOf(result) + 1, unanchored: false };
  const owned = messages.findLastIndex(message => message.runId === run.id);
  if (owned >= 0) return { position: owned + 1, unanchored: false };
  const request = instructionIndex(run, messages);
  if (request < 0) return { position: messages.length, unanchored: true };
  // Older failed Runs may have no saved result ID. Place their status by the
  // original instruction/next instruction boundary, without inventing a result.
  const nextRequest = Math.min(messages.length, ...runs.map(item => instructionIndex(item, messages)).filter(index => index > request));
  const ended = messages.findIndex((message, index) => index > request && timestamp(message.timestamp) > timestamp(run.completedAt));
  return { position: ended < 0 ? nextRequest : Math.min(ended, nextRequest), unanchored: false };
}

/** Preserve canonical message order and annotate it without splitting MessageList state. */
export function subagentTimeline(runs: RunDto[], messages: ChatMessage[], reports: SubagentReportDto[]) {
  const ordered = [...new Map(runs.map(run => [run.id, run])).values()]
    .sort((a, b) => (timestamp(a.createdAt) || 0) - (timestamp(b.createdAt) || 0));
  const slots: SubagentTimelineEntry[][] = Array.from({ length: messages.length + 1 }, () => []);
  const content = new Map<ChatContentItem, SubagentContentEntries>();
  const annotate = (item: ChatContentItem, side: 'before' | 'after', entry: SubagentTimelineEntry) => {
    const entries = content.get(item) ?? { before: [], after: [] };
    entries[side].push(entry);
    content.set(item, entries);
  };
  const uniqueReports = [...new Map(reports.map(report => [report.id, report])).values()]
    .sort((a, b) => (timestamp(a.createdAt) || 0) - (timestamp(b.createdAt) || 0) || a.sequence - b.sequence);
  for (const report of uniqueReports) {
    // Tool calls and final text can share one canonical saved message. Its
    // timestamp cannot place a report between those individual content items.
    const tool = reportTool(report, messages);
    if (tool) {
      annotate(tool, 'after', { kind: 'report', report });
      continue;
    }
    slots[reportPosition(report, messages, ordered)].push({ kind: 'report', report });
  }
  for (const run of ordered.filter(run => ['completed', 'failed', 'cancelled'].includes(run.status))) {
    const result = assignmentRecord(run, messages, 'result');
    const owned = messages.some(message => message.role === 'assistant' && message.runId === run.id && message.content.length > 0);
    // MessageList supplies the same Run status row used by normal chat, above
    // its first assistant activity. Keep only missing-result/error fallbacks here.
    if (result || owned) {
      if (!run.errorMessage && (run.status !== 'completed' || result)) continue;
      const { position, unanchored } = completionPosition(run, messages, ordered);
      slots[position].push({ kind: 'completion', run, unanchored, showStatus: false });
      continue;
    }
    const { position, unanchored } = completionPosition(run, messages, ordered);
    slots[position].push({ kind: 'completion', run, unanchored, showStatus: true });
  }
  return { runs: ordered, slots, content };
}

function reportPosition(report: SubagentReportDto, messages: ChatMessage[], runs: RunDto[]): number {
  const run = runs.find(run => run.id === report.childRunId && run.parentRunId === report.parentRunId);
  if (!run) return messages.length;
  const anchor = instructionIndex(run, messages);
  const result = assignmentRecord(run, messages, 'result');
  const end = result ? messages.indexOf(result) : messages.length;
  const dated = messages.findIndex((message, index) => index > anchor && timestamp(message.timestamp) > timestamp(report.createdAt));
  return Math.max(0, anchor, Math.min(dated < 0 ? end : dated, end));
}
