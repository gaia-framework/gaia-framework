import { useId, useState, type ReactNode } from 'react';
import { Alert, Button, Form } from 'react-bootstrap';
import type { SubagentDto, TeamBoard } from '@gaia-framework/browser-sdk';
import { useTeamBoard } from '../../../hooks/useTeamBoard';
import type { BoardHistory } from '../../../services/AgentTeamsService';
import type { SubagentTaskGroup } from './SubagentConversationContext';
import { SubagentSessionNotice } from './SubagentSessionNotice';
import { TeamTaskCard, type OpenAssignment } from './TeamTaskCard';
import { useRunInspection } from '../Runs/RunInspectionHost';
import { TeamTaskEditor } from './TeamTaskEditor';
import './TeamPanel.css';
import { BoardOptions, Workspace } from './TeamCoordination';

type Props = {
  group: SubagentTaskGroup;
  workers: SubagentDto[];
  agents: ReactNode;
  paused: boolean;
  followUpFor?: string;
  onInspect: OpenAssignment;
};
type TeamState = ReturnType<typeof useTeamBoard>;
type View = 'Plan' | 'Workspace' | 'Agents' | 'Activity';

const eventLabels: Record<string, string> = {
  plan: 'Plan created', edit: 'Plan updated', assigned: 'Assigned', review: 'Ready for review',
  accept: 'Accepted', revise: 'Changes requested', block: 'Blocked', blocked: 'Blocked',
  publish: 'Artifact published', ack: 'Message acknowledged', abandon: 'Abandoned', send: 'Note sent', inbox: 'Notes retrieved', sealed: 'Plan closed',
  complete: 'Completed', partial: 'Partial result', failed: 'Failed', cancelled: 'Cancelled',
};

export function TeamPanel({ group, workers, agents, paused, followUpFor, onInspect }: Readonly<Props>) {
  const anchor = useId();
  const team = useTeamBoard(group.run.id, group.team?.revision, paused);
  const [view, setView] = useState<View>('Plan');
  const board = team.history?.board;
  const inspection = useRunInspection(group.run.id);
  const openReview = (runId: string) => {
    setView('Plan');
    // The plan stays mounted across tabs to keep edits. Wait for it to become visible before focusing.
    requestAnimationFrame(() => {
      const target = document.getElementById(anchor + '-review-' + runId);
      if (!(target instanceof HTMLDetailsElement)) return;
      target.open = true;
      target.querySelector('summary')?.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    });
  };
  const canPlan = !group.team && !board && group.teamMode && !team.permissionLost;
  return <section className="team-panel" aria-label="Agent team">
    <nav className="subagent-history__navigation" aria-label="Team views">
      {(['Plan', 'Agents', ...(board?.strategy ? ['Workspace' as const] : []), 'Activity'] as const).map(tab => <button key={tab} type="button"
        aria-pressed={view === tab} onClick={() => setView(tab)}>{tab}</button>)}
    </nav>
    {board?.status === 'active' && <PendingWork board={board} workers={workers} inspect={onInspect} />}
    <TeamNotices team={team} conversationId={group.run.conversationId} />
    {board && <TeamSummary board={board} onReview={openReview}>
      <div className="team-line">
        {board.notes.length > 0 && view !== 'Activity' && <button type="button" className="team-open" onClick={() => setView('Activity')}>
          {board.notes.length} peer message{board.notes.length === 1 ? '' : 's'} →
        </button>}
        <button type="button" className="team-open" aria-label="Inspect team run" ref={inspection.trigger} onClick={() => inspection.inspect(group.run.id)}>Inspect run</button>
      </div>
    </TeamSummary>}
    {inspection.dialog}
    {view === 'Agents' && (board ? <TeamAgents board={board} workers={workers} inspect={onInspect} /> : agents)}
    {view === 'Workspace' && board && <Workspace board={board} />}
    {view === 'Activity' && team.history && <TeamActivity history={team.history} inspect={onInspect} />}
    {canPlan && <p className="team-muted">This Run can use a team. The lead may answer directly.</p>}
    {(canPlan || board) && <div hidden={view !== 'Plan'}><TeamPlan anchor={anchor} key={board?.rootRunId ?? 'new'} team={team} workers={workers}
      followUpFor={followUpFor} inspect={onInspect} /></div>}
  </section>;
}

function PendingWork({ board, workers, inspect }: Readonly<{ board: TeamBoard; workers: SubagentDto[]; inspect: OpenAssignment }>) {
  return <>{board.tasks.map(task => {
    const attempt = task.attempts.at(-1);
    if (task.state !== 'assigned' || !attempt) return null;
    const worker = workers.find(item => item.id === attempt.subagentId && item.currentRunId === attempt.childRunId);
    const detail = worker?.currentRunStatusDetail;
    if (detail !== 'waiting_for_approval' && detail !== 'waiting_for_recovery') return null;
    return <div key={attempt.childRunId} className="team-line team-needs" role="status">
      <strong>{task.key} · {detail === 'waiting_for_approval' ? 'Approval needed' : 'Recovery needed'}</strong>
      <button type="button" className="team-open" onClick={() => inspect(attempt.subagentId, attempt.childRunId)}>
        {detail === 'waiting_for_approval' ? 'Review request' : 'Review recovery'}
      </button>
    </div>;
  })}</>;
}

function TeamAgents({ board, workers, inspect }: Readonly<{ board: TeamBoard; workers: SubagentDto[]; inspect: OpenAssignment }>) {
  // Reused workers can have newer assignments outside this plan. Use each attempt's saved ID.
  const assignments = board.tasks.flatMap(task => task.attempts.map(attempt => ({ task, attempt })));
  const ids = [...new Set(assignments.map(({ attempt }) => attempt.subagentId))];
  if (!ids.length) return <p className="team-muted">Workers appear here when a task is assigned.</p>;

  return <div className="subagent-activity__list">
    {ids.map(id => {
      const worker = workers.find(item => item.id === id);
      const items = assignments.filter(({ attempt }) => attempt.subagentId === id);
      const roleKey = items[0].attempt.role ?? items[0].task.role;
      const role = board.roles.find(item => item.key === roleKey && item.subagentId === id);
      return <section key={id} className="team-worker" aria-label={worker?.name || role?.name || roleKey}>
        <div className="team-line">
          <strong>{worker?.name || role?.name || roleKey}</strong>
          {worker?.model && <span className="team-muted">{worker.model}</span>}
        </div>
        {items.map(({ task, attempt }) => {
          const current = worker?.currentRunId === attempt.childRunId;
          const approval = current && worker.currentRunStatusDetail === 'waiting_for_approval';
          const latest = task.attempts.at(-1) === attempt;
          const state = latest ? task.state : attempt.status;
          const label = latest && task.state === 'review' ? 'Needs review' : (current && worker.currentRunStatus) || state;
          return <button type="button" key={attempt.childRunId} className="subagent-activity__row"
            onClick={() => inspect(id, attempt.childRunId)}>
            <span className="subagent-activity__content">
              <span className="team-line">
                <strong>{task.key} · Attempt {attempt.attempt}</strong>
                <span className="team-tag" data-state={approval ? 'review' : state}>
                  {approval ? 'Needs approval' : label.replaceAll('_', ' ')}
                </span>
              </span>
              <span className="subagent-activity__task">{attempt.instructions || task.instructions}</span>
              {attempt.model && <span className="subagent-activity__update">{attempt.model}{attempt.fallbackReason &&
                ' · Backup used after ' + attempt.fallbackReason.replaceAll('_', ' ')}</span>}
              {attempt.reason && <span className="subagent-activity__update">{attempt.reason}</span>}
              {current && worker.latestUpdate && <span className="subagent-activity__update">{worker.latestUpdate}</span>}
            </span>
            <span aria-hidden="true" className="subagent-muted">›</span>
          </button>;
        })}
      </section>;
    })}
  </div>;
}

function TeamNotices({ team, conversationId }: Readonly<{ team: TeamState; conversationId: string }>) {
  if (team.sessionExpired) return <SubagentSessionNotice conversationId={conversationId} onRetry={team.retry} />;
  if (team.offline) return <Alert variant="warning">Offline. The plan will refresh when you reconnect.</Alert>;
  return <>
    {team.permissionLost && <Alert variant="warning">Access to this plan is unavailable. <Button variant="link" onClick={team.retry}>Retry</Button></Alert>}
    {team.error && <Alert variant="warning">{team.error} <Button variant="link" disabled={team.loading} onClick={team.retry}>
      {team.loading ? 'Reconnecting…' : 'Reconnect'}</Button></Alert>}
    {team.loading && !team.history && <p role="status">Loading the plan…</p>}
    {team.notice && <Alert variant="warning">{team.notice}</Alert>}
    {team.pending && !team.busy && <Alert variant="warning">
      The last change to this plan is unconfirmed.
      <Button variant="link" onClick={() => void team.recover()}>Recover original request</Button>
    </Alert>}
  </>;
}

function TeamSummary({ board, children, onReview }: Readonly<{ board: TeamBoard; children: ReactNode; onReview: (runId: string) => void }>) {
  const accepted = board.tasks.filter(task => task.state === 'accepted').length;
  const omitted = board.tasks.filter(task => task.state === 'abandoned');
  const review = board.tasks.filter(task => task.state === 'review');
  return <header className="team-summary">
    <div className="team-line">
      <span className="team-tag" data-state={board.status}>{board.status === 'sealed' ? 'Finalizing' : board.status}</span>
      <span className="team-muted">Revision {board.revision}</span>
    </div>
    <h3>{board.objective}</h3>
    <progress value={accepted} max={Math.max(board.tasks.length, 1)} aria-label="Tasks accepted" />
    <div className="team-line" role="status">
      <span>{accepted} of {board.tasks.length} accepted</span>
      {review.length > 0 && <strong>{review.length} awaiting review</strong>}
    </div>
    {review.map(task => {
      const attempt = task.attempts.at(-1);
      return attempt && <button key={attempt.childRunId} type="button" className="team-review-link"
        onClick={() => onReview(attempt.childRunId)}>
        <span>Open result · {task.key}</span>
        <span aria-hidden="true">→</span>
      </button>;
    })}
    {children}
    {omitted.length > 0 && <p className="team-needs">Omitted work · {omitted.map(item => item.key + ' — ' + item.reason).join(' · ')}</p>}
  </header>;
}

function TeamPlan({ team, workers, followUpFor, inspect, anchor }: Readonly<{
  anchor: string; team: TeamState; workers: SubagentDto[]; followUpFor?: string; inspect: OpenAssignment;
}>) {
  const [adding, setAdding] = useState<true | string | undefined>(followUpFor);
  const board = team.history?.board;
  const worker = workers.find(item => item.id === adding);
  const allowAdd = !board || (board.status === 'active' && board.tasks.length < (board.limits?.maxTasks ?? Infinity));
  return <fieldset className="team-plan" disabled={team.disabled} aria-busy={team.busy}>
    {board?.strategy && <BoardOptions board={board} submit={team.submit} />}
    {board && board.tasks.some(item => item.dependsOn.length > 0) && <DependencyMap board={board} anchor={anchor} />}
    {allowAdd && (adding
      ? <TeamTaskEditor board={board} worker={worker} submit={team.submit}
        messaging={!!board?.limits?.messaging} onClose={() => setAdding(undefined)} />
      : <Button size="sm" variant="outline-secondary" onClick={() => setAdding(true)}>{board ? 'Add task' : 'Start a plan'}</Button>)}
    {board && !board.tasks.length && <p>No tasks planned yet.</p>}
    <ol className="team-list">
      {board?.tasks.map(task => <TeamTaskCard key={task.key} anchor={anchor} board={board} task={task} workers={workers}
        submit={team.submit} inspect={inspect} />)}
    </ol>
  </fieldset>;
}

function DependencyMap({ board, anchor }: Readonly<{ board: TeamBoard; anchor: string }>) {
  const link = (key: string) => {
    const task = board.tasks.find(item => item.key === key);
    if (!task) return null;
    const select = () => {
      const target = document.getElementById(anchor + key);
      target?.focus();
      target?.scrollIntoView({ block: 'nearest' });
    };
    const role = board.roles.find(item => item.key === task.role)?.name;
    return <button type="button" className="team-tag" key={key} onClick={select}
      data-state={task.state} aria-label={'Open ' + key + ' · ' + task.state}>
      {key}{role && key !== role && <span>{role}</span>}<small>{task.state === 'review' ? 'Needs review' : task.state}</small>
    </button>;
  };
  const [expanded, setExpanded] = useState(board.tasks.length <= 6);
  return <details className="team-map" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Dependencies</summary>
    <p className="team-muted">Tasks on the right wait for all tasks on the left to be accepted. Select a task to see details.</p>
    {board.tasks.filter(task => task.dependsOn.length).map(task => <div className="team-edge" key={task.key}>
      <div>{task.dependsOn.map(link)}</div>
      <span aria-hidden="true">→</span>
      {link(task.key)}
    </div>)}
  </details>;
}

function TeamActivity({ history, inspect }: Readonly<{ history: BoardHistory; inspect: OpenAssignment }>) {
  const { board, events, truncated } = history;
  const attempts = new Map<string, number>();
  const entries = events.map(event => {
    const key = event.taskKey ?? '';
    if (event.kind === 'assigned') attempts.set(key, (attempts.get(key) ?? 0) + 1);
    const task = board.tasks.find(item => item.key === key);
    const assignment = event.childRunId
      ? task?.attempts.find(item => item.childRunId === event.childRunId && (!event.attempt || item.attempt === event.attempt))
      : !truncated && event.kind === 'assigned' && task?.attempts.find(item => item.attempt === attempts.get(key));
    return <li key={event.sequence} className="team-record">
      <div className="team-line">
        <strong>{key && key + ' · '}{eventLabels[event.kind] ?? event.kind.replaceAll('_', ' ')}</strong>
        <span className="team-muted text-capitalize">{event.actor} · #{event.sequence}</span>
      </div>
      {event.reason && <p>{event.reason}</p>}
      <div className="team-line">
        <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time>
        {assignment && <button type="button" className="team-open" onClick={() => inspect(assignment.subagentId, assignment.childRunId)}>
          Open attempt {assignment.attempt}
        </button>}
      </div>
    </li>;
  });
  return <>
    <PeerMessages key={board.rootRunId} board={board} inspect={inspect} />
    <div>
      <h3>Plan history</h3>
      <p className="team-muted">Open an attempt for its tools, approvals and recovery history.</p>
    </div>
    {truncated && <p role="status">Some events are unavailable. The plan was refreshed from its saved state.</p>}
    {!events.length && !truncated && <p>No activity yet.</p>}
    <ol className="team-list">{entries.reverse()}</ol>
  </>;
}

function retrievalLabel(
  status: TeamBoard['status'],
  note: TeamBoard['notes'][number],
  target?: TeamBoard['tasks'][number]['attempts'][number],
) {
  if (note.acknowledgedAt) return 'Acknowledged';
  if (note.deliveredAt) return 'Retrieved';
  if (['complete', 'partial', 'failed', 'cancelled'].includes(status)) return 'Not retrieved';
  if (!target) return 'Retrieval unknown';
  if (['completed', 'failed', 'cancelled'].includes(target.status)) return 'Not retrieved';

  return 'Pending retrieval';
}

function PeerMessages({ board, inspect }: Readonly<{ board: TeamBoard; inspect: OpenAssignment }>) {
  const participants = board.tasks.filter(task => task.allowMessages);
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const byId = new Map(board.notes.map(note => [note.id, note]));
  const replies = new Map<string, TeamBoard['notes'][number]>();
  const threads = new Map<string, string>();
  const matches = new Set<string>();
  for (const note of board.notes) {
    const previous = note.replyTo ? byId.get(note.replyTo) : undefined;
    const paired = previous && previous.senderRunId === note.recipientRunId && previous.recipientRunId === note.senderRunId;
    if (paired) replies.set(note.id, previous);
    const thread = paired ? threads.get(previous.id) ?? previous.id : note.id;
    threads.set(note.id, thread);
    if (query && [note.from, note.to, note.text, note.kind].some(field => field?.toLowerCase().includes(query))) {
      matches.add(thread);
    }
  }
  const visible = query ? board.notes.filter(note => matches.has(threads.get(note.id)!)) : board.notes;
  return <section aria-label="Peer messages">
    <h3>Peer messages</h3>
    {!board.notes.length && <p className="team-muted">{board.limits?.messaging
      ? 'No messages yet. Both tasks must be running and allow peer messages.'
      : 'Peer messaging is off for this plan.'}</p>}
    {!!participants.length && <p className="team-muted">Allowed for {participants.map(task => task.key).join(', ')}</p>}
    {!!board.notes.length && <Form.Control type="search" className="mb-2" aria-label="Search peer messages"
      placeholder="Search by task, message or type" value={search} onChange={event => setSearch(event.target.value)} />}
    {query && <p role="status" className="team-muted">{visible.length
      ? `Showing ${visible.length} of ${board.notes.length} messages including replies.` : 'No matching messages.'}</p>}
    {visible.map(note => {
      const reply = replies.get(note.id);
      const receiver = board.tasks.find(task => task.key === note.to);
      const sender = board.tasks.find(task => task.key === note.from)?.attempts.find(item => item.childRunId === note.senderRunId);
      const target = receiver?.attempts.find(item => item.childRunId === note.recipientRunId);
      return <article key={note.id} className="team-card">
        <div className="team-line">
          <strong>{note.from} → {note.to}</strong>
          <span className="team-tag" data-state={note.deliveredAt ? 'complete' : 'waiting'}>
            {retrievalLabel(board.status, note, target)}
          </span>
        </div>
        {note.kind && <small className="team-muted text-capitalize">{note.kind}</small>}
        {reply && <blockquote className="team-reply">
          <small>Reply to {reply.from}</small>
          <p>{reply.text}</p>
        </blockquote>}
        <p>{note.text}</p>
        <time dateTime={note.createdAt}>Sent {new Date(note.createdAt).toLocaleString()}</time>
        {note.deliveredAt && <time className="d-block" dateTime={note.deliveredAt}>Retrieved {new Date(note.deliveredAt).toLocaleString()}</time>}
        {note.acknowledgedAt && <time className="d-block" dateTime={note.acknowledgedAt}>Acknowledged {new Date(note.acknowledgedAt).toLocaleString()}</time>}
        <div className="team-actions">
          {sender && <button className="team-open" type="button" onClick={() => inspect(sender.subagentId, sender.childRunId)}>Open sender</button>}
          {target && <button className="team-open" type="button" onClick={() => inspect(target.subagentId, target.childRunId)}>Open recipient</button>}
        </div>
      </article>;
    })}
  </section>;
}
