import { useProjects } from '../../contexts/ProjectsContext';
import { Field } from './WorkflowFields';

export function WorkflowProjectField({ value, change }: Readonly<{ value: string; change: (id: string) => void }>) {
  const { projects, loading, error, refresh } = useProjects();
  return (
    <>
      <Field label="Project (optional)">
        <select value={value} onChange={(e) => change(e.target.value)}>
          <option value="">Personal workflows</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </Field>
      {loading && <small role="status">Loading projects…</small>}
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" className="wf-link-button" onClick={refresh}>
            Retry projects
          </button>
        </p>
      )}
    </>
  );
}
