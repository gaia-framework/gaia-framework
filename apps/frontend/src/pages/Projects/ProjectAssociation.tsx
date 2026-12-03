import { useContext } from 'react';
import { Link } from 'react-router-dom';
import { ProjectsContext } from '../../contexts/ProjectsContext';

export default function ProjectAssociation({ projectId }: Readonly<{ projectId?: string | null }>) {
  const context = useContext(ProjectsContext);
  const project = context?.projects.find(item => item.id === projectId);

  if (!projectId) return <span>Personal</span>;

  return <Link to={`/projects/${projectId}`}>{project?.name ?? 'Project'}{project?.memoryMode === 'project-only' ? ' (Project-only)' : ''}</Link>;
}
