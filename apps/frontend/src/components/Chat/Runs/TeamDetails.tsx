import { Button } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import type { RunInspection } from '@gaia-framework/browser-sdk';
import { usageLabel } from './RunDiagnostics';
import { duration, elapsed } from './runInspectionTiming';
import './TeamDetails.css';

type Team = NonNullable<RunInspection['team']>;
type Assignment = Team['assignments'][number];
type Attempt = Assignment['attempts'][number];
type Usage = RunInspection['usage'];
type Node = NonNullable<RunInspection['tree']>['nodes'][number];
type Inspect = (runId: string) => void;
type Row = { task: string; attempt: Attempt; node?: Node; label: string };

const resources: Record<string, string> = {
  admissions: 'Admissions',
  requests: 'Model requests',
  inputTokens: 'Input tokens',
  outputTokens: 'Output tokens',
  costMicroUnits: 'Cost in micro-units',
};

function uniqueByRun<T>(items: T[], key: (item: T) => string) {
  const index = new Map<string, T | undefined>();
  for (const item of items) {
    const id = key(item);
    if (id.trim()) index.set(id, index.has(id) ? undefined : item);
  }
  return index;
}

// A partial tree can still contain other descendants. Only match unambiguous direct children.
function teamRows(data: RunInspection, team: Team) {
  const nodes = uniqueByRun(data.tree?.nodes ?? [], node => node.runId);
  const attempts = uniqueByRun(team.assignments.flatMap(task => task.attempts), row => row.childRunId);
  return team.assignments.map(task => ({
    ...task,
    rows: task.attempts.map((attempt): Row => {
      const node = attempts.get(attempt.childRunId) ? nodes.get(attempt.childRunId) : undefined;
      return {
        task: task.key, attempt, label: task.key + ' · Attempt ' + attempt.attempt,
        node: node?.parentRunId === data.runId && node.runId !== data.runId ? node : undefined,
      };
    }),
  }));
}

function combinedUsage(rows: Row[]) {
  const total: Usage = { reservations: 0, missingTokenReports: 0, unpriced: 0 };
  for (const { node } of rows) {
    if (!node) continue;
    for (const key of Object.keys(node.usage) as (keyof Usage)[]) {
      const value = node.usage[key];
      if (value != null) total[key] = (total[key] ?? 0) + value;
    }
  }

  const partial = rows.some(row => !row.node) && rows.some(row => row.node);
  return usageLabel(total) + (partial ? ' · Partial records' : '');
}

function groupWorkers(rows: Row[]) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const worker = row.attempt.worker;
    const name = worker && worker > 0 ? 'Worker ' + worker : 'Task ' + row.task;
    const group = groups.get(name) ?? [];
    group.push(row);
    groups.set(name, group);
  }

  return Array.from(groups).sort(([left], [right]) => left.localeCompare(right, undefined, { numeric: true }));
}

function UsageRows({ data, team, rows }: Readonly<{ data: RunInspection; team: Team; rows: Row[] }>) {
  const tree = data.tree;
  const revised = rows.filter(row => row.attempt.revisionRequested);
  const lead = tree?.nodes.find(node => node.runId === data.runId);

  return (
    <details data-team-section="usage">
      <summary>Usage and allowances <ExpandMoreIcon /></summary>
      <small>Tokens in and out · Costs in micro-units. Estimates cover requests without a reported cost.</small>
      <dl className="team-detail__usage">
        <div><dt>Lead</dt><dd>{usageLabel(lead?.usage ?? data.usage)}</dd></div>
        {groupWorkers(rows).map(([name, group]) => (
          <div key={name}>
            <dt>{name}<small>{group.length} {group.length === 1 ? 'attempt' : 'attempts'}</small></dt>
            <dd>{combinedUsage(group)}</dd>
          </div>
        ))}
        {rows.length > 0 && <div><dt>All workers</dt><dd>{combinedUsage(rows)}</dd></div>}
        {revised.length > 0 && <div><dt>Revisions only</dt><dd>{combinedUsage(revised)}</dd></div>}
        <div><dt>{tree?.partial ? 'Known total' : 'All runs'}</dt><dd>{tree ? usageLabel(tree.usage) : 'Usage unavailable'}</dd></div>
      </dl>
      <small>
        Totals count each run once.
        {revised.length > 0 && ' Revisions are included in worker totals.'}
        {rows.some(row => !row.attempt.worker) && ' Attempts without a worker number are grouped by task.'}
      </small>
      {team.allowances.length > 0 && (
        <>
          <strong>Budget</strong>
          <small>Usage includes outstanding reservations.</small>
          {team.allowances.map(row => (
            <div className="team-detail__budget" key={row.resource}>
              <span>{resources[row.resource] ?? row.resource}</span>
              <span>{row.used.toLocaleString()} of {row.limit.toLocaleString()} · {row.remaining.toLocaleString()} left</span>
            </div>
          ))}
        </>
      )}
    </details>
  );
}

function timing(attempt: Attempt) {
  const values: string[] = [];
  if (attempt.admittedAt) values.push('Admitted ' + new Date(attempt.admittedAt).toLocaleTimeString());
  if (attempt.completedAt) values.push('Finished ' + new Date(attempt.completedAt).toLocaleTimeString());
  if (attempt.approvalWaitMs != null) values.push('Approval ' + duration(attempt.approvalWaitMs));
  if (attempt.pendingApproval) values.push('Awaiting approval');
  if (attempt.reviewWaitMs != null) values.push('Review ' + duration(attempt.reviewWaitMs));

  return values.join(' · ');
}

const decisions: Record<string, string> = {
  accept: 'Accepted', revise: 'Revision requested', abandon: 'Abandoned', block: 'Blocked',
};

function ReviewHistory({ task }: Readonly<{ task: Assignment }>) {
  const reviews = task.reviews?.length ? [...task.reviews] : task.attempts.flatMap(row =>
    row.decision ? [{ decision: row.decision, decidedAt: row.decidedAt, attempt: row.attempt, actor: '' }] : []);
  if (!reviews.length) return null;

  const timestamp = (at?: string) => at ? Date.parse(at) : Infinity;
  reviews.sort((a, b) => timestamp(a.decidedAt) - timestamp(b.decidedAt));
  return (
    <ol className="team-detail__reviews" aria-label="Review history">
      {reviews.map((row, index) => (
        <li key={index}>
          {row.attempt != null && 'Attempt ' + row.attempt + ' · '}
          <strong>{decisions[row.decision] ?? row.decision}</strong>
          {row.actor && ' · ' + row.actor}
          {row.decidedAt && <time dateTime={row.decidedAt}>{new Date(row.decidedAt).toLocaleString()}</time>}
        </li>
      ))}
    </ol>
  );
}

function AttemptDetails({ row, inspect }: Readonly<{ row: Row; inspect: Inspect }>) {
  const { attempt, node } = row;
  const state = node?.status ?? attempt.status;
  const length = attempt.admittedAt && elapsed(attempt.admittedAt, attempt.completedAt);
  const worker = attempt.worker && attempt.worker > 0 ? 'Worker ' + attempt.worker : undefined;
  const details = timing(attempt);

  return (
    <li className="team-detail__attempt">
      <strong>Attempt {attempt.attempt}{attempt.revisionRequested && ' · Revision'}</strong>
      {' · '}{state.replaceAll('_', ' ')}
      {typeof length === 'number' && ' · ' + duration(length)}
      {(worker || attempt.role) && <small>{[worker, attempt.role].filter(Boolean).join(' · ')}</small>}
      {details && <small>{details}</small>}
      {node ? (
        <>
          <small>{node.model ?? 'Model unavailable'} · {usageLabel(node.usage)}</small>
          <Button
            data-team-link={'task/' + row.label}
            aria-description={row.task}
            onClick={() => inspect(node.runId)}
            endIcon={<ArrowForwardIcon />}
          >
            Inspect attempt {attempt.attempt}
          </Button>
        </>
      ) : <small>Child run unavailable</small>}
    </li>
  );
}

function PeerHistory({ team, rows }: Readonly<{ team: Team; rows: Row[] }>) {
  if (!team.messages.length) return null;
  const participants = uniqueByRun(rows, row => row.attempt.childRunId);
  const name = (id: string) => participants.get(id)?.label ?? 'Unknown attempt';

  return (
    <details data-team-section="messages">
      <summary>Peer messages · {team.messages.length} <ExpandMoreIcon /></summary>
      <small>Retrieval confirms a worker fetched the note from its inbox. It may not have acted on it.</small>
      <ol className="team-detail__list">
        {team.messages.map((message, index) => {
          const retrieved = message.status === 'retrieved' ? message.retrievedAt : undefined;
          const delay = elapsed(message.queuedAt, retrieved);
          return (
            <li key={index}>
              {name(message.senderRunId)} → {name(message.recipientRunId)}
              <small>
                Queued {new Date(message.queuedAt).toLocaleString()} · {message.status}
                {retrieved && ' ' + new Date(retrieved).toLocaleString()}
                {delay != null && ' in ' + duration(delay)}
              </small>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

function TaskHeading({ task }: Readonly<{ task: Assignment }>) {
  const pending = task.attempts.some(attempt => attempt.pendingApproval);

  return (
    <summary>
      <span>
        {task.key}
        <small>{task.role}{task.attempts.length > 1 && ' · ' + task.attempts.length + ' attempts'}</small>
      </span>
      <span className="run-inspector__outcome" data-status={pending ? 'pending' : task.state}>
        {pending ? 'Awaiting approval' : task.state}
      </span>
      <ExpandMoreIcon />
    </summary>
  );
}

function Timeline({ team, rows, inspect }: Readonly<{ team: Team; rows: Row[]; inspect: Inspect }>) {
  if (!rows.length) return null;

  const intervals = rows.map(({ attempt, label, node }) => {
    const { admittedAt, completedAt, status } = attempt;
    const time = Date.parse(admittedAt ?? '');
    const start = Number.isFinite(time) ? time : Infinity;
    const length = admittedAt ? elapsed(admittedAt, completedAt) : undefined;

    return { start, length, label, status, open: node ? () => inspect(node.runId) : undefined };
  }).sort((a, b) => a.start - b.start);

  const plan = Date.parse(team.startedAt ?? '');
  const begin = Math.min(Number.isFinite(plan) ? plan : Infinity, intervals[0].start);
  const span = Math.max(1, ...intervals.map(row => row.length == null ? 0 : row.start + row.length - begin));

  return (
    <details data-team-section="timeline">
      <summary>Worker timeline <ExpandMoreIcon /></summary>
      <small>
        Start times are relative to {begin === plan ? 'the plan' : 'the first known assignment'}.
        {' '}Bars include queue and approval waits.
        {intervals.some(row => row.length == null) && ' A dash means duration is unavailable.'}
        {team.peakConcurrentAttempts != null && ' Peak overlap of ' + team.peakConcurrentAttempts + '.'}
      </small>
      <ol className="team-detail__list">
        {intervals.map(row => (
          <li key={row.label}>
            <div className="team-detail__budget">
              {row.open ? (
                <Button
                  className="team-detail__timeline-link"
                  data-team-link={'timeline/' + row.label}
                  aria-label={'Inspect ' + row.label}
                  onClick={row.open}
                  endIcon={<ArrowForwardIcon />}
                >
                  {row.label}
                </Button>
              ) : <span>{row.label}</span>}
              <span>
                {row.length == null && row.status.replaceAll('_', ' ') + ' · '}
                {Number.isFinite(row.start) && '+' + duration(row.start - begin) + ' · '}{duration(row.length)}
              </span>
            </div>
            {row.length != null && row.length > 0 && (
              <div className="team-detail__track" aria-hidden="true">
                <span style={{ marginInlineStart: 100 * (row.start - begin) / span + '%', width: 100 * row.length / span + '%' }} />
              </div>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

interface Props {
  readonly team: Team;
  readonly data: RunInspection;
  readonly inspectChild: Inspect;
}

export function TeamDetails({ team, data, inspectChild }: Props) {
  const tasks = teamRows(data, team);
  const rows = tasks.flatMap(task => task.rows);
  const partial = team.partial || data.tree?.partial !== false || rows.some(row => !row.node)
    || rows.length !== team.attempts || tasks.length !== team.tasks;
  const total = team.startedAt && elapsed(team.startedAt, team.finishedAt);

  return (
    <details open className="team-detail" data-team-section="overview">
      <summary>Agent team · {team.status} <ExpandMoreIcon /></summary>
      <small>
        {team.accepted} of {team.tasks} {team.tasks === 1 ? 'task' : 'tasks'} accepted · {team.attempts} {team.attempts === 1 ? 'attempt' : 'attempts'}
        {typeof total === 'number' && ' · ' + duration(total)}
      </small>
      {partial && <p className="run-inspector__notice">Some team records are unavailable. Totals may be incomplete.</p>}
      {['active', 'sealed'].includes(team.status) && <small>Team in progress. Refresh for the latest usage.</small>}
      <div className="team-detail__tasks">
        {tasks.map(task => (
          <details key={task.key} data-team-section={'task/' + task.key}>
            <TaskHeading task={task} />
            {task.dependsOn.length > 0 && <small>Depends on {task.dependsOn.join(', ')}</small>}
            {task.dependencyWaitMs != null && <small>Prerequisites · {duration(task.dependencyWaitMs)}</small>}
            {!task.attempts.length && <small>No attempts yet</small>}
            {task.rows.length > 1 && <small>Task total · {combinedUsage(task.rows)}</small>}
            <ReviewHistory task={task} />
            <ol className="team-detail__list">
              {task.rows.map(row => (
                <AttemptDetails key={row.attempt.attempt} row={row} inspect={inspectChild} />
              ))}
            </ol>
          </details>
        ))}
      </div>
      <Timeline team={team} rows={rows} inspect={inspectChild} />
      <UsageRows team={team} data={data} rows={rows} />
      <PeerHistory team={team} rows={rows} />
    </details>
  );
}
