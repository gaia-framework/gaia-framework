import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { FaCheckCircle, FaClock, FaHashtag, FaShieldAlt, FaSlack } from 'react-icons/fa';
import { SiDiscord, SiTelegram } from 'react-icons/si';
import { FcGoogle } from 'react-icons/fc';
import { toast } from 'react-toastify';
import { useAuth } from '../../../../hooks';
import { useServices } from '../../../../hooks/useServices';
import { useTheme } from '../../../../hooks/useTheme';
import { config } from '../../../../config/config';
import { createPasskey, isPasskeySupported, verifyWithPasskey } from '../../../../lib/auth/passkeys';
import { ensureMsalInitialized, msalClient, presentMicrosoftAuthenticationError, resolveMicrosoftAuthority } from '../../../../lib/auth/msalClient';
import logger from '../../../../utils/logger';
import { completePasskeyStepUpFlow, persistCurrentRouteAsPostLoginRedirect } from '../../../../services/AuthService';
import type { CurrentUser, UserAuthenticatorSummary, UserIdentitySummary } from '../../../../services/UserService';
import { ApiClientError } from '../../../../services/AuthService';
import type { StartTotpEnrollmentResponse, TotpStatusResponse } from '../../../../services/AuthService';
import '../integrations/IntegrationsSettings.css';
import './LinkedAccountsSettings.css';
import AddEmailSignInMethodModal from './AddEmailSignInMethodModal';
import AddPasskeyModal from './AddPasskeyModal';
import EditPasskeyNicknameModal from './EditPasskeyNicknameModal';
import { redirectTo } from './navigation';
import QRCode from 'qrcode';
import {
  consumeIdentityLinkResult,
  getIdentityLinkProviderLabel,
  type IdentityLinkResult,
} from '../../../../constants/identityLinkResult';
import { AuthorizationSessionsSection } from './AuthorizationSessionsSection';
import { GoogleIdentityButton } from '@gaia-framework/auth-ui';
import type {
  AuthCapabilities,
  GoogleAuthChallengeResponse,
  IdentityLinkTokenResponse,
} from '../../../../services/AuthService';

const POST_LOGIN_REDIRECT_STORAGE_KEY = 'gaia.post_login_redirect';
const MSENTRA_LINK_TOKEN_STORAGE_KEY = 'gaia.identity_link.msentra';
const EXTERNAL_UNLINK_TOKEN_STORAGE_KEY = 'gaia.external_identity_unlink.token';
const EXTERNAL_UNLINK_PROVIDER_STORAGE_KEY = 'gaia.external_identity_unlink.provider';
const MICROSOFT_LOGO_SRC = `${import.meta.env.BASE_URL}microsoft_logo.svg`;
const APPLE_LOGO_SRC = `${import.meta.env.BASE_URL}apple-logo.svg`;

type SignInMethodProvider = 'email' | 'msentra' | 'apple' | 'google';
type ExternalAccountProvider = 'discord' | 'slack' | 'telegram';
type LinkableIdentityProvider = 'msentra' | 'apple' | 'google' | ExternalAccountProvider;
type TotpManagementAction = 'disable' | 'regenerate';
type PendingIdentityStepUpAction =
  | { kind: 'link'; provider: LinkableIdentityProvider }
  | { kind: 'unlink'; identity: UserIdentitySummary }
  | { kind: 'external-unlink' };
type PendingExternalUnlink = {
  token: string;
  provider: string | null;
};

type ProviderCardMeta = {
  label: string;
  description: string;
  color: string;
};

const SIGN_IN_METHOD_METADATA: Record<SignInMethodProvider, ProviderCardMeta> = {
  email: {
    label: 'Email',
    description: 'GAIA-native password sign-in and account recovery for browser and API access.',
    color: '#64748b',
  },
  msentra: {
    label: 'Microsoft',
    description: 'Enterprise directory sign-in for your GAIA workspace account.',
    color: '#2563eb',
  },
  apple: {
    label: 'Apple',
    description: 'Apple identity used as an additional first-party sign-in method for the same GAIA user.',
    color: '#111827',
  },
  google: {
    label: 'Google',
    description: 'Google identity used as an additional first-party sign-in method for the same GAIA user.',
    color: '#4285f4',
  },
};

const EXTERNAL_ACCOUNT_METADATA: Record<ExternalAccountProvider, ProviderCardMeta> = {
  discord: {
    label: 'Discord',
    description: 'Community identity used for assistant access and bot-initiated claims.',
    color: '#5865f2',
  },
  slack: {
    label: 'Slack',
    description: 'Workspace identity for collaboration flows and Slack-native account claiming.',
    color: '#36c5f0',
  },
  telegram: {
    label: 'Telegram',
    description: 'Telegram identity for direct messaging, bot-first claims, and linked external access.',
    color: '#229ed9',
  },
};

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  email: 'Email',
  apple: 'Apple',
  msentra: 'Microsoft',
  google: 'Google',
  discord: 'Discord',
  slack: 'Slack',
  telegram: 'Telegram',
  service: 'Service',
};

const formatProviderName = (provider: string) => PROVIDER_DISPLAY_NAMES[provider] ?? provider;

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

const isFirstPartyProvider = (provider: string): provider is SignInMethodProvider =>
  provider === 'email' || provider === 'msentra' || provider === 'apple' || provider === 'google';

const isExternalAccountProvider = (provider: string): provider is ExternalAccountProvider =>
  provider === 'discord' || provider === 'slack' || provider === 'telegram';

const formatLinkedDate = (value?: string) => {
  if (!value) {
    return 'Recently linked';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Recently linked';
  }

  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  }).format(date);
};

const getAccountDisplayValue = (identity?: UserIdentitySummary) => {
  if (!identity) {
    return 'Not connected';
  }

  return identity.providerDisplayName || identity.providerUsername || identity.email || identity.providerUserId;
};

const getSecondaryIdentityValue = (identity?: UserIdentitySummary) => {
  if (!identity) {
    return 'Ready to connect';
  }

  if (identity.providerDisplayName && identity.providerUsername && identity.providerDisplayName !== identity.providerUsername) {
    return identity.providerUsername;
  }

  if ((identity.providerDisplayName || identity.providerUsername) && identity.email) {
    return identity.email;
  }

  if (identity.providerUsername && identity.providerUserId !== identity.providerUsername) {
    return `ID: ${identity.providerUserId}`;
  }

  if (identity.providerDisplayName && identity.providerUserId !== identity.providerDisplayName) {
    return `ID: ${identity.providerUserId}`;
  }

  if (identity.email && identity.providerUserId !== identity.email) {
    return `ID: ${identity.providerUserId}`;
  }

  return identity.providerUserId;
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

const renderProviderLogo = (provider: LinkableIdentityProvider) => {
  if (provider === 'msentra') {
    return <img src={MICROSOFT_LOGO_SRC} alt="" aria-hidden="true" className="linked-accounts-provider-image" />;
  }

  if (provider === 'apple') {
    return <img src={APPLE_LOGO_SRC} alt="" aria-hidden="true" className="linked-accounts-provider-image" />;
  }

  if (provider === 'google') {
    return <FcGoogle aria-hidden="true" />;
  }

  if (provider === 'discord') {
    return <SiDiscord aria-hidden="true" />;
  }

  if (provider === 'telegram') {
    return <SiTelegram aria-hidden="true" />;
  }

  return <FaSlack aria-hidden="true" />;
};

const getIdentityLinkErrorMessage = (provider: LinkableIdentityProvider, error: unknown, hasPasskeys: boolean) => {
  if (error instanceof ApiClientError && error.code === 'assurance_required') {
    if (provider === 'msentra' || provider === 'apple' || provider === 'google') {
      return hasPasskeys
        ? 'Linking another sign-in method requires a recent interactive sign-in. Verify with a passkey to continue, or sign in again and retry.'
        : 'Linking another sign-in method requires a recent interactive sign-in. Sign in again and retry.';
    }

    return hasPasskeys
      ? 'Linking another account requires a recent interactive sign-in. Verify with a passkey to continue, or sign in again and retry.'
      : 'Linking another account requires a recent interactive sign-in. Sign in again and retry.';
  }

  return error instanceof Error ? error.message : `Failed to start ${provider} linking flow.`;
};

const GOOGLE_LINK_FALLBACK_MESSAGE = 'Google could not be linked. Try choosing the account again.';

const EXPECTED_GOOGLE_LINK_REJECTION_CODES = new Set([
  'identity_link_conflict',
  'google_account_not_allowed',
  'google_authentication_failed',
  'google_hosted_domain_not_allowed',
  'invalid_google_challenge',
  'google_challenge_mismatch',
  'google_challenge_replayed',
]);

const getGoogleLinkErrorMessage = (error: unknown): string => {
  if (!(error instanceof ApiClientError)) {
    return GOOGLE_LINK_FALLBACK_MESSAGE;
  }
  if (error.status !== undefined && error.status >= 500) {
    return 'GAIA could not complete Google linking because of a server error. Try again later.';
  }

  if (error.code === 'google_account_not_allowed') {
    return 'This Google account is not allowed for this GAIA deployment. Choose an allowed Google account or ask an administrator to add its primary email.';
  }
  if (error.code === 'google_hosted_domain_not_allowed') {
    return 'This Google account is outside the Google Workspace domains allowed for this GAIA deployment. Choose an approved work account and try again.';
  }
  if (error.code === 'google_authentication_failed') {
    return 'GAIA could not verify the Google credential. Choose the account again and retry.';
  }
  if (error.code === 'invalid_google_challenge') {
    return 'This Google linking attempt expired. Select Add Google and try again.';
  }
  if (error.code === 'google_challenge_mismatch') {
    return 'The Google response no longer matches the active linking request. Select Add Google and try again.';
  }
  if (error.code === 'google_challenge_replayed') {
    return 'This Google linking attempt was already used. Select Add Google and try again.';
  }

  return error.message || GOOGLE_LINK_FALLBACK_MESSAGE;
};

const getIdentityLinkingStepUpMessage = (action: PendingIdentityStepUpAction) => {
  if (action.kind === 'link') {
    const providerLabel = SIGN_IN_METHOD_METADATA[action.provider as SignInMethodProvider]?.label
      ?? EXTERNAL_ACCOUNT_METADATA[action.provider as ExternalAccountProvider]?.label
      ?? formatProviderName(action.provider);
    const operation = action.provider === 'msentra' || action.provider === 'apple' || action.provider === 'google'
      ? `link another ${providerLabel} sign-in method`
      : `link ${providerLabel}`;
    return `Recent sign-in is required to ${operation}. Verify with a passkey to continue, or sign in again and retry.`;
  }

  if (action.kind === 'external-unlink') {
    return 'Recent sign-in is required to unlink this external account. Verify with a passkey to continue, or sign in again and retry.';
  }

  return 'Recent sign-in is required to unlink this account. Verify with a passkey to continue, or sign in again and retry.';
};

interface SignInMethodCardProps {
  provider: SignInMethodProvider;
  identities: UserIdentitySummary[];
  theme: 'light' | 'dark';
  googleClientId?: string;
  pendingGoogleLinkToken: string | null;
  identityAction: LinkableIdentityProvider | null;
  unlinkLoading: boolean;
  emailSignInLoading: boolean;
  identityPendingUnlink: UserIdentitySummary | null;
  createGoogleLinkChallenge: () => Promise<GoogleAuthChallengeResponse>;
  completeGoogleLink: (credential: string, challenge: GoogleAuthChallengeResponse) => Promise<void>;
  handleGoogleLinkError: (error: unknown) => void;
  onLink: (provider: LinkableIdentityProvider) => void;
  onAddEmail: () => void;
  onChangePassword: () => void;
  onUnlink: (identity: UserIdentitySummary) => void;
}

const SignInMethodStatusIcon: React.FC<{ linked: boolean; verified: boolean }> = ({ linked, verified }) => {
  if (verified) return <FaCheckCircle aria-hidden="true" />;
  if (linked) return <FaClock aria-hidden="true" />;
  return <FaHashtag aria-hidden="true" />;
};

const getSignInMethodStatusLabel = (
  identities: UserIdentitySummary[],
  verifiedIdentityCount: number,
): string => {
  if (verifiedIdentityCount === identities.length && identities.length > 0) return `${identities.length} linked`;
  if (identities.length > 0) return `${verifiedIdentityCount}/${identities.length} verified`;
  return 'Available';
};

const EmailSignInActions: React.FC<{
  identity?: UserIdentitySummary;
  pendingVerification: boolean;
  disabled: boolean;
  onAddEmail: () => void;
  onChangePassword: () => void;
}> = ({ identity, pendingVerification, disabled, onAddEmail, onChangePassword }) => {
  if (!identity) {
    return (
      <Button className="provider-connect-btn" size="sm" disabled={disabled} onClick={onAddEmail}>
        Add Email Password
      </Button>
    );
  }
  return (
    <>
      <Button
        className="provider-connect-btn provider-connect-btn--secondary"
        size="sm"
        disabled={pendingVerification}
        onClick={onChangePassword}
      >
        {pendingVerification ? 'Verify email to enable sign-in' : 'Change password'}
      </Button>
      {!pendingVerification ? (
        <Button className="provider-connect-btn provider-connect-btn--secondary" size="sm" disabled>
          Password sign-in enabled
        </Button>
      ) : null}
    </>
  );
};

const SignInMethodActions: React.FC<SignInMethodCardProps & { linked: boolean; pendingVerification: boolean }> = (props) => {
  const provider = props.provider;
  const actionDisabled = props.identityAction !== null || props.unlinkLoading;
  if (provider === 'google' && props.pendingGoogleLinkToken && props.googleClientId) {
    return (
      <GoogleIdentityButton
        clientId={props.googleClientId}
        challengeScope="identity-link"
        createChallenge={props.createGoogleLinkChallenge}
        complete={props.completeGoogleLink}
        theme={props.theme}
        onError={props.handleGoogleLinkError}
      />
    );
  }
  if (provider === 'email') {
    return (
      <EmailSignInActions
        identity={props.identities[0]}
        pendingVerification={props.pendingVerification}
        disabled={actionDisabled || props.emailSignInLoading}
        onAddEmail={props.onAddEmail}
        onChangePassword={props.onChangePassword}
      />
    );
  }
  const label = props.linked
    ? `Add another ${SIGN_IN_METHOD_METADATA[provider].label}`
    : `Add ${SIGN_IN_METHOD_METADATA[provider].label}`;
  return (
    <Button className="provider-connect-btn" size="sm" disabled={actionDisabled} onClick={() => props.onLink(provider)}>
      {props.identityAction === provider ? (
        <><Spinner size="sm" animation="border" className="me-2" />Connecting...</>
      ) : label}
    </Button>
  );
};

const SignInMethodBody: React.FC<Pick<SignInMethodCardProps,
  'provider' | 'identities' | 'unlinkLoading' | 'identityAction' | 'identityPendingUnlink' | 'onUnlink'
>> = ({ provider, identities, unlinkLoading, identityAction, identityPendingUnlink, onUnlink }) => {
  if (identities.length === 0) {
    return (
      <>
        <div className="linked-account-metric-row">
          <span className="linked-account-metric-label">Account</span>
          <span className="linked-account-metric-value">Not connected</span>
        </div>
        <div className="linked-account-metric-row">
          <span className="linked-account-metric-label">Reference</span>
          <span className="linked-account-metric-secondary">
            {provider === 'email'
              ? 'Add an email/password credential to sign into this same GAIA account directly.'
              : 'Ready to add'}
          </span>
        </div>
        <div className="linked-account-metric-row">
          <span className="linked-account-metric-label">Linked</span>
          <span className="linked-account-metric-secondary">Not yet linked</span>
        </div>
      </>
    );
  }
  return <>{identities.map((identity, index) => (
    <div key={identity.id} className="linked-account-identity-item">
      {index > 0 ? <div className="linked-account-identity-divider" /> : null}
      <div className="linked-account-metric-row">
        <span className="linked-account-metric-label">Account</span>
        <span className="linked-account-metric-value">{getAccountDisplayValue(identity)}</span>
      </div>
      <div className="linked-account-metric-row">
        <span className="linked-account-metric-label">Reference</span>
        <span className="linked-account-metric-secondary">
          {identity.verifiedAt
            ? getSecondaryIdentityValue(identity)
            : 'Confirmation email sent. This sign-in method cannot be used until the email link is completed.'}
        </span>
      </div>
      <div className="linked-account-metric-row">
        <span className="linked-account-metric-label">Linked</span>
        <span className="linked-account-metric-secondary">{formatLinkedDate(identity.verifiedAt || identity.createdAt)}</span>
      </div>
      {provider === 'email' && identity.verifiedAt ? (
        <div className="linked-account-metric-row">
          <span className="linked-account-metric-label">Password change</span>
          <span className="linked-account-metric-secondary">Use your current password here. If you forgot it, use the standard password reset flow from sign-in.</span>
        </div>
      ) : null}
      {provider !== 'email' ? (
        <div className="linked-account-identity-actions">
          <Button
            className="provider-connect-btn provider-connect-btn--secondary linked-account-unlink-btn"
            size="sm"
            disabled={unlinkLoading || identityAction !== null}
            onClick={() => onUnlink(identity)}
          >
            {unlinkLoading && identityPendingUnlink?.id === identity.id
              ? <><Spinner size="sm" animation="border" className="me-2" />Unlinking...</>
              : 'Unlink'}
          </Button>
        </div>
      ) : null}
    </div>
  ))}</>;
};

const SignInMethodCard: React.FC<SignInMethodCardProps> = (props) => {
  const metadata = SIGN_IN_METHOD_METADATA[props.provider];
  const verifiedIdentityCount = props.identities.filter(identity => Boolean(identity.verifiedAt)).length;
  const linked = props.identities.length > 0;
  const verified = linked && verifiedIdentityCount === props.identities.length;
  const pendingVerification = linked && !verified;
  const brandStyle = { '--brand': metadata.color, '--brand-chip': metadata.color } as React.CSSProperties;
  return (
    <section className="provider-card linked-account-card" style={brandStyle}>
      <header className="provider-card__header linked-account-card__header">
        <div className="provider-identity">
          <div className="provider-logo linked-account-provider-logo" aria-hidden="true">
            {props.provider === 'email' ? <FaShieldAlt aria-hidden="true" /> : renderProviderLogo(props.provider)}
          </div>
          <div className="provider-identity__text">
            <div className="provider-name-row">
              <span className="provider-name">{metadata.label}</span>
              <span className={`provider-chip ${verified ? 'provider-chip--primary' : ''}`}>
                <SignInMethodStatusIcon linked={linked} verified={verified} />
                {getSignInMethodStatusLabel(props.identities, verifiedIdentityCount)}
              </span>
            </div>
            <p className="provider-description">{metadata.description}</p>
            {props.provider === 'msentra' ? <p className="provider-helper-copy">You can link multiple Microsoft accounts separately.</p> : null}
          </div>
        </div>
        <div className="provider-actions linked-account-provider-actions">
          <SignInMethodActions {...props} linked={linked} pendingVerification={pendingVerification} />
        </div>
      </header>
      <div className="provider-card__body linked-account-card__body">
        <SignInMethodBody {...props} />
      </div>
    </section>
  );
};

const LinkedAccountsSettings: React.FC = () => {
  const { theme } = useTheme();
  const { accessToken } = useAuth();
  const { authService, userService } = useServices();

  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [identityLoading, setIdentityLoading] = useState(false);
  const [identityAction, setIdentityAction] = useState<LinkableIdentityProvider | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [identityCallbackError, setIdentityCallbackError] = useState<string | null>(null);
  const [pendingIdentityCallbackSuccess, setPendingIdentityCallbackSuccess] = useState<IdentityLinkResult | null>(null);
  const [pendingExternalUnlink, setPendingExternalUnlink] = useState<PendingExternalUnlink | null>(null);
  const [identityPendingUnlink, setIdentityPendingUnlink] = useState<UserIdentitySummary | null>(null);
  const [pendingAuthenticatorRemoval, setPendingAuthenticatorRemoval] = useState<UserAuthenticatorSummary | null>(null);
  const [pendingAuthenticatorNicknameEdit, setPendingAuthenticatorNicknameEdit] = useState<UserAuthenticatorSummary | null>(null);
  const [unlinkLoading, setUnlinkLoading] = useState(false);
  const [externalUnlinkLoading, setExternalUnlinkLoading] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [passkeyNicknameLoading, setPasskeyNicknameLoading] = useState(false);
  const [showPasskeyModal, setShowPasskeyModal] = useState(false);
  const [passkeyModalError, setPasskeyModalError] = useState<string | null>(null);
  const [passkeyNicknameError, setPasskeyNicknameError] = useState<string | null>(null);
  const [showEmailSignInModal, setShowEmailSignInModal] = useState(false);
  const [emailSignInLoading, setEmailSignInLoading] = useState(false);
  const [emailSignInError, setEmailSignInError] = useState<string | null>(null);
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);
  const [changePasswordCurrent, setChangePasswordCurrent] = useState('');
  const [changePasswordNext, setChangePasswordNext] = useState('');
  const [changePasswordConfirm, setChangePasswordConfirm] = useState('');
  const [changePasswordLoading, setChangePasswordLoading] = useState(false);
  const [changePasswordError, setChangePasswordError] = useState<string | null>(null);
  const [changePasswordSuccess, setChangePasswordSuccess] = useState<string | null>(null);
  const [pendingIdentityStepUpAction, setPendingIdentityStepUpAction] = useState<PendingIdentityStepUpAction | null>(null);
  const [identityPasskeyVerificationInProgress, setIdentityPasskeyVerificationInProgress] = useState(false);
  const [totpStatus, setTotpStatus] = useState<TotpStatusResponse | null>(null);
  const [totpEnrollment, setTotpEnrollment] = useState<StartTotpEnrollmentResponse | null>(null);
  const [totpQrCodeUrl, setTotpQrCodeUrl] = useState<string | null>(null);
  const [showTotpModal, setShowTotpModal] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [totpLoading, setTotpLoading] = useState(false);
  const [totpError, setTotpError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [pendingTotpManagementAction, setPendingTotpManagementAction] = useState<TotpManagementAction | null>(null);
  const [totpPasskeyVerificationInProgress, setTotpPasskeyVerificationInProgress] = useState(false);
  const [capabilities, setCapabilities] = useState<AuthCapabilities | null>(null);
  const [pendingGoogleLinkToken, setPendingGoogleLinkToken] = useState<string | null>(null);

  const loadCurrentUser = useCallback(async (signal?: { cancelled: boolean }) => {
      setIdentityLoading(true);
      setIdentityError(null);

      try {
        const user = await userService.getMe(accessToken || undefined);
        if (!signal?.cancelled) {
          setCurrentUser(user);
        }
      } catch (error) {
        logger.error('Failed to load linked accounts:', error);
        if (!signal?.cancelled) {
          setIdentityError(error instanceof Error ? error.message : 'Failed to load linked accounts.');
        }
      } finally {
        if (!signal?.cancelled) {
          setIdentityLoading(false);
        }
      }
  }, [accessToken, userService]);

  useEffect(() => {
    const result = consumeIdentityLinkResult();
    if (result?.status === 'error') {
      logger.warn('Identity linking was rejected.', {
        provider: result.provider ?? 'unknown',
        code: result.errorCode ?? 'identity_link_failed',
      });
      setIdentityCallbackError(result.message);
      toast.error(result.message);
      return;
    }

    if (result?.status === 'success') {
      setPendingIdentityCallbackSuccess(result);
    }
  }, []);

  useEffect(() => {
    const token = sessionStorage.getItem(EXTERNAL_UNLINK_TOKEN_STORAGE_KEY);
    if (!token) {
      return;
    }

    setPendingExternalUnlink({
      token,
      provider: sessionStorage.getItem(EXTERNAL_UNLINK_PROVIDER_STORAGE_KEY),
    });
  }, []);

  useEffect(() => {
    const signal = { cancelled: false };

    void loadCurrentUser(signal);

    return () => {
      signal.cancelled = true;
    };
  }, [loadCurrentUser]);

  useEffect(() => {
    let cancelled = false;
    void authService.getCapabilities()
      .then(value => {
        if (!cancelled) setCapabilities(value);
      })
      .catch(error => {
        logger.error('Failed to load authentication capabilities:', error);
        if (!cancelled) setIdentityError(error instanceof Error ? error.message : 'Failed to load authentication methods.');
      });
    return () => { cancelled = true; };
  }, [authService]);

  useEffect(() => {
    if (!config.gaiaAuthTotpEnabled) {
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
      .catch((error) => {
        logger.error('Failed to load authenticator app status:', error);
        if (!cancelled) {
          setIdentityError(error instanceof Error ? error.message : 'Failed to load authenticator app status.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, authService]);

  useEffect(() => {
    setPendingTotpManagementAction(null);
    setTotpError(null);
  }, [accessToken, currentUser?.id]);

  useEffect(() => {
    setPendingIdentityStepUpAction(null);
  }, [accessToken, currentUser?.id]);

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
      .catch((error) => {
        logger.error('Failed to generate authenticator QR code:', error);
        if (!cancelled) {
          setTotpQrCodeUrl(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [totpEnrollment]);

  const linkedProviders = useMemo(
    () => new Set(currentUser?.identities.map((identity) => identity.provider) ?? []),
    [currentUser?.identities]
  );

  const passkeys = useMemo(
    () => (currentUser?.authenticators ?? []).filter((authenticator) => authenticator.type === 'webauthn'),
    [currentUser?.authenticators]
  );

  const totpAuthenticators = useMemo(
    () => (currentUser?.authenticators ?? []).filter((authenticator) => authenticator.type === 'totp'),
    [currentUser?.authenticators]
  );

  const signInMethods = useMemo(
    () => (currentUser?.identities ?? []).filter((identity) => isFirstPartyProvider(identity.provider)),
    [currentUser?.identities]
  );

  const auditOnlyIdentities = useMemo(
    () => (currentUser?.identities ?? []).filter((identity) => !isFirstPartyProvider(identity.provider) && !isExternalAccountProvider(identity.provider)),
    [currentUser?.identities]
  );

  const linkedSignInMethodCount = useMemo(
    () => (Object.keys(SIGN_IN_METHOD_METADATA) as SignInMethodProvider[]).filter((provider) => linkedProviders.has(provider)).length,
    [linkedProviders]
  );

  const availableSignInMethodProviders = useMemo(
    () => (Object.keys(SIGN_IN_METHOD_METADATA) as SignInMethodProvider[]).filter(provider => {
      if (linkedProviders.has(provider)) return true;
      if (!capabilities) return provider !== 'google';
      if (provider === 'email') return capabilities.methods.email.enabled;
      if (provider === 'msentra') return capabilities.methods.microsoft.enabled;
      if (provider === 'apple') return capabilities.methods.apple.enabled;
      return capabilities.methods.google.enabled;
    }),
    [capabilities, linkedProviders],
  );

  const linkedConnectedAccountCount = useMemo(
    () => (Object.keys(EXTERNAL_ACCOUNT_METADATA) as ExternalAccountProvider[]).filter((provider) => linkedProviders.has(provider)).length,
    [linkedProviders]
  );

  useEffect(() => {
    if (!pendingIdentityCallbackSuccess || identityLoading) {
      return;
    }

    const provider = pendingIdentityCallbackSuccess.provider;
    if (!provider) {
      setIdentityCallbackError('Identity link callback completed, but the provider could not be verified. Refresh Account Access or try linking again.');
    } else if (linkedProviders.has(provider)) {
      setIdentityCallbackError(null);
      toast.success(pendingIdentityCallbackSuccess.message);
    } else {
      const providerLabel = getIdentityLinkProviderLabel(provider);
      setIdentityCallbackError(`${providerLabel} link callback completed, but the account is not connected yet. Refresh Account Access or try linking again.`);
    }

    setPendingIdentityCallbackSuccess(null);
  }, [identityLoading, linkedProviders, pendingIdentityCallbackSuccess]);

  const continueIdentityLink = useCallback(async (
    provider: LinkableIdentityProvider,
    result: IdentityLinkTokenResponse,
  ): Promise<void> => {
    if (provider === 'google') {
      if (result.flow !== 'native_credential') {
        throw new Error('Google Account Access returned an unsupported link flow.');
      }
      setPendingGoogleLinkToken(result.linkToken);
      return;
    }

    if (provider === 'msentra') {
      if (result.flow !== 'native_credential') {
        throw new Error('Microsoft Account Access returned an unsupported link flow.');
      }
      sessionStorage.setItem(MSENTRA_LINK_TOKEN_STORAGE_KEY, result.linkToken);
      await ensureMsalInitialized();
      await msalClient.loginRedirect({
        scopes: config.scopes,
        authority: resolveMicrosoftAuthority(capabilities?.methods.microsoft.authority),
        prompt: 'select_account',
      });
      return;
    }

    if (result.flow !== 'provider_redirect') {
      throw new Error(`Unsupported ${provider} Account Access link flow.`);
    }
    redirectTo(result.authorizationUrl);
  }, [capabilities?.methods.microsoft.authority]);

  const handleLinkIdentity = async (provider: LinkableIdentityProvider, passkeyVerificationToken?: string) => {
    setIdentityAction(provider);
    setIdentityError(null);
    setIdentityCallbackError(null);

    try {
      const currentRoute = persistCurrentRouteAsPostLoginRedirect(POST_LOGIN_REDIRECT_STORAGE_KEY);
      const redirectUri = `${window.location.origin}${currentRoute}`;
      const result = await authService.createIdentityLinkToken(provider, {
        accessToken: accessToken || undefined,
        redirectUri,
        passkeyVerificationToken,
      });
      setPendingIdentityStepUpAction(null);
      await continueIdentityLink(provider, result);
    } catch (error) {
      const microsoftFailure = provider === 'msentra' && !(error instanceof ApiClientError)
        ? presentMicrosoftAuthenticationError(error)
        : null;
      logger.error(`Failed to start ${provider} linking flow.`, {
        category: microsoftFailure?.code ?? (error instanceof ApiClientError ? error.code : 'provider_flow_failed'),
      });
      const requiresStepUp = error instanceof ApiClientError && error.code === 'assurance_required' && passkeys.length > 0;
      const message = microsoftFailure?.message ?? getIdentityLinkErrorMessage(provider, error, passkeys.length > 0);
      setPendingIdentityStepUpAction(requiresStepUp ? { kind: 'link', provider } : null);
      setIdentityError(message);

      if (error instanceof ApiClientError && error.code === 'assurance_required') {
        toast.info(message);
      }
    } finally {
      setIdentityAction(null);
    }
  };

  const createGoogleLinkChallenge = useCallback((): Promise<GoogleAuthChallengeResponse> => {
    if (!pendingGoogleLinkToken) throw new Error('Google link authorization is missing.');
    return authService.createGoogleChallenge('identity_link', {
      authorizationToken: pendingGoogleLinkToken,
      accessToken: accessToken || undefined,
    });
  }, [accessToken, authService, pendingGoogleLinkToken]);

  const completeGoogleLink = useCallback(async (credential: string, challenge: GoogleAuthChallengeResponse) => {
    if (!pendingGoogleLinkToken) throw new Error('Google link authorization is missing.');
    await authService.completeGoogle({
      purpose: 'identity_link',
      challengeToken: challenge.challengeToken,
      nonce: challenge.nonce,
      credential,
      authorizationToken: pendingGoogleLinkToken,
      accessToken: accessToken || undefined,
    });
    setPendingGoogleLinkToken(null);
    setIdentityError(null);
    toast.success('Google linked successfully.');
    await loadCurrentUser();
  }, [accessToken, authService, loadCurrentUser, pendingGoogleLinkToken]);

  const handleGoogleLinkError = useCallback((error: unknown) => {
    const message = getGoogleLinkErrorMessage(error);
    if (error instanceof ApiClientError
      && error.status !== undefined
      && error.status < 500
      && error.code
      && EXPECTED_GOOGLE_LINK_REJECTION_CODES.has(error.code)) {
      logger.warn('Google identity linking was rejected.', {
        code: error.code,
        status: error.status,
      });
    } else {
      logger.error('Google identity linking failed.', {
        category: error instanceof Error ? error.name : 'unknown_error',
      });
    }
    setPendingGoogleLinkToken(null);
    setIdentityCallbackError(message);
    toast.error(message);
  }, []);

  const executeUnlinkIdentity = useCallback(async (identity: UserIdentitySummary, passkeyVerificationToken?: string) => {
    setUnlinkLoading(true);
    setIdentityError(null);
    setIdentityCallbackError(null);

    try {
      await userService.unlinkIdentity(identity.id, accessToken || undefined, passkeyVerificationToken);
      setPendingIdentityStepUpAction(null);
      setIdentityPendingUnlink(null);
      await loadCurrentUser();
    } catch (error) {
      logger.error('Failed to unlink identity:', error);
      const requiresStepUp = error instanceof ApiClientError && error.code === 'assurance_required' && passkeys.length > 0;
      setPendingIdentityStepUpAction(requiresStepUp ? { kind: 'unlink', identity } : null);
      setIdentityError(error instanceof Error ? error.message : 'Failed to unlink identity.');
    } finally {
      setUnlinkLoading(false);
    }
  }, [accessToken, loadCurrentUser, passkeys.length, userService]);

  const completePendingExternalUnlink = useCallback(async (passkeyVerificationToken?: string) => {
    if (!pendingExternalUnlink) {
      return;
    }

    setExternalUnlinkLoading(true);
    setIdentityError(null);
    setIdentityCallbackError(null);

    try {
      await authService.completeExternalIdentityUnlink(pendingExternalUnlink.token, {
        accessToken: accessToken || undefined,
        passkeyVerificationToken,
      });
      sessionStorage.removeItem(EXTERNAL_UNLINK_TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(EXTERNAL_UNLINK_PROVIDER_STORAGE_KEY);
      setPendingExternalUnlink(null);
      setPendingIdentityStepUpAction(null);
      toast.success(`${getIdentityLinkProviderLabel(pendingExternalUnlink.provider)} unlinked successfully.`);
      await loadCurrentUser();
    } catch (error) {
      logger.error('Failed to complete external identity unlink:', error);
      const requiresStepUp = error instanceof ApiClientError && error.code === 'assurance_required' && passkeys.length > 0;
      setPendingIdentityStepUpAction(requiresStepUp ? { kind: 'external-unlink' } : null);
      setIdentityError(error instanceof Error ? error.message : 'Failed to unlink external account.');
    } finally {
      setExternalUnlinkLoading(false);
    }
  }, [accessToken, authService, loadCurrentUser, passkeys.length, pendingExternalUnlink]);

  const cancelPendingExternalUnlink = () => {
    sessionStorage.removeItem(EXTERNAL_UNLINK_TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(EXTERNAL_UNLINK_PROVIDER_STORAGE_KEY);
    setPendingExternalUnlink(null);
    setPendingIdentityStepUpAction(null);
    setIdentityError(null);
  };

  const handleConfirmUnlink = async () => {
    if (!identityPendingUnlink) {
      return;
    }

    await executeUnlinkIdentity(identityPendingUnlink);
  };

  const handleVerifyIdentityLinkingWithPasskey = async () => {
    if (!pendingIdentityStepUpAction) {
      return;
    }

    setIdentityPasskeyVerificationInProgress(true);
    setIdentityError(null);

    try {
      if (!isPasskeySupported()) {
        throw new Error('This browser does not support passkeys. Sign in again and retry this action.');
      }

      const completion = await completePasskeyStepUpFlow(authService, 'identity_linking', {
        accessToken: accessToken || undefined,
        verifyWithPasskeyImpl: verifyWithPasskey,
      });

      if (pendingIdentityStepUpAction.kind === 'link') {
        await handleLinkIdentity(pendingIdentityStepUpAction.provider, completion.verificationToken);
      } else if (pendingIdentityStepUpAction.kind === 'external-unlink') {
        await completePendingExternalUnlink(completion.verificationToken);
      } else {
        await executeUnlinkIdentity(pendingIdentityStepUpAction.identity, completion.verificationToken);
      }
    } catch (error) {
      logger.error('Failed to verify passkey for identity linking:', error);
      setIdentityError(error instanceof Error ? error.message : 'Failed to verify with a passkey.');
    } finally {
      setIdentityPasskeyVerificationInProgress(false);
    }
  };

  const handleEnrollPasskey = async (nickname?: string) => {
    setPasskeyLoading(true);
    setIdentityError(null);
    setPasskeyModalError(null);

    try {
      if (!isPasskeySupported()) {
        throw new Error('This browser does not support passkeys. Use a modern browser on a secure origin to continue.');
      }

      const start = await authService.startPasskeyEnrollment({
        accessToken: accessToken || undefined,
        nickname,
      });
      const credential = await createPasskey(start.options);
      await authService.completePasskeyEnrollment(start.challengeToken, credential as unknown as Record<string, unknown>, accessToken || undefined);
      setShowPasskeyModal(false);
      await loadCurrentUser();
    } catch (error) {
      logger.error('Failed to enroll passkey:', error);
      const message = error instanceof Error ? error.message : 'Failed to enroll passkey.';
      setIdentityError(message);
      setPasskeyModalError(message);
    } finally {
      setPasskeyLoading(false);
    }
  };

  const handleConfirmAuthenticatorRemoval = async () => {
    if (!pendingAuthenticatorRemoval) {
      return;
    }

    setUnlinkLoading(true);
    setIdentityError(null);

    try {
      await userService.revokeAuthenticator(pendingAuthenticatorRemoval.id, accessToken || undefined);
      setPendingAuthenticatorRemoval(null);
      await loadCurrentUser();
    } catch (error) {
      logger.error('Failed to revoke authenticator:', error);
      setIdentityError(error instanceof Error ? error.message : 'Failed to revoke authenticator.');
    } finally {
      setUnlinkLoading(false);
    }
  };

  const handleUpdateAuthenticatorNickname = async (nickname?: string) => {
    if (!pendingAuthenticatorNicknameEdit) {
      return;
    }

    setPasskeyNicknameLoading(true);
    setPasskeyNicknameError(null);
    setIdentityError(null);

    try {
      const updatedUser = await userService.updateAuthenticatorNickname(
        pendingAuthenticatorNicknameEdit.id,
        nickname,
        accessToken || undefined,
      );
      setCurrentUser(updatedUser);
      setPendingAuthenticatorNicknameEdit(null);
    } catch (error) {
      logger.error('Failed to update passkey nickname:', error);
      const message = error instanceof Error ? error.message : 'Failed to update passkey nickname.';
      setIdentityError(message);
      setPasskeyNicknameError(message);
    } finally {
      setPasskeyNicknameLoading(false);
    }
  };

  const handleAddEmailSignInMethod = async (email: string, password: string) => {
    setEmailSignInLoading(true);
    setEmailSignInError(null);
    setChangePasswordSuccess(null);

    try {
      await userService.addEmailSignInMethod(email, password, accessToken || undefined);
      setShowEmailSignInModal(false);
      await loadCurrentUser();
    } catch (error) {
      logger.error('Failed to add email sign-in method:', error);
      setEmailSignInError(error instanceof Error ? error.message : 'Failed to add email sign-in method.');
    } finally {
      setEmailSignInLoading(false);
    }
  };

  const resetChangePasswordModal = () => {
    setShowChangePasswordModal(false);
    setChangePasswordCurrent('');
    setChangePasswordNext('');
    setChangePasswordConfirm('');
    setChangePasswordError(null);
  };

  const handleChangePassword = async () => {
    setChangePasswordError(null);
    setIdentityError(null);
    setChangePasswordSuccess(null);

    if (!changePasswordCurrent.trim()) {
      setChangePasswordError('Enter your current password.');
      return;
    }

    if (changePasswordNext.length < 8) {
      setChangePasswordError('New password must be at least 8 characters long.');
      return;
    }

    if (changePasswordNext !== changePasswordConfirm) {
      setChangePasswordError('New password and confirmation must match.');
      return;
    }

    setChangePasswordLoading(true);

    try {
      const result = await userService.changePassword(changePasswordCurrent, changePasswordNext, accessToken || undefined);
      resetChangePasswordModal();
      setChangePasswordSuccess(result.message);
    } catch (error) {
      logger.error('Failed to change password:', error);
      const message = error instanceof Error ? error.message : 'Failed to change password.';
      setChangePasswordError(message);
      setIdentityError(message);
    } finally {
      setChangePasswordLoading(false);
    }
  };

  const refreshTotpStatus = async () => {
    if (!config.gaiaAuthTotpEnabled) {
      return;
    }

    const status = await authService.getTotpStatus(accessToken || undefined);
    setTotpStatus(status);
  };

  const handleStartTotpEnrollment = async () => {
    setTotpLoading(true);
    setTotpError(null);
    setRecoveryCodes([]);
    setPendingTotpManagementAction(null);

    try {
      const enrollment = await authService.startTotpEnrollment(accessToken || undefined);
      setTotpEnrollment(enrollment);
      setTotpCode('');
      setShowTotpModal(true);
    } catch (error) {
      logger.error('Failed to start authenticator app enrollment:', error);
      const message = error instanceof Error ? error.message : 'Failed to start authenticator app enrollment.';
      setTotpError(message);
      setIdentityError(message);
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
    setPendingTotpManagementAction(null);

    try {
      const result = await authService.completeTotpEnrollment(totpEnrollment.challengeToken, totpCode.trim(), accessToken || undefined);
      setRecoveryCodes(result.recoveryCodes);
      await Promise.all([loadCurrentUser(), refreshTotpStatus()]);
    } catch (error) {
      logger.error('Failed to complete authenticator app enrollment:', error);
      setTotpError(error instanceof Error ? error.message : 'Failed to complete authenticator app enrollment.');
    } finally {
      setTotpLoading(false);
    }
  };

  const runTotpManagementAction = async (action: TotpManagementAction, passkeyVerificationToken?: string) => {
    setTotpLoading(true);
    setTotpError(null);
    setIdentityError(null);

    try {
      if (action === 'disable') {
        await authService.disableTotp(accessToken || undefined, passkeyVerificationToken);
        setTotpEnrollment(null);
        setRecoveryCodes([]);
        setShowTotpModal(false);
        await Promise.all([loadCurrentUser(), refreshTotpStatus()]);
      } else {
        const result = await authService.regenerateTotpRecoveryCodes(accessToken || undefined, passkeyVerificationToken);
        setRecoveryCodes(result.recoveryCodes);
        setShowTotpModal(true);
        await refreshTotpStatus();
      }

      setPendingTotpManagementAction(null);
    } catch (error) {
      logger.error(`Failed to ${action === 'disable' ? 'disable authenticator app verification' : 'regenerate authenticator recovery codes'}:`, error);
      const message = error instanceof ApiClientError && error.code === 'assurance_required'
        ? getTotpManagementAssuranceMessage(action, passkeys.length > 0)
        : error instanceof Error
          ? error.message
          : action === 'disable'
            ? 'Failed to disable authenticator app verification.'
            : 'Failed to regenerate authenticator recovery codes.';
      setPendingTotpManagementAction(error instanceof ApiClientError && error.code === 'assurance_required' && passkeys.length > 0 ? action : null);
      setTotpError(message);
      setIdentityError(message);
    } finally {
      setTotpLoading(false);
    }
  };

  const handleDisableTotp = async () => {
    await runTotpManagementAction('disable');
  };

  const handleRegenerateTotpRecoveryCodes = async () => {
    await runTotpManagementAction('regenerate');
  };

  const handleVerifyTotpManagementWithPasskey = async () => {
    if (!pendingTotpManagementAction) {
      return;
    }

    setTotpPasskeyVerificationInProgress(true);
    setTotpError(null);
    setIdentityError(null);

    try {
      if (!isPasskeySupported()) {
        throw new Error('This browser does not support passkeys. Sign in again and retry this action.');
      }

      const action = TOTP_MANAGEMENT_ACTION_TO_PASSKEY_ACTION[pendingTotpManagementAction];
      const completion = await completePasskeyStepUpFlow(authService, action, {
        accessToken: accessToken || undefined,
        verifyWithPasskeyImpl: verifyWithPasskey,
      });

      await runTotpManagementAction(pendingTotpManagementAction, completion.verificationToken);
    } catch (error) {
      logger.error('Failed to verify passkey for authenticator app management:', error);
      const message = error instanceof Error ? error.message : 'Failed to verify passkey.';
      setTotpError(message);
      setIdentityError(message);
    } finally {
      setTotpPasskeyVerificationInProgress(false);
    }
  };

  return (
    <div className={`integrations-settings-root linked-accounts-root ${theme}`}>
      <div className="integrations-header linked-accounts-header">
        <div className="integrations-header__text">
          <h2 className="settings-panel-title">Account Access</h2>
          <p className="integrations-subtitle">
            Manage your signed-in sessions, sign-in methods, and connected external accounts.
          </p>
        </div>

        <div className="settings-card linked-accounts-summary-card" aria-label="Linked accounts summary">
          <div className="linked-accounts-summary-icon">
            <FaShieldAlt aria-hidden="true" />
          </div>
          <div className="linked-accounts-summary-stack">
            <div>
              <div className="linked-accounts-summary-count">{linkedSignInMethodCount}/{Object.keys(SIGN_IN_METHOD_METADATA).length}</div>
              <div className="linked-accounts-summary-text">sign-in methods</div>
            </div>
            <div>
              <div className="linked-accounts-summary-count">{linkedConnectedAccountCount}/{Object.keys(EXTERNAL_ACCOUNT_METADATA).length}</div>
              <div className="linked-accounts-summary-text">connected accounts</div>
            </div>
          </div>
        </div>
      </div>

      {identityCallbackError || identityError ? <Alert variant="danger">{identityCallbackError ?? identityError}</Alert> : null}
      {changePasswordSuccess ? <Alert variant="success">{changePasswordSuccess}</Alert> : null}
      {pendingIdentityStepUpAction ? (
        <Alert variant="warning" className="linked-accounts-step-up-alert linked-accounts-step-up-alert--warning">
          <div className="linked-accounts-step-up-alert__body">
            <strong>Fresh sign-in required</strong>
            <span>{getIdentityLinkingStepUpMessage(pendingIdentityStepUpAction)}</span>
          </div>
          <Button
            className="provider-connect-btn provider-connect-btn--secondary"
            size="sm"
            disabled={identityPasskeyVerificationInProgress || identityAction !== null || unlinkLoading}
            onClick={() => void handleVerifyIdentityLinkingWithPasskey()}
          >
            {identityPasskeyVerificationInProgress ? (
              <>
                <Spinner size="sm" animation="border" className="me-2" />
                Verifying...
              </>
            ) : 'Verify with passkey'}
          </Button>
        </Alert>
      ) : null}

      {pendingExternalUnlink ? (
        <Alert variant="warning" className="linked-accounts-step-up-alert linked-accounts-step-up-alert--warning linked-accounts-confirm-alert">
          <div className="linked-accounts-step-up-alert__body">
            <strong>Confirm external unlink</strong>
            <span>{`Unlink ${getIdentityLinkProviderLabel(pendingExternalUnlink.provider)} from this GAIA account?`}</span>
          </div>
          <div className="linked-accounts-confirm-alert__actions">
            <Button
              className="provider-connect-btn provider-connect-btn--secondary"
              size="sm"
              disabled={externalUnlinkLoading || identityPasskeyVerificationInProgress || unlinkLoading}
              onClick={cancelPendingExternalUnlink}
            >
              Cancel
            </Button>
            <Button
              className="provider-connect-btn linked-account-unlink-btn"
              size="sm"
              disabled={externalUnlinkLoading || identityPasskeyVerificationInProgress || unlinkLoading}
              onClick={() => void completePendingExternalUnlink()}
            >
              {externalUnlinkLoading ? (
                <>
                  <Spinner size="sm" animation="border" className="me-2" />
                  Unlinking...
                </>
              ) : 'Confirm unlink'}
            </Button>
          </div>
        </Alert>
      ) : null}

      <AuthorizationSessionsSection />

      {identityLoading ? (
        <div className="integrations-loading">
          <Spinner animation="border" />
        </div>
      ) : (
        <>
          <section className="linked-accounts-section">
            <div className="linked-accounts-section-header">
              <div>
                <h6 className="linked-accounts-section-title">Passkeys</h6>
                <p className="linked-accounts-section-copy">
                  Passkeys can sign you in on supported web flows and approve sensitive account actions. When GAIA recognizes a passkey from its AAGUID catalog, it shows the maker or authenticator name. Otherwise it keeps the label generic, and you can name the passkey yourself.
                </p>
              </div>
            </div>

            <div className="integrations-grid linked-accounts-grid">
              <section className="provider-card linked-account-card" style={{ '--brand': '#0f766e', '--brand-chip': '#0f766e' } as React.CSSProperties}>
                <header className="provider-card__header linked-account-card__header">
                  <div className="provider-identity">
                    <div className="provider-logo linked-account-provider-logo" aria-hidden="true">
                      <FaShieldAlt aria-hidden="true" />
                    </div>

                    <div className="provider-identity__text">
                      <div className="provider-name-row">
                        <span className="provider-name">Passkeys</span>
                        <span className={`provider-chip ${passkeys.length > 0 ? 'provider-chip--primary' : ''}`}>
                          {passkeys.length > 0 ? <FaCheckCircle aria-hidden="true" /> : <FaClock aria-hidden="true" />}
                          {passkeys.length > 0 ? `${passkeys.length} enrolled` : 'Not enrolled'}
                        </span>
                      </div>
                      <p className="provider-description">
                        Strong sign-in and sensitive-action approvals backed by WebAuthn.
                      </p>
                    </div>
                  </div>

                  <div className="provider-actions linked-account-provider-actions">
                    <Button
                      className="provider-connect-btn"
                      size="sm"
                      disabled={identityAction !== null || unlinkLoading || passkeyLoading}
                      onClick={() => {
                        setPasskeyModalError(null);
                        setShowPasskeyModal(true);
                      }}
                    >
                      {passkeyLoading ? (
                        <>
                          <Spinner size="sm" animation="border" className="me-2" />
                          Enrolling...
                        </>
                      ) : passkeys.length > 0 ? 'Add another passkey' : 'Add passkey'}
                    </Button>
                  </div>
                </header>

                <div className="provider-card__body linked-account-card__body">
                  <div className="linked-account-metric-row">
                    <span className="linked-account-metric-label">Coverage</span>
                    <span className="linked-account-metric-secondary">
                      {passkeys.length > 0
                        ? config.gaiaAuthPasskeyEnabled
                          ? 'Available for web sign-in and sensitive account actions.'
                          : 'Available for sensitive account actions. Web sign-in can be enabled separately.'
                        : 'Enroll a passkey to use biometric or device-backed approvals.'}
                    </span>
                  </div>
                  <div className="linked-account-metric-row">
                    <span className="linked-account-metric-label">Labels</span>
                    <span className="linked-account-metric-secondary">Known makers appear when the passkey catalog recognizes them. Add a nickname if you want a clearer label for your own account.</span>
                  </div>
                </div>
              </section>

              {passkeys.map((authenticator) => (
                <section key={authenticator.id} className="provider-card linked-account-card" style={{ '--brand': '#155e75', '--brand-chip': '#155e75' } as React.CSSProperties}>
                  <header className="provider-card__header linked-account-card__header">
                    <div className="provider-identity">
                      <div className="provider-logo linked-account-provider-logo" aria-hidden="true">
                        {getPasskeyLogoSrc(authenticator, theme) ? (
                          <img src={getPasskeyLogoSrc(authenticator, theme)} alt="" className="linked-accounts-provider-image" />
                        ) : (
                          <FaShieldAlt aria-hidden="true" />
                        )}
                      </div>

                      <div className="provider-identity__text">
                        <div className="provider-name-row">
                          <span className="provider-name">{getPasskeyLabel(authenticator)}</span>
                          <span className="provider-chip provider-chip--primary">
                            <FaCheckCircle aria-hidden="true" />
                            Active
                          </span>
                        </div>
                        <p className="provider-description">
                          {getPasskeyDescription(authenticator)}
                        </p>
                      </div>
                    </div>

                    <div className="provider-actions linked-account-provider-actions">
                      <Button
                        className="provider-connect-btn provider-connect-btn--secondary"
                        size="sm"
                        disabled={unlinkLoading || passkeyLoading || passkeyNicknameLoading}
                        onClick={() => {
                          setPasskeyNicknameError(null);
                          setPendingAuthenticatorNicknameEdit(authenticator);
                        }}
                      >
                        Edit nickname
                      </Button>
                      <Button
                        className="provider-connect-btn provider-connect-btn--secondary linked-account-unlink-btn"
                        size="sm"
                        disabled={unlinkLoading || passkeyLoading || passkeyNicknameLoading}
                        onClick={() => setPendingAuthenticatorRemoval(authenticator)}
                      >
                        {unlinkLoading && pendingAuthenticatorRemoval?.id === authenticator.id ? (
                          <>
                            <Spinner size="sm" animation="border" className="me-2" />
                            Removing...
                          </>
                        ) : 'Remove'}
                      </Button>
                    </div>
                  </header>

                  <div className="provider-card__body linked-account-card__body">
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Nickname</span>
                      <span className="linked-account-metric-secondary">{authenticator.nickname?.trim() || 'Not set'}</span>
                    </div>
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Recognized as</span>
                      <span className="linked-account-metric-secondary">{getPasskeyCatalogLabel(authenticator) || 'Generic passkey'}</span>
                    </div>
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Storage</span>
                      <span className="linked-account-metric-secondary">{formatPasskeyType(authenticator.deviceType)}</span>
                    </div>
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Transports</span>
                      <span className="linked-account-metric-secondary">{formatPasskeyTransports(authenticator.transports)}</span>
                    </div>
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Last used</span>
                      <span className="linked-account-metric-secondary">{authenticator.lastUsedAt ? formatLinkedDate(authenticator.lastUsedAt) : 'Not yet used'}</span>
                    </div>
                  </div>
                </section>
              ))}
            </div>
          </section>

          {config.gaiaAuthTotpEnabled && (
            <section className="linked-accounts-section">
              <div className="linked-accounts-section-header">
                <div>
                  <h6 className="linked-accounts-section-title">Authenticator App</h6>
                  <p className="linked-accounts-section-copy">
                    Add TOTP-based verification as a configurable fallback for sign-in and eligible account actions. Passkeys remain the stronger path when both are available.
                  </p>
                </div>
              </div>

              <div className="integrations-grid linked-accounts-grid">
                <section className="provider-card linked-account-card" style={{ '--brand': '#b45309', '--brand-chip': '#b45309' } as React.CSSProperties}>
                  <header className="provider-card__header linked-account-card__header">
                    <div className="provider-identity">
                      <div className="provider-logo linked-account-provider-logo" aria-hidden="true">
                        <FaHashtag aria-hidden="true" />
                      </div>

                      <div className="provider-identity__text">
                        <div className="provider-name-row">
                          <span className="provider-name">Authenticator app</span>
                          <span className={`provider-chip ${totpStatus?.enrolled ? 'provider-chip--primary' : ''}`}>
                            {totpStatus?.enrolled ? <FaCheckCircle aria-hidden="true" /> : <FaClock aria-hidden="true" />}
                            {totpStatus?.enrolled ? 'Enabled' : 'Not enabled'}
                          </span>
                        </div>
                        <p className="provider-description">
                          Six-digit rolling codes from apps like 1Password, Microsoft Authenticator, Google Authenticator, or Authy.
                        </p>
                      </div>
                    </div>

                    <div className="provider-actions linked-account-provider-actions">
                      {totpStatus?.enrolled ? (
                        <>
                          <Button className="provider-connect-btn provider-connect-btn--secondary" size="sm" disabled={totpLoading} onClick={() => void handleRegenerateTotpRecoveryCodes()}>
                            Regenerate Recovery Codes
                          </Button>
                          <Button className="provider-connect-btn provider-connect-btn--secondary linked-account-unlink-btn" size="sm" disabled={totpLoading} onClick={() => void handleDisableTotp()}>
                            Disable
                          </Button>
                        </>
                      ) : (
                        <Button className="provider-connect-btn" size="sm" disabled={totpLoading} onClick={() => void handleStartTotpEnrollment()}>
                          {totpLoading ? <><Spinner size="sm" animation="border" className="me-2" />Starting...</> : 'Set up authenticator app'}
                        </Button>
                      )}
                    </div>
                  </header>

                  <div className="provider-card__body linked-account-card__body">
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Coverage</span>
                      <span className="linked-account-metric-secondary">Can satisfy sign-in MFA and elevated actions only where backend assurance policy allows it.</span>
                    </div>
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Recovery codes</span>
                      <span className="linked-account-metric-secondary">
                        {totpStatus?.backupCodesEnabled ? `${totpStatus.backupCodesRemaining} remaining. Existing recovery codes cannot be viewed again after setup.` : 'Disabled by policy'}
                      </span>
                    </div>
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Enrolled factors</span>
                      <span className="linked-account-metric-secondary">{totpAuthenticators.length > 0 ? `${totpAuthenticators.length} active authenticator app` : 'None yet'}</span>
                    </div>
                    {pendingTotpManagementAction ? (
                      <Alert variant="warning" className="linked-accounts-step-up-alert linked-accounts-step-up-alert--warning mb-0">
                        <div className="linked-accounts-step-up-alert__body">
                          <strong>Fresh sign-in required</strong>
                          <span>{getTotpManagementAssuranceMessage(pendingTotpManagementAction, passkeys.length > 0)}</span>
                        </div>
                        {passkeys.length > 0 ? (
                          <Button
                            className="provider-connect-btn provider-connect-btn--secondary"
                            size="sm"
                            disabled={totpPasskeyVerificationInProgress || totpLoading}
                            onClick={() => void handleVerifyTotpManagementWithPasskey()}
                          >
                            {totpPasskeyVerificationInProgress ? (
                              <>
                                <Spinner size="sm" animation="border" className="me-2" />
                                Verifying...
                              </>
                            ) : 'Verify with passkey'}
                          </Button>
                        ) : null}
                      </Alert>
                    ) : null}
                  </div>
                </section>
              </div>
            </section>
          )}

          <section className="linked-accounts-section">
            <div className="linked-accounts-section-header">
              <div>
                <h6 className="linked-accounts-section-title">Sign-In Methods</h6>
                <p className="linked-accounts-section-copy">
                  These identities can authenticate you directly into GAIA. New first-party sign-ins must be linked explicitly from an authenticated GAIA session.
                </p>
              </div>
            </div>

            <div className="integrations-grid linked-accounts-grid">
              {availableSignInMethodProviders.map(provider => (
                <SignInMethodCard
                  key={provider}
                  provider={provider}
                  identities={signInMethods.filter(identity => identity.provider === provider)}
                  theme={theme}
                  googleClientId={capabilities?.methods.google.clientId}
                  pendingGoogleLinkToken={pendingGoogleLinkToken}
                  identityAction={identityAction}
                  unlinkLoading={unlinkLoading}
                  emailSignInLoading={emailSignInLoading}
                  identityPendingUnlink={identityPendingUnlink}
                  createGoogleLinkChallenge={createGoogleLinkChallenge}
                  completeGoogleLink={completeGoogleLink}
                  handleGoogleLinkError={handleGoogleLinkError}
                  onLink={providerToLink => void handleLinkIdentity(providerToLink)}
                  onAddEmail={() => setShowEmailSignInModal(true)}
                  onChangePassword={() => {
                    setChangePasswordError(null);
                    setChangePasswordSuccess(null);
                    setShowChangePasswordModal(true);
                  }}
                  onUnlink={setIdentityPendingUnlink}
                />
              ))}
            </div>
          </section>

          <section className="linked-accounts-section">
            <div className="linked-accounts-section-header">
              <div>
                <h6 className="linked-accounts-section-title">Connected External Accounts</h6>
                <p className="linked-accounts-section-copy">
                  These identities connect Discord, Slack, and Telegram activity to your canonical GAIA account without changing the core account owner.
                </p>
              </div>
            </div>

            <div className="integrations-grid linked-accounts-grid">
              {(Object.keys(EXTERNAL_ACCOUNT_METADATA) as ExternalAccountProvider[]).map((provider) => {
                const metadata = EXTERNAL_ACCOUNT_METADATA[provider];
              const identity = currentUser?.identities.find((candidate) => candidate.provider === provider);
              const isLinked = Boolean(identity);
              const isVerified = Boolean(identity?.verifiedAt);
              const brandStyle = {
                '--brand': metadata.color,
                '--brand-chip': metadata.color,
              } as React.CSSProperties;

              return (
                <section key={provider} className="provider-card linked-account-card" style={brandStyle}>
                  <header className="provider-card__header linked-account-card__header">
                    <div className="provider-identity">
                      <div className="provider-logo linked-account-provider-logo" aria-hidden="true">
                        {renderProviderLogo(provider)}
                      </div>

                      <div className="provider-identity__text">
                        <div className="provider-name-row">
                          <span className="provider-name">{metadata.label}</span>
                          <span className={`provider-chip ${isVerified ? 'provider-chip--primary' : ''}`}>
                            {isVerified ? <FaCheckCircle aria-hidden="true" /> : isLinked ? <FaClock aria-hidden="true" /> : <FaHashtag aria-hidden="true" />}
                            {isVerified ? 'Verified' : isLinked ? 'Pending' : 'Available'}
                          </span>
                        </div>
                        <p className="provider-description">{metadata.description}</p>
                      </div>
                    </div>

                    <div className="provider-actions linked-account-provider-actions">
                      {isLinked ? (
                        <>
                          <Button
                            className="provider-connect-btn provider-connect-btn--secondary"
                            size="sm"
                            disabled
                          >
                            {`${metadata.label} linked`}
                          </Button>
                          <Button
                            className="provider-connect-btn provider-connect-btn--secondary linked-account-unlink-btn"
                            size="sm"
                            disabled={unlinkLoading || identityAction !== null}
                            onClick={() => setIdentityPendingUnlink(identity ?? null)}
                          >
                            {unlinkLoading && identityPendingUnlink?.id === identity?.id ? (
                              <>
                                <Spinner size="sm" animation="border" className="me-2" />
                                Unlinking...
                              </>
                            ) : (
                              'Unlink'
                            )}
                          </Button>
                        </>
                      ) : (
                        <Button
                          className="provider-connect-btn"
                          size="sm"
                          disabled={identityAction !== null || unlinkLoading}
                          onClick={() => handleLinkIdentity(provider)}
                        >
                          {identityAction === provider ? (
                            <>
                              <Spinner size="sm" animation="border" className="me-2" />
                              Connecting...
                            </>
                          ) : (
                            `Link ${metadata.label}`
                          )}
                        </Button>
                      )}
                    </div>
                  </header>

                  <div className="provider-card__body linked-account-card__body">
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Account</span>
                      <span className="linked-account-metric-value">{getAccountDisplayValue(identity)}</span>
                    </div>
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Reference</span>
                      <span className="linked-account-metric-secondary">{getSecondaryIdentityValue(identity)}</span>
                    </div>
                    <div className="linked-account-metric-row">
                      <span className="linked-account-metric-label">Linked</span>
                      <span className="linked-account-metric-secondary">
                        {identity ? formatLinkedDate(identity.verifiedAt || identity.createdAt) : 'Not yet linked'}
                      </span>
                    </div>
                  </div>
                </section>
                );
              })}
            </div>
          </section>

          {auditOnlyIdentities.length > 0 ? (
            <section className="provider-card linked-account-secondary-card">
              <header className="provider-card__header linked-account-secondary-card__header">
                <div className="provider-identity__text">
                  <div className="provider-name-row">
                    <span className="provider-name">System and audit identities</span>
                    <span className="provider-chip">{auditOnlyIdentities.length}</span>
                  </div>
                  <p className="provider-description">
                    These identities remain visible for auditability, but they are not user-managed from this screen.
                  </p>
                </div>
              </header>

              <div className="provider-card__body linked-account-secondary-list">
                {auditOnlyIdentities.map((identity) => (
                  <div key={identity.id} className="account-tile linked-account-secondary-item">
                    <div className="account-left">
                      <div className="account-avatar linked-account-secondary-avatar" aria-hidden="true">
                        {formatProviderName(identity.provider).slice(0, 2).toUpperCase()}
                      </div>
                      <div className="account-details">
                        <div className="account-topline">
                          <div className="account-username">
                            <span className="account-username__text">{formatProviderName(identity.provider)}</span>
                          </div>
                          <span className={`provider-chip ${identity.verifiedAt ? 'provider-chip--primary' : ''}`}>
                            {identity.verifiedAt ? <FaCheckCircle aria-hidden="true" /> : <FaClock aria-hidden="true" />}
                            {identity.verifiedAt ? 'Verified' : 'Pending'}
                          </span>
                        </div>
                        <div className="account-meta">
                          <span className="account-meta__item">{getAccountDisplayValue(identity)}</span>
                          <span className="account-meta__item">{getSecondaryIdentityValue(identity)}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}

      <Modal aria-labelledby="linkedaccountssettings-unlink-account" show={Boolean(identityPendingUnlink)} onHide={() => !unlinkLoading && setIdentityPendingUnlink(null)} centered className={`settings-nested-modal ${theme}`}>
        <Modal.Header closeButton={!unlinkLoading}>
          <Modal.Title id="linkedaccountssettings-unlink-account">Unlink account</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p className="mb-2">
            Unlink <strong>{identityPendingUnlink ? getAccountDisplayValue(identityPendingUnlink) : 'this account'}</strong> from{' '}
            <strong>{identityPendingUnlink ? formatProviderName(identityPendingUnlink.provider) : 'this provider'}</strong>?
          </p>
          <p className="mb-0 text-muted">
            {identityPendingUnlink && isFirstPartyProvider(identityPendingUnlink.provider)
              ? 'This removes the selected first-party sign-in method from your GAIA account. GAIA will still require at least one remaining sign-in method.'
              : 'This removes the selected external account from your GAIA profile without changing the canonical GAIA user.'}
          </p>
          {pendingIdentityStepUpAction?.kind === 'unlink' && identityPendingUnlink?.id === pendingIdentityStepUpAction.identity.id ? (
            <Alert variant="warning" className="linked-accounts-step-up-alert linked-accounts-step-up-alert--warning mt-3 mb-0">
              <div className="linked-accounts-step-up-alert__body">
                <strong>Fresh sign-in required</strong>
                <span>{getIdentityLinkingStepUpMessage(pendingIdentityStepUpAction)}</span>
              </div>
              <Button
                className="provider-connect-btn provider-connect-btn--secondary"
                size="sm"
                disabled={identityPasskeyVerificationInProgress || unlinkLoading}
                onClick={() => void handleVerifyIdentityLinkingWithPasskey()}
              >
                {identityPasskeyVerificationInProgress ? (
                  <>
                    <Spinner size="sm" animation="border" className="me-2" />
                    Verifying...
                  </>
                ) : 'Verify with passkey'}
              </Button>
            </Alert>
          ) : null}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setIdentityPendingUnlink(null)} disabled={unlinkLoading}>
            Cancel
          </Button>
          <Button variant="danger" onClick={handleConfirmUnlink} disabled={unlinkLoading}>
            {unlinkLoading ? (
              <>
                <Spinner size="sm" animation="border" className="me-2" />
                Unlinking...
              </>
            ) : (
              'Unlink account'
            )}
          </Button>
        </Modal.Footer>
      </Modal>

      <Modal aria-labelledby="linkedaccountssettings-remove-passkey" show={Boolean(pendingAuthenticatorRemoval)} onHide={() => !unlinkLoading && setPendingAuthenticatorRemoval(null)} centered className={`settings-nested-modal ${theme}`}>
        <Modal.Header closeButton={!unlinkLoading}>
          <Modal.Title id="linkedaccountssettings-remove-passkey">Remove passkey</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p className="mb-2">
            Remove <strong>{pendingAuthenticatorRemoval ? getPasskeyLabel(pendingAuthenticatorRemoval) : 'this passkey'}</strong> from your GAIA account?
          </p>
          <p className="mb-0 text-muted">
            This stops the credential from being used for future destructive-action approvals. It does not sign you out or affect your other sign-in methods.
          </p>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setPendingAuthenticatorRemoval(null)} disabled={unlinkLoading}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void handleConfirmAuthenticatorRemoval()} disabled={unlinkLoading}>
            {unlinkLoading ? (
              <>
                <Spinner size="sm" animation="border" className="me-2" />
                Removing...
              </>
            ) : 'Remove passkey'}
          </Button>
        </Modal.Footer>
      </Modal>

      <EditPasskeyNicknameModal
        show={Boolean(pendingAuthenticatorNicknameEdit)}
        loading={passkeyNicknameLoading}
        error={passkeyNicknameError}
        currentNickname={pendingAuthenticatorNicknameEdit?.nickname}
        passkeyLabel={pendingAuthenticatorNicknameEdit ? getPasskeyLabel(pendingAuthenticatorNicknameEdit) : 'this passkey'}
        onClose={() => {
          if (!passkeyNicknameLoading) {
            setPendingAuthenticatorNicknameEdit(null);
            setPasskeyNicknameError(null);
          }
        }}
        onSubmit={handleUpdateAuthenticatorNickname}
      />

      <AddEmailSignInMethodModal
        show={showEmailSignInModal}
        loading={emailSignInLoading}
        error={emailSignInError}
        onClose={() => {
          if (!emailSignInLoading) {
            setShowEmailSignInModal(false);
            setEmailSignInError(null);
          }
        }}
        onSubmit={handleAddEmailSignInMethod}
      />

      <Modal aria-labelledby="linkedaccountssettings-change-password" show={showChangePasswordModal} onHide={() => !changePasswordLoading && resetChangePasswordModal()} centered className={`settings-nested-modal ${theme}`}>
        <Modal.Header closeButton={!changePasswordLoading}>
          <Modal.Title id="linkedaccountssettings-change-password">Change password</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p className="mb-2">
            Change the password for your GAIA-managed email sign-in method.
          </p>
          <p className="mb-3 text-muted">
            This is only for local email/password access. Microsoft and Apple passwords stay managed by those identity providers. If you forgot your current password, use the normal password reset flow from the sign-in screen instead of this form.
          </p>
          {changePasswordError ? <Alert variant="danger">{changePasswordError}</Alert> : null}
          <Form.Group className="mb-3">
            <Form.Label>Current password</Form.Label>
            <Form.Control
              type="password"
              autoComplete="current-password"
              value={changePasswordCurrent}
              onChange={(event) => setChangePasswordCurrent(event.target.value)}
              disabled={changePasswordLoading}
            />
          </Form.Group>
          <Form.Group className="mb-3">
            <Form.Label>New password</Form.Label>
            <Form.Control
              type="password"
              autoComplete="new-password"
              value={changePasswordNext}
              onChange={(event) => setChangePasswordNext(event.target.value)}
              disabled={changePasswordLoading}
            />
          </Form.Group>
          <Form.Group>
            <Form.Label>Confirm new password</Form.Label>
            <Form.Control
              type="password"
              autoComplete="new-password"
              value={changePasswordConfirm}
              onChange={(event) => setChangePasswordConfirm(event.target.value)}
              disabled={changePasswordLoading}
            />
          </Form.Group>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={resetChangePasswordModal} disabled={changePasswordLoading}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void handleChangePassword()} disabled={changePasswordLoading}>
            {changePasswordLoading ? <><Spinner size="sm" animation="border" className="me-2" />Updating...</> : 'Change password'}
          </Button>
        </Modal.Footer>
      </Modal>

      <Modal aria-labelledby="linkedaccountssettings-authenticator-app-setup" show={showTotpModal} onHide={() => !totpLoading && setShowTotpModal(false)} centered className={`settings-nested-modal ${theme}`}>
        <Modal.Header closeButton={!totpLoading}>
          <Modal.Title id="linkedaccountssettings-authenticator-app-setup">Authenticator App Setup</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {recoveryCodes.length > 0 ? (
            <>
              <Alert variant="warning">
                Save these recovery codes now. Each code can be used once if you lose access to your authenticator app. They will not be shown again after you close this dialog.
              </Alert>
              <div className="linked-account-secondary-list">
                {recoveryCodes.map((code) => (
                  <div key={code} className="account-tile linked-account-secondary-item">
                    <div className="account-details">
                      <div className="account-username__text">{code}</div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <p className="mb-3">Scan this QR code with your authenticator app, or enter the secret manually if scanning is unavailable.</p>
              <Alert variant="secondary">
                Recovery codes are only shown when you first enable authenticator app verification or when you explicitly regenerate a new set.
              </Alert>
              {totpQrCodeUrl ? (
                <div className="text-center mb-3">
                  <img src={totpQrCodeUrl} alt="Authenticator app QR code" style={{ maxWidth: 220, width: '100%' }} />
                </div>
              ) : null}
              <div className="linked-account-metric-row">
                <span className="linked-account-metric-label">Issuer</span>
                <span className="linked-account-metric-secondary">{totpEnrollment?.issuer ?? 'GAIA'}</span>
              </div>
              <div className="linked-account-metric-row">
                <span className="linked-account-metric-label">Account name</span>
                <span className="linked-account-metric-secondary">{totpEnrollment?.accountName ?? 'Current account'}</span>
              </div>
              <div className="linked-account-metric-row">
                <span className="linked-account-metric-label">Manual secret</span>
                <span className="linked-account-metric-secondary">{totpEnrollment?.secret ?? 'Unavailable'}</span>
              </div>
              {totpError ? <Alert variant="danger" className="mt-3">{totpError}</Alert> : null}
              <Form.Group className="mt-3">
                <Form.Label>Verification code</Form.Label>
                <Form.Control
                  value={totpCode}
                  onChange={(event) => setTotpCode(event.target.value)}
                  placeholder="123456"
                  disabled={totpLoading}
                />
              </Form.Group>
            </>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setShowTotpModal(false)} disabled={totpLoading}>
            {recoveryCodes.length > 0 ? 'Close' : 'Cancel'}
          </Button>
          {recoveryCodes.length === 0 ? (
            <Button variant="primary" onClick={() => void handleCompleteTotpEnrollment()} disabled={totpLoading}>
              {totpLoading ? <><Spinner size="sm" animation="border" className="me-2" />Verifying...</> : 'Enable authenticator app'}
            </Button>
          ) : null}
        </Modal.Footer>
      </Modal>

      <AddPasskeyModal
        show={showPasskeyModal}
        loading={passkeyLoading}
        error={passkeyModalError}
        onClose={() => {
          if (!passkeyLoading) {
            setShowPasskeyModal(false);
            setPasskeyModalError(null);
          }
        }}
        onSubmit={handleEnrollPasskey}
      />
    </div>
  );
};

export default LinkedAccountsSettings;
