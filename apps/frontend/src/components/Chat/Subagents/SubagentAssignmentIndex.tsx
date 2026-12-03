import type { RunDto } from '@gaia-framework/browser-sdk';
import type { ChatMessage } from '../../../types';
import { assignmentMessage, assignmentOutcome, assignmentStatus, assignmentStatusTone } from './subagentAssignments';
import { subagentRunElapsed } from './subagentPresentation';

export function SubagentAssignmentIndex({ runs, messages, onSelect }: Readonly<{
  runs: RunDto[]; messages: ChatMessage[]; onSelect: (runId: string) => void;
}>) {
  return <section aria-label="Assignments">
    <h2 className="subagent-section-title">Assignments</h2>
    <p className="subagent-muted small">Newest first. Open a task to see its messages and tools.</p>
    {!runs.length && <p className="subagent-muted">No assignments available yet.</p>}
    <ol className="subagent-assignment-index">
      {[...runs].reverse().map(run => <li key={run.id}>
        <button type="button" className="subagent-assignment-index__entry" onClick={() => onSelect(run.id)}>
          <span className="subagent-assignment-index__heading">
            <span className="subagent-assignment-index__task">{assignmentMessage(run, messages, 'request') ?? 'Instruction unavailable'}</span>
            <span className={`subagent-assignment-status subagent-assignment-status--${assignmentStatusTone(run)}`}>{assignmentStatus(run)}</span>
          </span>
          <span className="subagent-assignment-index__outcome">{assignmentOutcome(run, messages)}</span>
          <span className="subagent-assignment-index__meta">
            {run.createdAt && Number.isFinite(Date.parse(run.createdAt)) && <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString()}</time>}
            {subagentRunElapsed(run) && <span>{subagentRunElapsed(run)}</span>}
          </span>
          <span className="subagent-assignment-index__open">View activity →</span>
        </button>
      </li>)}
    </ol>
  </section>;
}
