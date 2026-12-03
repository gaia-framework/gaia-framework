import React, { useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import './SecurityModal.css';

const buildPasskeyErrorMessage = (error: string) => {
  const match = error.match(/The RP ID "([^"]+)" is invalid for this domain/i);
  if (!match) {
    return error;
  }

  const configuredRpId = match[1];
  const currentHost = window.location.hostname;
  return `Passkeys are configured for ${configuredRpId}, but this admin app is running on ${currentHost}. Use an admin URL under the same passkey domain, or reconfigure the WebAuthn RP ID and allowed origins so both surfaces share a valid domain.`;
};

type Props = {
  show: boolean;
  theme?: 'light' | 'dark';
  loading: boolean;
  error: string | null;
  reauthenticationRequired?: boolean;
  onClose: () => void;
  onReauthenticate?: () => void;
  onSubmit: (nickname?: string) => Promise<void>;
};

const AddPasskeyModal: React.FC<Props> = ({
  show,
  theme = 'dark',
  loading,
  error,
  reauthenticationRequired = false,
  onClose,
  onReauthenticate,
  onSubmit,
}) => {
  const [nickname, setNickname] = useState('');
  const displayError = error ? buildPasskeyErrorMessage(error) : null;

  const handleSubmit = async () => {
    const trimmedNickname = nickname.trim();

    await onSubmit(trimmedNickname || undefined);
  };

  const handleExited = () => {
    setNickname('');
  };

  return (
    <Modal show={show} onHide={() => !loading && onClose()} onExited={handleExited} centered aria-labelledby="gaia-add-passkey-title" className={`settings-nested-modal gaia-security-modal ${theme}`}>
      <Modal.Header closeButton={!loading}>
        <Modal.Title as="h2" id="gaia-add-passkey-title">Add Passkey</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p className="text-muted">
          Register a passkey for phishing-resistant sign-in and higher-assurance account actions. The label is optional and only helps distinguish devices inside account settings.
        </p>
        {displayError ? <Alert variant="danger" className="settings-nested-alert">{displayError}</Alert> : null}
        <Form>
          <Form.Group controlId="gaia-add-passkey-nickname">
            <Form.Label>Nickname</Form.Label>
            <Form.Control type="text" value={nickname} onChange={(event) => setNickname(event.target.value)} placeholder="Optional label" maxLength={80} disabled={loading} aria-describedby="gaia-add-passkey-help" />
            <Form.Text id="gaia-add-passkey-help" className="text-muted">This label is only shown inside your GAIA account settings.</Form.Text>
          </Form.Group>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onClose} disabled={loading}>Cancel</Button>
        {reauthenticationRequired && onReauthenticate ? (
          <Button variant="primary" onClick={onReauthenticate} disabled={loading}>Sign In Again</Button>
        ) : (
          <Button variant="primary" onClick={() => void handleSubmit()} disabled={loading}>
            {loading ? <><Spinner size="sm" animation="border" className="me-2" />Adding...</> : 'Continue'}
          </Button>
        )}
      </Modal.Footer>
    </Modal>
  );
};

export default AddPasskeyModal;
