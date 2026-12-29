import { useSearchParams } from 'react-router-dom';
import type { ActivityDestination } from '@gaia-framework/browser-sdk';
import { useProjects } from '../../../contexts/ProjectsContext';
import { useAssistant } from '../../../hooks/useAssistant';
import { canLeaveBriefing } from './useBriefingEdits';

// Activity can be scoped to an owned project or assistant without granting
// Insights permission to monitor it. Reuse the same lists as the sidebar.
export function AssignmentDestination({ scope }: Readonly<{ scope: ActivityDestination }>) {
  const { projects } = useProjects();
  const { assistants } = useAssistant();
  const project = projects.find((p) => p.id === scope.projectId)?.name;
  const assistant = assistants.find((a) => a.id === scope.assistantId)?.name;
  return (
    <p>
      Destination · {scope.projectId ? project || 'Selected project' : 'Personal'} ·{' '}
      {scope.assistantId ? assistant || 'Selected assistant' : 'Built-in GAIA'}
    </p>
  );
}

export function Choices({ scope, dirty }: Readonly<{ scope: ActivityDestination; dirty: boolean }>) {
  const [params, update] = useSearchParams();
  const { projects, error, refresh } = useProjects();
  const { assistants } = useAssistant();
  const select = (kind: 'project' | 'assistant') => {
    const options = kind === 'project' ? projects : assistants;
    const field = kind === 'project' ? 'projectId' : 'assistantId';
    const value = scope[field];
    if (!options.length && !value) return null;
    return (
      <label>
        {kind === 'project' ? 'Project' : 'Assistant'}
        <select
          value={value ?? ''}
          onChange={(e) => {
            if (!canLeaveBriefing(dirty)) return;
            const next = new URLSearchParams(params);
            if (e.target.value) next.set(field, e.target.value);
            else next.delete(field);
            update(next);
          }}
        >
          <option value="">{kind === 'project' ? 'Personal' : 'Built-in GAIA'}</option>
          {value && !options.some((option) => option.id === value) && (
            <option value={value}>Current {kind}</option>
          )}
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
      </label>
    );
  };
  if (!error && !projects.length && !assistants.length && !scope.projectId && !scope.assistantId) return null;
  return (
    <div className="briefing-actions">
      {select('project')}
      {select('assistant')}
      {error && (
        <button type="button" onClick={() => void refresh()}>
          Retry loading projects
        </button>
      )}
    </div>
  );
}
