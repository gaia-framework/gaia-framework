import React, { useEffect, useState } from 'react';
import { Alert, Button, Form, Spinner } from 'react-bootstrap';
import { useAuth } from '../../../hooks';
import { useServices } from '../../../hooks/useServices';
import { useTheme } from '../../../hooks/useTheme';
import logger from '../../../utils/logger';
import './ProfileSettings.css';
import { AccountEmailChangeCard, SignedInAccountSummary } from '@gaia-framework/auth-ui';
import type { AccountEmailChangeStatus } from '../../../services/UserService';
import { completePasskeyStepUpFlow } from '../../../services/AuthService';
import { isPasskeySupported, verifyWithPasskey } from '../../../lib/auth/passkeys';

const ProfileSettings: React.FC = () => {
  const { accessToken, clearAuthState, currentUser, setCurrentUser } = useAuth();
  const { authService, userService } = useServices();
  const { theme } = useTheme();
  const [profileName, setProfileName] = useState(currentUser?.name ?? '');
  const [loading, setLoading] = useState(false);
  const [emailChangeLoading, setEmailChangeLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [emailChange, setEmailChange] = useState<AccountEmailChangeStatus>({ availability: 'available', status: 'none', eligibleEmails: [] });

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const [user, accountEmailChangeStatus] = await Promise.all([
          userService.getMe(accessToken || undefined),
          userService.getAccountEmailChangeStatus(accessToken || undefined),
        ]);
        if (!cancelled) {
          setCurrentUser(user);
          setProfileName(user?.name ?? '');
          setEmailChange(accountEmailChangeStatus);
        }
      } catch (loadError) {
        logger.error('Failed to load profile settings:', loadError);
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : 'Failed to load profile settings.');
        }
      } finally {
        if (!cancelled) {
          setEmailChangeLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [accessToken, setCurrentUser, userService]);

  const requestEmailChange = async (input: { newEmail: string; currentPassword?: string; passkeyVerificationToken?: string }) => {
    setEmailChange(await userService.requestAccountEmailChange(input, accessToken || undefined));
  };

  const verifyEmailChangeWithPasskey = async (): Promise<string> => {
    if (!isPasskeySupported()) throw new Error('This browser does not support passkeys.');
    const result = await completePasskeyStepUpFlow(authService, 'account_email_change', {
      accessToken: accessToken || undefined,
      verifyWithPasskeyImpl: verifyWithPasskey,
    });
    return result.verificationToken;
  };

  const reauthenticateForEmailChange = async () => {
    try {
      await authService.logout();
    } catch {
      // The local session must still be cleared when the server is unavailable.
    }
    clearAuthState();
    window.location.assign('/login?redirect=%2F%23settings%2Fprofile&reauth=1');
  };

  const handleSave = async () => {
    setLoading(true);
    setMessage(null);
    setError(null);

    try {
      const user = await userService.updateProfileName(profileName, accessToken || undefined);
      setCurrentUser(user);
      setProfileName(user.name ?? '');
      setMessage('Profile updated.');
    } catch (saveError) {
      logger.error('Failed to update profile name:', saveError);
      setError(saveError instanceof Error ? saveError.message : 'Failed to update profile name.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={`profile-settings-root ${theme}`}>
      <div className="profile-settings-header">
        <div>
          <h2 className="settings-panel-title">Profile</h2>
          <p className="profile-settings-copy">
            Manage the display name and recovery email for your GAIA account.
          </p>
        </div>
      </div>

      {error ? <Alert variant="danger">{error}</Alert> : null}
      {message ? <Alert variant="success">{message}</Alert> : null}

      <SignedInAccountSummary
        name={currentUser?.name}
        email={currentUser?.email}
        className="profile-settings-account"
      />

      <AccountEmailChangeCard
        currentEmail={currentUser?.email}
        pending={emailChange}
        theme={theme}
        loading={emailChangeLoading}
        canUsePassword={(currentUser?.identities ?? []).some(identity => identity.provider === 'email' && Boolean(identity.verifiedAt))}
        canUsePasskey={(currentUser?.authenticators ?? []).some(authenticator => authenticator.type === 'webauthn')}
        onRequest={requestEmailChange}
        onPasskeyVerification={verifyEmailChangeWithPasskey}
        onReauthenticate={reauthenticateForEmailChange}
        onResend={async () => setEmailChange(await userService.resendAccountEmailChange(accessToken || undefined))}
        onCancel={async () => {
          await userService.cancelAccountEmailChange(accessToken || undefined);
          setEmailChange({ availability: emailChange.availability, status: 'none', eligibleEmails: emailChange.eligibleEmails });
        }}
      />

      <div className="settings-card profile-settings-card">
        <Form.Group>
          <Form.Label><strong>Display Name</strong></Form.Label>
          <Form.Control
            type="text"
            value={profileName}
            onChange={(event) => setProfileName(event.target.value)}
            placeholder="How your name appears in GAIA"
            maxLength={120}
          />
          <Form.Text className="text-muted d-block mt-2">
            Use your real name, team label, or whatever should represent you inside GAIA. This is not a username or login identifier.
          </Form.Text>
        </Form.Group>

        <div className="profile-settings-actions">
          <Button variant="primary" onClick={handleSave} disabled={loading}>
            {loading ? <Spinner animation="border" size="sm" /> : 'Save Profile'}
          </Button>
        </div>
      </div>
    </div>
  );
};

export default ProfileSettings;
