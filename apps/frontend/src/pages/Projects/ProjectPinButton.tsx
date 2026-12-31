import { useRef, useState } from 'react';
import PushPinIcon from '@mui/icons-material/PushPin';
import PushPinOutlinedIcon from '@mui/icons-material/PushPinOutlined';
import type { Project } from '@gaia-framework/browser-sdk';
import { useProjects } from '../../contexts/ProjectsContext';
import { useServices } from '../../hooks/useServices';

interface Props {
  project: Project;
  onError: (message: string) => void;
}

export default function ProjectPinButton({ project, onError }: Readonly<Props>) {
  const { projectsService } = useServices();
  const { refresh } = useProjects();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);

  async function togglePin() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    onError('');

    try {
      await projectsService.update(project.id, {
        pinned: !project.pinned,
        expectedRevision: project.revision,
      });
      await refresh();
    } catch (error) {
      await refresh();
      onError(error instanceof Error ? error.message : 'Unable to update project pin.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      className="project-pin-button"
      aria-label={`Pin ${project.name}`}
      aria-pressed={project.pinned}
      aria-disabled={busy}
      title={project.pinned ? 'Unpin project' : 'Pin to top'}
      onClick={() => void togglePin()}
    >
      {project.pinned ? <PushPinIcon fontSize="small" /> : <PushPinOutlinedIcon fontSize="small" />}
    </button>
  );
}
