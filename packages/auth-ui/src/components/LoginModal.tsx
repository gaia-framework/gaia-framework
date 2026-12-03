import React, { useId, useRef, useState } from 'react';
import { Button, Form, Modal, Spinner } from 'react-bootstrap';
import './LoginModal.css';

export type SetLoading = (loading: boolean) => void;

export interface LoginModalProps {
  show: boolean;
  theme?: 'light' | 'dark';
  title?: string;
  handleClose: () => void;
  handleLogin: (identifier: string, password: string, setLoading: SetLoading) => void;
}

const LoginModal: React.FC<LoginModalProps> = ({
  show,
  theme = 'dark',
  title = 'Sign in with email',
  handleClose,
  handleLogin,
}) => {
  const formId = useId();
  const emailInput = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isLoading) return;

    setIsLoading(true);
    handleLogin(email, password, setIsLoading);
  };

  return (
    <Modal
      aria-labelledby={`${formId}-title`}
      centered
      scrollable
      show={show}
      onHide={handleClose}
      onEntered={() => {
        if (document.activeElement === emailInput.current?.closest('[role="dialog"]')) {
          emailInput.current?.focus();
        }
      }}
      onExited={() => setPassword('')}
      className="login-modal"
      data-bs-theme={theme}
    >
      <Modal.Header closeButton>
        <Modal.Title as="h2" id={`${formId}-title`}>{title}</Modal.Title>
      </Modal.Header>

      <Form className="login-modal__form" onSubmit={handleSubmit}>
        <Modal.Body className="d-grid gap-3">
          <Form.Group controlId={`${formId}-email`}>
            <Form.Label>Email</Form.Label>
            <Form.Control
              ref={emailInput}
              type="email"
              name="email"
              autoComplete="username"
              placeholder="name@example.com"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Form.Group>

          <Form.Group controlId={`${formId}-password`}>
            <Form.Label>Password</Form.Label>
            <Form.Control
              type="password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Form.Group>
        </Modal.Body>

        <Modal.Footer>
          <Button variant="secondary" onClick={handleClose}>Close</Button>
          <Button variant="primary" type="submit" disabled={isLoading}>
            {isLoading && <Spinner size="sm" className="me-2" aria-hidden="true" />}
            {isLoading ? 'Signing in…' : 'Sign in'}
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
};

export default LoginModal;
