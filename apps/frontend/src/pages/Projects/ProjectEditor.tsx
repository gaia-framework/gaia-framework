import { useRef, useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import type { Project } from '@gaia-framework/browser-sdk';
import { useAssistant } from '../../hooks/useAssistant';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { useProjects } from '../../contexts/ProjectsContext';
import './Projects.css';

export default function ProjectEditor({
  project,
  onClose,
  onSaved,
  onDelete,
}: Readonly<{
  project?: Project;
  onClose: () => void;
  onSaved: (project: Project) => void;
  onDelete?: () => void;
}>) {
  const { projectsService } = useServices();
  const { refresh } = useProjects();
  const { assistants } = useAssistant();
  const [assistantId, setAssistantId] = useState(project?.defaultAssistantId ?? '');
  const { theme } = useTheme();
  const [name, setName] = useState(project?.name ?? '');
  const [instructions, setInstructions] = useState(project?.instructions ?? '');
  const [memoryMode, setMemoryMode] = useState<'default' | 'project-only'>(project?.memoryMode ?? 'default');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (pending.current || !name.trim()) return;

    pending.current = true;
    setBusy(true);
    setError('');

    try {
      const input = { name: name.trim(), instructions };
      const saved = project
        ? await projectsService.update(project.id, {
            ...input,
            ...(assistantId !== (project.defaultAssistantId ?? '') && { defaultAssistantId: assistantId || null }),
            ...(memoryMode === 'project-only' && project.memoryMode !== 'project-only' && { memoryMode }),
            expectedRevision: project.revision,
          })
        : await projectsService.create({ ...input, memoryMode, ...(assistantId && { defaultAssistantId: assistantId }) });
      await refresh();
      onSaved(saved);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'Unable to save project. Your draft is preserved.',
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      aria-label={project ? 'Project settings' : 'New project'}
      show
      onHide={() => {
        if (!pending.current) onClose();
      }}
      centered
      className={`project-modal ${theme}`}
    >
      <Modal.Header closeButton={!busy}>
        <Modal.Title>
          {project ? 'Project settings' : 'New project'}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {error && <Alert variant="danger">{error}</Alert>}
        <Form id="project-editor" onSubmit={save}>
          <fieldset disabled={busy}>
            <Form.Group controlId="project-name" className="mb-3">
              <Form.Label>Project name</Form.Label>
              <Form.Control
                autoFocus
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Aurora research"
              />
            </Form.Group>
            <Form.Group controlId="project-instructions" className="mb-3">
              <Form.Label>
                Instructions{' '}
                <span className="text-body-secondary">Optional</span>
              </Form.Label>
              <Form.Control
                as="textarea"
                rows={6}
                maxLength={32768}
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
                placeholder="Context and preferences for every chat in this project"
              />
              <Form.Text>
                Applied to new responses alongside Assistant instructions.
                Chat-specific preferences can refine these. Responses already in
                progress keep their original instructions.
              </Form.Text>
            </Form.Group>
            <Form.Group controlId="project-default-assistant" className="mb-3">
              <Form.Label>Default Assistant</Form.Label>
              <Form.Select value={assistantId} onChange={event => setAssistantId(event.target.value)}>
                <option value="">No Assistant</option>
                {assistantId && !assistants.some(item => item.id === assistantId) && (
                  <option value={assistantId}>Saved Assistant</option>
                )}
                {assistants.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </Form.Select>
              <Form.Text>Starts new project chats with this Assistant and its model. You can choose another for an individual chat.</Form.Text>
            </Form.Group>
            <Form.Group controlId="project-memory-mode">
              <Form.Label>Memory and knowledge</Form.Label>
              <Form.Select value={memoryMode} disabled={project?.memoryMode === 'project-only'} onChange={event => setMemoryMode(event.target.value as 'default' | 'project-only')}>
                <option value="default">Default</option>
                <option value="project-only">Project-only</option>
              </Form.Select>
              <Form.Text>
                {memoryMode === 'project-only'
                  ? 'Uses only this project’s saved memories, chats and Knowledge. Other chats cannot retrieve them. Account-wide knowledge graph tools are unavailable here.'
                  : 'Can use your personal and Default-project memories, chats and Knowledge, subject to your settings. Project-only material stays excluded.'}
                {' '}A Default project can be switched to Project-only later, but a Project-only project can’t return to Default. Moving a chat does not erase its existing transcript. This does not restrict connected services or external tools.
              </Form.Text>
            </Form.Group>
          </fieldset>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        {project && onDelete && (
          <Button
            className="project-delete"
            variant="link"
            disabled={busy}
            onClick={onDelete}
          >
            Delete project
          </Button>
        )}
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          form="project-editor"
          disabled={busy || !name.trim()}
        >
          {busy ? 'Saving…' : project ? 'Save changes' : 'Create project'}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
