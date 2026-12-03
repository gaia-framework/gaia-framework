import { User } from "../../../../user/domain/models/User.js";
import { TokenResponse } from "./AuthAppServiceImpl.js";
import { TokenSessionContext } from '../../../../../shared/interfaces/TokenService.js';
import type { MicrosoftPrincipal } from '../../../domain/models/MicrosoftIdentity.js';
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
  AuthenticationResponseJSON,
} from '@simplewebauthn/server';

export type PasskeyStepUpAction =
  | 'account_deletion'
  | 'account_email_change'
  | 'duplicate_resolution'
  | 'identity_linking'
  | 'totp_disable'
  | 'totp_recovery_codes_regeneration'
  | 'admin_account_access_recovery_approval'
  | 'admin_role_change'
  | 'admin_credential_management'
  | 'admin_user_deletion'
  | 'admin_allowlist_write';

export type TotpStepUpAction =
  | 'account_deletion'
  | 'account_email_change'
  | 'duplicate_resolution';

export interface CreateIdentityLinkTokenInput {
  actorUserId: string;
  actorRole?: string;
  actorType?: string;
  targetUserId?: string;
  provider: "msentra" | "apple" | "google" | "discord" | "slack" | "telegram";
  clientId: string;
  sessionId: string;
  redirectUri?: string;
  ip: string;
  userAgent: string;
}

export type IdentityLinkTokenResponse =
  | {
      flow: "native_credential";
      provider: "msentra" | "apple" | "google";
      linkToken: string;
      expiresAt: string;
    }
  | {
      flow: "provider_redirect";
      provider: "apple" | "discord" | "slack" | "telegram";
      authorizationUrl: string;
      expiresAt: string;
    }
  | {
      flow: "hosted_provider";
      provider: "msentra" | "google";
      authorizationUrl: string;
      expiresAt: string;
    };

export interface IdentityLinkCompletionContext {
  userId: string;
  sessionId: string;
  clientId: string;
}

export type IdentityLinkProvider = CreateIdentityLinkTokenInput['provider'];

export interface CreateExternalIdentityClaimTokenInput {
  actorUserId: string;
  actorRole?: string;
  actorType?: string;
  provider: string;
  providerUserId: string;
  providerUsername?: string;
  redirectUri?: string;
  ip: string;
  userAgent: string;
}

export interface ExternalIdentityClaimTokenResponse {
  provider: string;
  claimToken: string;
  expiresAt: string;
  claimUrl: string;
}

export interface CreateExternalIdentityUnlinkTokenInput {
  actorUserId: string;
  actorRole?: string;
  actorType?: string;
  provider: string;
  providerUserId: string;
  providerUsername?: string;
  redirectUri?: string;
  ip: string;
  userAgent: string;
}

export interface ExternalIdentityUnlinkTokenResponse {
  provider: string;
  unlinkToken: string;
  expiresAt: string;
  unlinkUrl: string;
}

export interface StartSelfServiceVerificationInput {
  actorUserId: string;
  provider: 'msentra' | 'apple' | 'google';
  redirectUri?: string;
  ip: string;
  userAgent: string;
}

export interface StartSelfServiceVerificationResponse {
  provider: 'msentra' | 'apple' | 'google';
  challengeToken: string;
  expiresAt: string;
  authorizationUrl?: string;
}

export interface CompleteSelfServiceVerificationResponse {
  provider: 'msentra' | 'apple' | 'google';
  providerUserId: string;
  verificationToken: string;
  expiresAt: string;
}

export interface StartPasskeyEnrollmentResponse {
  challengeToken: string;
  expiresAt: string;
  options: PublicKeyCredentialCreationOptionsJSON;
}

export interface PasskeyAuthenticatorResponse {
  id: string;
  type: string;
  nickname?: string;
  vendorName?: string;
  authenticatorName?: string;
  providerIcon?: string;
  providerLogoLight?: string;
  providerLogoDark?: string;
  deviceType?: string;
  backedUp?: boolean;
  transports?: string[];
  createdAt: string;
  lastUsedAt?: string;
}

export type HostedPasskeyAccountAccessAction =
  | 'passkey_enrollment'
  | 'identity_linking'
  | 'account_email_change'
  | 'totp_disable'
  | 'totp_recovery_codes_regeneration';

export interface HostedPasskeyAccountAccessStartResponse {
  action: HostedPasskeyAccountAccessAction;
  actionToken: string;
  authorizationUrl: string;
  expiresAt: string;
}

export interface HostedPasskeyAccountAccessCompletionResponse {
  action: HostedPasskeyAccountAccessAction;
  returnUri: string;
}

export interface StartPasskeyStepUpResponse {
  action: PasskeyStepUpAction;
  challengeToken: string;
  expiresAt: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}

export interface StartPasskeyLoginResponse {
  challengeToken: string;
  expiresAt: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}

export interface TotpLoginChallengeResponse {
  requiresTotp: true;
  challengeToken: string;
  expiresAt: string;
  primaryAuthMethod: 'password' | 'federated';
  backupCodesRemaining?: number;
}

export type AuthLoginResponse = TokenResponse | TotpLoginChallengeResponse;

export interface CompletePasskeyStepUpResponse {
  action: PasskeyStepUpAction;
  verificationToken: string;
  expiresAt: string;
  authenticatorId: string;
}

export interface TotpStatusResponse {
  enabled: boolean;
  enrolled: boolean;
  authenticatorId?: string;
  createdAt?: string;
  verifiedAt?: string;
  backupCodesEnabled: boolean;
  backupCodesRemaining: number;
}

export interface StartTotpEnrollmentResponse {
  challengeToken: string;
  expiresAt: string;
  secret: string;
  issuer: string;
  accountName: string;
  otpauthUri: string;
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
  digits: number;
  periodSeconds: number;
}

export interface CompleteTotpEnrollmentResponse {
  authenticatorId: string;
  createdAt: string;
  verifiedAt: string;
  recoveryCodes: string[];
}

export interface RegenerateTotpRecoveryCodesResponse {
  recoveryCodes: string[];
}

export interface StartTotpStepUpResponse {
  action: TotpStepUpAction;
  challengeToken: string;
  expiresAt: string;
  backupCodesRemaining?: number;
}

export interface CompleteTotpStepUpResponse {
  action: TotpStepUpAction;
  verificationToken: string;
  expiresAt: string;
  authenticatorId: string;
  method: 'totp' | 'backup_code';
}

export interface AuthAppService {
  loginWithMsEntra(principal: MicrosoftPrincipal, context?: { ip?: string; userAgent?: string; clientId?: string }): Promise<AuthLoginResponse>;
  completeFederatedLogin(userId: string, provider: 'google' | 'apple', context?: { ip: string; userAgent: string; clientId?: string }): Promise<AuthLoginResponse>;
  loginByEmail(email: string, password: string, context?: { ip: string; userAgent: string; clientId?: string }): Promise<AuthLoginResponse>;
  validateBearerToken(token: string): Promise<any>;
  validateRefreshToken(token: string, expectedClientId?: string): Promise<any>;
  invalidateRefreshToken(token: string): Promise<void>;
  validateUserByEmail(email: string, password: string): Promise<User | null>;
  confirmEmail(token: string): Promise<void>;
  generateTokens(userId: string, sessionContext?: TokenSessionContext): Promise<any>;
  sendPasswordResetEmail(email: string, ip: string, userAgent: string): Promise<void>;
  resetPassword(token: string, newPassword: string, ip: string, userAgent: string): Promise<void>;
  startSelfServiceVerification(input: StartSelfServiceVerificationInput): Promise<StartSelfServiceVerificationResponse>;
  completeMsEntraSelfServiceVerification(challengeToken: string, principal: MicrosoftPrincipal, ip: string, userAgent: string): Promise<CompleteSelfServiceVerificationResponse>;
  completeAppleSelfServiceVerification(challengeToken: string, appleUserId: string, ip: string, userAgent: string): Promise<CompleteSelfServiceVerificationResponse>;
  completeGoogleSelfServiceVerification(challengeToken: string, googleUserId: string, email: string, ip: string, userAgent: string): Promise<CompleteSelfServiceVerificationResponse>;
  startPasskeyLogin(input: { ip: string; userAgent: string }): Promise<StartPasskeyLoginResponse>;
  completePasskeyLogin(input: { challengeToken: string; response: AuthenticationResponseJSON; ip: string; userAgent: string; clientId?: string }): Promise<TokenResponse>;
  completeTotpLogin(input: { challengeToken: string; code: string; ip: string; userAgent: string; clientId?: string }): Promise<TokenResponse>;
  startPasskeyEnrollment(input: { actorUserId: string; nickname?: string; ip: string; userAgent: string; operationRequestId?: string }): Promise<StartPasskeyEnrollmentResponse>;
  completePasskeyEnrollment(input: { actorUserId: string; challengeToken: string; response: RegistrationResponseJSON; ip: string; userAgent: string; operationRequestId?: string }): Promise<PasskeyAuthenticatorResponse>;
  createHostedPasskeyAccountAccess(input: {
    actorUserId: string;
    sessionId: string;
    clientId: string;
    action: HostedPasskeyAccountAccessAction;
    nickname?: string;
    redirectUri: string;
    ip: string;
    userAgent: string;
  }): Promise<HostedPasskeyAccountAccessStartResponse>;

  startHostedPasskeyAccountAccess(input: {
    actionToken: string;
    browserAccess?: string;
    nickname?: string;
    ip: string;
    userAgent: string;
  }): Promise<StartPasskeyEnrollmentResponse | StartPasskeyStepUpResponse>;

  completeHostedPasskeyAccountAccess(input: {
    actionToken: string;
    browserAccess?: string;
    challengeToken: string;
    response: RegistrationResponseJSON | AuthenticationResponseJSON;
    ip: string;
    userAgent: string;
  }): Promise<HostedPasskeyAccountAccessCompletionResponse>;

  getTotpStatus(actorUserId: string): Promise<TotpStatusResponse>;
  startTotpEnrollment(input: { actorUserId: string; ip: string; userAgent: string }): Promise<StartTotpEnrollmentResponse>;
  completeTotpEnrollment(input: { actorUserId: string; challengeToken: string; code: string; ip: string; userAgent: string }): Promise<CompleteTotpEnrollmentResponse>;
  disableTotp(input: {
    actorUserId: string;
    ip: string;
    userAgent: string;
    authType?: 'apiKey' | 'bearer';
    authIssuedAt?: Date;
    sessionLevel?: 'baseline' | 'elevated' | 'phishing_resistant';
    satisfiedMethods?: string[];
    satisfiedLevels?: ('baseline' | 'elevated' | 'phishing_resistant')[];
    passkeyVerificationToken?: string;
  }): Promise<void>;
  regenerateTotpRecoveryCodes(input: {
    actorUserId: string;
    ip: string;
    userAgent: string;
    authType?: 'apiKey' | 'bearer';
    authIssuedAt?: Date;
    sessionLevel?: 'baseline' | 'elevated' | 'phishing_resistant';
    satisfiedMethods?: string[];
    satisfiedLevels?: ('baseline' | 'elevated' | 'phishing_resistant')[];
    passkeyVerificationToken?: string;
  }): Promise<RegenerateTotpRecoveryCodesResponse>;
  startPasskeyStepUp(input: { actorUserId: string; action: PasskeyStepUpAction; ip: string; userAgent: string; operationRequestId?: string }): Promise<StartPasskeyStepUpResponse>;
  completePasskeyStepUp(input: { actorUserId: string; action: PasskeyStepUpAction; challengeToken: string; response: AuthenticationResponseJSON; ip: string; userAgent: string; operationRequestId?: string; verificationTokenOverride?: string }): Promise<CompletePasskeyStepUpResponse>;
  startTotpStepUp(input: { actorUserId: string; action: TotpStepUpAction; ip: string; userAgent: string }): Promise<StartTotpStepUpResponse>;
  completeTotpStepUp(input: { actorUserId: string; action: TotpStepUpAction; challengeToken: string; code: string; ip: string; userAgent: string }): Promise<CompleteTotpStepUpResponse>;
  createIdentityLinkToken(input: CreateIdentityLinkTokenInput): Promise<IdentityLinkTokenResponse>;
  getIdentityLinkReturnTarget(
    linkToken: string,
    provider: IdentityLinkProvider,
    browserAccess?: string,
  ): Promise<string | undefined>;

  createExternalIdentityClaimToken(input: CreateExternalIdentityClaimTokenInput): Promise<ExternalIdentityClaimTokenResponse>;
  createExternalIdentityUnlinkToken(input: CreateExternalIdentityUnlinkTokenInput): Promise<ExternalIdentityUnlinkTokenResponse>;
  linkMsEntraIdentity(linkToken: string, principal: MicrosoftPrincipal, browserAccess?: string): Promise<'linked' | 'already_linked'>;
  linkAppleIdentity(linkToken: string, appleUserId: string, email?: string | null, name?: string, expectedContext?: IdentityLinkCompletionContext): Promise<void>;
  linkGoogleIdentity(
    linkToken: string,
    googleUserId: string,
    email: string,
    name?: string,
    recoveryEmailAuthoritative?: boolean,
    expectedContext?: IdentityLinkCompletionContext,
    browserAccess?: string,
  ): Promise<void>;

  completeDiscordLink(linkToken: string, code: string): Promise<void>;
  completeSlackLink(linkToken: string, code: string, expectedNonce?: string): Promise<void>;
  completeTelegramLink(linkToken: string, code: string, expectedNonce?: string): Promise<void>;
  completeExternalIdentityClaim(claimToken: string, targetUserId: string): Promise<void>;
  completeExternalIdentityUnlink(unlinkToken: string, targetUserId: string): Promise<void>;
}
