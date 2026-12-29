import { useId, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import type { SubagentDto, TeamBoard, TeamDecision, TeamInput, TeamTask } from '@gaia-framework/browser-sdk';
import { emptyFinding, FindingEditor, prepareFindings } from './TeamFindings';
import { useRunInspection } from '../Runs/RunInspectionHost';
import { TeamTaskEditor, type SubmitTeamCommand } from './TeamTaskEditor';

export type OpenAssignment = (workerId: string, childRunId: string) => void;

type TaskProps = {
  board: TeamBoard;
  task: TeamTask;
  workers: SubagentDto[];
  submit: SubmitTeamCommand;
  inspect: OpenAssignment;
  anchor: string;
};

const stateText = {
  waiting: 'Waiting', ready: 'Ready', assigned: 'Assigned', review: 'Needs review',
  blocked: 'Blocked', accepted: 'Accepted', abandoned: 'Abandoned', cancelled: 'Cancelled',
};

export function TeamTaskCard({ board, task, workers, submit, inspect, anchor }: Readonly<TaskProps>) {
  const [editing, setEditing] = useState(false);
  const role = board.roles.find(item => item.key === task.role);
  const attempt = task.attempts.at(-1);
  const worker = workers.find(item => item.id === (attempt?.subagentId ?? role?.subagentId));
  const required = task.dependsOn.map(key => board.tasks.find(item => item.key === key));
  const pending = required.filter(item => item?.state !== 'accepted');
  const mutable = board.status === 'active';
  const editable = mutable && ['waiting', 'ready', 'blocked'].includes(task.state);
  const reviewable = mutable && (editable || task.state === 'review');
  const canAssign = task.attempts.length < (task.maxAttempts ?? board.limits?.maxAttempts ?? Infinity);
  const current = attempt && worker && worker.currentRunId === attempt.childRunId;
  const needsApproval = current && worker.currentRunStatusDetail === 'waiting_for_approval';
  const liveStatus = current ? worker.currentRunStatus : undefined;
  const state = task.state === 'assigned' ? (liveStatus || attempt?.status || 'assigned').replaceAll('_', ' ') : stateText[task.state];
  const inspection = useRunInspection();
  return <li className="team-card" tabIndex={-1} id={anchor + task.key}>
    <div className="team-line">
      <strong>{task.key} · {role?.name ?? task.role}</strong>
      <span className="team-tag" data-state={task.state}>{needsApproval ? 'Needs approval' : state}</span>
    </div>
    <p className="team-instruction">{task.instructions}</p>
    {pending.length > 0 && <p className="team-needs" aria-label="Outstanding dependencies">
      Waiting for {pending.map(item => item && item.key + ' (' + stateText[item.state] + ')').join(', ')}
    </p>}
    {current && worker.latestUpdate && <p className="team-muted">{worker.latestUpdate}</p>}
    {task.reason && <p className="team-reason">{task.reason}</p>}
    {attempt && <button type="button" className="team-open" onClick={() => inspect(attempt.subagentId, attempt.childRunId)}>
      {needsApproval ? 'Review tool request' : 'Open assignment'} · {worker?.name ?? role?.name} · Attempt {attempt.attempt}
    </button>}
    <details>
      <summary>Criteria and evidence</summary>
      <p>{task.acceptance}</p>
      {task.maxRequests && <p>Model calls per attempt · {task.maxRequests}</p>}
      {task.readResources?.length ? <p>Shared read access · {task.readResources.join(', ')}</p> : null}
      {task.resources?.length ? <p>Exclusive resources · {task.resources.join(', ')}</p> : null}
      {task.independentReview && <p>Independent reviewer required</p>}
      {task.expectedResult && <p>Exact answer · {task.expectedResult}</p>}
      {task.resultSchema && <ul aria-label="Result fields">{Object.entries(task.resultSchema.properties).map(([name, field]) =>
        <li key={name}>{name} · {field.type}{task.resultSchema?.required.includes(name) && ' · required'}</li>)}</ul>}
      {!!task.requiredFindings?.length && <p>Required findings · {task.requiredFindings.join(', ')}</p>}
      {!!task.requiredArtifacts?.length && <p>Required artifacts · {task.requiredArtifacts.join(', ')}</p>}
      {!!required.length && <p>Prerequisites · {task.dependsOn.join(', ')}</p>}
      {task.allowMessages && <p>Peer notes enabled</p>}
      {task.attempts.map(item => <section key={item.childRunId} className="team-record">
        <button className="team-open" type="button" onClick={() => inspect(item.subagentId, item.childRunId)}>
          Attempt {item.attempt} · {item.status.replaceAll('_', ' ')}
        </button>
        <button className="team-open ms-2" type="button" onClick={() => inspection.inspect(item.childRunId)}>Inspect run</button>
        {item.model && <p className="team-muted">{item.model}{item.fallbackReason &&
          ' · Backup used after ' + item.fallbackReason.replaceAll('_', ' ')}</p>}
        {item.instructions && item.instructions !== task.instructions && <p>{item.instructions}</p>}
        {item.acceptance && item.acceptance !== task.acceptance && <p>Original criteria · {item.acceptance}</p>}
        {item.inputs.map(input => <p key={JSON.stringify(input)}>Used {input.taskKey} · {input.findingKey} · Revision {input.revision}</p>)}
        {item.result && <p>{item.result}</p>}
        {item.decision && <p>{item.decision} · {item.reason}</p>}
      </section>)}
      {task.findings?.map(finding => <div key={finding.key} className="team-record">
        <strong>{finding.key} · Revision {task.revision}</strong>
        <p>{finding.text}</p>
        {finding.artifactVersions?.map(ref => <p key={ref.key}>Artifact · {ref.key} v{ref.version}</p>)}
        {finding.mediaIds?.map(id => <p key={id}>Media · {id}</p>)}
      </div>)}
      {!attempt && <p className="team-muted">No attempts yet.</p>}
    </details>
    {inspection.dialog}
    {mutable && task.state === 'ready' && role && (canAssign
      ? <Assignment key={task.revision + '-' + role.bindingRevision} task={task} board={board} submit={submit} />
      : <p role="status">Attempt limit reached.</p>)}
    {reviewable && <Decision board={board} anchor={anchor} key={task.revision} task={task} canRetry={canAssign} submit={submit} />}
    {editable && (editing
      ? <TeamTaskEditor board={board} task={task} messaging={!!board.limits?.messaging} submit={submit} onClose={() => setEditing(false)} />
      : <button className="team-open" type="button" onClick={() => setEditing(true)}>Edit task</button>)}
  </li>;
}

function Assignment({ board, task, submit }: Readonly<Pick<TaskProps, 'board' | 'task' | 'submit'>>) {
  const id = useId();
  const [selected, setSelected] = useState<TeamInput[]>([]);
  const role = board.roles.find(item => item.key === task.role)!;
  const sources = board.tasks.filter(item => task.dependsOn.includes(item.key) && item.state === 'accepted')
    .flatMap(item => (item.findings ?? []).map(finding => ({
      input: { taskKey: item.key, revision: item.revision, findingKey: finding.key }, text: finding.text, files: (finding.mediaIds?.length ?? 0) + (finding.artifactVersions?.length ?? 0),
    })));
  const assign = () => submit({ kind: 'assign', task: task.key, body: {
    expectedTaskRevision: task.revision, expectedBindingRevision: role.bindingRevision ?? 1, inputs: selected,
  } });
  return <details>
    <summary>Assign task</summary>
    <p>{role.subagentId ? 'Reuse the retained worker for ' : 'Start a fresh worker for '}{role.name}. This uses the parent Run’s budget.</p>
    {sources.length > 0 && <fieldset>
      <legend className="fs-6">Findings to share</legend>
      <p className="team-muted">Select up to eight findings. Only selected evidence goes to this worker.</p>
      {sources.map(({ input, text, files }, index) => {
        const matches = (item: TeamInput) => item.taskKey === input.taskKey && item.findingKey === input.findingKey;
        const checked = selected.some(matches);
        return <Form.Check key={JSON.stringify(input)} id={id + '-input-' + index} checked={checked} disabled={!checked && selected.length >= 8}
          label={input.taskKey + ' · ' + input.findingKey + ' · ' + text + (files ? ' · ' + files + ' attachments' : '')}
          onChange={() => setSelected(checked ? selected.filter(item => !matches(item)) : [...selected, input])} />;
      })}
    </fieldset>}
    <Button size="sm" onClick={() => void assign()}>Assign to {role.name}</Button>
  </details>;
}

function Decision({ board, task, submit, canRetry, anchor }: Pick<TaskProps, 'board' | 'task' | 'submit' | 'anchor'> & { canRetry: boolean }) {
  const id = useId();
  const attempt = task.attempts.at(-1);
  const [decision, setDecision] = useState<TeamDecision['decision']>();
  const [reason, setReason] = useState('');
  const [instructions, setInstructions] = useState('');
  const [findings, setFindings] = useState(() => task.requiredFindings?.length
    ? task.requiredFindings.map(key => ({ ...emptyFinding(), key })) : [emptyFinding()]);
  const artifacts = [...new Set(board.artifacts?.filter(item => item.childRunId === attempt?.childRunId).map(item => item.key))];
  const accept = task.state === 'review' && attempt?.status === 'completed';
  const preview = prepareFindings(findings);
  const missing = [
    ...task.requiredFindings?.filter(key => !preview.findings?.some(item => item.key === key)) ?? [],
    ...task.requiredArtifacts?.filter(key => !preview.findings?.some(item => item.artifactKeys?.includes(key))) ?? [],
  ];
  const invalid = decision === 'accept' && (!!preview.error || missing.length > 0);
  const save = () => {
    if (!decision || !reason.trim() || invalid) return;
    const fields = {
      expectedTaskRevision: task.revision, decision, reason: reason.trim(),
      ...(decision === 'accept' && { findings: preview.findings }),
      ...(decision === 'revise' && instructions.trim() && { instructions: instructions.trim() }),
    };
    const body: TeamDecision = attempt ? { ...fields, childRunId: attempt.childRunId, attempt: attempt.attempt } : fields;
    return submit({ kind: 'decide', task: task.key, body });
  };
  return <details id={accept && attempt ? anchor + '-review-' + attempt.childRunId : undefined}>
    <summary>{accept ? 'Review result' : 'Task options'}</summary>
    {accept && attempt?.resultTruncated && <p className="team-needs">Preview shortened. Open the assignment for the full result.</p>}
    {accept && <p>{attempt?.result || 'Open the assignment to verify the result against the criteria.'}</p>}
    <div className="team-fields">
      <Form.Select size="sm" value={decision ?? ''} aria-label={'Decision for ' + task.key}
        onChange={event => setDecision(event.target.value as TeamDecision['decision'])}>
        <option value="">Choose a decision</option>
        {accept && <option value="accept">Accept result</option>}
        {attempt && canRetry && <option value="revise">Request changes</option>}
        {task.state !== 'blocked' && <option value="block">Mark blocked</option>}
        <option value="abandon">Abandon task</option>
      </Form.Select>
      {decision && <Form.Group controlId={id + '-reason'}>
        <Form.Label>Reason for decision</Form.Label>
        <Form.Control size="sm" as="textarea" rows={2} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} />
      </Form.Group>}
      {decision === 'revise' && <Form.Group controlId={id + '-revision'}>
        <Form.Label>Revised instructions</Form.Label>
        <Form.Control size="sm" as="textarea" rows={3} maxLength={12000} value={instructions} placeholder={task.instructions}
          onChange={event => setInstructions(event.target.value)} />
      </Form.Group>}
      {decision === 'accept' && <>
        <p>Acceptance releases dependent work. Tool requests require a separate approval.</p>
        {findings.map((draft, index) => <FindingEditor required={!!task.requiredFindings?.includes(draft.key)} artifacts={artifacts} key={index} draft={draft} index={index}
          update={value => setFindings(findings.map((item, i) => i === index ? value : item))} />)}
        {findings.length < 4 && <Button variant="outline-secondary" size="sm" onClick={() => setFindings([...findings, emptyFinding()])}>Add finding</Button>}
        {!!missing.length && <p className="team-needs">Required evidence · {missing.join(', ')}</p>}
        {preview.error && <p role="alert" className="team-needs">{preview.error}</p>}
      </>}
      {decision === 'abandon' && <p>Dependent tasks will be blocked. The final response will identify this omission.</p>}
      {decision && <Button size="sm" disabled={!reason.trim() || invalid} variant={decision === 'abandon' ? 'danger' : 'primary'}
        onClick={() => void save()}>Record decision</Button>}
    </div>
  </details>;
}
