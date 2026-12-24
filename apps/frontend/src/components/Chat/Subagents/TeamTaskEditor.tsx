import type { TeamRequirements, TeamStrategy } from '@gaia-framework/browser-sdk';
import { requirementProblem, downstream, taskRequirements, Strategy, Requirements } from './TeamCoordination';
import { useEffect, useId, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import type { SubagentDto, TeamBoard, TeamRole, TeamTask, TeamTaskSpec } from '@gaia-framework/browser-sdk';
import type { BoardCommand } from '../../../services/AgentTeamsService';

import { useServices } from '../../../hooks/useServices';

export type SubmitTeamCommand = (command: BoardCommand) => Promise<boolean>;

function nextKey(existing: { key: string }[], prefix: string) {
  let index = 1;
  while (existing.some(item => item.key === prefix + index)) index++;
  return prefix + index;
}

type Props = {
  board?: TeamBoard;
  task?: TeamTask;
  worker?: SubagentDto;
  messaging: boolean;
  submit: SubmitTeamCommand;
  onClose: () => void;
};

export function TeamTaskEditor({ board, task, worker, messaging, submit, onClose }: Props) {
  const id = useId();
  const { subagentsService, assistantService } = useServices();
  const [specialist, setSpecialist] = useState('');
  const [assistants, setAssistants] = useState<Array<{ id: string; name: string }>>([]);
  const [lookupFailed, setLookupFailed] = useState(false);
  const [continuity, setContinuity] = useState((board?.coordinationVersion ?? 0) >= 2);
  const [advanced, setAdvanced] = useState(!!board?.strategy);
  const [strategy, setStrategy] = useState<TeamStrategy>('lead');
  const [requirements, setRequirements] = useState<TeamRequirements>(() => taskRequirements(task));
  const [canMessage, setCanMessage] = useState(messaging);
  useEffect(() => {
    if (board || !subagentsService.teams?.client) return;
    const controller = new AbortController();
    void subagentsService.teams.client.capabilities({ signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) { setAdvanced(!!result.coordinationVersion); setContinuity((result.coordinationVersion ?? 0) >= 2); setCanMessage(result.enabled && result.messaging); }
    }).catch(() => { /* Keep messaging off if this server cannot report its policy. */ });
    return () => controller.abort();
  }, [board, subagentsService]);
  const [revision, setRevision] = useState(board?.revision);
  const [initialTaskRevision] = useState(task?.revision);
  const [objective, setObjective] = useState('');
  const [instructions, setInstructions] = useState(task?.instructions ?? '');
  const [acceptance, setAcceptance] = useState(task?.acceptance ?? '');
  const [dependencies, setDependencies] = useState(task?.dependsOn ?? []);
  const [messages, setMessages] = useState(!!task?.allowMessages);
  const roles = board?.roles ?? [];
  const workerRole = worker && roles.find(role => role.subagentId === worker.id);
  const [roleKey, setRoleKey] = useState(worker ? workerRole?.key ?? '' : task?.role ?? '');
  const [roleName, setRoleName] = useState(worker?.name ?? '');
  const key = task?.key ?? nextKey(board?.tasks ?? [], 'T');
  useEffect(() => {
    if (worker || roleKey || !assistantService) return;
    let active = true;
    void assistantService.getAssistants().then(page => {
      if (active) setAssistants(page.assistants);
    }).catch(() => { if (active) setLookupFailed(true); });
    return () => { active = false; };
  }, [assistantService, roleKey, worker]);
  const excluded = downstream(board?.tasks, key);
  const used = board?.tasks.reduce((total, t) => total + (t.key === key ? 0 : t.dependsOn.length), 0) ?? 0;
  const limit = Math.min(64, (board?.limits?.maxDependencies ?? 256) - used);
  const canAddRole = !board?.strictRoles && roles.length < (board?.limits?.maxTasks ?? 64);
  const stale = revision !== board?.revision;
  const invalidDependencies = dependencies.length > limit || dependencies.some(dependency =>
    excluded.has(dependency) || !board?.tasks.some(item => item.key === dependency && item.state !== 'abandoned'));
  const problem = requirementProblem({ ...requirements, dependsOn: dependencies, role: roleKey }, board?.tasks, board?.limits);
  const valid = !problem && !invalidDependencies && (board || objective.trim()) && (roleKey || (canAddRole && roleName.trim())) && instructions.trim() && acceptance.trim();
  const save = async () => {
    if (!valid || stale) return;
    const role: TeamRole = {
      key: nextKey(roles, 'manual'), name: roleName.trim(),
      ...(specialist && { assistantId: specialist }),
      ...(worker && { subagentId: worker.id, assistantId: worker.assistantId ?? undefined }),
    };
    const spec: TeamTaskSpec = {
      ...requirements, key, role: roleKey || role.key, instructions: instructions.trim(), acceptance: acceptance.trim(),
      dependsOn: dependencies, ...(messages && { allowMessages: true }),
    };
    const accepted = await submit(board
      ? { kind: 'edit', body: { expectedRevision: board.revision, tasks: [spec], ...(!roleKey && { roles: [role] }) } }
      : { kind: 'create', body: { ...(advanced && { strategy }), objective: objective.trim(), roles: [role], tasks: [spec] } });
    if (accepted) onClose();
  };

  const toggleDependency = (dependency: string) => setDependencies(current => current.includes(dependency)
    ? current.filter(item => item !== dependency) : [...current, dependency]);

  return <section className="team-card team-fields" aria-label="Task editor">
    <strong>{task ? 'Edit task' : 'Add task'} · {key}</strong>
    {!board && <Form.Group controlId={id + '-goal'}>
      <Form.Label>Plan objective</Form.Label>
      <Form.Control size="sm" maxLength={2000} value={objective} onChange={event => setObjective(event.target.value)} />
    </Form.Group>}
    {worker && <p>Follow up with {worker.name || 'the selected worker'} using their existing context.</p>}
    {!!roles.length && !worker && <Form.Group controlId={id + '-role'}>
      <Form.Label>Assign to</Form.Label>
      <Form.Select size="sm" value={roleKey} onChange={event => setRoleKey(event.target.value)}>
        {roles.map(role => <option key={role.key} value={role.key}>{role.name} · {role.subagentId ? 'retained worker' : 'new worker'}</option>)}
        <option value="" disabled={!canAddRole}>{canAddRole ? 'New role with a fresh worker' : 'Choose an existing role'}</option>
      </Form.Select>
    </Form.Group>}
    {!roleKey && !canAddRole && <p className="team-needs">This plan is at its role limit.</p>}
    {!roleKey && canAddRole && <Form.Group controlId={id + '-role-name'}>
      <Form.Label>Role name</Form.Label>
      <Form.Control size="sm" value={roleName} maxLength={80} onChange={event => setRoleName(event.target.value)} />
    </Form.Group>}
    {!roleKey && !worker && canAddRole && !!assistants.length && <Form.Group controlId={id + '-specialist'}>
      <Form.Label>Assistant</Form.Label>
      <Form.Select value={specialist} onChange={event => setSpecialist(event.target.value)}>
        <option value="">Use chat settings</option>
        {assistants.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </Form.Select>
    </Form.Group>}
    {!roleKey && lookupFailed && <p className="team-muted">Couldn’t load Assistants. New workers use chat settings.</p>}
    <Form.Group controlId={id + '-instructions'}>
      <Form.Label>Instructions</Form.Label>
      <Form.Control size="sm" as="textarea" rows={3} maxLength={12000} value={instructions} onChange={event => setInstructions(event.target.value)} />
    </Form.Group>
    <Form.Group controlId={id + '-acceptance'}>
      <Form.Label>What would count as success?</Form.Label>
      <Form.Control size="sm" as="textarea" rows={2} maxLength={2000} value={acceptance} onChange={event => setAcceptance(event.target.value)} />
    </Form.Group>
    {board?.tasks.some(item => item.key !== key) && <fieldset>
      <legend className="fs-6">Require accepted results from</legend>
      <p className="team-muted">Choose any prerequisites. Leave all clear to work independently.</p>
      {board.tasks.filter(item => item.key !== key).map(item => {
        const selected = dependencies.includes(item.key);
        const reason = excluded.has(item.key) ? 'Depends on this task' : item.state === 'abandoned' ? 'Abandoned' : '';
        return <div key={item.key} className="team-dependency">
          <Form.Check id={id + '-needs-' + item.key}
            label={<><strong>{item.key}</strong> · {item.instructions.length > 120 ? item.instructions.slice(0, 117) + '…' : item.instructions}
              <span className="d-block team-muted">{reason || item.state}</span></>}
            checked={selected} disabled={!selected && (!!reason || dependencies.length >= limit)}
            onChange={() => toggleDependency(item.key)} />
          {item.instructions.length > 120 && <details><summary>Full instructions</summary>{item.instructions}</details>}
        </div>;
      })}
      {dependencies.length >= limit && <p className="team-muted">Dependency limit reached.</p>}
    </fieldset>}
    {advanced && !board && <Strategy value={strategy} change={setStrategy} />}
    {advanced && <Requirements continuity={continuity} value={requirements} update={setRequirements} frozen={!!task?.attempts.length} />}
    {(canMessage || messages) && <div>
      <Form.Check type="switch" id={id + '-notes'} label="Allow peer messages"
        checked={messages} onChange={event => setMessages(event.target.checked)} />
      <p className="team-muted">Both tasks must allow messages and be running at the same time. See Activity for delivery.</p>
    </div>}
    <p className="team-muted">Once ready, this task can be assigned by you or the lead. Assignment may increase model usage.</p>
    {problem && <p role="alert">{problem}</p>}
    {invalidDependencies && <p role="alert">Remove unavailable prerequisites or reduce the number of dependencies.</p>}
    {stale && <div role="alert" className="team-needs">
      {initialTaskRevision === task?.revision ? <>
        The plan changed. Check the updated roles and prerequisites before saving.
        <button type="button" className="team-open d-block" onClick={() => setRevision(board?.revision)}>Keep draft with updated plan</button>
      </> : 'Another reviewer changed this task. Reopen it to review the latest version.'}
    </div>}
    <div className="team-actions">
      <Button size="sm" disabled={stale || !valid} onClick={() => void save()}>{task ? 'Save task' : 'Add to plan'}</Button>
      <Button size="sm" variant="outline-secondary" onClick={onClose}>Cancel</Button>
    </div>
  </section>;
}
