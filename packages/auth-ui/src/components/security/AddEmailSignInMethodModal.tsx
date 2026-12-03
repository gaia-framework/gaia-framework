import React, { useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import './SecurityModal.css';

type Props = {
  show: boolean;
  theme?: 'light' | 'dark';
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (email: string, password: string) => Promise<void>;
};

const AddEmailSignInMethodModal: React.FC<Props> = ({ show, theme = 'dark', loading, error, onClose, onSubmit }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (!email.trim()) {
      setValidationError('Email is required.');

      return;
    }

    if (password.length < 8) {
      setValidationError('Password must be at least 8 characters.');

      return;
    }

    if (password !== confirmPassword) {
      setValidationError('Passwords do not match.');

      return;
    }

    setValidationError(null);

    await onSubmit(email.trim(), password);
  };

  const handleExited = () => {
    setEmail('');
    setPassword('');
    setConfirmPassword('');
    setValidationError(null);
  };

  return (
    <Modal show={show} onHide={() => !loading && onClose()} onExited={handleExited} centered aria-labelledby="gaia-add-email-title" className={`settings-nested-modal gaia-security-modal ${theme}`}>
      <Modal.Header closeButton={!loading}>
        <Modal.Title as="h2" id="gaia-add-email-title">Add Email Sign-In</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p className="text-muted">
          Add a GAIA-native email/password sign-in method to this account. We will send a confirmation email before it becomes usable.
        </p>
        {validationError ? <Alert variant="danger">{validationError}</Alert> : null}
        {error ? <Alert variant="danger">{error}</Alert> : null}
        <Form>
          <Form.Group className="mb-3" controlId="gaia-add-email-address">
            <Form.Label>Email</Form.Label>
            <Form.Control type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" disabled={loading} />
          </Form.Group>
          <Form.Group className="mb-3" controlId="gaia-add-email-password">
            <Form.Label>Password</Form.Label>
            <Form.Control type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Choose a password" disabled={loading} aria-describedby="gaia-add-email-password-help" />
            <Form.Text id="gaia-add-email-password-help">Use at least 8 characters.</Form.Text>
          </Form.Group>
          <Form.Group controlId="gaia-add-email-confirm-password">
            <Form.Label>Confirm Password</Form.Label>
            <Form.Control type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Confirm password" disabled={loading} />
          </Form.Group>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onClose} disabled={loading}>Cancel</Button>
        <Button variant="primary" onClick={() => void handleSubmit()} disabled={loading}>
          {loading ? <><Spinner size="sm" animation="border" className="me-2" />Saving...</> : 'Enable Email Sign-In'}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default AddEmailSignInMethodModal;
