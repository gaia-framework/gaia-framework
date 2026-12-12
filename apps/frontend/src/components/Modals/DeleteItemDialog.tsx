import { useId, useRef, useState } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { useTheme } from '../../hooks/useTheme';

interface Props {
  className?: string;
  kind: string;
  name: string;
  onDismiss: () => void;
  onConfirm: () => Promise<void>;
}

export default function DeleteItemDialog({ className, kind, name, onDismiss, onConfirm }: Readonly<Props>) {
  const { theme } = useTheme();
  const titleId = useId();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      onDismiss();
    }
  }

  return <Modal show centered className={className} data-bs-theme={theme} aria-labelledby={titleId}
    onHide={() => { if (!pending.current) onDismiss(); }}>
    <Modal.Header closeButton={!busy}><Modal.Title id={titleId}>Delete {kind}?</Modal.Title></Modal.Header>
    <Modal.Body>Delete “{name}” permanently? This cannot be undone.</Modal.Body>
    <Modal.Footer>
      <Button autoFocus variant="secondary" disabled={busy} onClick={onDismiss}>Cancel</Button>
      <Button variant="danger" disabled={busy} onClick={() => void confirm()}>{busy ? 'Deleting…' : 'Delete'}</Button>
    </Modal.Footer>
  </Modal>;
}
