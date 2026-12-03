import React from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import './LoginTotpChallengeModal.css';

interface LoginTotpChallengeModalProps {
  show: boolean;
  theme?: 'light' | 'dark';
  backupCodesRemaining?: number;
  code: string;
  loading: boolean;
  error: string | null;
  onCodeChange: (value: string) => void;
  onSubmit: () => void | Promise<void>;
  onCancel?: () => void | Promise<void>;
}

const LoginTotpChallengeModal: React.FC<LoginTotpChallengeModalProps> = ({
  show,
  theme = 'dark',
  backupCodesRemaining,
  code,
  loading,
  error,
  onCodeChange,
  onSubmit,
  onCancel,
}) => {
  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void onSubmit();
  };

  const handleClose = () => {
    if (!loading && onCancel) {
      void onCancel();
    }
  };

  return (
    <Modal
      show={show}
      onHide={handleClose}
      centered
      backdrop={onCancel ? true : 'static'}
      keyboard={Boolean(onCancel) && !loading}
      aria-labelledby="login-totp-title"
      className={`login-totp-modal ${theme}`}
    >
      <Modal.Header>
        <Modal.Title as="h2" id="login-totp-title">Authenticator App Verification</Modal.Title>
        {onCancel ? <button type="button" className="btn-close" aria-label="Close" onClick={handleClose} disabled={loading} /> : null}
      </Modal.Header>
      <Form onSubmit={handleSubmit}>
        <Modal.Body>
          <p className="mb-3">Enter the current code from your authenticator app to finish signing in.</p>
          {backupCodesRemaining ? (
            <Alert variant="secondary">
              Backup codes are accepted here. Remaining codes: {backupCodesRemaining}.
            </Alert>
          ) : null}
          {error ? <Alert variant="danger">{error}</Alert> : null}
          <Form.Group controlId="login-totp-code">
            <Form.Label>Code</Form.Label>
            <Form.Control
              autoFocus
              autoComplete="one-time-code"
              value={code}
              onChange={(event) => onCodeChange(event.target.value)}
              placeholder="123456 or ABCD-EFGH"
              disabled={loading}
            />
          </Form.Group>
        </Modal.Body>
        <Modal.Footer>
          {onCancel ? (
            <Button variant="secondary" type="button" disabled={loading} onClick={handleClose}>
              Cancel
            </Button>
          ) : null}
          <Button variant="primary" type="submit" disabled={loading}>
            {loading ? <><Spinner animation="border" size="sm" className="me-2" />Verifying...</> : 'Verify and Sign In'}
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
};

export default LoginTotpChallengeModal;
