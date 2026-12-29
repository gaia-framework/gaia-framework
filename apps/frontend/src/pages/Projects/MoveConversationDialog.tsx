import { useRef, useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import type { Conversation } from '@gaia-framework/browser-sdk';
import { useProjects } from '../../contexts/ProjectsContext';
import { useTheme } from '../../hooks/useTheme';
import './Projects.css';

export default function MoveConversationDialog({
  conversation,
  onClose,
}: Readonly<{
  conversation: Conversation;
  onClose: () => void;
}>) {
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
      scrollable
      onHide={() => {
        if (!pending.current) onClose();
      }}
      className={`project-modal ${theme}`}
    >
      <Modal.Header closeButton={!busy}>
        <Modal.Title>Move chat</Modal.Title>
      </Modal.Header>
      <Modal.Body className="project-move-body">
        {(error || loadError) && (
          <Alert variant="danger">{error || loadError}</Alert>
        )}
        <p className="text-break fw-semibold">{conversation.title}</p>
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
        <dl className="project-move-details">
          <dt>Before moving</dt>
          <dd>Finish or cancel active runs, end voice sessions and close retained workers.</dd>
          <dt>Chat history and instructions</dt>
          <dd>Both move with the chat. Future replies follow the destination’s instructions.</dd>
          <dt>Memory and Knowledge</dt>
          <dd>Saved memories and Knowledge stay in their original projects.</dd>
          <dd>
            Leaving a Project-only project can make this chat eligible for recall at its destination.
            Moving into one keeps this chat’s existing context.
          </dd>
        </dl>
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
