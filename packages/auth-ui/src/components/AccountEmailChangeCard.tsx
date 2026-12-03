import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import type { AccountEmailChangeStatus } from '@gaia-framework/browser-sdk';
import './AccountEmailChangeCard.css';

export interface AccountEmailChangeCardProps {
  currentEmail?: string | null;
  pending: AccountEmailChangeStatus;
  theme?: 'light' | 'dark';
  loading?: boolean;
  canUsePassword?: boolean;
  canUsePasskey?: boolean;
  onRequest: (input: { newEmail: string; currentPassword?: string; passkeyVerificationToken?: string }) => Promise<void>;
  onPasskeyVerification?: () => Promise<string>;
  onReauthenticate?: () => Promise<void> | void;
  onResend: () => Promise<void>;
  onCancel: () => Promise<void>;
}

const maskEmail = (email?: string): string => {
  if (!email) return 'the new address';
  const [local, domain] = email.split('@');
  if (!domain) return email;
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(6, Math.max(2, local.length - 2)))}@${domain}`;
};

export const AccountEmailChangeCard: React.FC<AccountEmailChangeCardProps> = ({
  currentEmail,
  pending,
  theme = 'light',
  loading = false,
  canUsePassword = false,
  canUsePasskey = false,
  onRequest,
  onPasskeyVerification,
  onReauthenticate,
  onResend,
  onCancel,
}) => {
  const [showDialog, setShowDialog] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [busy, setBusy] = useState<'request' | 'passkey' | 'reauthenticate' | 'resend' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const eligibleEmails = pending.eligibleEmails ?? [];
  const deliveryAvailable = pending.availability === 'available';
  const selectedEmail = eligibleEmails.find(candidate => candidate.email === newEmail);
  const selectedCanUsePassword = canUsePassword && selectedEmail?.providers.includes('email') === true;

  useEffect(() => {
    if (pending.status !== 'pending') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [pending.status]);

  useEffect(() => {
    if (!showDialog) return;
    if (!eligibleEmails.some(candidate => candidate.email === newEmail)) {
      setNewEmail(eligibleEmails[0]?.email ?? '');
    }
  }, [eligibleEmails, newEmail, showDialog]);

  useEffect(() => {
    if (!selectedCanUsePassword) {
      setCurrentPassword('');
    }
  }, [selectedCanUsePassword]);

  const resendSeconds = useMemo(() => {
    if (!pending.resendAvailableAt) return 0;
    return Math.max(0, Math.ceil((new Date(pending.resendAvailableAt).getTime() - now) / 1_000));
  }, [now, pending.resendAvailableAt]);

  const submit = async (passkeyVerificationToken?: string) => {
    setBusy(passkeyVerificationToken ? 'passkey' : 'request');
    setError(null);
    setNotice(null);
    try {
      await onRequest({
        newEmail: newEmail.trim(),
        currentPassword: selectedCanUsePassword ? currentPassword || undefined : undefined,
        passkeyVerificationToken,
      });
      setCurrentPassword('');
      setShowDialog(false);
      setNotice('Confirmation sent. Your current account email is unchanged until the new mailbox confirms it.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The email change could not be requested.');
    } finally {
      setBusy(null);
    }
  };

  const verifyWithPasskey = async () => {
    if (!onPasskeyVerification) return;
    setBusy('passkey');
    setError(null);
    try {
      const token = await onPasskeyVerification();
      await submit(token);
    } catch (verificationError) {
      setBusy(null);
      setError(verificationError instanceof Error ? verificationError.message : 'Passkey verification failed.');
    }
  };

  const reauthenticate = async () => {
    if (!onReauthenticate) return;
    setBusy('reauthenticate');
    setError(null);
    try {
      await onReauthenticate();
    } catch (reauthenticationError) {
      setBusy(null);
      setError(reauthenticationError instanceof Error
        ? reauthenticationError.message
        : 'GAIA sign-in verification failed.');
    }
  };

  const runAction = async (action: 'resend' | 'cancel', operation: () => Promise<void>) => {
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      await operation();
      setNotice(action === 'resend' ? 'A new confirmation email was sent.' : 'The pending email change was cancelled.');
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : `The request could not be ${action === 'resend' ? 'resent' : 'cancelled'}.`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      className={`gaia-account-email-card ${theme}`}
      aria-labelledby="gaia-account-email-title"
      aria-busy={loading || undefined}
    >
      <div className="gaia-account-email-card__header">
        <div>
          <span className="gaia-account-email-card__eyebrow">Recovery and contact</span>
          <h6 id="gaia-account-email-title">Account email</h6>
          <p>{currentEmail?.trim() || 'Email unavailable'}</p>
        </div>
        <Button
          variant="outline-primary"
          size="sm"
          disabled={!deliveryAvailable || loading || busy !== null || eligibleEmails.length === 0}
          onClick={() => setShowDialog(true)}
        >
          Change email
        </Button>
      </div>

      {loading ? (
        <p className="gaia-account-email-card__sr-status" role="status">
          Checking account email options...
        </p>
      ) : !deliveryAvailable ? (
        <p className="gaia-account-email-card__availability" role="status">
          Account email changes require outbound email delivery on this deployment.
        </p>
      ) : eligibleEmails.length === 0 ? (
        <p className="gaia-account-email-card__empty">
          Link and verify another email-based sign-in method in Account Access before changing this address.
        </p>
      ) : null}

      {pending.status === 'pending' ? (
        <div className="gaia-account-email-card__pending" role="status">
          <div>
            <strong>Waiting for confirmation</strong>
            <span>{maskEmail(pending.email)}</span>
            {pending.expiresAt ? <small>Expires {new Date(pending.expiresAt).toLocaleString()}</small> : null}
          </div>
          <div className="gaia-account-email-card__pending-actions">
            <Button variant="outline-secondary" size="sm" disabled={!deliveryAvailable || busy !== null || resendSeconds > 0}
              onClick={() => void runAction('resend', onResend)}>
              {busy === 'resend' ? <Spinner size="sm" animation="border" /> : resendSeconds > 0 ? `Resend in ${resendSeconds}s` : 'Resend'}
            </Button>
            <Button variant="outline-danger" size="sm" disabled={busy !== null}
              onClick={() => void runAction('cancel', onCancel)}>
              {busy === 'cancel' ? <Spinner size="sm" animation="border" /> : 'Cancel'}
            </Button>
          </div>
        </div>
      ) : null}

      {notice ? <Alert variant="success" className="mt-3 mb-0" role="status">{notice}</Alert> : null}
      {error ? <Alert variant="danger" className="mt-3 mb-0" role="alert">{error}</Alert> : null}

      <Modal aria-labelledby="accountemailchangecard-change-account-email"
        className={`gaia-account-email-modal ${theme}`}
        backdropClassName="gaia-account-email-backdrop"
        show={showDialog}
        onHide={() => busy === null && setShowDialog(false)}
        centered
      >
        <Modal.Header closeButton><Modal.Title id="accountemailchangecard-change-account-email">Change account email</Modal.Title></Modal.Header>
        <Modal.Body>
          <p className="gaia-account-email-modal__copy">Choose a verified email already linked to this GAIA account. Your current email remains active until the selected mailbox confirms the change.</p>
          <Form.Group className="mb-3">
            <Form.Label htmlFor="gaia-account-email-candidate">New email</Form.Label>
            <Form.Select id="gaia-account-email-candidate" value={newEmail} autoFocus onChange={event => setNewEmail(event.target.value)}>
              {eligibleEmails.map(candidate => (
                <option key={candidate.email} value={candidate.email}>
                  {candidate.email} ({candidate.providers.map(provider => provider === 'msentra' ? 'Microsoft' : provider === 'email' ? 'Email' : `${provider[0].toUpperCase()}${provider.slice(1)}`).join(', ')})
                </option>
              ))}
            </Form.Select>
          </Form.Group>
          <div className="gaia-account-email-modal__verification">
            <strong>Confirm this protected change</strong>
            <p>GAIA will first use your recent sign-in. If it is no longer recent, verify with one of the options below.</p>
          </div>
          {selectedCanUsePassword ? (
            <Form.Group>
              <Form.Label htmlFor="gaia-account-email-password">GAIA password <span className="gaia-account-email-modal__optional">(optional)</span></Form.Label>
              <Form.Control id="gaia-account-email-password" type="password" value={currentPassword} autoComplete="current-password"
                onChange={event => setCurrentPassword(event.target.value)} />
              <Form.Text>Use only the password for GAIA email sign-in. Never enter a Google, Microsoft, or Apple password here.</Form.Text>
            </Form.Group>
          ) : (
            <p className="gaia-account-email-modal__sso-note">
              This account does not have a GAIA email password. GAIA will never ask for your Google, Microsoft, or Apple password.
            </p>
          )}
          {error ? <Alert variant="danger" className="mt-3 mb-0" role="alert">{error}</Alert> : null}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" disabled={busy !== null} onClick={() => setShowDialog(false)}>Cancel</Button>
          {canUsePasskey && onPasskeyVerification ? (
            <Button variant="outline-primary" disabled={!newEmail.trim() || busy !== null} onClick={() => void verifyWithPasskey()}>
              {busy === 'passkey' ? <Spinner size="sm" animation="border" /> : 'Verify with passkey'}
            </Button>
          ) : null}
          {onReauthenticate ? (
            <Button variant="outline-primary" disabled={busy !== null} onClick={() => void reauthenticate()}>
              {busy === 'reauthenticate' ? <Spinner size="sm" animation="border" /> : 'Sign in to GAIA again'}
            </Button>
          ) : null}
          <Button variant="primary" disabled={!newEmail.trim() || busy !== null} onClick={() => void submit()}>
            {busy === 'request' ? <Spinner size="sm" animation="border" /> : 'Send confirmation'}
          </Button>
        </Modal.Footer>
      </Modal>
    </section>
  );
};
