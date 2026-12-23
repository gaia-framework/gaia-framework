import { useEffect, useState } from 'react';
import type { RunDto, SubagentReportDto } from '@gaia-framework/browser-sdk';
import type { ChatMessage } from '../../../types';
import MessageList from '../Messages/MessageList';
import Message from '../Messages/Message';
import { assignmentActivity, assignmentRecord, assignmentStatus } from './subagentAssignments';
import { SubagentAssignmentIndex } from './SubagentAssignmentIndex';
import { subagentRunElapsed } from './subagentPresentation';
import { subagentTimeline, type SubagentTimelineEntry } from './subagentTimeline';

type ActivityProps = Readonly<{
  conversationId: string; runs: RunDto[]; messages: ChatMessage[]; reports: SubagentReportDto[];
  subagentId?: string; initialRunId?: string; focusedParentRunId?: string; onRefreshMediaUrl?: (mediaId: string) => Promise<string | undefined>;
  onAllActivityChange?: (allActivity: boolean) => void;
}>;
type HistoryView = { kind: 'all'; returnMessageId?: string; highlightInstruction?: boolean } | { kind: 'index' } | { kind: 'assignment'; runId: string };

export function SubagentActivityTimeline(props: ActivityProps) {
  const { conversationId, messages, focusedParentRunId, initialRunId, subagentId, onAllActivityChange } = props;
  const [view, setView] = useState<HistoryView>(initialRunId ? { kind: 'assignment', runId: initialRunId } : { kind: 'all' });
  useEffect(() => {
    setView(initialRunId ? { kind: 'assignment', runId: initialRunId } : { kind: 'all' });
  }, [conversationId, subagentId, focusedParentRunId, initialRunId]);
  useEffect(() => { onAllActivityChange?.(view.kind === 'all'); }, [view.kind, onAllActivityChange]);
  const transcript = messages.filter(message => !message.conversationId || message.conversationId === conversationId);
  const runs = subagentTimeline(props.runs.filter(run => (!run.conversationId || run.conversationId === conversationId)
    && (!subagentId || !run.subagentId || run.subagentId === subagentId)), transcript, []).runs;
  const selected = view.kind === 'assignment' ? runs.find(run => run.id === view.runId) : undefined;
  const back = () => {
    if (view.kind === 'all') return;
    setView({ kind: 'all', returnMessageId: selected && assignmentRecord(selected, transcript, 'request')?.id, highlightInstruction: false });
  };
  return <div className="subagent-history">
    <div className="subagent-history__toolbar">
      <nav className="subagent-history__navigation" aria-label="Subagent history views">
        <button type="button" aria-pressed={view.kind === 'all'} onClick={back}>All activity</button>
        <button type="button" aria-pressed={view.kind !== 'all'} onClick={() => setView({ kind: 'index' })}>Assignments <span className="subagent-history__count">{runs.length}</span></button>
      </nav>
      {view.kind === 'assignment' && <button type="button" className="subagent-back subagent-history__back" onClick={back}>← Back to all activity</button>}
    </div>
    <SubagentHistoryContent {...props} runs={runs} messages={transcript} view={view} onSelect={runId => setView({ kind: 'assignment', runId })} />
  </div>;
}

function SubagentHistoryContent({ view, onSelect, ...props }: ActivityProps & {
  view: HistoryView; onSelect: (runId: string) => void;
}) {
  if (view.kind === 'index') return <SubagentAssignmentIndex runs={props.runs} messages={props.messages} onSelect={onSelect} />;
  if (view.kind === 'all') return <SubagentChatTranscript key="all" {...props} heading="Activity" selected={false}
    focusedMessageId={view.returnMessageId} highlightFocusedMessage={view.highlightInstruction} />;
  const run = props.runs.find(run => run.id === view.runId);
  if (!run) return <p role="status">This assignment is no longer available. All activity still contains the saved conversation.</p>;
  const activity = assignmentActivity(run, props.messages, props.reports);
  return <SubagentChatTranscript key={run.id} {...props} {...activity} runs={[run]} heading="Assignment activity" selected
    focusedMessageId={assignmentRecord(run, props.messages, 'request')?.id} focusedParentRunId={undefined} />;
}

function SubagentChatTranscript({ conversationId, runs, messages, reports, focusedParentRunId, onRefreshMediaUrl, heading, selected, focusedMessageId: navigationFocus, highlightFocusedMessage }: ActivityProps & {
  heading: string; selected: boolean; focusedMessageId?: string; highlightFocusedMessage?: boolean;
}) {
  const transcript = messages.filter(message => !message.conversationId || message.conversationId === conversationId);
  const timeline = subagentTimeline(runs.filter(run => !run.conversationId || run.conversationId === conversationId), transcript, reports);
  const sourceRun = timeline.runs.find(run => focusedParentRunId && run.parentRunId === focusedParentRunId);
  const instruction = sourceRun && assignmentRecord(sourceRun, transcript, 'request');
  const latest = transcript.findLast(message => message.id && message.content.length > 0)?.id;
  let fallbackFocus = latest;
  if (focusedParentRunId) fallbackFocus = instruction?.id;
  else if (selected) fallbackFocus = undefined;
  const focusedMessageId = navigationFocus ?? fallbackFocus;
  const renderEntry = (entry: SubagentTimelineEntry) => {
    if (entry.kind === 'report') return <div key={`report:${entry.report.id}`} className="message-container assistant subagent-progress-message" data-report-id={entry.report.id}>
      <Message message={{ id: `subagent-progress:${entry.report.id}`, role: 'assistant', content: [{ type: 'text', text: entry.report.message }] }}
        showReasoningText={false} showToolInvocations={false} />
    </div>;
    const { run, unanchored, showStatus } = entry;
    const duration = subagentRunElapsed(run).replace(/^Run duration /, '');
    return <div key={`completion:${run.id}`} className="subagent-completion">
      {showStatus && <p role="status" aria-label="Work outcome">{unanchored && 'Earlier work: '}{assignmentStatus(run)}{duration && ` · ${duration}`}</p>}
      {run.status === 'completed' && !assignmentRecord(run, transcript, 'result') && <p>Result content unavailable.</p>}
      {run.errorMessage && <p className="text-danger">{run.errorMessage}</p>}
    </div>;
  };
  return <section aria-label="Subagent activity timeline" className="subagent-timeline">
    <h2 className="subagent-section-title">{heading}</h2>
    {selected && <p className="subagent-muted small">Messages and tools for this assignment. Current work is unchanged.</p>}
    {focusedParentRunId && !instruction && timeline.runs.length > 0 && <p className="subagent-muted small">The instruction for this message is unavailable. All available activity is shown below.</p>}
    {!transcript.length && !timeline.runs.length && !reports.length && <p className="subagent-muted">No activity available yet.</p>}
    <MessageList conversationId={conversationId} messages={transcript} runs={timeline.runs} showSubagents={false} collapseLongUserMessages focusedMessageId={focusedMessageId} highlightFocusedMessage={highlightFocusedMessage}
      beforeMessage={(_message, index) => timeline.slots[index].map(renderEntry)}
      messageContentAnnotations={message => new Map(message.content.flatMap(item => {
        const entries = timeline.content.get(item);
        return entries ? [[item, { before: entries.before.map(renderEntry), after: entries.after.map(renderEntry) }] as const] : [];
      }))} onRefreshMediaUrl={onRefreshMediaUrl} />
    {timeline.slots[transcript.length].map(renderEntry)}
  </section>;
}
