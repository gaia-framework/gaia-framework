import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import type { AgentTeamsCapabilities, DelegationSettings, TeamPreset, TeamPresetSpec, TeamRoleSpec } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import type { PresetCommand } from '../../../services/AgentTeamsService';

import { useTheme } from '../../../hooks/useTheme';
import './TeamSettings.css';

type Props = {
  children?: ReactNode;
  value: DelegationSettings;
  onChange: (value: DelegationSettings) => void;
  compact?: boolean;
};

export function TeamSettings({ value, onChange, compact, children }: Props) {
  const { subagentsService } = useServices();
  const service = subagentsService?.teams;
  const id = useId();
  const [capabilities, setCapabilities] = useState<AgentTeamsCapabilities>();
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<TeamPreset | 'new'>();
  const [deleting, setDeleting] = useState<TeamPreset>();
  const preset = capabilities?.presets.find(item => item.id === value.teamId);
  const pending = service?.pending();

  useEffect(() => {
    if (!service?.client) return;
    const controller = new AbortController();
    void service.client.capabilities({ signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setCapabilities(result);
    }).catch(issue => {
      if (controller.signal.aborted || issue?.status === 404) return;
      setError('Team settings are unavailable.');
    });
    return () => controller.abort();
  }, [service, reload]);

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
    } catch (issue) {
      if (issue instanceof Error && 'status' in issue && issue.status === 409) {
        setDraft(undefined);
        setDeleting(undefined);
        setReload(current => current + 1);
        setError('This team has changed. Check the latest roles before trying again.');
      } else setError(issue instanceof Error ? issue.message : 'Unable to save team roles.');
    } finally { setSaving(false); }
  };

  if (!capabilities?.enabled) return <>
    {children}
    {value.mode === 'team' && <p className="small mt-2">Team mode is saved. Changing other settings preserves it.</p>}
    {error && <p role="alert" className="small">{error} <Button size="sm" variant="link" onClick={refresh}>Retry</Button></p>}
  </>;

  const mode = value.enabled ? value.mode ?? 'standard' : 'off';
  const choices = [
    ['off', 'Off', 'GAIA handles requests without delegating.'],
    ['standard', 'Subagents', 'GAIA can delegate individual tasks to other workers.'],
    ['team', 'Agent Teams', 'GAIA can plan tasks, wait for dependencies and review results.'],
  ] as const;

  return <fieldset className={'team-settings' + (compact ? ' team-settings--compact' : ' my-3')} disabled={saving}>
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
    {error && !draft && <Alert variant="warning" className="py-2">{error}</Alert>}
    {pending && !saving && !draft && <Button variant="outline-primary" size="sm" onClick={() => void save()}>Recover team change</Button>}
    {mode === 'team' && <fieldset className="mt-3" disabled={!!pending}>
      <Form.Group controlId={id + '-preset'}>
        <Form.Label>Saved team</Form.Label>
        <Form.Select value={value.teamId ?? ''} onChange={event => setTeam(event.target.value || undefined)}>
          <option value="">Let GAIA choose roles for each request</option>
          {value.teamId && !preset && <option value={value.teamId} disabled>Saved team unavailable</option>}
          {capabilities.presets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Form.Select>
      </Form.Group>
      {preset && <ul className="team-role-list">{preset.roles.map(role => <li key={role.key}>{role.name}</li>)}</ul>}
      {!compact && !deleting && <div className="team-commands">
        <Button size="sm" variant="outline-secondary" onClick={() => setDraft('new')}>Create team</Button>
        {preset && <>
          <Button size="sm" variant="outline-secondary" onClick={() => setDraft(preset)}>Edit roles</Button>
          <Button size="sm" variant="link" className="text-danger" onClick={() => setDeleting(preset)}>Delete team</Button>
        </>}
      </div>}
      {compact && <p className="team-hint mt-2 mb-0">Create and edit teams in conversation settings.</p>}
      {!compact && <p className="team-hint mt-2 mb-0">{capabilities.messaging
        ? 'Workers can exchange notes when both tasks allow it. Find peer messages in Activity.'
        : 'Peer messaging is disabled on this server.'}</p>}
      {draft && <PresetEditor preset={draft === 'new' ? undefined : draft}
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

const keyFor = (roles: TeamRoleSpec[]) => {
  let index = 1;
  while (roles.some(role => role.key === 'role' + index)) index++;
  return 'role' + index;
};

function PresetEditor({ preset, onSave, onClose, limit, saving, error, pending, recover }: {
  limit: number;
  saving: boolean;
  pending: boolean;
  error: string;
  recover: () => void;
  preset?: TeamPreset;
  onSave: (body: TeamPresetSpec) => void;
  onClose: () => void;
}) {
  const id = useId();
  const { theme } = useTheme();
  const focusRole = useRef<string>('');
  const { assistantService } = useServices();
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
  const valid = !!name.trim() && roles.every(role => role.name.trim() && !missing(role));
  const save = () => onSave({ name: name.trim(), roles: roles.map(role => ({ ...role, name: role.name.trim() })) });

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
        <p>Save roles to reuse in future requests. Each run starts with fresh workers.</p>
      </div>
    </Modal.Header>
    <Modal.Body>
      <fieldset disabled={saving || pending} onKeyDown={event => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          if (valid && !event.nativeEvent.isComposing) save();
        }
      }}>
        <Form.Group controlId={id + '-name'}>
          <Form.Label>Team name</Form.Label>
          <Form.Control autoFocus value={name} maxLength={80} placeholder="e.g. Release review" onChange={event => setName(event.target.value)} />
        </Form.Group>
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
            aria-label={'Remove role ' + (index + 1)} onClick={() => setRoles(roles.filter(item => item !== role))}>Remove</Button>}
        </div>)}
        <Button className="mt-2" size="sm" variant="outline-secondary" disabled={roles.length >= limit} onClick={add}>Add role</Button>
      </fieldset>
    </Modal.Body>
    <Modal.Footer>
      {error && <div role="alert" className="w-100">{error}</div>}
      <Button variant="secondary" disabled={saving} onClick={onClose}>Cancel</Button>
      {pending && !saving ? <Button onClick={recover}>Recover team change</Button>
        : <Button disabled={!valid || saving} onClick={save}>{saving ? 'Saving…' : 'Save team'}</Button>}
    </Modal.Footer>
  </Modal>;
}
