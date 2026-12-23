import { useContext, useEffect, useState } from 'react';
import type { TeamPreset, Workflow, WorkflowNode } from '@gaia-framework/browser-sdk';
import { ServicesContext } from '../../contexts/ServicesContext';
import { Field } from './WorkflowFields';

type AgentStep = Extract<WorkflowNode, { kind: 'agent' }>;

export function WorkflowTeam({ node, update, projectId }: Pick<Workflow, 'projectId'> & {
  node: AgentStep;
  update: (node: AgentStep) => void;
}) {
  const client = useContext(ServicesContext)?.subagentsService?.teams?.client;
  const [teams, setTeams] = useState<TeamPreset[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);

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

  if (!client) return null;
  if (failed) return <div role="alert">
    Couldn’t load teams. {node.teamId && 'The saved selection is unchanged.'}
    <button type="button" className="btn btn-link btn-sm" onClick={() => retry(n => n + 1)}>Retry</button>
  </div>;
  if (!teams) return node.teamId ? <small role="status">Checking saved team…</small> : null;

  const choices = teams.filter(team => !team.projectId || team.projectId === projectId);
  if (!choices.length && !node.teamId) return null;
  const stale = node.teamId && !choices.some(team => team.id === node.teamId && team.revision === node.teamRevision);
  return <>
    <Field label="Agent team">
      <select value={stale ? 'stale' : node.teamId ?? ''} onChange={event => {
        const team = choices.find(item => item.id === event.target.value);
        update({ ...node, teamId: team?.id, teamRevision: team?.revision });
      }}>
        <option value="">No delegation</option>
        {stale && <option disabled value="stale">Saved revision unavailable</option>}
        {choices.map(team => <option key={team.id} value={team.id}>{team.name} · v{team.revision}</option>)}
      </select>
    </Field>
    {stale && <small role="alert">Choose an available revision or turn off delegation before running this workflow.</small>}
  </>;
}
