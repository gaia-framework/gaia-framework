import React, { useEffect, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import './SecurityModal.css';

type Props = {
  show: boolean;
  theme?: 'light' | 'dark';
  loading: boolean;
  error: string | null;
  currentNickname?: string;
  passkeyLabel: string;
  onClose: () => void;
  onSubmit: (nickname?: string) => Promise<void>;
};

const EditPasskeyNicknameModal: React.FC<Props> = ({
  show,
  theme = 'dark',
  loading,
  error,
  currentNickname,
  passkeyLabel,
  onClose,
  onSubmit,
}) => {
  const [nickname, setNickname] = useState('');

  useEffect(() => {
    if (show) {
      setNickname(currentNickname?.trim() || '');
    }
  }, [currentNickname, show]);

  const handleSubmit = async () => {
    const trimmedNickname = nickname.trim();

    await onSubmit(trimmedNickname || undefined);
  };

  return (
    <Modal show={show} onHide={() => !loading && onClose()} centered aria-labelledby="gaia-edit-passkey-title" className={`settings-nested-modal gaia-security-modal ${theme}`}>
      <Modal.Header closeButton={!loading}>
        <Modal.Title as="h2" id="gaia-edit-passkey-title">Edit passkey nickname</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p className="text-muted">
          Update the label GAIA shows for <strong>{passkeyLabel}</strong>. Leave it blank if you want GAIA to fall back to the recognized maker or a generic passkey label.
        </p>
        {error ? <Alert variant="danger">{error}</Alert> : null}
        <Form>
          <Form.Group controlId="gaia-edit-passkey-nickname">
            <Form.Label>Nickname</Form.Label>
            <Form.Control type="text" value={nickname} onChange={(event) => setNickname(event.target.value)} placeholder="Optional label" maxLength={80} disabled={loading} aria-describedby="gaia-edit-passkey-help" />
            <Form.Text id="gaia-edit-passkey-help" className="text-muted">This label is only shown inside your GAIA account settings.</Form.Text>
          </Form.Group>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onClose} disabled={loading}>Cancel</Button>
        <Button variant="primary" onClick={() => void handleSubmit()} disabled={loading}>
          {loading ? <><Spinner size="sm" animation="border" className="me-2" />Saving...</> : 'Save nickname'}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default EditPasskeyNicknameModal;
