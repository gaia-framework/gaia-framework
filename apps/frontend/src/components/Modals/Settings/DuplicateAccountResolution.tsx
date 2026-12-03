import React, { useState } from 'react';
import { Button, Alert, Form, Modal, Spinner } from 'react-bootstrap';
import { useAuth } from '../../../hooks';
import { useServices } from '../../../hooks/useServices';
import { useTheme } from '../../../hooks/useTheme';
import type { DuplicateAccountSummary } from '../../../services/UserService';

const DELETE_DUPLICATE_CONFIRMATION_TEXT = 'DELETE DUPLICATE ACCOUNT';

interface DuplicateAccountResolutionProps {
  hasEmailIdentity: boolean;
  hasPasskey?: boolean;
  hasTotp?: boolean;
  federatedVerificationProvider?: 'msentra' | 'apple' | 'google';
  verificationToken?: string;
  verificationExpiresAt?: string;
  passkeyVerificationToken?: string;
  passkeyVerificationExpiresAt?: string;
  totpVerificationToken?: string;
  totpVerificationExpiresAt?: string;
  verificationInProgress?: boolean;
  passkeyVerificationInProgress?: boolean;
  totpVerificationInProgress?: boolean;
  onRequestFederatedVerification?: () => Promise<void>;
  onRequestPasskeyVerification?: () => Promise<void>;
  onRequestTotpVerification?: () => Promise<void>;
}

const DuplicateAccountResolution: React.FC<DuplicateAccountResolutionProps> = ({
  hasEmailIdentity,
  hasPasskey = false,
  hasTotp = false,
  federatedVerificationProvider,
  verificationToken,
  verificationExpiresAt,
  passkeyVerificationToken,
  passkeyVerificationExpiresAt,
  totpVerificationToken,
  totpVerificationExpiresAt,
  verificationInProgress = false,
  passkeyVerificationInProgress = false,
  totpVerificationInProgress = false,
  onRequestFederatedVerification,
  onRequestPasskeyVerification,
  onRequestTotpVerification,
}) => {
  const { accessToken, logout } = useAuth();
  const { userService } = useServices();
  const { theme } = useTheme();
  const [showConfirm, setShowConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<DuplicateAccountSummary | null>(null);
  const [success, setSuccess] = useState(false);
  const [confirmationText, setConfirmationText] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');

  const verificationLabel = federatedVerificationProvider === 'msentra'
    ? 'Microsoft'
    : federatedVerificationProvider === 'apple'
      ? 'Apple'
      : federatedVerificationProvider === 'google'
        ? 'Google'
        : 'identity provider';
  const hasValidFederatedVerification = Boolean(!hasEmailIdentity && federatedVerificationProvider && verificationToken);
  const hasValidPasskeyVerification = Boolean(passkeyVerificationToken && passkeyVerificationExpiresAt && new Date(passkeyVerificationExpiresAt).getTime() > Date.now());
  const hasValidTotpVerification = Boolean(totpVerificationToken && totpVerificationExpiresAt && new Date(totpVerificationExpiresAt).getTime() > Date.now());

  const handleOpenConfirm = async () => {
    setError(null);
    setSummary(null);
    setConfirmationText('');
    setCurrentPassword('');
    setShowConfirm(true);
    setSummaryLoading(true);

    try {
      const result = await userService.getDuplicateAccountSummary(accessToken || undefined);
      setSummary(result.summary);
    } catch (err: any) {
      setError(err.message || 'Failed to load duplicate account summary.');
    } finally {
      setSummaryLoading(false);
    }
  };

  const handleResolve = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await userService.resolveDuplicateAccount(
        {
          confirmationText,
          currentPassword: currentPassword || undefined,
          verificationToken: hasValidFederatedVerification ? verificationToken : undefined,
          passkeyVerificationToken: hasValidPasskeyVerification ? passkeyVerificationToken : undefined,
          totpVerificationToken: hasValidTotpVerification ? totpVerificationToken : undefined,
        },
        accessToken || undefined,
      );
      setSummary(result.summary);
      setSuccess(true);
      setShowConfirm(false);
      await logout();
    } catch (err: any) {
      setError(err.message || 'Failed to resolve duplicate account.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={`account-section ${theme}`}>
      <div className="account-option-card__header">
        <div>
          <div className="account-option-card__eyebrow">Permanent Cleanup</div>
          <h5 className="account-option-card__title">Resolve Duplicate Account</h5>
        </div>
        <span className="account-option-card__badge">No Recovery</span>
      </div>
      <Alert variant="danger">
        <strong>Duplicate Account Resolution</strong><br />
        This action is <b>destructive</b> and will <b>permanently delete</b> this account and all its data. This is only for cleaning up a duplicate account so you can link its sign-in method to your real account.<br />
        <ul>
          <li>All data (conversations, integrations, API keys, etc.) will be deleted.</li>
          <li>All sessions will be revoked immediately.</li>
          <li>Sign-in methods will be released for linking elsewhere.</li>
        </ul>
        <b>This cannot be undone.</b>
      </Alert>
      <div className="account-option-card__actions">
        <Button variant="danger" onClick={handleOpenConfirm} disabled={loading || success}>
          Resolve Duplicate Account
        </Button>
      </div>
      <Modal aria-labelledby="duplicateaccountresolution-confirm-duplicate-account-resolution" show={showConfirm} onHide={() => setShowConfirm(false)} centered className={`settings-nested-modal ${theme}`}>
        <Modal.Header closeButton>
          <Modal.Title id="duplicateaccountresolution-confirm-duplicate-account-resolution">Confirm Duplicate Account Resolution</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Alert variant="danger">
            Are you sure you want to <b>permanently delete</b> this account and all its data? This action cannot be undone.<br />
            <br />
            <b>Summary:</b>
            {summaryLoading ? <Spinner animation="border" size="sm" /> : summary ? (
              <ul>
                <li>Conversations: {summary.conversations}</li>
                <li>Integrations: {summary.integrations}</li>
                <li>API Keys: {summary.apiKeys}</li>
                <li>Workspaces: {summary.workspaces}</li>
              </ul>
            ) : <span>All account data will be deleted.</span>}
          </Alert>
          <Form.Group className="mb-3" controlId="duplicateAccountConfirmationText">
            <Form.Label>Type <strong>{DELETE_DUPLICATE_CONFIRMATION_TEXT}</strong> to continue</Form.Label>
            <Form.Control value={confirmationText} onChange={(event) => setConfirmationText(event.target.value)} />
          </Form.Group>
          {hasEmailIdentity && (
            <Form.Group className="mb-3" controlId="duplicateAccountCurrentPassword">
              <Form.Label>Current password</Form.Label>
              <Form.Control type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
              <Form.Text muted>
                Required for accounts that use email/password sign-in.
              </Form.Text>
            </Form.Group>
          )}
          {hasPasskey && (
            <div className="mb-3">
              <Form.Label>Fresh passkey verification</Form.Label>
              <div className="d-flex flex-column gap-2">
                <Button
                  variant={hasValidPasskeyVerification ? 'success' : 'outline-primary'}
                  onClick={() => void onRequestPasskeyVerification?.()}
                  disabled={passkeyVerificationInProgress || loading || summaryLoading}
                >
                  {passkeyVerificationInProgress ? <Spinner animation="border" size="sm" /> : hasValidPasskeyVerification ? 'Verified with passkey' : 'Verify with passkey'}
                </Button>
                <Form.Text muted>
                  Passkey verification can approve this permanent cleanup.
                  {passkeyVerificationExpiresAt ? ` Current verification expires at ${new Date(passkeyVerificationExpiresAt).toLocaleTimeString()}.` : ''}
                </Form.Text>
              </div>
            </div>
          )}
          {hasTotp && (
            <div className="mb-3">
              <Form.Label>Fresh authenticator app verification</Form.Label>
              <div className="d-flex flex-column gap-2">
                <Button
                  variant={hasValidTotpVerification ? 'success' : 'outline-primary'}
                  onClick={() => void onRequestTotpVerification?.()}
                  disabled={totpVerificationInProgress || loading || summaryLoading}
                >
                  {totpVerificationInProgress ? <Spinner animation="border" size="sm" /> : hasValidTotpVerification ? 'Verified with authenticator app' : 'Verify with authenticator app'}
                </Button>
                <Form.Text muted>
                  Authenticator app or backup-code verification can approve this permanent cleanup.
                  {totpVerificationExpiresAt ? ` Current verification expires at ${new Date(totpVerificationExpiresAt).toLocaleTimeString()}.` : ''}
                </Form.Text>
              </div>
            </div>
          )}
          {!hasEmailIdentity && federatedVerificationProvider && (
            <div className="mb-3">
              <Form.Label>Fresh {verificationLabel} verification</Form.Label>
              <div className="d-flex flex-column gap-2">
                <Button
                  variant={hasValidFederatedVerification ? 'success' : 'outline-primary'}
                  onClick={() => void onRequestFederatedVerification?.()}
                  disabled={verificationInProgress || loading || summaryLoading}
                >
                  {verificationInProgress ? <Spinner animation="border" size="sm" /> : hasValidFederatedVerification ? `Verified with ${verificationLabel}` : `Verify with ${verificationLabel}`}
                </Button>
                <Form.Text muted>
                  Required for federated-only accounts before permanent duplicate cleanup.
                  {verificationExpiresAt ? ` Current verification expires at ${new Date(verificationExpiresAt).toLocaleTimeString()}.` : ''}
                </Form.Text>
              </div>
            </div>
          )}
          {error && <Alert variant="danger">{error}</Alert>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setShowConfirm(false)} disabled={loading || summaryLoading}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={handleResolve}
            disabled={loading || summaryLoading || success || confirmationText !== DELETE_DUPLICATE_CONFIRMATION_TEXT || (!hasValidPasskeyVerification && !hasValidTotpVerification && !hasEmailIdentity && Boolean(federatedVerificationProvider) && !hasValidFederatedVerification)}
          >
            {loading ? <Spinner animation="border" size="sm" /> : 'Yes, Delete and Release'}
          </Button>
        </Modal.Footer>
      </Modal>
      {success && <Alert variant="success">Duplicate account deleted successfully.</Alert>}
    </div>
  );
};

export default DuplicateAccountResolution;
