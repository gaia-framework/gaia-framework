import AdminAuthBrand from '../../components/AdminAuthBrand';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TurnstileChallenge } from '@gaia-framework/auth-ui';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useTheme } from '../../hooks/useTheme';
import { ApiClientError } from '../../services/AuthService';
import type { TurnstileChallengeDetails } from '../../services/AuthService';
import { UserService, type AccountAccessRecoveryStatus } from '../../services/UserService';
import './RecoverAccountPage.css';

const RecoverAccountPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const userService = useMemo(() => new UserService(), []);
  const { theme } = useTheme();
  const mode = searchParams.get('mode');
  const isAccessRecovery = mode === 'access';
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [email, setEmail] = useState(() => searchParams.get('email') ?? '');
  const [accessEmail, setAccessEmail] = useState(() => searchParams.get('email') ?? '');
  const [accessRecoveryType, setAccessRecoveryType] = useState<AccountAccessRecoveryStatus['recoveryType']>('lost_all_factors');
  const [accessRequestLoading, setAccessRequestLoading] = useState(false);
  const [accessStatusLoading, setAccessStatusLoading] = useState(false);
  const [accessCompleteLoading, setAccessCompleteLoading] = useState(false);
  const [accessCancelLoading, setAccessCancelLoading] = useState(false);
  const [accessNewPassword, setAccessNewPassword] = useState('');
  const [accessStatus, setAccessStatus] = useState<AccountAccessRecoveryStatus | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [accessRecoveryToken, setAccessRecoveryToken] = useState(() => searchParams.get('token') ?? '');
  const [recoverError, setRecoverError] = useState<string | null>(null);
  const [resendChallenge, setResendChallenge] = useState<TurnstileChallengeDetails | null>(null);
  const [resendTurnstileToken, setResendTurnstileToken] = useState<string | null>(null);
  const [resendTurnstileResetKey, setResendTurnstileResetKey] = useState(0);
  const [resendStatus, setResendStatus] = useState<string | null>(null);

  const token = searchParams.get('token');

  const updateAccessRecoveryToken = useCallback((nextToken: string) => {
    setAccessRecoveryToken(nextToken);
    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.set('mode', 'access');
    nextSearchParams.set('token', nextToken);
    setSearchParams(nextSearchParams, { replace: true });
  }, [searchParams, setSearchParams]);

  const applyAccessRecoveryStatus = useCallback((status: AccountAccessRecoveryStatus) => {
    setAccessStatus(status);
    if (status.replacementToken) {
      updateAccessRecoveryToken(status.replacementToken);
    }
  }, [updateAccessRecoveryToken]);

  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const previousHtmlOverflow = html.style.overflowY;
    const previousHtmlHeight = html.style.height;
    const previousBodyOverflow = body.style.overflowY;
    const previousBodyHeight = body.style.height;

    html.style.overflowY = 'auto';
    html.style.height = 'auto';
    body.style.overflowY = 'auto';
    body.style.height = 'auto';

    return () => {
      html.style.overflowY = previousHtmlOverflow;
      html.style.height = previousHtmlHeight;
      body.style.overflowY = previousBodyOverflow;
      body.style.height = previousBodyHeight;
    };
  }, []);

  useEffect(() => {
    if (!isAccessRecovery || !accessRecoveryToken) {
      return;
    }

    let cancelled = false;
    setAccessStatusLoading(true);
    setAccessError(null);
    userService.getAccountAccessRecoveryStatus(accessRecoveryToken)
      .then((status) => {
        if (!cancelled) {
          applyAccessRecoveryStatus(status);
        }
      })
      .catch((error: Error) => {
        if (!cancelled) {
          setAccessError(error.message);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAccessStatusLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isAccessRecovery, accessRecoveryToken, userService, applyAccessRecoveryStatus]);

  const handleRecover = async () => {
    if (!token) {
      setRecoverError('Invalid or missing recovery token.');
      toast.error('Invalid or missing recovery token.');
      return;
    }

    setLoading(true);
    setRecoverError(null);

    try {
      await userService.recoverAccount(token);
      toast.success('Administrator account recovered. You can sign in again.');
      navigate('/login', { replace: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to recover account.';
      setRecoverError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  const handleResendRecoveryEmail = async () => {
    const normalizedEmail = email.trim();
    if (!normalizedEmail) {
      toast.error('Enter the email address for the pending deletion account.');
      return;
    }

    setResendLoading(true);

    try {
      const response = await userService.resendRecoveryEmail(normalizedEmail, resendTurnstileToken ?? undefined);
      setResendChallenge(null);
      setResendTurnstileToken(null);
      setResendStatus(null);
      toast.success(response.message);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'turnstile_required' && error.details) {
        setResendChallenge(error.details as TurnstileChallengeDetails);
        setResendTurnstileToken(null);
        setResendTurnstileResetKey((current) => current + 1);
        setResendStatus(error.message);
      } else {
        toast.error(error instanceof Error ? error.message : 'Failed to resend recovery email.');
      }
    } finally {
      setResendLoading(false);
    }
  };

  const refreshAccessRecoveryStatus = async () => {
    if (!accessRecoveryToken) {
      setAccessError('Invalid or missing recovery token.');
      return;
    }

    setAccessStatusLoading(true);
    try {
      const status = await userService.getAccountAccessRecoveryStatus(accessRecoveryToken);
      applyAccessRecoveryStatus(status);
      setAccessError(null);
    } catch (error: any) {
      setAccessError(error?.message || 'Failed to load recovery status.');
    } finally {
      setAccessStatusLoading(false);
    }
  };

  const handleRequestAccountAccessRecovery = async () => {
    const normalizedEmail = accessEmail.trim();
    if (!normalizedEmail) {
      toast.error('Enter the administrator email to recover.');
      return;
    }

    setAccessRequestLoading(true);
    try {
      const response = await userService.requestAccountAccessRecovery({ email: normalizedEmail, recoveryType: accessRecoveryType });
      toast.success(response.message);
    } catch (error: any) {
      toast.error(error?.message || 'Failed to start account access recovery.');
    } finally {
      setAccessRequestLoading(false);
    }
  };

  const handleCompleteAccountAccessRecovery = async () => {
    if (!accessRecoveryToken) {
      setAccessError('Invalid or missing recovery token.');
      return;
    }

    if (accessNewPassword.trim().length < 8) {
      toast.error('Enter a new password with at least 8 characters.');
      return;
    }

    setAccessCompleteLoading(true);
    try {
      const response = await userService.completeAccountAccessRecovery(accessRecoveryToken, accessNewPassword);
      toast.success(response.message);
      await refreshAccessRecoveryStatus();
      navigate('/login', { replace: true });
    } catch (error: any) {
      setAccessError(error?.message || 'Failed to complete account access recovery.');
      toast.error(error?.message || 'Failed to complete account access recovery.');
    } finally {
      setAccessCompleteLoading(false);
    }
  };

  const handleCancelAccountAccessRecovery = async () => {
    if (!accessRecoveryToken) {
      setAccessError('Invalid or missing recovery token.');
      return;
    }

    setAccessCancelLoading(true);
    try {
      const response = await userService.cancelAccountAccessRecovery(accessRecoveryToken);
      toast.success(response.message);
      await refreshAccessRecoveryStatus();
    } catch (error: any) {
      setAccessError(error?.message || 'Failed to cancel account access recovery.');
      toast.error(error?.message || 'Failed to cancel account access recovery.');
    } finally {
      setAccessCancelLoading(false);
    }
  };

  const formatDateTime = (value?: string | null) => value ? new Date(value).toLocaleString() : 'Not yet';

  const accessStatusText = (() => {
    if (!accessStatus) {
      return null;
    }

    switch (accessStatus.status) {
      case 'temporarily_locked':
        return `Recovery is temporarily locked because of repeated failed or blocked attempts. Try again after ${formatDateTime(accessStatus.lockedUntil)}.`;
      case 'pending_delay':
        return `Recovery is in its protection delay window until ${formatDateTime(accessStatus.availableAt)}.`;
      case 'pending_admin_approval':
        return 'Recovery is waiting for privileged administrator approval.';
      case 'ready':
        return 'Recovery is ready. Set a new password to restore administrator access.';
      case 'completed':
        return 'Recovery completed successfully. You can sign in again.';
      case 'canceled':
        return 'Recovery was canceled.';
      case 'rejected':
        return accessStatus.rejectionReason ? `Recovery was rejected: ${accessStatus.rejectionReason}` : 'Recovery was rejected.';
      case 'expired':
        return 'Recovery expired. Start a new request.';
      default:
        return 'Email verification is pending.';
    }
  })();

  return (
    <main className={`admin-recover-account-page admin-recover-account-page--${theme}`}>
      <div className={`admin-recover-account-card admin-recover-account-card--${theme}`}>
        <AdminAuthBrand />
        <div className="admin-recover-account-card__eyebrow">{isAccessRecovery ? 'Administrator Access Recovery' : 'Administrator Account Recovery'}</div>
        <h1>{isAccessRecovery ? 'Restore Administrator Access' : 'Recover Account'}</h1>
        <p className="admin-recover-account-card__lede">
          {isAccessRecovery
            ? 'Recover access after losing your sign-in methods. Administrator recovery includes a waiting period and approval.'
            : 'Restore an administrator account within its account deletion recovery window.'}
        </p>

        {isAccessRecovery ? (
          <>
            {accessError ? <div className="admin-recover-account-card__status admin-recover-account-card__status--error">{accessError}</div> : null}
            {accessStatusText ? <div className="admin-recover-account-card__status admin-recover-account-card__status--warning">{accessStatusText}</div> : null}
            {accessStatus ? (
              <div className="admin-recover-account-card__details">
                <div><strong>Account:</strong> {accessStatus.email}</div>
                <div><strong>Recovery type:</strong> {accessStatus.recoveryType.replaceAll('_', ' ')}</div>
                <div><strong>Available after:</strong> {formatDateTime(accessStatus.availableAt)}</div>
                <div><strong>Expires:</strong> {formatDateTime(accessStatus.expiresAt)}</div>
              </div>
            ) : null}
            {accessStatus?.status === 'pending_admin_approval' ? (
              <div className="admin-recover-account-card__status admin-recover-account-card__status--warning">
                This request has passed email verification and the protection delay, but administrator recovery is paused until a separate privileged operator approves it. Nothing else is required from you right now unless you want to cancel the request.
              </div>
            ) : null}
            {accessStatus?.status === 'ready' ? (
              <>
                <label htmlFor="admin-recovery-new-password">New password</label>
                <input
                  id="admin-recovery-new-password"
                  className="admin-recover-account-card__input"
                  type="password"
                  value={accessNewPassword}
                  onChange={(event) => setAccessNewPassword(event.target.value)}
                  placeholder="Set a new password"
                  autoComplete="new-password"
                />
                <button className="admin-recover-account-card__primary" type="button" onClick={handleCompleteAccountAccessRecovery} disabled={accessCompleteLoading}>
                  {accessCompleteLoading ? 'Completing...' : 'Complete Access Recovery'}
                </button>
              </>
            ) : null}
            {accessStatus?.status && accessStatus.status !== 'completed' && accessStatus.status !== 'canceled' && accessStatus.status !== 'rejected' && accessStatus.status !== 'expired' ? (
              <>
                <button className="admin-recover-account-card__secondary" type="button" onClick={refreshAccessRecoveryStatus} disabled={accessStatusLoading}>
                  {accessStatusLoading ? 'Refreshing...' : 'Refresh Recovery Status'}
                </button>
                <button className="admin-recover-account-card__secondary" type="button" onClick={handleCancelAccountAccessRecovery} disabled={accessCancelLoading}>
                  {accessCancelLoading ? 'Canceling...' : 'Cancel Recovery Request'}
                </button>
              </>
            ) : null}
          </>
        ) : (
          <>
            {recoverError ? <div className="admin-recover-account-card__status admin-recover-account-card__status--error">{recoverError}</div> : null}
            {!token ? (
              <div className="admin-recover-account-card__status admin-recover-account-card__status--warning">
                The recovery link is missing its token. You can still request a fresh recovery email below.
              </div>
            ) : null}

            <button className="admin-recover-account-card__primary" type="button" onClick={handleRecover} disabled={loading || !token}>
              {loading ? 'Recovering...' : 'Recover Administrator Account'}
            </button>

            <div className="admin-recover-account-card__divider" />

            <section className="admin-recover-account-card__resend">
              <h2>Request Another Recovery Email</h2>
              <p>Enter the email on the pending deletion administrator account and we will send a fresh recovery link if recovery is still allowed.</p>
              <label htmlFor="admin-deletion-recovery-email">Account email</label>
              <input
                id="admin-deletion-recovery-email"
                className="admin-recover-account-card__input"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="admin@example.com"
                autoComplete="email"
              />
              {resendChallenge ? (
                <div className="admin-recover-account-card__status admin-recover-account-card__status--warning">
                  <div className="admin-recover-account-card__turnstile-label">Verification required</div>
                  <div className="admin-recover-account-card__turnstile-message">
                    {resendStatus ?? 'Additional verification is required before another recovery email can be sent.'}
                  </div>
                  <div className="mt-3">
                    <TurnstileChallenge
                      siteKey={resendChallenge.siteKey}
                      action={resendChallenge.action}
                      resetKey={resendTurnstileResetKey}
                      onTokenChange={setResendTurnstileToken}
                    />
                  </div>
                </div>
              ) : null}
              <button
                className="admin-recover-account-card__secondary"
                type="button"
                onClick={handleResendRecoveryEmail}
                disabled={resendLoading || Boolean(resendChallenge && !resendTurnstileToken)}
              >
                {resendLoading ? 'Sending...' : resendChallenge ? 'Verify and Resend Recovery Email' : 'Resend Recovery Email'}
              </button>
            </section>

            <div className="admin-recover-account-card__divider" />

            <section className="admin-recover-account-card__resend">
              <h2>Locked Out Of Admin Access?</h2>
              <p>Start delayed administrator access recovery if you lost your passkeys, authenticator app, or federated provider access.</p>
              <label htmlFor="admin-access-recovery-email">Administrator email</label>
              <input
                id="admin-access-recovery-email"
                className="admin-recover-account-card__input"
                type="email"
                value={accessEmail}
                onChange={(event) => setAccessEmail(event.target.value)}
                placeholder="admin@example.com"
                autoComplete="email"
              />
              <label htmlFor="admin-access-recovery-reason">Reason for access recovery</label>
              <select id="admin-access-recovery-reason" className="admin-recover-account-card__input" value={accessRecoveryType} onChange={(event) => setAccessRecoveryType(event.target.value as AccountAccessRecoveryStatus['recoveryType'])}>
                <option value="lost_all_factors">I lost all sign-in factors</option>
                <option value="lost_passkey">I lost my passkey device</option>
                <option value="lost_totp">I lost my authenticator app</option>
                <option value="federated_access_lost">My federated provider is unavailable</option>
                <option value="lost_password">I need to replace my password-based access</option>
              </select>
              <button className="admin-recover-account-card__secondary" type="button" onClick={handleRequestAccountAccessRecovery} disabled={accessRequestLoading}>
                {accessRequestLoading ? 'Starting...' : 'Start Administrator Access Recovery'}
              </button>
            </section>
          </>
        )}

        <div className="admin-recover-account-card__footer">
          <Link to="/login">Back to Admin Sign-In</Link>
        </div>
      </div>
    </main>
  );
};

export default RecoverAccountPage;
