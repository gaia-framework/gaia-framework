import { useEffect, useId, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import type { TeamBoard, TeamPresetSpec, TeamTaskSpec, TeamRequirements, TeamStrategy } from '@gaia-framework/browser-sdk';
import type { SubmitTeamCommand } from './TeamTaskEditor';

export const strategies = {
  lead: ['Lead managed', 'The lead assigns and reviews each task.'],
  hybrid: ['Hybrid', 'Start eligible tasks together. The lead reviews their results.'],
  automatic: ['Automatic', 'Schedule ready work and verify exact answers you specify. Other results need review.'],
  supervised: ['Human supervised', 'You assign each task and decide whether to accept it.'],
} as const;

export function Strategy({ value, change }: Readonly<{ value: TeamStrategy; change: (strategy: TeamStrategy) => void }>) {
  const id = useId();
  return <Form.Group controlId={id}>
    <Form.Label>Execution strategy</Form.Label>
    <Form.Select value={value} onChange={event => change(event.target.value as TeamStrategy)}>
      {Object.entries(strategies).map(([key, [name]]) => <option key={key} value={key}>{name}</option>)}
    </Form.Select>
    <Form.Text>{strategies[value][1]}</Form.Text>
  </Form.Group>;
}

export function taskRequirements(task?: TeamRequirements): TeamRequirements {
  if (!task) return {};
  const { requiredFindings, requiredArtifacts, independentReview, resources, readResources, maxAttempts, maxRequests, resultSchema, expectedResult } = task;
  return { requiredFindings, requiredArtifacts, independentReview, resources, readResources, maxAttempts, maxRequests, resultSchema, expectedResult };
}

const fields = [
  ['requiredFindings', 'Required findings', 4],
  ['requiredArtifacts', 'Required artifacts', 4],
  ['resources', 'Exclusive resources', 8],
  ['readResources', 'Shared read access', 8],
] as const;

const keyPattern = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

type TaskLink = Pick<TeamTaskSpec, 'key' | 'role' | 'dependsOn'>;

// A task cannot depend on a task that already depends on it, even indirectly.
export function downstream(tasks: TaskLink[] = [], key: string) {
  const visited = new Set([key]);
  for (const parent of visited) {
    for (const task of tasks) if (task.dependsOn.includes(parent)) visited.add(task.key);
  }
  return visited;
}

export function requirementProblem(task: TeamRequirements & Partial<TaskLink>, tasks: TaskLink[] = [], limits?: TeamBoard['limits']) {
  if (task.independentReview && tasks.some(t => t.role === task.role && task.dependsOn?.includes(t.key)))
    return 'Choose a different role from the tasks being reviewed.';
  if (limits?.maxAttempts && task.maxAttempts && task.maxAttempts > limits.maxAttempts)
    return 'This server allows up to ' + limits.maxAttempts + ' attempts.';
  if (task.maxRequests != null && (task.maxRequests > 1000 || task.maxRequests < 1 || !Number.isInteger(task.maxRequests)))
    return 'Use 1 to 1,000 model calls per attempt.';
  if (task.maxAttempts != null && (task.maxAttempts > 64 || task.maxAttempts < 1 || !Number.isInteger(task.maxAttempts)))
    return 'Use an attempt limit from 1 to 64.';
  if (task.independentReview && !task.dependsOn?.length) return 'Select a prerequisite for independent review.';
  const duplicate = task.readResources?.find(key => task.resources?.includes(key));
  if (duplicate) return 'Choose either shared or exclusive access for “' + duplicate + '”.';
  for (const [field, label, limit] of fields) {
    const keys = task[field] ?? [];
    if (keys.length > limit) return label + ' · Enter up to ' + limit + ' keys.';
    if (keys.length !== new Set(keys).size) return label + ' · Remove duplicate keys.';
    if (keys.some(key => !keyPattern.test(key))) return label + ' · Start each key with a letter and use up to 48 letters, digits, underscores or hyphens.';
  }
  return undefined;
}

type ResultSchema = NonNullable<TeamRequirements['resultSchema']>;
type FieldType = ResultSchema['properties'][string]['type'];

function ResultFields({ schema, change }: Readonly<{ schema?: ResultSchema; change: (value?: ResultSchema) => void }>) {
  const [name, setName] = useState('');
  const [type, setType] = useState<FieldType>('string');
  const props = schema?.properties ?? {};
  const required = schema?.required ?? [];
  const valid = keyPattern.test(name) && !['constructor', 'prototype'].includes(name) && !Object.hasOwn(props, name);
  return <fieldset className="team-fields">
    <legend className="fs-6 mb-0">JSON result fields</legend>
    {Object.entries(props).map(([key, field]) => <div key={key} className="team-line">
      <Form.Check label={key + ' · ' + field.type + ' · required'} checked={required.includes(key)}
        onChange={e => change({ type: 'object', properties: props, required: e.target.checked ? [...required, key] : required.filter(k => k !== key) })} />
      <Button size="sm" variant="outline-secondary" aria-label={'Remove ' + key} onClick={() => {
        const next = { ...props };
        delete next[key];
        change(Object.keys(next).length ? { type: 'object', properties: next, required: required.filter(k => k !== key) } : undefined);
      }}>Remove</Button>
    </div>)}
    {Object.keys(props).length < 12 && <div className="team-line">
      <Form.Control aria-label="Field name" placeholder="Field name" value={name} maxLength={48} isInvalid={!!name && !valid}
        onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} onChange={e => setName(e.target.value)} />
      <Form.Select aria-label="Field type" value={type} onChange={e => setType(e.target.value as FieldType)}>
        {['string', 'integer', 'number', 'boolean'].map(item => <option key={item}>{item}</option>)}
      </Form.Select>
      <Button size="sm" variant="outline-secondary" disabled={!valid} onClick={() => {
        change({ type: 'object', properties: { ...props, [name]: { type } }, required: [...required, name] });
        setName('');
      }}>Add field</Button>
    </div>}
  </fieldset>;
}

export function Requirements({ value, update, frozen, continuity }: Readonly<{
  continuity?: boolean;
  value: TeamRequirements; update: (input: TeamRequirements) => void; frozen?: boolean;
}>) {
  const id = useId();
  return <details className="team-record">
    <summary>Evidence and limits</summary>
    <p className="team-muted mt-2">Separate keys with commas. Start each with a letter. {continuity ? 'Shared readers can work together. An exclusive claim waits for everyone else using that key across your runs. Choose only one access type per key.' : 'Tasks sharing a resource key run one at a time.'}</p>
    {fields.filter(([key]) => key !== 'readResources' || continuity).map(([field, label, count]) => <Form.Group className="mb-2" key={field} controlId={id + field}>
      <Form.Label>{label} · up to {count}</Form.Label>
      <Form.Control size="sm" defaultValue={value[field]?.join(', ')} isInvalid={(value[field]?.length ?? 0) > count ||
        !!value[field]?.some((key, i, all) => !keyPattern.test(key) || i !== all.indexOf(key))} onChange={event => {
        const keys = event.target.value.split(',').map(item => item.trim()).filter(Boolean);
        update({ ...value, [field]: keys.length ? keys : undefined });
      }} />
    </Form.Group>)}
    <Form.Group controlId={id + 'limit'}>
      <Form.Label>Attempt limit</Form.Label>
      <Form.Control type="number" min={1} max={64} disabled={frozen} placeholder="Use team limit"
        value={value.maxAttempts ?? ''} onChange={event => update({ ...value, maxAttempts: Number(event.target.value) || undefined })} />
    </Form.Group>
    <Form.Group className="mt-2" controlId={id + 'calls'}>
      <Form.Label>Model calls per attempt</Form.Label>
      <Form.Control type="number" min={1} max={1000} disabled={frozen} placeholder="Use shared budget"
        value={value.maxRequests ?? ''} onChange={event => update({ ...value, maxRequests: Number(event.target.value) || undefined })} />
    </Form.Group>
    <Form.Check id={id + 'independent'} className="mt-2" label="Require a different worker from each prerequisite"
      checked={!!value.independentReview} onChange={event => update({ ...value, independentReview: event.target.checked })} />
    {!value.expectedResult && <ResultFields schema={value.resultSchema} change={resultSchema => update({ ...value, resultSchema })} />}
    {!value.resultSchema && <Form.Group controlId={id + 'expected'} className="mt-2">
      <Form.Label>Required exact answer</Form.Label>
      <Form.Control maxLength={2000} placeholder="Optional" value={value.expectedResult ?? ''}
        onChange={event => update({ ...value, expectedResult: event.target.value || undefined })} />
      <Form.Text>Automatic review accepts matching text alone when no other evidence is required.</Form.Text>
    </Form.Group>}
  </details>;
}

type Options = Omit<TeamPresetSpec, 'roles' | 'name'>;

export function TemplateOptions({ options, roles, update, limit, continuity, keyDrafts, onKeyDrafts, limits, messaging }: Readonly<{
  limits?: TeamBoard['limits']; messaging: boolean;
  keyDrafts: Map<string, string>; onKeyDrafts: (drafts: Map<string, string>) => void;
  continuity?: boolean;
  options: Options; roles: TeamPresetSpec['roles']; limit: number; update: (options: Options) => void;
}>) {
  const id = useId();
  const tasks = options.tasks ?? [];
  const atLimit = tasks.reduce((count, task) => count + task.dependsOn.length, 0) >= (limits?.maxDependencies ?? 256);
  const [newKey, setNewKey] = useState('');
  const setTasks = (items: TeamTaskSpec[]) => update({ ...options, tasks: items.length ? items : undefined });
  useEffect(() => {
    if (newKey) document.getElementById(id + '-key-' + newKey)?.focus();
  }, [id, newKey]);
  const editKey = (key: string, draft: string) => {
    const next = new Map(keyDrafts);
    if (key === draft) next.delete(key);
    else next.set(key, draft);
    onKeyDrafts(next);
  };
  const rename = (previous: string, key: string) => setTasks(tasks.map(task => ({
    ...task, key: task.key === previous ? key : task.key,
    dependsOn: task.dependsOn.map(dependency => dependency === previous ? key : dependency),
  })));
  const add = () => {
    let number = tasks.length + 1;
    while (tasks.some(task => task.key === 'task' + number)) number++;
    setNewKey('task' + number);
    setTasks([...tasks, { key: 'task' + number, role: roles[0].key, instructions: '', acceptance: '', dependsOn: [] }]);
  };
  return <section className="mt-3 team-fields">
    <Strategy value={options.strategy ?? 'lead'} change={strategy => update({ ...options, strategy })} />
    <Form.Check id={id} label="Only allow saved roles" checked={!!options.strictRoles}
      onChange={event => update({ ...options, strictRoles: event.target.checked })} />
    <Form.Group controlId={id + 'goal'}>
      <Form.Label>Template objective</Form.Label>
      <Form.Control maxLength={2000} placeholder="What should this team accomplish?" value={options.objective ?? ''}
        onChange={event => update({ ...options, objective: event.target.value || undefined })} />
    </Form.Group>
    <div className="team-line"><strong>Task template</strong><small>{tasks.length} of {limit}</small></div>
    {!tasks.length && <small>Leave empty to let the lead plan each request.</small>}
    {tasks.map((item, index) => {
      const referencedBy = tasks.filter(other => other.dependsOn.includes(item.key));
      const issue = requirementProblem(item, tasks, limits);
      const excluded = downstream(tasks, item.key);
      const taskId = id + '-key-' + index;
      const patch = (next: Partial<TeamTaskSpec>) => setTasks(tasks.map(task => item === task ? { ...task, ...next } : task));
      return <details className="team-record" key={item.key} open={item.key === newKey || undefined}>
        <summary>{item.key} · {roles.find(role => role.key === item.role)?.name || 'Choose a role'}</summary>
        <div className="team-fields mt-2">
          <TaskKey key={item.key} id={id + '-key-' + item.key} value={item.key} tasks={tasks}
            draft={keyDrafts.get(item.key) ?? item.key} edit={draft => editKey(item.key, draft)}
            rename={key => { editKey(item.key, item.key); rename(item.key, key); setNewKey(key); }} />
          <Form.Label className="mb-0" htmlFor={taskId + '-role'}>Assigned role</Form.Label>
          <Form.Select id={taskId + '-role'} aria-label={'Role for ' + item.key} value={item.role} onChange={event => patch({ role: event.target.value })}>
            {!roles.some(role => role.key === item.role) && <option value={item.role} disabled>Choose a role</option>}
            {roles.map(role => <option key={role.key} value={role.key}>{role.name || role.key}</option>)}
          </Form.Select>
          <Form.Label className="mb-0" htmlFor={taskId + '-instructions'}>Instructions</Form.Label>
          <Form.Control id={taskId + '-instructions'} as="textarea" rows={3} aria-label="Instructions" maxLength={12000} placeholder="Instructions" value={item.instructions}
            onChange={event => patch({ instructions: event.target.value })} />
          <Form.Label className="mb-0" htmlFor={taskId + '-acceptance'}>Acceptance criteria</Form.Label>
          <Form.Control id={taskId + '-acceptance'} as="textarea" rows={2} aria-label="Acceptance criteria" maxLength={2000} placeholder="Acceptance criteria"
            value={item.acceptance} onChange={event => patch({ acceptance: event.target.value })} />
          {tasks.length > 1 && <fieldset>
            <legend className="fs-6 mb-1">Require accepted results from</legend>
            {tasks.map((other, pos) => {
              if (item === other) return null;
              const selected = item.dependsOn.includes(other.key);
              const reason = excluded.has(other.key) ? 'Depends on this task' : atLimit ? 'Dependency limit reached' : '';
              const role = roles.find(role => role.key === other.role)?.name || other.role;
              return <Form.Check id={taskId + '-dep-' + pos} key={other.key}
                label={other.key + ' · ' + role + (!selected && reason ? ' · ' + reason : '')}
                checked={selected} disabled={!selected && !!reason}
                onChange={event => patch({ dependsOn: event.target.checked ? [...item.dependsOn, other.key] : item.dependsOn.filter(key => key !== other.key) })} />;
            })}
          </fieldset>}
          {!messaging && <small>Peer messaging is disabled on this server.</small>}
          <Form.Check id={taskId + '-notes'} disabled={!messaging && !item.allowMessages} label="Allow peer messages" checked={!!item.allowMessages}
            onChange={event => patch({ allowMessages: event.target.checked })} />
          <Requirements continuity={continuity} value={item} update={patch} />
          {issue && <p className="text-danger" role="alert">{issue}</p>}
          {referencedBy.length > 0 && <small>Remove this prerequisite from {referencedBy.map(other => other.key).join(', ')} before deleting the task.</small>}
          <Button variant="outline-danger" size="sm" disabled={!!referencedBy.length}
            onClick={() => { editKey(item.key, item.key); setTasks(tasks.filter(task => task !== item)); }}>Remove task</Button>
        </div>
      </details>;
    })}
    <Button variant="outline-secondary" size="sm" disabled={tasks.length >= limit} onClick={add}>Add template task</Button>
  </section>;
}

function TaskKey({ id, value, tasks, rename, draft, edit }: Readonly<{
  draft: string; edit: (draft: string) => void;
  id: string; value: string; tasks: TeamTaskSpec[]; rename: (key: string) => void;
}>) {

  const used = draft !== value && tasks.some(task => task.key === draft);
  const valid = keyPattern.test(draft) && !used;
  return <Form.Group controlId={id}>
    <Form.Label>Task key</Form.Label>
    <div className="team-line">
      <Form.Control autoComplete="off" maxLength={48} value={draft} isInvalid={!valid} onChange={event => edit(event.target.value)} />
      {draft !== value && <>
        <Button size="sm" variant="outline-secondary" disabled={!valid} onClick={() => rename(draft)}>Rename</Button>
        <Button size="sm" variant="link" onClick={() => edit(value)}>Reset</Button>
      </>}
    </div>
    {valid && draft !== value && <small>Dependencies update automatically. Check any mentions of the old key in instructions.</small>}
    {!valid && <small role="alert">{used ? 'That task key is already in use.' : 'Start with a letter. Use letters, numbers, underscores or hyphens.'}</small>}
  </Form.Group>;
}

export function Workspace({ board }: Readonly<{ board: TeamBoard }>) {
  const files = board.artifacts ?? [];
  const findings = board.tasks.flatMap(task => task.state === 'accepted'
    ? task.findings?.map(finding => ({ ...finding, taskKey: task.key })) ?? [] : []);
  if (!files.length && !board.knowledge?.length && !findings.length) return <p className="team-muted">Deliverables published by workers will appear here.</p>;
  return <div className="team-fields">
    {!!findings.length && <section className="team-card">
      <h3>Accepted findings</h3>
      {findings.map(item => <details key={item.taskKey + ':' + item.key}>
        <summary>{item.taskKey} · {item.key}</summary>
        <p>{item.text}</p>
        {item.artifactVersions?.map(pin => <div key={pin.key} className="team-muted">{pin.key} · v{pin.version}</div>)}
        {item.mediaIds?.map((mediaId, index) => <a key={mediaId} className="team-open d-block"
          href={'/library?media=' + encodeURIComponent(mediaId)} target="_blank" rel="noopener noreferrer">
          Open evidence {index + 1} in Media Library ↗
        </a>)}
      </details>)}
    </section>}
    {!!board.knowledge?.length && <section className="team-card">
      <h3>Project knowledge</h3>
      <p className="team-muted">Accepted in earlier runs of this team. Check that these findings still apply.</p>
      {board.knowledge.map(item => <details key={item.taskKey + ':' + item.key}>
        <summary>{item.taskKey} · {item.key}</summary>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.text}</p>
        {item.artifacts.map(file => <details key={file.key}>
          <summary>{file.title} · v{file.version}</summary>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{file.text}</p>
        </details>)}
        <small className="team-muted">Source run · {item.rootRunId}</small>
      </details>)}
    </section>}
    {[...new Set(files.map(file => file.key))].map(key => {
    const versions = files.filter(file => file.key === key).reverse();
    return <section className="team-card" key={key}>
      <h3>{versions[0].title}</h3>
      {versions.map((file, index) => {
        const attempt = board.tasks.find(task => task.key === file.taskKey)?.attempts
          .find(item => item.childRunId === file.childRunId);
        return <details key={file.version} open={index === 0}>
        <summary>{file.taskKey} · {key} · v{file.version}</summary>
        {attempt && <small className="team-muted">Attempt {attempt.attempt}{attempt.revision && ' · Task revision ' + attempt.revision}</small>}
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{file.text}</p>
        <time className="d-block" dateTime={file.createdAt}>{new Date(file.createdAt).toLocaleString()}</time>
        {file.mediaIds.map((mediaId, i) => <a className="team-open d-block" key={mediaId}
          href={'/library?media=' + encodeURIComponent(mediaId)} target="_blank" rel="noopener noreferrer">
          Open attachment {i + 1} in Media Library ↗
        </a>)}
        </details>;
      })}
    </section>;
  })}</div>;
}

export function BoardOptions({ board, submit }: Readonly<{ board: TeamBoard; submit: SubmitTeamCommand }>) {
  const [draft, change] = useState<TeamStrategy>();
  const value = board.strategy ?? 'lead';
  if (board.status !== 'active') return <p className="team-muted">{strategies[value][0]}</p>;
  return <details className="team-card">
    <summary>Execution · {strategies[value][0]}</summary>
    <Strategy value={draft ?? value} change={change} />
    {draft && draft !== value && <Button className="mt-2" size="sm" onClick={() =>
      void submit({ kind: 'edit', body: { expectedRevision: board.revision, strategy: draft } })}>Apply strategy</Button>}
  </details>;
}
