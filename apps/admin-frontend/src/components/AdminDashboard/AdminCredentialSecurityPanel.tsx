import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Spinner } from 'react-bootstrap';
import QRCode from 'qrcode';
import {
  AddEmailSignInMethodModal,
  AddPasskeyModal,
  EditPasskeyNicknameModal,
} from '@gaia-framework/auth-ui';
import {
  completePasskeyStepUpFlow,
  type AuthService,
  ApiClientError,
  type StartTotpEnrollmentResponse,
  type TotpStatusResponse,
} from '../../services/AuthService';
import type { CurrentUser, UserAuthenticatorSummary, UserService } from '../../services/UserService';
import { createPasskey, isPasskeySupported, verifyWithPasskey } from '../../lib/auth/passkeys';
import './AdminCredentialSecurityPanel.css';
import AdminConfirmationDialog from './AdminConfirmationDialog';

interface Props {
  authService: AuthService;
  userService: Pick<UserService, 'revokeAuthenticator' | 'updateAuthenticatorNickname' | 'addEmailSignInMethod'>;
  accessToken?: string;
  user: CurrentUser | null;
  theme?: 'light' | 'dark';
  loading?: boolean;
  error?: string | null;
  passkeyEnabled?: boolean;
  openPasskeySetup?: boolean;
  onClosePasskeySetup?: () => void;
  totpEnabled?: boolean;
  emailSignInEnabled?: boolean;
  onRefreshUser: () => Promise<void>;
  onLogout: () => Promise<void> | void;
  onReauthenticate?: () => void;
}

type TotpManagementAction = 'disable' | 'regenerate';

const formatLabel = (authenticator: UserAuthenticatorSummary) => {
  return authenticator.nickname?.trim() || authenticator.authenticatorName?.trim() || authenticator.vendorName?.trim() || 'Passkey';
};

const formatCreatedAt = (value?: string) => {
  if (!value) {
    return 'Unknown';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown';
  }

  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  }).format(date);
};

const formatLastUsed = (value?: string) => {
  if (!value) {
    return 'Not used yet';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Not used yet';
  }

  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  }).format(date);
};

const formatRecoveryCodeLabel = (count: number) => {
  return `${count} ${count === 1 ? 'backup code' : 'backup codes'} remaining`;
};

const formatActiveControlLabel = (count: number) => {
  return `${count} active ${count === 1 ? 'control' : 'controls'}`;
};

const TOTP_MANAGEMENT_ACTION_TO_PASSKEY_ACTION = {
  disable: 'totp_disable',
  regenerate: 'totp_recovery_codes_regeneration',
} as const;

const getTotpManagementAssuranceMessage = (action: TotpManagementAction, hasPasskeys: boolean) => {
  const actionLabel = action === 'disable'
    ? 'disable authenticator app verification'
    : 'regenerate authenticator recovery codes';

  if (hasPasskeys) {
    return `Recent sign-in is required to ${actionLabel}. Verify with a passkey to continue, or sign in again and retry.`;
  }

  return `Recent sign-in is required to ${actionLabel}. Sign in again and retry.`;
};

const formatPasskeyStorage = (authenticator: UserAuthenticatorSummary) => {
  if (authenticator.backedUp || authenticator.deviceType === 'multiDevice') {
    return 'Synced or backup-capable';
  }

  if (authenticator.deviceType === 'singleDevice') {
    return 'Device-bound';
  }

  return 'Passkey credential';
};

const getPasskeyCatalogLabel = (authenticator: UserAuthenticatorSummary) => {
  if (authenticator.authenticatorName?.trim()) {
    return authenticator.vendorName?.trim() && authenticator.vendorName !== authenticator.authenticatorName
      ? `${authenticator.authenticatorName} (${authenticator.vendorName})`
      : authenticator.authenticatorName.trim();
  }

  if (authenticator.vendorName?.trim()) {
    return authenticator.vendorName.trim();
  }

  return undefined;
};

const getPasskeyLogoSrc = (authenticator: UserAuthenticatorSummary, theme: 'light' | 'dark') => {
  const darkLogo = authenticator.providerLogoDark?.trim() || undefined;
  const lightLogo = authenticator.providerLogoLight?.trim() || undefined;
  const genericIcon = authenticator.providerIcon?.trim() || undefined;

  if (theme === 'dark') {
    return darkLogo || lightLogo || genericIcon;
  }

  return lightLogo || darkLogo || genericIcon;
};

const getPasskeyLabel = (authenticator: UserAuthenticatorSummary) => {
  if (authenticator.nickname?.trim()) {
    return authenticator.nickname.trim();
  }

  const catalogLabel = getPasskeyCatalogLabel(authenticator);
  if (catalogLabel) {
    return catalogLabel;
  }

  const storage = formatPasskeyStorage(authenticator);
  return storage === 'Passkey credential' ? 'Passkey' : `${storage} passkey`;
};

const formatPasskeyType = (deviceType?: string) => {
  if (deviceType === 'multiDevice') {
    return 'Synced or backup-capable';
  }

  if (deviceType === 'singleDevice') {
    return 'Device-bound';
  }

  return 'Not reported';
};

const formatPasskeyBackupState = (authenticator: UserAuthenticatorSummary) => {
  if (authenticator.backedUp === true) {
    return 'Backup confirmed';
  }

  if (authenticator.deviceType === 'multiDevice') {
    return 'Backup-capable';
  }

  if (authenticator.backedUp === false || authenticator.deviceType === 'singleDevice') {
    return 'Device-only';
  }

  return 'Not reported';
};

const formatTransport = (transport: string) => {
  switch (transport) {
    case 'internal':
      return 'Built into a device';
    case 'hybrid':
      return 'Nearby device';
    case 'usb':
      return 'USB security key';
    case 'nfc':
      return 'NFC security key';
    case 'ble':
      return 'Bluetooth security key';
    default:
      return transport;
  }
};

const formatPasskeyTransports = (transports?: string[]) => {
  if (!transports?.length) {
    return 'Not reported';
  }

  return transports.map(formatTransport).join(', ');
};

const getPasskeyDescription = (authenticator: UserAuthenticatorSummary) => {
  const catalogLabel = getPasskeyCatalogLabel(authenticator);
  const storage = formatPasskeyStorage(authenticator);

  if (catalogLabel && storage === 'Synced or backup-capable') {
    return `${catalogLabel} passkey that can sync or be restored across supported devices.`;
  }

  if (catalogLabel && storage === 'Device-bound') {
    return `${catalogLabel} passkey tied to a specific device profile.`;
  }

  if (storage === 'Synced or backup-capable') {
    return 'Passkey that can sync or be restored across supported devices.';
  }

  if (storage === 'Device-bound') {
    return 'Passkey tied to a specific device profile.';
  }

  return 'Passkey available for web sign-in and protected account actions.';
};

const AdminCredentialSecurityPanel: React.FC<Props> = ({
  authService,
  userService,
  accessToken,
  user,
  theme = 'dark',
  loading = false,
  error = null,
  passkeyEnabled = false,
  openPasskeySetup = false,
  onClosePasskeySetup,
  totpEnabled = false,
  emailSignInEnabled = false,
  onRefreshUser,
  onLogout,
  onReauthenticate,
}) => {
  const [panelError, setPanelError] = useState<string | null>(null);
  const [totpStatus, setTotpStatus] = useState<TotpStatusResponse | null>(null);
  const [showPasskeyModal, setShowPasskeyModal] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [passkeyModalError, setPasskeyModalError] = useState<string | null>(null);
  const [passkeyReauthenticationRequired, setPasskeyReauthenticationRequired] = useState(false);
  const [editingPasskey, setEditingPasskey] = useState<UserAuthenticatorSummary | null>(null);
  const [editPasskeyLoading, setEditPasskeyLoading] = useState(false);
  const [editPasskeyError, setEditPasskeyError] = useState<string | null>(null);
  const [removingAuthenticatorId, setRemovingAuthenticatorId] = useState<string | null>(null);
  const [passkeyPendingRemoval, setPasskeyPendingRemoval] = useState<UserAuthenticatorSummary | null>(null);
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [totpEnrollment, setTotpEnrollment] = useState<StartTotpEnrollmentResponse | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [totpQrCodeUrl, setTotpQrCodeUrl] = useState<string | null>(null);
  const [totpLoading, setTotpLoading] = useState(false);
  const [totpError, setTotpError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [pendingTotpManagementAction, setPendingTotpManagementAction] = useState<TotpManagementAction | null>(null);
  const [totpConfirmation, setTotpConfirmation] = useState<TotpManagementAction | null>(null);
  const [totpPasskeyVerificationInProgress, setTotpPasskeyVerificationInProgress] = useState(false);

  const passkeys = useMemo(
    () => (user?.authenticators ?? []).filter((authenticator) => authenticator.type === 'webauthn'),
    [user?.authenticators],
  );
  const emailIdentity = useMemo(
    () => (user?.identities ?? []).find((identity) => identity.provider === 'email'),
    [user?.identities],
  );
  const activeControlCount = [Boolean(emailIdentity), passkeys.length > 0, Boolean(totpStatus?.enrolled)].filter(Boolean).length;

  useEffect(() => {
    if (!totpEnabled) {
      setTotpStatus(null);
      return;
    }

    let cancelled = false;
    void authService.getTotpStatus(accessToken || undefined)
      .then((status) => {
        if (!cancelled) {
          setTotpStatus(status);
        }
      })
      .catch((loadError) => {
        if (!cancelled) {
          setPanelError(loadError instanceof Error ? loadError.message : 'Failed to load authenticator app status.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, authService, totpEnabled, user?.authenticators]);

  useEffect(() => {
    setPendingTotpManagementAction(null);
    setTotpError(null);
    setPanelError(null);
  }, [accessToken, user?.id]);

  useEffect(() => {
    if (!totpEnrollment?.otpauthUri) {
      setTotpQrCodeUrl(null);
      return;
    }

    let cancelled = false;
    void QRCode.toDataURL(totpEnrollment.otpauthUri, { margin: 1, width: 220 })
      .then((url) => {
        if (!cancelled) {
          setTotpQrCodeUrl(url);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTotpQrCodeUrl(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [totpEnrollment]);

  const closePasskeySetup = () => {
    setShowPasskeyModal(false);
    if (openPasskeySetup) onClosePasskeySetup?.();
  };

  const handleEnrollPasskey = async (nickname?: string) => {
    setPasskeyLoading(true);
    setPasskeyModalError(null);
    setPasskeyReauthenticationRequired(false);
    setPanelError(null);

    try {
      if (!isPasskeySupported()) {
        throw new Error('This browser does not support passkeys. Use a modern browser on a secure origin to continue.');
      }

      const start = await authService.startPasskeyEnrollment({ accessToken, nickname });
      const credential = await createPasskey(start.options);
      await authService.completePasskeyEnrollment(start.challengeToken, credential as unknown as Record<string, unknown>, accessToken);
      closePasskeySetup();
      await onRefreshUser();
    } catch (actionError) {
      const message = actionError instanceof Error ? actionError.message : 'Failed to enroll passkey.';
      setPasskeyReauthenticationRequired(
        actionError instanceof ApiClientError && actionError.code === 'assurance_required',
      );
      setPasskeyModalError(message);
      setPanelError(message);
    } finally {
      setPasskeyLoading(false);
    }
  };

  const handleRenamePasskey = async (nickname?: string) => {
    if (!editingPasskey) {
      return;
    }

    setEditPasskeyLoading(true);
    setEditPasskeyError(null);

    try {
      await userService.updateAuthenticatorNickname(editingPasskey.id, nickname, accessToken);
      setEditingPasskey(null);
      await onRefreshUser();
    } catch (actionError) {
      const message = actionError instanceof Error ? actionError.message : 'Failed to update passkey nickname.';
      setEditPasskeyError(message);
      setPanelError(message);
    } finally {
      setEditPasskeyLoading(false);
    }
  };

  const handleRemoveAuthenticator = async (authenticatorId: string) => {
    setRemovingAuthenticatorId(authenticatorId);
    setPanelError(null);

    try {
      await userService.revokeAuthenticator(authenticatorId, accessToken);
      setPasskeyPendingRemoval(null);
      await onRefreshUser();
    } catch (actionError) {
      setPanelError(actionError instanceof Error ? actionError.message : 'Failed to remove authenticator.');
    } finally {
      setRemovingAuthenticatorId(null);
    }
  };

  const handleAddEmailSignInMethod = async (email: string, password: string) => {
    setEmailLoading(true);
    setEmailError(null);

    try {
      await userService.addEmailSignInMethod(email, password, accessToken);
      setShowEmailModal(false);
      await onRefreshUser();
    } catch (actionError) {
      const message = actionError instanceof Error ? actionError.message : 'Failed to add email sign-in method.';
      setEmailError(message);
      setPanelError(message);
    } finally {
      setEmailLoading(false);
    }
  };

  const handleStartTotpEnrollment = async () => {
    setTotpLoading(true);
    setTotpError(null);
    setRecoveryCodes([]);

    try {
      const enrollment = await authService.startTotpEnrollment(accessToken);
      setTotpEnrollment(enrollment);
      setTotpCode('');
      setPendingTotpManagementAction(null);
    } catch (actionError) {
      const message = actionError instanceof Error ? actionError.message : 'Failed to start authenticator app enrollment.';
      setTotpError(message);
      setPanelError(message);
    } finally {
      setTotpLoading(false);
    }
  };

  const handleCompleteTotpEnrollment = async () => {
    if (!totpEnrollment || !totpCode.trim()) {
      setTotpError('Enter the code shown in your authenticator app to complete setup.');
      return;
    }

    setTotpLoading(true);
    setTotpError(null);

    try {
      const result = await authService.completeTotpEnrollment(totpEnrollment.challengeToken, totpCode.trim(), accessToken);
      setRecoveryCodes(result.recoveryCodes);
      setPendingTotpManagementAction(null);
      await onRefreshUser();
      setTotpStatus(await authService.getTotpStatus(accessToken));
    } catch (actionError) {
      setTotpError(actionError instanceof Error ? actionError.message : 'Failed to complete authenticator app enrollment.');
    } finally {
      setTotpLoading(false);
    }
  };

  const runTotpManagementAction = async (
    action: TotpManagementAction,
    options?: { passkeyVerificationToken?: string },
  ) => {
    setTotpLoading(true);
    setTotpError(null);
    setPanelError(null);

    try {
      if (action === 'disable') {
        await authService.disableTotp(accessToken, options?.passkeyVerificationToken);
        setTotpEnrollment(null);
        setRecoveryCodes([]);
      } else {
        const result = await authService.regenerateTotpRecoveryCodes(accessToken, options?.passkeyVerificationToken);
        setRecoveryCodes(result.recoveryCodes);
      }

      setPendingTotpManagementAction(null);
      setTotpStatus(await authService.getTotpStatus(accessToken));
      await onRefreshUser();
    } catch (actionError) {
      const typedError = actionError as ApiClientError | Error;

      if ('code' in typedError && typedError.code === 'assurance_required') {
        const message = getTotpManagementAssuranceMessage(action, passkeys.length > 0);
        setPendingTotpManagementAction(action);
        setTotpError(message);
        setPanelError(message);
        return;
      }

      const message = typedError instanceof Error
        ? typedError.message
        : action === 'disable'
          ? 'Failed to disable authenticator app verification.'
          : 'Failed to regenerate recovery codes.';
      setTotpError(message);
      setPanelError(message);
    } finally {
      setTotpLoading(false);
    }
  };

  const handleDisableTotp = async () => {
    await runTotpManagementAction('disable');
  };

  const handleRegenerateRecoveryCodes = async () => {
    await runTotpManagementAction('regenerate');
  };

  const handleVerifyTotpManagementWithPasskey = async () => {
    if (!pendingTotpManagementAction) {
      return;
    }

    setTotpPasskeyVerificationInProgress(true);
    setTotpError(null);
    setPanelError(null);

    try {
      const action = TOTP_MANAGEMENT_ACTION_TO_PASSKEY_ACTION[pendingTotpManagementAction];
      const complete = await completePasskeyStepUpFlow(authService, action, {
        accessToken,
        verifyWithPasskeyImpl: verifyWithPasskey,
      });
      await runTotpManagementAction(pendingTotpManagementAction, {
        passkeyVerificationToken: complete.verificationToken,
      });
    } catch (actionError) {
      const message = actionError instanceof Error
        ? actionError.message
        : 'Failed to verify with a passkey. Sign in again and retry.';
      setTotpError(message);
      setPanelError(message);
    } finally {
      setTotpPasskeyVerificationInProgress(false);
    }
  };

  return (
    <div className={`credential-security-panel ${theme}`}>
      <div className="credential-security-panel__header">
        <div>
          <div className="credential-security-panel__eyebrow">Sign-in and recovery</div>
          <h3 className="credential-security-panel__title">Account Security</h3>
          <p className="credential-security-panel__copy">
            Manage your sign-in methods, recovery options, and current session.
          </p>
        </div>
        <div className="credential-security-panel__summary-card" aria-label="Security controls summary">
          <div className="credential-security-panel__summary-icon">S</div>
          <div className="credential-security-panel__summary-stack">
            <div className="credential-security-panel__summary-count">{formatActiveControlLabel(activeControlCount)}</div>
            <div className="credential-security-panel__summary-text">
              {totpStatus?.enrolled
                ? formatRecoveryCodeLabel(totpStatus.backupCodesRemaining)
                : 'No authenticator fallback enrolled'}
            </div>
          </div>
        </div>
      </div>

      {error ? <Alert variant="danger">{error}</Alert> : null}
      {panelError ? <Alert variant="danger">{panelError}</Alert> : null}
      {loading ? <Spinner animation="border" /> : null}

      <div className="credential-security-panel__grid">
        {emailSignInEnabled && (
          <section className="credential-security-card">
            <div className="credential-security-card__header">
              <div>
                <h4 className="credential-security-card__title">Email Sign-In</h4>
                <p className="credential-security-card__copy">Sign in to GAIA with an email address and password.</p>
              </div>
              {!emailIdentity && <Button size="sm" className="credential-security-card__button credential-security-card__button--primary" onClick={() => setShowEmailModal(true)}>Add Email Sign-In</Button>}
            </div>
            {emailIdentity ? (
              <div className="credential-security-card__row">
                <div className="credential-security-card__meta credential-security-card__meta--strong">
                  <div className="credential-security-card__title-row">
                    <strong>{emailIdentity.email ?? emailIdentity.providerUserId}</strong>
                    <span className="credential-security-card__badge">{emailIdentity.verifiedAt ? 'Verified' : 'Pending'}</span>
                  </div>
                  <span>{emailIdentity.verifiedAt ? 'Verified sign-in method for GAIA-native browser access and recovery.' : 'Pending confirmation before this method is considered fully verified.'}</span>
                </div>
                <div className="credential-security-card__stats-grid">
                  <div className="credential-security-card__stat">
                    <span className="credential-security-card__stat-label">Status</span>
                    <span className="credential-security-card__stat-value">{emailIdentity.verifiedAt ? 'Verified' : 'Pending confirmation'}</span>
                  </div>
                  <div className="credential-security-card__stat">
                    <span className="credential-security-card__stat-label">Address</span>
                    <span className="credential-security-card__stat-value">{emailIdentity.email ?? emailIdentity.providerUserId}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="credential-security-panel__empty">No GAIA-native email sign-in method is linked to this account yet.</div>
            )}
          </section>
        )}

        {passkeyEnabled && (
          <section className="credential-security-card">
            <div className="credential-security-card__header">
              <div>
                <h4 className="credential-security-card__title">Passkeys</h4>
                <p className="credential-security-card__copy">Manage the passkeys you use to sign in and verify sensitive changes.</p>
              </div>
              <Button size="sm" className="credential-security-card__button credential-security-card__button--primary" onClick={() => { setPasskeyModalError(null); setPasskeyReauthenticationRequired(false); setShowPasskeyModal(true); }}>
                {passkeys.length > 0 ? 'Add Another' : 'Add Passkey'}
              </Button>
            </div>
            {passkeys.length > 0 ? (
              <div className="credential-security-passkeys-grid">
                {passkeys.map((authenticator) => (
                  <article key={authenticator.id} className="credential-security-passkey-card">
                    <header className="credential-security-passkey-card__header">
                      <div className="credential-security-passkey-card__identity">
                        <div className="credential-security-passkey-card__logo" aria-hidden="true">
                          {getPasskeyLogoSrc(authenticator, theme) ? (
                            <img src={getPasskeyLogoSrc(authenticator, theme)} alt="" className="credential-security-passkey-card__logo-image" />
                          ) : (
                            <span className="credential-security-passkey-card__logo-fallback">PK</span>
                          )}
                        </div>
                        <div className="credential-security-passkey-card__identity-text">
                          <div className="credential-security-passkey-card__title-row">
                            <strong>{getPasskeyLabel(authenticator)}</strong>
                            <span className="credential-security-passkey-card__status">Active</span>
                          </div>
                          <p className="credential-security-passkey-card__description">{getPasskeyDescription(authenticator)}</p>
                        </div>
                      </div>
                      <div className="credential-security-card__actions">
                        <Button size="sm" variant="outline-secondary" className="credential-security-card__button credential-security-card__button--ghost" onClick={() => { setEditPasskeyError(null); setEditingPasskey(authenticator); }}>Edit nickname</Button>
                        <Button size="sm" variant="outline-danger" className="credential-security-card__button credential-security-card__button--danger" disabled={removingAuthenticatorId !== null} onClick={() => { setPanelError(null); setPasskeyPendingRemoval(authenticator); }}>
                          {removingAuthenticatorId === authenticator.id ? 'Removing...' : 'Remove'}
                        </Button>
                      </div>
                    </header>

                    <div className="credential-security-passkey-card__metrics">
                      <div className="credential-security-passkey-card__metric-row">
                        <span className="credential-security-passkey-card__metric-label">Nickname</span>
                        <span className="credential-security-passkey-card__metric-value">{authenticator.nickname?.trim() || 'Not set'}</span>
                      </div>
                      <div className="credential-security-passkey-card__metric-row">
                        <span className="credential-security-passkey-card__metric-label">Recognized as</span>
                        <span className="credential-security-passkey-card__metric-value">{getPasskeyCatalogLabel(authenticator) || 'Generic passkey'}</span>
                      </div>
                      <div className="credential-security-passkey-card__metric-row">
                        <span className="credential-security-passkey-card__metric-label">Storage</span>
                        <span className="credential-security-passkey-card__metric-value">{formatPasskeyType(authenticator.deviceType)}</span>
                      </div>
                      <div className="credential-security-passkey-card__metric-row">
                        <span className="credential-security-passkey-card__metric-label">Backup state</span>
                        <span className="credential-security-passkey-card__metric-value">{formatPasskeyBackupState(authenticator)}</span>
                      </div>
                      <div className="credential-security-passkey-card__metric-row credential-security-passkey-card__metric-row--wide">
                        <span className="credential-security-passkey-card__metric-label">Transports</span>
                        <span className="credential-security-passkey-card__metric-value">{formatPasskeyTransports(authenticator.transports)}</span>
                      </div>
                      <div className="credential-security-passkey-card__metric-row">
                        <span className="credential-security-passkey-card__metric-label">Created</span>
                        <span className="credential-security-passkey-card__metric-value">{formatCreatedAt(authenticator.createdAt)}</span>
                      </div>
                      <div className="credential-security-passkey-card__metric-row">
                        <span className="credential-security-passkey-card__metric-label">Last used</span>
                        <span className="credential-security-passkey-card__metric-value">{formatLastUsed(authenticator.lastUsedAt)}</span>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="credential-security-panel__empty">No passkeys enrolled yet.</div>
            )}
          </section>
        )}

        {totpEnabled && (
          <section className="credential-security-card">
            <div className="credential-security-card__header">
              <div>
                <h4 className="credential-security-card__title">Authenticator App</h4>
                <p className="credential-security-card__copy">Fallback verification factor available when policy allows TOTP for this account.</p>
              </div>
              {totpStatus?.enrolled ? (
                <div className="credential-security-card__actions">
                  <Button size="sm" variant="outline-secondary" className="credential-security-card__button credential-security-card__button--ghost" disabled={totpLoading} onClick={() => setTotpConfirmation('regenerate')}>Regenerate Codes</Button>
                  <Button size="sm" variant="outline-danger" className="credential-security-card__button credential-security-card__button--danger" disabled={totpLoading} onClick={() => setTotpConfirmation('disable')}>Disable</Button>
                </div>
              ) : (
                <Button size="sm" className="credential-security-card__button credential-security-card__button--primary" disabled={totpLoading} onClick={() => void handleStartTotpEnrollment()}>Set Up</Button>
              )}
            </div>
            {totpError ? <Alert variant="danger" className="credential-security-alert">{totpError}</Alert> : null}
            {pendingTotpManagementAction ? (
              <div className="credential-security-step-up-alert" role="status">
                <div className="credential-security-step-up-alert__body">
                  <strong>Recent sign-in required</strong>
                  <span>{getTotpManagementAssuranceMessage(pendingTotpManagementAction, passkeys.length > 0)}</span>
                </div>
                {passkeys.length > 0 ? (
                  <Button
                    size="sm"
                    className="credential-security-card__button credential-security-card__button--primary"
                    disabled={totpPasskeyVerificationInProgress || totpLoading}
                    onClick={() => void handleVerifyTotpManagementWithPasskey()}
                  >
                    {totpPasskeyVerificationInProgress ? 'Verifying...' : 'Verify With Passkey'}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <div className="credential-security-card__row">
              <div className="credential-security-card__meta credential-security-card__meta--strong">
                <div className="credential-security-card__title-row">
                  <strong>{totpStatus?.enrolled ? 'Authenticator app enabled' : 'Authenticator app not enabled'}</strong>
                  <span className="credential-security-card__badge">{totpStatus?.enrolled ? 'Protected' : 'Optional'}</span>
                </div>
                <span>
                  {totpStatus?.backupCodesEnabled
                    ? `${totpStatus.backupCodesRemaining} backup codes remaining. Existing codes are never shown again after setup.`
                    : 'Backup codes disabled by policy.'}
                </span>
              </div>
              <div className="credential-security-card__stats-grid">
                <div className="credential-security-card__stat">
                  <span className="credential-security-card__stat-label">Enrollment</span>
                  <span className="credential-security-card__stat-value">{totpStatus?.enrolled ? 'Enabled' : 'Not enabled'}</span>
                </div>
                <div className="credential-security-card__stat">
                  <span className="credential-security-card__stat-label">Recovery codes</span>
                  <span className="credential-security-card__stat-value">{totpStatus?.backupCodesEnabled ? `${totpStatus.backupCodesRemaining} remaining` : 'Disabled by policy'}</span>
                </div>
              </div>
            </div>
            {recoveryCodes.length > 0 && (
              <div className="credential-security-card__recovery">
                <strong>Recovery Codes</strong>
                <span>Save these now. They will not be shown again after you close this screen.</span>
                <code>{recoveryCodes.join(' ')}</code>
              </div>
            )}
            {totpEnrollment && !totpStatus?.enrolled && (
              <div className="credential-security-card__recovery">
                <strong>Complete Setup</strong>
                <span>Scan this QR code or enter the secret manually, then verify with a current code.</span>
                <div className="credential-security-card__qr">
                  {totpQrCodeUrl ? <img src={totpQrCodeUrl} alt="Authenticator app QR code" style={{ maxWidth: 220, width: '100%' }} /> : null}
                  <div className="credential-security-card__secret">{totpEnrollment.secret}</div>
                </div>
                <label htmlFor="admin-totp-setup-code">Authenticator code</label>
                <input id="admin-totp-setup-code" className="form-control" inputMode="numeric" autoComplete="one-time-code" value={totpCode} onChange={(event) => setTotpCode(event.target.value)} placeholder="123456" disabled={totpLoading} />
                <div className="credential-security-card__actions">
                  <Button size="sm" variant="secondary" className="credential-security-card__button credential-security-card__button--ghost" onClick={() => { setTotpEnrollment(null); setTotpCode(''); setTotpError(null); }} disabled={totpLoading}>Cancel</Button>
                  <Button size="sm" className="credential-security-card__button credential-security-card__button--primary" onClick={() => void handleCompleteTotpEnrollment()} disabled={totpLoading}>
                    {totpLoading ? 'Verifying...' : 'Enable Authenticator App'}
                  </Button>
                </div>
              </div>
            )}
          </section>
        )}

        <section className="credential-security-card">
          <div className="credential-security-card__header">
            <div>
              <h4 className="credential-security-card__title">Session Actions</h4>
              <p className="credential-security-card__copy">Current browser session for this admin account, including secure sign-out for this device.</p>
            </div>
          </div>
          <div className="credential-security-card__row credential-security-card__row--compact">
            <div className="credential-security-card__meta credential-security-card__meta--strong">
              <div className="credential-security-card__title-row">
                <strong>Active browser session</strong>
                <span className="credential-security-card__badge">Current device</span>
              </div>
              <span>Use sign-out here to remove this local administrator session from the current device.</span>
            </div>
            <div className="credential-security-card__actions credential-security-card__actions--end">
              <Button variant="outline-danger" className="credential-security-card__button credential-security-card__button--danger" onClick={() => void onLogout()}>Log Out</Button>
            </div>
          </div>
        </section>
      </div>

      <AddPasskeyModal
        show={passkeyEnabled && (showPasskeyModal || openPasskeySetup)}
        theme={theme}
        loading={passkeyLoading}
        error={passkeyModalError}
        reauthenticationRequired={passkeyReauthenticationRequired}
        onClose={closePasskeySetup}
        onReauthenticate={onReauthenticate}
        onSubmit={handleEnrollPasskey}
      />
      <EditPasskeyNicknameModal
        show={!!editingPasskey}
        theme={theme}
        loading={editPasskeyLoading}
        error={editPasskeyError}
        currentNickname={editingPasskey?.nickname}
        passkeyLabel={editingPasskey ? formatLabel(editingPasskey) : 'Passkey'}
        onClose={() => setEditingPasskey(null)}
        onSubmit={handleRenamePasskey}
      />
      <AddEmailSignInMethodModal show={showEmailModal} theme={theme} loading={emailLoading} error={emailError} onClose={() => setShowEmailModal(false)} onSubmit={handleAddEmailSignInMethod} />
      <AdminConfirmationDialog open={passkeyPendingRemoval !== null} title="Remove passkey" confirmLabel="Remove passkey"
        busy={removingAuthenticatorId !== null} error={panelError} onCancel={() => setPasskeyPendingRemoval(null)}
        onConfirm={() => { if (passkeyPendingRemoval) void handleRemoveAuthenticator(passkeyPendingRemoval.id); }}>
        Remove <strong>{passkeyPendingRemoval ? getPasskeyLabel(passkeyPendingRemoval) : 'this passkey'}</strong>?
        {' '}This passkey will no longer work for sign-in or verification. Make sure you have another way to access your account.
      </AdminConfirmationDialog>
      <AdminConfirmationDialog open={totpConfirmation !== null}
        title={totpConfirmation === 'disable' ? 'Disable authenticator app' : 'Replace recovery codes'}
        confirmLabel={totpConfirmation === 'disable' ? 'Disable authenticator' : 'Replace codes'}
        onCancel={() => setTotpConfirmation(null)} onConfirm={() => {
          const action = totpConfirmation;
          setTotpConfirmation(null);
          if (action === 'disable') void handleDisableTotp();
          else if (action === 'regenerate') void handleRegenerateRecoveryCodes();
        }}>
        {totpConfirmation === 'disable'
          ? 'Your authenticator app will no longer verify sign-ins or account changes. Make sure you have another sign-in method before continuing.'
          : 'Your existing recovery codes will stop working. Save the replacement codes when they appear.'}
      </AdminConfirmationDialog>
    </div>
  );
};

export default AdminCredentialSecurityPanel;
