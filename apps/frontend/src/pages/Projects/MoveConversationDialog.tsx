import { useRef, useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import type { Conversation } from '@gaia-framework/browser-sdk';
import { useProjects } from '../../contexts/ProjectsContext';
import { useTheme } from '../../hooks/useTheme';
import './Projects.css';

export default function MoveConversationDialog({
  conversation,
  onClose,
}: {
  conversation: Conversation;
  onClose: () => void;
}) {
  const { projects, move, loading, error: loadError } = useProjects();
  const { theme } = useTheme();
  const [projectId, setProjectId] = useState(conversation.projectId ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  async function save() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');

    try {
      await move(conversation.id, projectId || null);
      onClose();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'Unable to move this chat.',
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      aria-label="Move chat"
      show
      centered
      onHide={() => {
        if (!pending.current) onClose();
      }}
      className={`project-modal ${theme}`}
    >
      <Modal.Header closeButton={!busy}>
        <Modal.Title>Move chat</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {(error || loadError) && (
          <Alert variant="danger">{error || loadError}</Alert>
        )}
        <p className="text-break">{conversation.title}</p>
        <Form.Group controlId="chat-destination">
          <Form.Label>Project</Form.Label>
          <Form.Select
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            disabled={busy || loading || !!loadError}
          >
            <option value="">No project</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Form.Select>
        </Form.Group>
        <p className="project-memory-note mt-3">
          History and chat instructions stay with this chat. The destination’s
          instructions apply to future responses. Finish or cancel any active
          Run before moving, end voice sessions and close retained workers.
          Saved memories and Knowledge stay in their original projects. Moving
          out of a Project-only project makes this transcript eligible for recall
          in the destination context; moving in does not erase previously included context.
        </p>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={busy || loading || !!loadError}
          onClick={() => {
            void save();
          }}
        >
          {busy ? 'Moving…' : 'Move chat'}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
