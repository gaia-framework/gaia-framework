import { ProjectsContext } from '../../../contexts/ProjectsContext';
import { type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import type { AgentTeamsCapabilities, DelegationSettings, TeamPreset, TeamPresetSpec, TeamRoleSpec } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import type { PresetCommand } from '../../../services/AgentTeamsService';

import { useTheme } from '../../../hooks/useTheme';
import './TeamSettings.css';
import useModels from '../../../hooks/useModels';
import { requirementProblem, strategies, TemplateOptions } from './TeamCoordination';

type Props = {
  children?: ReactNode;
  value: DelegationSettings;
  onChange: (value: DelegationSettings) => void;
  compact?: boolean;
  management?: boolean;
  projectId?: string;
  fresh?: boolean;
  renderStart?: (team: TeamPreset) => ReactNode;
};

export function TeamSettings({ value, onChange, compact, management, projectId, fresh, renderStart, children }: Readonly<Props>) {
  const { subagentsService } = useServices();
  const service = subagentsService?.teams;
  const id = useId();
  const [capabilities, setCapabilities] = useState<AgentTeamsCapabilities>();
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<TeamPreset | 'new'>();
  const [deleting, setDeleting] = useState<TeamPreset>();
  const choicesForScope = capabilities?.presets.filter(team => management ||
    (!team.projectId || team.projectId === projectId) && !(fresh && team.shareKnowledge)) ?? [];
  const preset = choicesForScope.find(item => item.id === value.teamId);
  const pending = service?.pending();

  useEffect(() => {
    if (!service?.client) return;
    const controller = new AbortController();
    void service.client.capabilities({ signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setCapabilities(result);
    }).catch(error_ => {
      if (controller.signal.aborted || (error_?.status === 404 && !management)) return;
      setError('Team settings are unavailable.');
    });
    return () => controller.abort();
  }, [service, reload, management]);

  const refresh = () => { setError(''); setReload(current => current + 1); };
  const setTeam = (teamId?: string) => {
    onChange({ enabled: true, mode: 'team', teamId });
    setDraft(undefined);
    setDeleting(undefined);
  };

  const save = async (command?: PresetCommand) => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const result = command ? await service.savePreset(command) : await service.recover();
      if (result && 'id' in result) setTeam(result.id);
      else setTeam();
      refresh();
    } catch (error_) {
      if (error_ instanceof Error && 'status' in error_ && error_.status === 409) {
        setDraft(undefined);
        setDeleting(undefined);
        setReload(current => current + 1);
        setError('This team has changed. Check the latest roles before trying again.');
      } else setError(error_ instanceof Error ? error_.message : 'Unable to save team roles.');
    } finally { setSaving(false); }
  };

  if (!capabilities?.enabled) return <>
    {children}
    {management && !error && <p role="status">{capabilities ? 'Agent Teams is disabled on this server.' : 'Loading saved teams…'}</p>}
    {!management && value.mode === 'team' && <p className="small mt-2">Team mode is saved. Changing other settings preserves it.</p>}
    {error && <p role="alert" className="small">{error} <Button size="sm" variant="link" onClick={refresh}>Retry</Button></p>}
  </>;

  const mode = value.enabled ? value.mode ?? 'standard' : 'off';
  const choices = [
    ['off', 'Off', 'GAIA handles requests without delegating.'],
    ['standard', 'Subagents', 'GAIA can delegate individual tasks to other workers.'],
    ['team', 'Agent Teams', 'GAIA can plan tasks, wait for dependencies and review results.'],
  ] as const;

  return <fieldset className={'team-settings' + (compact ? ' team-settings--compact' : ' my-3')} disabled={saving}>
    {!management && <>
    <legend className="float-none form-label fs-6">Agent delegation</legend>
    <div className="team-modes">
      {choices.map(([key, label]) => <label key={key}>
        <input type="radio" className="visually-hidden" name={id} checked={key === mode} aria-describedby={id + '-help'}
          onChange={() => {
            setDeleting(undefined);
            if (key === 'team') setTeam();
            else onChange({ enabled: key === 'standard' });
          }} />
        <span>{label}</span>
      </label>)}
    </div>
    <div id={id + '-help'} className="team-hint mt-2">{choices.find(([key]) => key === mode)?.[2]}
      {mode !== 'off' && ' Extra model calls may increase cost.'}</div>
    </>}
    {error && !draft && <Alert variant="warning" className="py-2">{error}</Alert>}
    {pending && !saving && !draft && <Button variant="outline-primary" size="sm" onClick={() => void save()}>Recover team change</Button>}
    {mode === 'team' && <fieldset className="mt-3" disabled={!!pending}>
      <div className={management ? 'team-library-picker' : undefined}>
      <Form.Group controlId={id + '-preset'}>
        <Form.Label>Saved team</Form.Label>
        <Form.Select value={value.teamId ?? ''} onChange={event => setTeam(event.target.value || undefined)}>
          <option value="">{management ? 'Select a saved team' : 'Let GAIA choose roles for each request'}</option>
          {value.teamId && !preset && <option value={value.teamId} disabled>Saved team unavailable</option>}
          {choicesForScope.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Form.Select>
      </Form.Group>
      {!compact && !deleting && <div className="team-commands">
        <Button size="sm" variant={management && !preset ? 'primary' : 'outline-secondary'} onClick={() => setDraft('new')}>Create team</Button>
        {preset && <Button size="sm" variant="outline-secondary" onClick={() => setDraft(preset)}>{management ? 'Edit team' : 'Edit roles'}</Button>}
      </div>}
      </div>
      {!management && choicesForScope.length < capabilities.presets.length && <small className="team-hint d-block mt-2">
        Only teams available in this chat are shown. Start a project team from Agent Teams.
      </small>}
      {management && !preset && !value.teamId && <p className="team-hint mt-3">{capabilities.presets.length
        ? 'Choose a team to preview its plan or start a chat.'
        : 'Create your first team with a role for each specialist. You can add tasks now or let the lead plan each request.'}</p>}
      {management && preset && <PresetSummary key={preset.id} preset={preset}>{renderStart?.(preset)}</PresetSummary>}
      {!management && preset && <ul className="team-role-list">{preset.roles.map(role => <li key={role.key}>{role.name}</li>)}</ul>}
      {!compact && preset && !deleting && <Button size="sm" variant="link" className="text-danger px-0 mt-2" onClick={() => setDeleting(preset)}>Delete team</Button>}
      {compact && <p className="team-hint mt-2 mb-0">Create and edit teams in conversation settings.</p>}
      {!compact && <p className="team-hint mt-2 mb-0">{capabilities.messaging
        ? 'Workers can exchange notes when both tasks allow it. Find peer messages in Activity.'
        : 'Peer messaging is disabled on this server.'}</p>}
      {draft && <PresetEditor management={management} projectId={projectId} fresh={fresh} limits={capabilities.limits} messaging={capabilities.messaging} continuity={(capabilities.coordinationVersion ?? 0) >= 2} advanced={!!capabilities.coordinationVersion} preset={draft === 'new' ? undefined : draft}
        limit={Math.min(capabilities.limits?.maxTasks ?? 64, 64)}
        error={error} saving={saving} pending={!!pending} recover={() => void save()}
        onClose={() => { setDraft(undefined); setError(''); }}
        onSave={body => void save(draft === 'new' ? { kind: 'createPreset', body }
          : { kind: 'updatePreset', id: draft.id, body: { ...body, expectedRevision: draft.revision } })} />}
      {deleting && <Alert variant="warning" className="mt-2">
        <p>Delete “{deleting.name}” for future requests? Other chats using it may need a new selection.</p>
        <Button size="sm" variant="danger" onClick={() => void save({ kind: 'deletePreset', id: deleting.id, expectedRevision: deleting.revision })}>Confirm deletion</Button>{' '}
        <Button size="sm" variant="outline-secondary" onClick={() => setDeleting(undefined)}>Keep team</Button>
      </Alert>}
    </fieldset>}
  </fieldset>;
}

function PresetSummary({ preset, children }: Readonly<{ preset: TeamPreset; children?: ReactNode }>) {
  const tasks = preset.tasks ?? [];
  const projects = useContext(ProjectsContext)?.projects;
  return <section className="team-template-summary">
    <div className="d-flex align-items-center flex-wrap justify-content-between gap-2">
      <h2>{preset.name}</h2>
      <small className="team-hint">Revision {preset.revision}</small>
    </div>
    {preset.objective && <p>{preset.objective}</p>}
    <div className="team-facts">
      <strong>{strategies[preset.strategy ?? 'lead'][0]}</strong>
      <span>{preset.roles.length} {preset.roles.length === 1 ? 'role' : 'roles'}</span>
      <span>{tasks.length ? tasks.length + (tasks.length === 1 ? ' task' : ' tasks') : 'Plan on request'}</span>
      <span>{preset.projectId ? projects?.find(project => project.id === preset.projectId)?.name ?? 'Project only' : 'All conversations'}</span>
      {preset.shareKnowledge && <span>Project knowledge on</span>}
    </div>
    {children}
    {tasks.length > 0 && <h3>Task plan</h3>}
    {tasks.map(task => <details className="team-record" key={task.key}>
      <summary>
        <strong>{task.key}</strong> · {preset.roles.find(role => role.key === task.role)?.name ?? task.role}
        <span className="team-hint">{task.dependsOn.length ? 'After ' + task.dependsOn.join(', ') : 'Ready at start'}</span>
      </summary>
      <p>{task.instructions}</p>
      <p><strong>Acceptance criteria</strong> · {task.acceptance}</p>
      {task.independentReview && <p>Independent reviewer required</p>}
      {task.allowMessages && <p>Peer messages allowed</p>}
      {!!task.resources?.length && <p>Exclusive access · {task.resources.join(', ')}</p>}
      {!!task.readResources?.length && <p>Shared read access · {task.readResources.join(', ')}</p>}
      {!!task.requiredFindings?.length && <p>Required findings · {task.requiredFindings.join(', ')}</p>}
      {!!task.requiredArtifacts?.length && <p>Required artifacts · {task.requiredArtifacts.join(', ')}</p>}
    </details>)}
    <h3>Roles</h3>
    <ul className="team-role-list">{preset.roles.map(role => <li key={role.key}>{role.name}
      {!!role.fallbackModels?.length && <small className="d-block">Backups · {role.fallbackModels.join(' → ')}</small>}
    </li>)}</ul>
  </section>;
}

const keyFor = (roles: TeamRoleSpec[]) => {
  let index = 1;
  while (roles.some(role => role.key === 'role' + index)) index++;
  return 'role' + index;
};

function PresetEditor({ management, projectId, fresh, limits, messaging, continuity, advanced, preset, onSave, onClose, limit, saving, error, pending, recover }: Readonly<{
  continuity: boolean;
  advanced: boolean;
  limit: number;
  saving: boolean;
  pending: boolean;
  error: string;
  recover: () => void;
  management?: boolean;
  projectId?: string;
  fresh?: boolean;
  limits?: AgentTeamsCapabilities['limits'];
  messaging: boolean;
  preset?: TeamPreset;
  onSave: (body: TeamPresetSpec) => void;
  onClose: () => void;
}>) {
  const id = useId();
  const { theme } = useTheme();
  const focusRole = useRef<string>('');
  const { assistantService } = useServices();
  const [options, setOptions] = useState<Omit<TeamPresetSpec, 'name' | 'roles'>>(() => {
    if (!preset) return {};
    const { id: _id, revision: _revision, name: _name, roles: _roles, ...settings } = preset;
    return settings;
  });
  const projects = useContext(ProjectsContext)?.projects.filter(item => management || item.id === projectId) ?? [];
  const [name, setName] = useState(preset?.name ?? '');
  const [roles, setRoles] = useState<TeamRoleSpec[]>(preset?.roles ?? [{ key: 'role1', name: '' }]);
  const [assistants, setAssistants] = useState<Array<{ id: string; name: string }>>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void assistantService.getAssistants().then(page => {
      if (active) setAssistants(page.assistants);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [assistantService]);
  const change = (role: TeamRoleSpec) => setRoles(current => current.map(item => item.key === role.key ? role : item));
  const missing = (role: TeamRoleSpec) => !!role.assistantId && !assistants.some(item => item.id === role.assistantId);
  const [keyDrafts, setKeyDrafts] = useState(new Map<string, string>());
  const taskIssue = options.tasks?.map(task => {
    if (!roles.some(role => role.key === task.role)) return 'Choose an available role';
    if (!task.instructions.trim()) return 'Add instructions';
    if (!task.acceptance.trim()) return 'Add acceptance criteria';
    return requirementProblem(task, options.tasks, limits);
  });
  const invalidIndex = taskIssue?.findIndex(Boolean) ?? -1;
  const roleIndex = roles.findIndex(role => !role.name.trim() || missing(role));
  const problem = !name.trim() ? 'Enter a team name.'
    : roleIndex >= 0 ? (missing(roles[roleIndex]) ? 'Choose an available assistant for role ' : 'Name role ') + (roleIndex + 1) + '.'
    : keyDrafts.size ? 'Rename or reset the task key for ' + keyDrafts.keys().next().value + '.'
    : invalidIndex >= 0 ? options.tasks![invalidIndex].key + ' · ' + taskIssue![invalidIndex] : undefined;
  const valid = !problem;
  const save = () => onSave({ ...options, name: name.trim(), roles: roles.map(role => ({ ...role, name: role.name.trim() })) });

  const add = () => {
    const key = keyFor(roles);
    focusRole.current = key;
    setRoles([...roles, { key, name: '' }]);
  };
  useEffect(() => {
    if (focusRole.current) document.getElementById(id + focusRole.current)?.focus();
    focusRole.current = '';
  }, [id, roles]);

  return <Modal show centered scrollable className={'convo-modal team-editor ' + theme}
    backdrop="static" keyboard={!saving} onHide={() => { if (!saving) onClose(); }} aria-labelledby={id + '-title'}>
    <Modal.Header closeButton={!saving}>
      <div className="creation-modal-heading">
        <Modal.Title id={id + '-title'}>{preset ? 'Edit team' : 'Create team'}</Modal.Title>
        <p>{advanced ? 'Define roles and an optional task plan.' : 'Save roles for future requests.'} Each run starts with fresh workers.</p>
      </div>
    </Modal.Header>
    <Modal.Body>
      <fieldset disabled={saving || pending} onKeyDown={event => {
        if (!event.defaultPrevented && event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.type === 'text' && !event.target.closest('.team-fields')) {
          event.preventDefault();
          if (valid && !event.nativeEvent.isComposing) save();
        }
      }}>
        <Form.Group controlId={id + '-name'}>
          <Form.Label>Team name</Form.Label>
          <Form.Control autoFocus value={name} maxLength={80} placeholder="e.g. Release review" onChange={event => setName(event.target.value)} />
        </Form.Group>
        {advanced && (!!projects.length || options.projectId) && <Form.Group className="mt-3" controlId={id + '-project'}>
          <Form.Label>Available in</Form.Label>
          <Form.Select value={options.projectId ?? ''} onChange={e => setOptions({ ...options, shareKnowledge: undefined, projectId: e.target.value || undefined })}>
            <option value="">All conversations</option>
            {options.projectId && !projects.some(project => project.id === options.projectId) && <option value={options.projectId}>Unavailable project</option>}
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </Form.Select>
        </Form.Group>}
        {continuity && !fresh && options.projectId && <div className="mt-3">
          <Form.Check id={id + '-remember'} checked={!!options.shareKnowledge}
            label="Reuse accepted project findings"
            onChange={e => setOptions({ ...options, shareKnowledge: e.target.checked || undefined })} />
          <small className="team-hint">Future runs of this team in this project can read accepted findings and linked text from completed runs. Turning this off clears the links for future runs.</small>
        </div>}
        <div className="d-flex justify-content-between align-items-baseline mt-4">
          <h3 className="fs-6 fw-bold mb-0">Roles</h3>
          <small className="team-hint">{roles.length} of {limit}</small>
        </div>
        <p className="team-hint mt-1 mb-2">Choose a saved Assistant for a specialist or use the chat’s settings.</p>
        {failed && <p role="alert">Unable to load Assistants. Reopen the team to retry.</p>}
        {roles.map((role, index) => <div key={role.key} className="team-role-row">
          <Form.Group controlId={id + role.key}>
            <Form.Label>Role {index + 1}</Form.Label>
            <Form.Control value={role.name} maxLength={80} placeholder="e.g. Reviewer"
              onChange={event => change({ ...role, name: event.target.value })} />
          </Form.Group>
          <Form.Group controlId={id + '-assistant-' + role.key}>
            <Form.Label>Assistant</Form.Label>
            <Form.Select aria-label={'Assistant for role ' + (index + 1)}
              value={role.assistantId ?? ''} onChange={event => change({ ...role, assistantId: event.target.value || undefined })}>
              <option value="">Use chat settings</option>
              {missing(role) && <option value={role.assistantId} disabled>Assistant unavailable</option>}
              {assistants.map(assistant => <option key={assistant.id} value={assistant.id}>{assistant.name}</option>)}
            </Form.Select>
          </Form.Group>
          {roles.length > 1 && <Button variant="link" size="sm" className="team-remove-role"
            disabled={options.tasks?.some(task => task.role === role.key)}
            aria-label={'Remove role ' + (index + 1)} onClick={() => setRoles(roles.filter(item => item !== role))}>Remove</Button>}
          {continuity && <BackupModels role={role} change={change} />}
        </div>)}
        {roles.length > 1 && !!options.tasks?.length && <small className="d-block team-hint mt-2">Reassign tasks before removing their role.</small>}
        <Button className="mt-2" size="sm" variant="outline-secondary" disabled={roles.length >= limit} onClick={add}>Add role</Button>
        {advanced && <TemplateOptions limits={limits} messaging={messaging} continuity={continuity} roles={roles} options={options} update={setOptions}
          keyDrafts={keyDrafts} onKeyDrafts={setKeyDrafts} limit={limit} />}
      </fieldset>
    </Modal.Body>
    <Modal.Footer>
      {error && <div role="alert" className="w-100">{error}</div>}
      {!error && !pending && problem && <small aria-live="polite" className="team-hint w-100">{problem}</small>}
      <Button variant="secondary" disabled={saving} onClick={onClose}>Cancel</Button>
      {pending && !saving ? <Button onClick={recover}>Recover team change</Button>
        : <Button disabled={!valid || saving} onClick={save}>{saving ? 'Saving…' : 'Save team'}</Button>}
    </Modal.Footer>
  </Modal>;
}

function BackupModels({ role, change }: Readonly<{ role: TeamRoleSpec; change: (value: TeamRoleSpec) => void }>) {
  const [open, setOpen] = useState(false);
  const selected = role.fallbackModels ?? [];
  return <details style={{ gridColumn: '1 / -1' }} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Backup models{selected.length ? ' (' + selected.length + ')' : ''}</summary>
    {open && <div className="team-fields mt-2">
      <small className="team-hint">Hybrid and Automatic try these in order if the provider fails before a tool runs. A backup may send this worker’s context to a different provider. Each retry uses an attempt.</small>
      {selected.map((model, i) => <div className="team-line" key={model}>
        <span style={{ overflowWrap: 'anywhere' }}>{i + 1}. {model}</span>
        <Button size="sm" variant="outline-secondary" aria-label={'Remove ' + model} onClick={() =>
          change({ ...role, fallbackModels: selected.length === 1 ? undefined : selected.filter(id => id !== model) })}>Remove</Button>
      </div>)}
      {selected.length < 3 && <AddBackup selected={selected} add={model => change({ ...role, fallbackModels: [...selected, model] })} />}
    </div>}
  </details>;
}

function AddBackup({ selected, add }: Readonly<{ selected: string[]; add: (model: string) => void }>) {
  const { modelCatalog, catalogStatus } = useModels();
  const choices = modelCatalog?.filter(model => model.supportsTools && !selected.includes(model.id)) ?? [];
  return <Form.Select value="" aria-label="Add backup model" disabled={!choices.length} onChange={event => add(event.target.value)}>
    <option disabled value="">{choices.length ? 'Add backup model' : catalogStatus === 'loading' ? 'Loading models…' : 'No other models available'}</option>
    {choices.map(model => <option key={model.id} value={model.id}>{model.id}</option>)}
  </Form.Select>;
}
