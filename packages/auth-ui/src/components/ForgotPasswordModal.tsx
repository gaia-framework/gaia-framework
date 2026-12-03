import React, { useState } from 'react';
import { Button, Form, Modal } from 'react-bootstrap';
import { toast } from 'react-toastify';
import { ApiClientError, type AuthClient, type TurnstileChallengeDetails } from '@gaia-framework/browser-sdk';
import TurnstileChallenge from './TurnstileChallenge';
import './ForgotPasswordModal.css';

export interface ForgotPasswordModalProps {
  show: boolean;
  theme?: 'light' | 'dark';
  authService: Pick<AuthClient, 'forgotPassword'>;
  handleClose: () => void;
}

const ForgotPasswordModal: React.FC<ForgotPasswordModalProps> = ({
  show,
  theme = 'dark',
  authService,
  handleClose,
}) => {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [turnstileChallenge, setTurnstileChallenge] = useState<TurnstileChallengeDetails | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [turnstileMessage, setTurnstileMessage] = useState<string | null>(null);

  const resetChallengeState = () => {
    setTurnstileChallenge(null);
    setTurnstileToken(null);
    setTurnstileMessage(null);
    setTurnstileResetKey(0);
  };

  const closeModal = () => {
    resetChallengeState();
    handleClose();
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);

    try {
      await authService.forgotPassword(email, turnstileToken ?? undefined);
      toast.success('If an account with that email exists, a password reset link has been sent.');
      closeModal();
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'turnstile_required' && error.details) {
        setTurnstileChallenge(error.details as TurnstileChallengeDetails);
        setTurnstileToken(null);
        setTurnstileResetKey((current) => current + 1);
        setTurnstileMessage(error.message);
      } else {
        toast.error('Error sending password reset email.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal aria-labelledby="forgotpasswordmodal-forgot-password" show={show} onHide={closeModal} centered className={`forgot-password-modal ${theme}`} backdropClassName="forgot-password-backdrop">
      <Modal.Header closeButton>
        <Modal.Title id="forgotpasswordmodal-forgot-password">Forgot Password</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Form onSubmit={handleSubmit}>
          <Form.Group controlId="forgot-password-email">
            <Form.Label>Email address</Form.Label>
            <Form.Control
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              autoFocus
            />
          </Form.Group>
          {turnstileChallenge ? (
            <div className="forgot-password-modal__turnstile mt-3">
              <div className="forgot-password-modal__turnstile-label">Verification required</div>
              <div className="forgot-password-modal__turnstile-message mb-2">
                {turnstileMessage ?? 'Additional verification is required before another password reset email can be sent.'}
              </div>
              <TurnstileChallenge
                siteKey={turnstileChallenge.siteKey}
                action={turnstileChallenge.action}
                resetKey={turnstileResetKey}
                onTokenChange={setTurnstileToken}
              />
            </div>
          ) : null}
          <Button
            variant="primary"
            type="submit"
            disabled={loading || Boolean(turnstileChallenge && !turnstileToken)}
            className="w-100 mt-3"
          >
            {loading ? 'Sending...' : turnstileChallenge ? 'Verify and Send Reset Link' : 'Send Reset Link'}
          </Button>
        </Form>
      </Modal.Body>
    </Modal>
  );
};

export default ForgotPasswordModal;