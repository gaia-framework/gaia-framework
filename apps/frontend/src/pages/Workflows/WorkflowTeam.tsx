import { type ReactNode, useContext, useEffect, useState } from 'react';
import type { TeamPreset, Workflow, WorkflowNode } from '@gaia-framework/browser-sdk';
import { ServicesContext } from '../../contexts/ServicesContext';
import { Field } from './WorkflowFields';

type AgentStep = Extract<WorkflowNode, { kind: 'agent' }>;

export function WorkflowTeam({ node, update, projectId }: Pick<Workflow, 'projectId'> & {
  node: AgentStep;
  update: (node: AgentStep) => void;
}) {
  return <WorkflowTeamCatalog projectId={projectId} saved={!!node.teamId}>
    {teams => <WorkflowTeamPicker teams={teams} node={node} update={update} />}
  </WorkflowTeamCatalog>;
}

export function WorkflowTeamCatalog({ projectId, saved, required, children }: Pick<Workflow, 'projectId'> & {
  saved?: boolean;
  required?: boolean;
  children: (teams: TeamPreset[]) => ReactNode;
}) {
  const client = useContext(ServicesContext)?.subagentsService?.teams?.client;
  const [teams, setTeams] = useState<TeamPreset[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    setFailed(false);
    setTeams(undefined);
    void client.capabilities({ signal: controller.signal }).then(response => {
      if (!controller.signal.aborted) setTeams(response.enabled && response.coordinationVersion ? response.presets : []);
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error?.status === 404) setTeams([]);
      else setFailed(true);
    });
    return () => controller.abort();
  }, [client, attempt]);

  if (!client) return required ? <p role="alert">This template requires Agent Teams.</p> : null;
  if (failed) return <div role="alert">
    Couldn’t load teams. {saved && 'The saved selection is unchanged.'}
    <button type="button" className="btn btn-link btn-sm" onClick={() => setAttempt(n => n + 1)}>Retry</button>
  </div>;
  if (!teams) return saved || required ? <small role="status">Checking saved team…</small> : null;

  const choices = teams.filter(team => !team.projectId || team.projectId === projectId);
  if (!choices.length && !saved) return required
    ? <p role="alert">Choose a project with a saved team or create one in Agent Teams before importing.</p>
    : null;
  return children(choices);
}

export function WorkflowTeamPicker({ teams: choices, node, update, required }: Readonly<{
  teams: TeamPreset[];
  node: AgentStep;
  update: (node: AgentStep) => void;
  required?: boolean;
}>) {
  const stale = node.teamId && !choices.some(team => team.id === node.teamId && team.revision === node.teamRevision);
  return <>
    <Field label="Agent team">
      <select required={required} value={stale ? 'stale' : node.teamId ?? ''} onChange={event => {
        const team = choices.find(item => item.id === event.target.value);
        update({ ...node, teamId: team?.id, teamRevision: team?.revision });
      }}>
        <option value="" disabled={required}>{required ? 'Choose a saved team' : 'No delegation'}</option>
        {stale && <option disabled value="stale">Saved revision unavailable</option>}
        {choices.map(team => <option key={team.id} value={team.id}>{team.name} · v{team.revision}</option>)}
      </select>
    </Field>
    {stale && <small role="alert">Choose an available revision or turn off delegation before running this workflow.</small>}
  </>;
}
