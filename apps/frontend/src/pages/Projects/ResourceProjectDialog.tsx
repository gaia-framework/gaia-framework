import { useRef, useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import { useProjects } from '../../contexts/ProjectsContext';
import { useTheme } from '../../hooks/useTheme';
import './Projects.css';

/** Explicit owner operation; retrieval tools cannot choose a wider destination. */
export default function ResourceProjectDialog({ name, projectId, onMove, onClose, className = '', backdropClassName, kind = 'document' }: Readonly<{
  name: string;
  kind?: 'memory' | 'document';
  className?: string;
  backdropClassName?: string;
  projectId?: string | null;
  onMove: (projectId: string | null) => Promise<void>;
  onClose: () => void;
}>) {
  const { projects, loading, error: loadError } = useProjects();
  const { theme } = useTheme();
  const [destination, setDestination] = useState(projectId ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const target = projects.find(project => project.id === destination);
  const actionLabel = kind === 'memory' ? 'Move memory' : 'Move reference';

  async function move() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');

    try {
      await onMove(destination || null);
      onClose();
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : 'Unable to move this item.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal show centered aria-label={actionLabel} className={`project-modal ${theme} ${className}`} backdropClassName={backdropClassName} onHide={() => { if (!pending.current) onClose(); }}>
      <Modal.Header closeButton={!busy}><Modal.Title>{actionLabel}</Modal.Title></Modal.Header>
      <Modal.Body>
        {(error || loadError) && <Alert variant="danger">{error || loadError}</Alert>}
        <p className="text-break">{name}</p>
        <Form.Group controlId="reference-destination">
          <Form.Label>Save in</Form.Label>
          <Form.Select value={destination} onChange={event => setDestination(event.target.value)} disabled={busy || loading || Boolean(loadError)}>
            <option value="">Personal</option>
            {projects.map(project => <option value={project.id} key={project.id}>{project.name} ({project.memoryMode === 'project-only' ? 'Project-only' : 'Default'})</option>)}
          </Form.Select>
        </Form.Group>
        <p className="project-memory-note mt-3">
          {target?.memoryMode === 'project-only'
            ? 'Future retrieval is limited to this project.'
            : 'This item will be available to your ordinary chats and Default projects, subject to your settings.'}
          {' '}Copies already included in chat transcripts remain there.
          {kind === 'document' && ' The original file is kept.'}
        </p>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button disabled={busy || loading || Boolean(loadError) || destination === (projectId ?? '')} onClick={() => void move()}>{busy ? 'Moving...' : actionLabel}</Button>
      </Modal.Footer>
    </Modal>
  );
}
