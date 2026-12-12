import React, { useEffect, useRef, useState } from 'react';
import { Button, Spinner } from 'react-bootstrap';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../hooks';
import { UserService } from '../../services/UserService';
import './ConfirmAccountEmailPage.css';

type ConfirmationState = 'confirming' | 'confirmed' | 'failed';
type AccountEmailConfirmationService = Pick<UserService, 'confirmAccountEmailChange' | 'getMe'>;
let capturedConfirmationToken: string | null | undefined;
const defaultUserService = new UserService();

const tokenFromLocation = (): string | null => {
  if (capturedConfirmationToken !== undefined) return capturedConfirmationToken;
  const url = new URL(window.location.href);
  capturedConfirmationToken = url.searchParams.get('token');
  window.history.replaceState({}, document.title, url.pathname);
  return capturedConfirmationToken;
};

interface ConfirmAccountEmailPageProps {
  userService?: AccountEmailConfirmationService;
}

const ConfirmAccountEmailPage: React.FC<ConfirmAccountEmailPageProps> = ({
  userService = defaultUserService,
}) => {
  const navigate = useNavigate();
  const { loggedIn, setCurrentUser } = useAuth();
  const [token] = useState(tokenFromLocation);
  const confirmation = useRef<Promise<void> | null>(null);
  const [state, setState] = useState<ConfirmationState>('confirming');
  const [message, setMessage] = useState('Confirming your new account email...');

  useEffect(() => {
    if (!token) {
      setState('failed');
      setMessage('This confirmation link is incomplete or invalid.');
      return;
    }
    if (capturedConfirmationToken === token) capturedConfirmationToken = undefined;

    confirmation.current ??= userService.confirmAccountEmailChange(token).then(() => undefined);

    void confirmation.current.then(async () => {
      if (loggedIn) {
        try { setCurrentUser(await userService.getMe()); } catch { /* The email change remains complete while offline. */ }
      }
      setState('confirmed');
      setMessage('Your GAIA account email has been changed. Other signed-in sessions were revoked.');
    }).catch(error => {
      setState('failed');
      setMessage(error instanceof Error ? error.message : 'This confirmation link could not be used.');
    });
  }, [loggedIn, setCurrentUser, token, userService]);

  return (
    <main className="account-email-confirmation-page">
      <section className="account-email-confirmation-panel gaia-themed-actions" aria-live="polite">
        <div className={`account-email-confirmation-icon account-email-confirmation-icon--${state}`} aria-hidden="true">
          {state === 'confirming' ? <Spinner animation="border" size="sm" /> : state === 'confirmed' ? 'OK' : '!'}
        </div>
        <h1>{state === 'confirming' ? 'Confirming email' : state === 'confirmed' ? 'Email changed' : 'Confirmation failed'}</h1>
        <p>{message}</p>
        {state !== 'confirming' ? (
          <Button variant="primary" onClick={() => navigate(loggedIn ? '/' : '/login')}>
            {loggedIn ? 'Return to GAIA' : 'Go to sign in'}
          </Button>
        ) : null}
      </section>
    </main>
  );
};

export default ConfirmAccountEmailPage;
