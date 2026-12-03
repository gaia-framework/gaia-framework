import { trimTrailingSlashes } from "../../../../../shared/utils/trimSlashes.js";
import { desktopOrAndroidReturn, requiresHostedSession } from '../oauth/HostedAccountReturn.js';
import { appleHttpsLoginForAccountReturn, isAppleAccountAccessReturn } from '../oauth/AppleAppCallback.js';
import { inject, injectable } from "inversify";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { UserService } from "../../../../user/domain/services/UserService.js";
import {
  AuthAppService,
  AuthLoginResponse,
  CompleteTotpEnrollmentResponse,
  StartPasskeyLoginResponse,
  CompletePasskeyStepUpResponse,
  CompleteTotpStepUpResponse,
  CompleteSelfServiceVerificationResponse,
  CreateExternalIdentityClaimTokenInput,
  CreateExternalIdentityUnlinkTokenInput,
  CreateIdentityLinkTokenInput,
  ExternalIdentityClaimTokenResponse,
  ExternalIdentityUnlinkTokenResponse,
  HostedPasskeyAccountAccessAction,
  HostedPasskeyAccountAccessCompletionResponse,
  HostedPasskeyAccountAccessStartResponse,
  IdentityLinkCompletionContext,
  IdentityLinkProvider,
  IdentityLinkTokenResponse,
  PasskeyAuthenticatorResponse,
  RegenerateTotpRecoveryCodesResponse,
  StartPasskeyEnrollmentResponse,
  StartPasskeyStepUpResponse,
  StartSelfServiceVerificationResponse,
  StartTotpEnrollmentResponse,
  StartTotpStepUpResponse,
  TotpStepUpAction,
  TotpLoginChallengeResponse,
  TotpStatusResponse,
} from "./AuthAppService.js";
import { User } from "../../../../user/domain/models/User.js";
import { UserAuthenticator } from '../../../../user/domain/models/UserAuthenticator.js';
import { UserAppService } from "../../../../user/application/services/UserAppService.js";
import AuthTypes from "../../../infrastructure/di/types.js";
import { TokenService } from "../../../../../shared/interfaces/TokenService.js";
import { SharedTypes } from "../../../../../shared/di/types.js";
import UserTypes from "../../../../user/infrastructure/di/types.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { AuthorizationSessionService } from "../sessions/AuthorizationSessionService.js";
import { EmailService } from "../../../../../core/domain/ports/services/EmailService.js";
import crypto from "node:crypto";
import { AuthTokenAppService } from "../tokens/AuthTokenAppService.js";
import { ConfigService } from "@gaia-framework/config";
import { DiscordAuthService } from "../providers/DiscordAuthService.js";
import { SlackAuthService } from "../providers/SlackAuthService.js";
import { TelegramAuthService } from "../providers/TelegramAuthService.js";
import { AuthTokenMetadata } from "../../../domain/models/AuthToken.js";
import { AppleAuthService } from "../providers/AppleAuthService.js";
import { SecurityEventService } from '../../../../../core/domain/ports/services/security/SecurityEventService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { UserAuthenticatorRepository } from '../../../../user/domain/ports/repositories/UserAuthenticatorRepository.js';
import { PasskeyWebAuthnService } from '../passkeys/PasskeyWebAuthnService.js';
import { AllowedUserAppService } from '../access-control/AllowedUserAppService.js';
import { TokenSessionContext } from '../../../../../shared/interfaces/TokenService.js';
import { PasskeyAaguidCatalogService } from '../passkeys/PasskeyAaguidCatalogService.js';
import { normalizePasskeyAaguid } from '../passkeys/PasskeyAaguidCatalogBuiltins.js';
import { TotpRecoveryCodeRepository } from '../../../domain/ports/repositories/TotpRecoveryCodeRepository.js';
import { TotpService } from '../totp/TotpService.js';
import { AssuranceEvaluationService } from '../../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import { AssurancePolicyService } from '../../../../../core/domain/ports/services/assurance/AssurancePolicyService.js';
import type { AssuranceAction, AssuranceContext, AssuranceLevel } from '../../../../../core/domain/models/Assurance.js';
import type { PasskeyStepUpAction } from './AuthAppService.js';
import NotificationTypes from '../../../../notifications/infrastructure/di/types.js';
import { NotificationAppService } from '../../../../notifications/application/services/notifications/NotificationAppService.js';
import { hasCurrentAuthSessionVersion } from '../../../domain/services/AuthSessionVersion.js';
import type { AuthorizationTokenResponse } from '../../../domain/models/AuthorizationSession.js';
import { IdentityLinkConflictError } from '../../../../user/domain/errors/IdentityLinkConflictError.js';
import type { DatabaseUnitOfWork } from '../../../../../shared/persistence/DatabaseUnitOfWork.js';
import type { MicrosoftPrincipal } from '../../../domain/models/MicrosoftIdentity.js';
import { microsoftIdentityNamespace } from '../../../../user/domain/models/UserIdentity.js';

export type TokenResponse = AuthorizationTokenResponse;

type SessionTokenContext = TokenSessionContext;

@injectable()
export class AuthAppServiceImpl implements AuthAppService {
  constructor(
    @inject(UserTypes.UserService) private readonly userService: UserService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(SharedTypes.TokenService) private readonly tokenService: TokenService,
    @inject(UserTypes.UserAppService) private readonly userAppService: UserAppService,
    @inject(CoreTypes.EmailService) private readonly emailService: EmailService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(AuthTypes.AuthTokenAppService) private readonly authTokenAppService: AuthTokenAppService,
    @inject(UserTypes.UserAuthenticatorRepository) private readonly userAuthenticatorRepository: UserAuthenticatorRepository,
    @inject(AuthTypes.AppleAuthService) private readonly appleAuthService: AppleAuthService,
    @inject(AuthTypes.DiscordAuthService) private readonly discordAuthService: DiscordAuthService,
    @inject(AuthTypes.SlackAuthService) private readonly slackAuthService: SlackAuthService,
    @inject(AuthTypes.TelegramAuthService) private readonly telegramAuthService: TelegramAuthService,
    @inject(AuthTypes.PasskeyWebAuthnService) private readonly passkeyWebAuthnService: PasskeyWebAuthnService,
    @inject(AuthTypes.PasskeyAaguidCatalogService) private readonly passkeyAaguidCatalogService: PasskeyAaguidCatalogService,
    @inject(AuthTypes.TotpRecoveryCodeRepository) private readonly totpRecoveryCodeRepository: TotpRecoveryCodeRepository,
    @inject(AuthTypes.TotpService) private readonly totpService: TotpService,
    @inject(AuthTypes.AllowedUserAppService) private readonly allowedUserAppService: AllowedUserAppService,
    @inject(CoreTypes.SecurityEventService) private readonly securityEventService: SecurityEventService,
    @inject(CoreTypes.AssuranceEvaluationService) private readonly assuranceEvaluationService: AssuranceEvaluationService,
    @inject(CoreTypes.AssurancePolicyService) private readonly assurancePolicyService: AssurancePolicyService,
    @inject(NotificationTypes.NotificationAppService) private readonly notificationAppService: NotificationAppService,
    @inject(AuthTypes.AuthorizationSessionService) private readonly authorizationSessionService: AuthorizationSessionService,
    @inject(SharedTypes.DatabaseUnitOfWork) private readonly transactions: DatabaseUnitOfWork,
  ) { }

  public async loginByEmail(email: string, password: string, context?: { ip: string; userAgent: string; clientId?: string }): Promise<AuthLoginResponse> {
    if (email && password) {
      const user = await this.userService.validateUserByEmail(email, password);
      if (!user) {
        throw new AppError(401, 'Unauthorized: Invalid credentials', { code: 'invalid_credentials' });
      }

      this.assertUserCanSignIn(user);

      return this.completePrimaryLogin(user, 'password', 'email', context);
    } else {
      throw new Error('Bad Request: Missing credentials');
    }
  }

  public async loginWithMsEntra(principal: MicrosoftPrincipal, context?: { ip?: string; userAgent?: string; clientId?: string }): Promise<AuthLoginResponse> {
    const user = await this.userAppService.registerMsEntraUser({
      providerUserId: principal.subjectId,
      providerNamespace: microsoftIdentityNamespace(principal.accountType, principal.tenantId) as `entra-org:${string}` | 'entra-consumer',
      email: principal.email,
      name: principal.displayName,
    });

    const activeUser = await this.getActiveUser(user.id);
    return this.completePrimaryLogin(activeUser, 'federated', 'msentra', {
      ...context,
      authenticationAccountType: principal.accountType,
      authenticationTenantId: principal.tenantId,
    });
  }

  public async completeFederatedLogin(userId: string, provider: 'google' | 'apple', context?: { ip: string; userAgent: string; clientId?: string }): Promise<AuthLoginResponse> {
    const user = await this.getActiveUser(userId);
    return this.completePrimaryLogin(user, 'federated', provider, context);
  }

  public async startPasskeyLogin(input: { ip: string; userAgent: string }): Promise<StartPasskeyLoginResponse> {
    this.assertPasskeyLoginEnabled();
    this.assertPasskeyPolicyAllowsAnyUsage('sign-in');

    const options = await this.passkeyWebAuthnService.generateAuthenticationOptions({
      userVerification: 'required',
    });
    const rawToken = this.createOpaqueToken();
    const expiresAt = this.buildTokenExpiry(this.configService.getOptionalNumber('auth.webauthn.challengeTtlMinutes') ?? 5);

    await this.authTokenAppService.create({
      userId: null,
      tokenHash: this.hashOpaqueToken(rawToken),
      type: 'passkey_login_challenge',
      expiresAt,
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider: 'passkey',
        webauthnChallenge: options.challenge,
      },
    });

    await this.securityEventService.record({
      userId: null,
      eventType: 'passkey_login_challenge_created',
      severity: 'info',
      outcome: 'success',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: null,
    });

    this.loggerService.info('Issued passkey login challenge', {
      expiresAt: expiresAt.toISOString(),
      ip: input.ip,
      userAgent: input.userAgent,
    });

    return {
      challengeToken: rawToken,
      expiresAt: expiresAt.toISOString(),
      options,
    };
  }

  public async completePasskeyLogin(input: { challengeToken: string; response: any; ip: string; userAgent: string; clientId?: string }): Promise<TokenResponse> {
    this.assertPasskeyLoginEnabled();

    let candidateUserId: string | null = null;
    let candidateRole: string | null = null;
    let candidateUserType: string | null = null;
    let authenticatorId: string | null = null;
    const credentialId = typeof input.response?.id === 'string' ? input.response.id : null;

    try {
      const challengeRecord = await this.getValidOpaqueTokenRecord(input.challengeToken, 'passkey_login_challenge');
      if (!credentialId) {
        throw new AppError(400, 'Invalid passkey authentication response', { code: 'invalid_passkey_response' });
      }

      const authenticator = await this.userAuthenticatorRepository.findByCredentialId(credentialId);
      if (!authenticator || authenticator.revokedAt || !authenticator.publicKey || !authenticator.credentialId) {
        throw new AppError(401, 'Passkey sign-in failed', { code: 'invalid_passkey_credential' });
      }

      candidateUserId = authenticator.userId;
      authenticatorId = authenticator.id;

      const user = await this.getUserByIdOrThrow(authenticator.userId);
  candidateRole = user.role;
  candidateUserType = user.type;
      this.assertUserCanSignIn(user);
      await this.assertUserAllowedForPasskeyLogin(user);
      this.assertPasskeyAuthenticatorAllowed(authenticator.aaguid, 'sign-in');

      const verification = await this.passkeyWebAuthnService.verifyAuthenticationResponse({
        response: input.response,
        expectedChallenge: challengeRecord.metadata?.webauthnChallenge ?? '',
        credential: {
          id: authenticator.credentialId,
          publicKey: authenticator.publicKey,
          counter: authenticator.signCount ?? 0,
          transports: authenticator.transports as any,
        },
        requireUserVerification: true,
      });

      await this.authTokenAppService.markUsed(challengeRecord.id, input.ip, input.userAgent);
      const usedAt = new Date();
      if (!(await this.userAuthenticatorRepository.recordPasskeyUse(authenticator.id, {
        signCount: verification.newCounter,
        backedUp: verification.backedUp,
        deviceType: verification.deviceType,
        usedAt,
      }))) {
        throw new Error('Passkey is no longer active');
      }

      await this.securityEventService.record({
        userId: user.id,
        eventType: 'passkey_login_succeeded',
        severity: 'info',
        outcome: 'success',
        ip: input.ip,
        userAgent: input.userAgent,
        metadata: { authenticatorId: authenticator.id, role: user.role, userType: user.type },
      });

      this.loggerService.info('Completed passkey login', {
        userId: user.id,
        authenticatorId: authenticator.id,
        credentialId,
        deviceType: verification.deviceType,
        backedUp: verification.backedUp,
      });

      return this.issueTokenResponse(user.id, {
        assuranceLevel: 'phishing_resistant',
        authMethods: ['passkey'],
        authenticationProvider: 'passkey',
        clientId: input.clientId ?? 'gaia-web', scopes: ['openid', 'profile', 'offline_access'], ip: input.ip, userAgent: input.userAgent,
      });
    } catch (error) {
      await this.securityEventService.record({
        userId: candidateUserId,
        eventType: 'passkey_login_failed',
        severity: 'warning',
        outcome: 'failure',
        ip: input.ip,
        userAgent: input.userAgent,
        metadata: {
          authenticatorId,
          credentialId,
          role: candidateRole,
          userType: candidateUserType,
          reason: error instanceof Error ? error.message : String(error),
        },
      });

      this.loggerService.warn('Failed passkey login attempt', {
        userId: candidateUserId,
        authenticatorId,
        credentialId,
        reason: error instanceof Error ? error.message : String(error),
      });

      throw error;
    }
  }

  public async validateBearerToken(token: string) {
    const { isValid, error, decoded } = this.tokenService.validateBearerToken(token);
    if (!isValid || !decoded || typeof decoded.sub !== 'string') return { isValid: false, error };
    const user = await this.userService.findByUserId(decoded.sub);
    if (user?.status !== 'active' || !hasCurrentAuthSessionVersion(decoded.gaiaSessionVersion, user.authSessionVersion)) {
      return { isValid: false, error: 'Session is no longer active' };
    }
    if (decoded.token_use === 'access'
      && (typeof decoded.sid !== 'string'
        || !await this.authorizationSessionService.validateActive(decoded.sid, user.id, user.authSessionVersion ?? 0))) {
      return { isValid: false, error: 'Session is no longer active' };
    }
    return { isValid: true, error: undefined };
  }

  public async invalidateRefreshToken(token: string): Promise<void> {
    await this.authorizationSessionService.revokeByRefreshToken(token, 'logout');
  }

  public async validateRefreshToken(token: string, expectedClientId?: string): Promise<TokenResponse> {
    if (!expectedClientId) {
      throw new AppError(400, 'OAuth client is required', { code: 'invalid_request' });
    }
    return this.authorizationSessionService.rotate(token, expectedClientId);
  }

  public async validateUserByEmail(email: string, password: string): Promise<User | null> {
    return this.userService.validateUserByEmail(email, password);
  }

  public async confirmEmail(token: string): Promise<void> {
    await this.userService.confirmEmail(token);
  }

  public async generateTokens(userId: string, sessionContext?: SessionTokenContext): Promise<any> {
    await this.getActiveUser(userId);
    return this.authorizationSessionService.create({
      userId,
      clientId: sessionContext?.clientId ?? 'gaia-web',
      scopes: sessionContext?.scopes ?? ['openid', 'profile', 'offline_access'],
      assuranceLevel: sessionContext?.assuranceLevel ?? 'baseline',
      authenticationMethods: sessionContext?.authMethods ?? ['bearer'],
      authenticationProvider: sessionContext?.authenticationProvider,
      authenticationAccountType: sessionContext?.authenticationAccountType,
      authenticationTenantId: sessionContext?.authenticationTenantId,
      authenticatedAt: sessionContext?.authenticatedAt ?? new Date(),
    });
  }

  public async sendPasswordResetEmail(email: string, ip: string, userAgent: string): Promise<void> {
    if (!this.emailService.isDeliveryEnabled()) {
      throw new AppError(503, 'Password recovery requires outbound email delivery.', {
        code: 'delivery_unavailable',
      });
    }
    const normalizedEmail = email.trim().toLowerCase();
    const emailIdentity = await this.userService.findIdentityByProviderEmail('email', normalizedEmail);
    if (!emailIdentity) {
      this.loggerService.info('[PasswordReset] Request accepted without account disclosure', { outcome: 'ignored' });
      return;
    }

    const user = await this.userService.findByUserId(emailIdentity.userId);
    if (!user) {
      this.loggerService.warn('[PasswordReset] Request could not resolve an active account', { outcome: 'ignored' });
      return;
    }

    if (user.status !== 'active') {
      this.loggerService.info('[PasswordReset] Request accepted for unavailable account', { outcome: 'ignored' });
      return;
    }

    if (!user.email) {
      this.loggerService.warn('[PasswordReset] Request has no deliverable address', { outcome: 'ignored' });
      return;
    }

    const rawToken = crypto.randomBytes(32).toString("hex");
    const secret = this.configService.getString('auth.passwordResetTokenHmacKey');
    const tokenHash = crypto.createHmac("sha256", secret).update(rawToken).digest();

    const createdToken = await this.authTokenAppService.create({
      userId: user.id,
      tokenHash,
      type: "password_reset",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1 hour expiry
      requestedIp: ip,
      requestedUserAgent: userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null
    });

    try {
      await this.emailService.sendPasswordResetEmail(user.email, rawToken);
    } catch (emailErr) {
      try {
        await this.authTokenAppService.markRevoked(createdToken.id);
      } catch (revokeErr) {
        this.loggerService.error("Failed to revoke password reset token after email failure:", revokeErr);
      }

      this.loggerService.warn('[PasswordReset] Email delivery failed', { outcome: 'failed' });
      throw new Error("Unable to send password reset email at this time", { cause: emailErr });
    }

    await this.createNotificationBestEffort({
      userId: user.id,
      type: 'security.password_reset_requested',
      title: 'Password reset requested',
      preview: 'A password reset link was requested for your account.',
      priority: 'high',
      sourceType: 'auth',
      sourceId: createdToken.id,
      metadata: {
        tokenId: createdToken.id,
        requestedIp: ip,
        requestedUserAgent: userAgent,
      },
    }, 'password_reset_requested');
  }

  public async resetPassword(token: string, newPassword: string, ip: string, userAgent: string): Promise<void> {
    try {
      const secret = this.configService.getString('auth.passwordResetTokenHmacKey');
      const tokenHash = crypto.createHmac("sha256", secret).update(token).digest();

      const record = await this.authTokenAppService.findByTokenHash(tokenHash, "password_reset");
      if (
        !record ||
        record.usedAt ||
        record.revokedAt ||
        record.expiresAt < new Date()
      ) {
        this.loggerService.error(`Invalid or expired password reset token`);
        throw new Error('Invalid or expired token');
      }

      const user = await this.userService.findByUserId(this.requireTokenUserId(record));
      if (!user) throw new Error('User not found');

      const identities = await this.userService.getUserIdentities(user.id);
      if (!identities.some((identity) => identity.provider === 'email')) {
        throw new Error('Password reset is only available for email-based accounts');
      }

      if (user.status !== 'active') throw new Error('Password reset is only available for active users');

      await this.authTokenAppService.markUsed(record.id, ip, userAgent);

      await this.userService.updatePassword(user.id, newPassword);

      await this.createNotificationBestEffort({
        userId: user.id,
        type: 'security.password_reset_completed',
        title: 'Password reset completed',
        preview: 'Your password was reset successfully.',
        priority: 'high',
        sourceType: 'auth',
        sourceId: record.id,
        metadata: {
          tokenId: record.id,
          consumedIp: ip,
          consumedUserAgent: userAgent,
        },
      }, 'password_reset_completed');

      this.loggerService.info('[PasswordReset] Password reset completed', { outcome: 'completed' });
    } catch (error) {
      this.loggerService.error('[PasswordReset] Password reset failed', { outcome: 'failed' });
      throw new Error(error instanceof Error ? error.message : String(error), { cause: error });
    }
  }

  public async startSelfServiceVerification(input: {
    actorUserId: string;
    provider: 'msentra' | 'apple' | 'google';
    redirectUri?: string;
    ip: string;
    userAgent: string;
  }): Promise<StartSelfServiceVerificationResponse> {
    const user = await this.userService.findByUserId(input.actorUserId);
    if (!user || user.status !== 'active') {
      throw new Error('User not found');
    }

    const identities = await this.userService.getUserIdentities(user.id);
    const matchingIdentity = identities.find((identity) => identity.provider === input.provider);
    if (!matchingIdentity) {
      throw new Error(`No linked ${input.provider} sign-in method is available for this account`);
    }

    const existingChallenges = await this.authTokenAppService.findActiveByUserId(user.id, 'self_service_verification_challenge');
    const existingVerifications = await this.authTokenAppService.findActiveByUserId(user.id, 'self_service_verification');

    await Promise.all([
      ...existingChallenges
        .filter((token) => token.metadata?.provider === input.provider)
        .map((token) => this.authTokenAppService.markRevoked(token.id)),
      ...existingVerifications
        .filter((token) => token.metadata?.provider === input.provider)
        .map((token) => this.authTokenAppService.markRevoked(token.id)),
    ]);

    const rawToken = crypto.randomBytes(32).toString('hex');
    const secret = this.configService.getString('auth.identityLinkTokenHmacKey');
    const tokenHash = crypto.createHmac('sha256', secret).update(rawToken).digest();
    const ttlMinutes = this.configService.getOptionalNumber('auth.selfServiceVerification.challengeTtlMinutes') ?? 10;
    const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

    await this.authTokenAppService.create({
      userId: user.id,
      tokenHash,
      type: 'self_service_verification_challenge',
      expiresAt,
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider: input.provider,
        redirectUri: input.redirectUri,
        requestedAction: 'self_service_verification',
      },
    });

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'self_service_verification_challenge_created',
      severity: 'info',
      outcome: 'success',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { provider: input.provider },
    });

    if (input.provider === 'apple') {
      const state = Buffer.from(JSON.stringify({
        clientRedirectURI: input.redirectUri,
        verificationChallengeToken: rawToken,
      })).toString('base64');

      return {
        provider: input.provider,
        challengeToken: rawToken,
        expiresAt: expiresAt.toISOString(),
        authorizationUrl: this.appleAuthService.generateAuthUrl(state),
      };
    }

    return {
      provider: input.provider,
      challengeToken: rawToken,
      expiresAt: expiresAt.toISOString(),
    };
  }

  public async completeMsEntraSelfServiceVerification(
    challengeToken: string,
    principal: MicrosoftPrincipal,
    ip: string,
    userAgent: string,
  ): Promise<CompleteSelfServiceVerificationResponse> {
    return this.completeSelfServiceVerificationForProvider(
      'msentra',
      challengeToken,
      principal.subjectId,
      principal.email,
      ip,
      userAgent,
      microsoftIdentityNamespace(principal.accountType, principal.tenantId),
    );
  }

  public async completeAppleSelfServiceVerification(
    challengeToken: string,
    appleUserId: string,
    ip: string,
    userAgent: string,
  ): Promise<CompleteSelfServiceVerificationResponse> {
    return this.completeSelfServiceVerificationForProvider('apple', challengeToken, appleUserId, undefined, ip, userAgent);
  }

  public async completeGoogleSelfServiceVerification(
    challengeToken: string,
    googleUserId: string,
    email: string,
    ip: string,
    userAgent: string,
  ): Promise<CompleteSelfServiceVerificationResponse> {
    return this.completeSelfServiceVerificationForProvider('google', challengeToken, googleUserId, email, ip, userAgent);
  }

  public async getTotpStatus(actorUserId: string): Promise<TotpStatusResponse> {
    const user = await this.getActiveUser(actorUserId);
    const authenticator = await this.getActiveTotpAuthenticator(user.id);
    const backupCodesRemaining = authenticator
      ? (await this.totpRecoveryCodeRepository.findActiveByUserId(user.id)).length
      : 0;

    return {
      enabled: this.isTotpEnabled(),
      enrolled: !!authenticator,
      authenticatorId: authenticator?.id,
      createdAt: authenticator?.createdAt.toISOString(),
      verifiedAt: authenticator?.verifiedAt?.toISOString(),
      backupCodesEnabled: this.areTotpBackupCodesEnabled(),
      backupCodesRemaining,
    };
  }

  public async startTotpEnrollment(input: { actorUserId: string; ip: string; userAgent: string }): Promise<StartTotpEnrollmentResponse> {
    this.assertTotpEnrollmentEnabled();

    const user = await this.getActiveUser(input.actorUserId);
    const existingAuthenticator = await this.getActiveTotpAuthenticator(user.id);
    if (existingAuthenticator) {
      throw new AppError(409, 'Authenticator app verification is already enabled for this account', {
        code: 'totp_already_enrolled',
      });
    }

    await this.revokeActiveTokens(user.id, 'totp_enrollment_challenge');

    const enrollment = this.totpService.generateEnrollment(user.email ?? user.name ?? user.id);
    const rawToken = this.createOpaqueToken();
    const expiresAt = this.buildTokenExpiry(this.getTotpEnrollmentChallengeTtlMinutes());

    await this.authTokenAppService.create({
      userId: user.id,
      tokenHash: this.hashOpaqueToken(rawToken),
      type: 'totp_enrollment_challenge',
      expiresAt,
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider: 'totp',
        requestedAction: 'totp_enrollment',
        totpSecretEncrypted: this.totpService.encryptSecret(enrollment.secret),
        totpAccountName: enrollment.accountName,
      },
    });

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'totp_enrollment_challenge_created',
      severity: 'info',
      outcome: 'success',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: null,
    });

    return {
      challengeToken: rawToken,
      expiresAt: expiresAt.toISOString(),
      secret: enrollment.secret,
      issuer: enrollment.issuer,
      accountName: enrollment.accountName,
      otpauthUri: enrollment.otpauthUri,
      algorithm: enrollment.algorithm,
      digits: enrollment.digits,
      periodSeconds: enrollment.periodSeconds,
    };
  }

  public async completeTotpEnrollment(input: { actorUserId: string; challengeToken: string; code: string; ip: string; userAgent: string }): Promise<CompleteTotpEnrollmentResponse> {
    this.assertTotpEnrollmentEnabled();

    const user = await this.getActiveUser(input.actorUserId);
    const challengeRecord = await this.getValidOpaqueTokenRecord(input.challengeToken, 'totp_enrollment_challenge');
    if (challengeRecord.userId !== user.id) {
      throw new AppError(400, 'Invalid or expired authenticator app enrollment challenge', {
        code: 'invalid_totp_enrollment_challenge',
      });
    }

    const secretEncrypted = challengeRecord.metadata?.totpSecretEncrypted;
    if (!secretEncrypted) {
      throw new AppError(400, 'Authenticator app enrollment data is missing', {
        code: 'invalid_totp_enrollment_state',
      });
    }

    const secret = this.totpService.decryptSecret(secretEncrypted);
    await this.assertTotpVerificationAllowed(user.id, input.ip, input.userAgent, 'enrollment');
    if (!this.totpService.verifyCode(secret, input.code)) {
      await this.recordTotpFailure(user.id, input.ip, input.userAgent, 'enrollment', 'invalid_totp_code');
      throw new AppError(400, 'Invalid authenticator app code', { code: 'invalid_totp_code' });
    }

    const now = new Date();
    const authenticator: UserAuthenticator = {
      id: crypto.randomUUID(),
      userId: user.id,
      type: 'totp',
      provider: 'totp',
      nickname: 'Authenticator app',
      secretEncrypted,
      verifiedAt: now,
      totpAlgorithm: this.getTotpAlgorithm(),
      totpDigits: this.getTotpDigits(),
      totpPeriodSeconds: this.getTotpPeriodSeconds(),
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null,
      revokedAt: null,
    };

    await this.authTokenAppService.markUsed(challengeRecord.id, input.ip, input.userAgent);
    await this.userAuthenticatorRepository.save(authenticator);

    const recoveryCodes = await this.replaceTotpRecoveryCodes(user.id);

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'totp_enrolled',
      severity: 'info',
      outcome: 'success',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { authenticatorId: authenticator.id, recoveryCodeCount: recoveryCodes.length, role: user.role, userType: user.type },
    });

    await this.createNotificationBestEffort({
      userId: user.id,
      type: 'security.totp_enrolled',
      title: 'Authenticator app enabled',
      preview: recoveryCodes.length > 0
        ? `Authenticator app verification is now enabled for your account. ${recoveryCodes.length} recovery code${recoveryCodes.length === 1 ? '' : 's'} were generated for backup sign-in.`
        : 'Authenticator app verification is now enabled for your account.',
      priority: 'high',
      sourceType: 'authenticator',
      sourceId: authenticator.id,
      metadata: {
        authenticatorId: authenticator.id,
        recoveryCodeCount: recoveryCodes.length,
        role: user.role,
        userType: user.type,
      },
    }, 'totp_enrolled');

    await this.sendCredentialSecurityEmailBestEffort(
      user,
      'totp_enrolled',
      (email) => this.emailService.sendTotpEnrolledEmail(email, {
        name: user.name,
        recoveryCodeCount: recoveryCodes.length,
      }),
    );

    return {
      authenticatorId: authenticator.id,
      createdAt: authenticator.createdAt.toISOString(),
      verifiedAt: authenticator.verifiedAt?.toISOString() ?? now.toISOString(),
      recoveryCodes,
    };
  }

  public async disableTotp(input: {
    actorUserId: string;
    ip: string;
    userAgent: string;
    authType?: 'apiKey' | 'bearer';
    authIssuedAt?: Date;
    sessionLevel?: AssuranceLevel;
    satisfiedMethods?: string[];
    satisfiedLevels?: AssuranceLevel[];
    passkeyVerificationToken?: string;
  }): Promise<void> {
    const user = await this.getActiveUser(input.actorUserId);
    const authenticator = await this.getActiveTotpAuthenticator(user.id);
    if (!authenticator) {
      return;
    }

    await this.assertFreshTotpManagementAssurance(user.id, {
      actionType: 'totp_disable',
      actionDescription: 'disable authenticator app verification',
      authType: input.authType,
      authIssuedAt: input.authIssuedAt,
      sessionLevel: input.sessionLevel,
      satisfiedMethods: input.satisfiedMethods,
      satisfiedLevels: input.satisfiedLevels,
      passkeyVerificationToken: input.passkeyVerificationToken,
      ip: input.ip,
      userAgent: input.userAgent,
    });

    await this.userAuthenticatorRepository.revoke(authenticator.id, new Date());
    await this.totpRecoveryCodeRepository.revokeActiveByUserId(user.id);
    await Promise.all([
      this.revokeActiveTokens(user.id, 'totp_enrollment_challenge'),
      this.revokeActiveTokens(user.id, 'totp_login_challenge'),
      this.revokeActiveTokens(user.id, 'totp_step_up_challenge'),
      this.revokeActiveTokens(user.id, 'totp_step_up_verification'),
    ]);

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'totp_disabled',
      severity: 'info',
      outcome: 'success',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { authenticatorId: authenticator.id, role: user.role, userType: user.type },
    });

    await this.createNotificationBestEffort({
      userId: user.id,
      type: 'security.totp_disabled',
      title: 'Authenticator app disabled',
      preview: 'Authenticator app verification was disabled for your account. Existing recovery codes and pending authenticator challenges were revoked.',
      priority: 'high',
      sourceType: 'authenticator',
      sourceId: authenticator.id,
      metadata: {
        authenticatorId: authenticator.id,
        recoveryCodesRevoked: true,
        challengesRevoked: true,
        role: user.role,
        userType: user.type,
      },
    }, 'totp_disabled');

    await this.sendCredentialSecurityEmailBestEffort(
      user,
      'totp_disabled',
      (email) => this.emailService.sendTotpDisabledEmail(email, {
        name: user.name,
        recoveryCodesRevoked: true,
        challengesRevoked: true,
      }),
    );
  }

  public async regenerateTotpRecoveryCodes(input: {
    actorUserId: string;
    ip: string;
    userAgent: string;
    authType?: 'apiKey' | 'bearer';
    authIssuedAt?: Date;
    sessionLevel?: AssuranceLevel;
    satisfiedMethods?: string[];
    satisfiedLevels?: AssuranceLevel[];
    passkeyVerificationToken?: string;
  }): Promise<RegenerateTotpRecoveryCodesResponse> {
    const user = await this.getActiveUser(input.actorUserId);
    await this.requireEnrolledTotpAuthenticator(user.id);

    await this.assertFreshTotpManagementAssurance(user.id, {
      actionType: 'totp_recovery_codes_regeneration',
      actionDescription: 'regenerate authenticator recovery codes',
      authType: input.authType,
      authIssuedAt: input.authIssuedAt,
      sessionLevel: input.sessionLevel,
      satisfiedMethods: input.satisfiedMethods,
      satisfiedLevels: input.satisfiedLevels,
      passkeyVerificationToken: input.passkeyVerificationToken,
      ip: input.ip,
      userAgent: input.userAgent,
    });

    const recoveryCodes = await this.replaceTotpRecoveryCodes(user.id);

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'totp_recovery_codes_regenerated',
      severity: 'info',
      outcome: 'success',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { recoveryCodeCount: recoveryCodes.length, role: user.role, userType: user.type },
    });

    await this.sendCredentialSecurityEmailBestEffort(
      user,
      'totp_recovery_codes_regenerated',
      (email) => this.emailService.sendTotpRecoveryCodesRegeneratedEmail(email, {
        name: user.name,
        recoveryCodeCount: recoveryCodes.length,
      }),
    );

    return { recoveryCodes };
  }

  public async completeTotpLogin(input: { challengeToken: string; code: string; ip: string; userAgent: string; clientId?: string }): Promise<TokenResponse> {
    this.assertTotpLoginEnabled();

    const challengeRecord = await this.getValidOpaqueTokenRecord(input.challengeToken, 'totp_login_challenge');
    const userId = this.requireTokenUserId(challengeRecord);
    const authenticator = await this.requireEnrolledTotpAuthenticator(userId);
    const verification = await this.verifyTotpSubmission(userId, authenticator, input.code, {
      ip: input.ip,
      userAgent: input.userAgent,
      flow: 'login',
    });

    authenticator.lastUsedAt = new Date();
    authenticator.updatedAt = authenticator.lastUsedAt;
    await this.authTokenAppService.markUsed(challengeRecord.id, input.ip, input.userAgent);
    await this.userAuthenticatorRepository.save(authenticator);

    const primaryAuthMethod = challengeRecord.metadata?.primaryAuthMethod === 'federated' ? 'federated' : 'password';
    const authenticationProvider = this.toAuthenticationProvider(challengeRecord.metadata?.authenticationProvider)
      ?? (primaryAuthMethod === 'password' ? 'email' : undefined);
    const authenticationAccountType = challengeRecord.metadata?.authenticationAccountType === 'organization'
      || challengeRecord.metadata?.authenticationAccountType === 'personal'
      ? challengeRecord.metadata.authenticationAccountType
      : undefined;
    const authenticationTenantId = typeof challengeRecord.metadata?.authenticationTenantId === 'string'
      ? challengeRecord.metadata.authenticationTenantId
      : undefined;
    const user = await this.getUserByIdOrThrow(userId);

    await this.securityEventService.record({
      userId,
      eventType: 'totp_login_succeeded',
      severity: 'info',
      outcome: 'success',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { method: verification.method, primaryAuthMethod, role: user.role, userType: user.type },
    });

    return this.issueTokenResponse(user.id, {
      assuranceLevel: 'elevated',
      authMethods: [primaryAuthMethod, verification.method === 'backup_code' ? 'backup_code' : 'totp'],
      authenticationProvider,
      authenticationAccountType,
      authenticationTenantId,
      clientId: input.clientId ?? 'gaia-web', scopes: ['openid', 'profile', 'offline_access'], ip: input.ip, userAgent: input.userAgent,
    });
  }

  public async startTotpStepUp(input: { actorUserId: string; action: TotpStepUpAction; ip: string; userAgent: string }): Promise<StartTotpStepUpResponse> {
    this.assertTotpStepUpEnabled();

    const user = await this.getActiveUser(input.actorUserId);
    await this.requireEnrolledTotpAuthenticator(user.id);
    const backupCodesRemaining = this.areTotpBackupCodesEnabled()
      ? (await this.totpRecoveryCodeRepository.findActiveByUserId(user.id)).length
      : 0;

    await Promise.all([
      this.revokeActiveTokens(user.id, 'totp_step_up_challenge'),
      this.revokeActiveTokens(user.id, 'totp_step_up_verification', (token) => token.metadata?.requestedAction === input.action),
    ]);

    const rawToken = this.createOpaqueToken();
    const expiresAt = this.buildTokenExpiry(this.getTotpLoginChallengeTtlMinutes());
    await this.authTokenAppService.create({
      userId: user.id,
      tokenHash: this.hashOpaqueToken(rawToken),
      type: 'totp_step_up_challenge',
      expiresAt,
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider: 'totp',
        requestedAction: input.action,
      },
    });

    return {
      action: input.action,
      challengeToken: rawToken,
      expiresAt: expiresAt.toISOString(),
      backupCodesRemaining,
    };
  }

  public async completeTotpStepUp(input: { actorUserId: string; action: TotpStepUpAction; challengeToken: string; code: string; ip: string; userAgent: string }): Promise<CompleteTotpStepUpResponse> {
    this.assertTotpStepUpEnabled();

    const user = await this.getActiveUser(input.actorUserId);
    const challengeRecord = await this.getValidOpaqueTokenRecord(input.challengeToken, 'totp_step_up_challenge');
    if (challengeRecord.userId !== user.id || challengeRecord.metadata?.requestedAction !== input.action) {
      throw new AppError(400, 'Invalid or expired authenticator app verification challenge', {
        code: 'invalid_totp_step_up_challenge',
      });
    }

    const authenticator = await this.requireEnrolledTotpAuthenticator(user.id);
    const verification = await this.verifyTotpSubmission(user.id, authenticator, input.code, {
      ip: input.ip,
      userAgent: input.userAgent,
      flow: 'step_up',
    });
    authenticator.lastUsedAt = new Date();
    authenticator.updatedAt = authenticator.lastUsedAt;
    await this.authTokenAppService.markUsed(challengeRecord.id, input.ip, input.userAgent);
    await this.userAuthenticatorRepository.save(authenticator);

    const verificationToken = await this.createTotpStepUpVerificationToken(
      user.id,
      input.action,
      authenticator.id,
      verification.method,
      input.ip,
      input.userAgent,
    );

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'totp_step_up_succeeded',
      severity: 'info',
      outcome: 'success',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: {
        action: input.action,
        authenticatorId: authenticator.id,
        method: verification.method,
        role: user.role,
        userType: user.type,
      },
    });

    return {
      action: input.action,
      verificationToken: verificationToken.rawToken,
      expiresAt: verificationToken.expiresAt.toISOString(),
      authenticatorId: authenticator.id,
      method: verification.method,
    };
  }

  public async startPasskeyEnrollment(input: { actorUserId: string; nickname?: string; ip: string; userAgent: string; operationRequestId?: string }): Promise<StartPasskeyEnrollmentResponse> {
    this.assertPasskeyEnrollmentEnabled();
    this.assertPasskeyPolicyAllowsAnyUsage('enrollment');

    const user = await this.getActiveUser(input.actorUserId);
    const activeAuthenticators = await this.userAuthenticatorRepository.findActiveByUserId(user.id);

    await this.revokeActiveTokens(user.id, 'passkey_enrollment_challenge');

    const options = await this.passkeyWebAuthnService.generateRegistrationOptions({
      userId: user.id,
      userName: user.email ?? user.name ?? user.id,
      userDisplayName: user.name ?? user.email ?? user.id,
      excludeCredentials: activeAuthenticators
        .filter((authenticator) => authenticator.type === 'webauthn' && authenticator.credentialId)
        .map((authenticator) => ({
          id: authenticator.credentialId!,
          transports: authenticator.transports as any,
        })),
    });

    const challenge = options.challenge;
    const rawToken = this.createOpaqueToken();
    const expiresAt = this.buildTokenExpiry(this.configService.getOptionalNumber('auth.webauthn.challengeTtlMinutes') ?? 5);

    await this.authTokenAppService.create({
      userId: user.id,
      tokenHash: this.hashOpaqueToken(rawToken),
      type: 'passkey_enrollment_challenge',
      expiresAt,
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider: 'passkey',
        requestedAction: 'passkey_enrollment',
        operationRequestId: input.operationRequestId,
        webauthnChallenge: challenge,
        passkeyNickname: input.nickname?.trim() || undefined,
      },
    });

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'passkey_enrollment_challenge_created',
      severity: 'info',
      outcome: 'success',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { hasExistingPasskeys: activeAuthenticators.length > 0 },
    });

    this.loggerService.info('Issued passkey enrollment challenge', {
      userId: user.id,
      hasExistingPasskeys: activeAuthenticators.length > 0,
      expiresAt: expiresAt.toISOString(),
    });

    return {
      challengeToken: rawToken,
      expiresAt: expiresAt.toISOString(),
      options,
    };
  }

  public async completePasskeyEnrollment(input: { actorUserId: string; challengeToken: string; response: any; ip: string; userAgent: string; operationRequestId?: string }): Promise<PasskeyAuthenticatorResponse> {
    this.assertPasskeyEnrollmentEnabled();

    const user = await this.getActiveUser(input.actorUserId);
    let credentialId: string | undefined;

    try {
      const challengeRecord = await this.getValidOpaqueTokenRecord(input.challengeToken, 'passkey_enrollment_challenge');
      if (challengeRecord.userId !== user.id
        || challengeRecord.metadata?.operationRequestId !== input.operationRequestId) {
        throw new Error('Invalid or expired passkey enrollment challenge');
      }

      const verification = await this.passkeyWebAuthnService.verifyRegistrationResponse({
        response: input.response,
        expectedChallenge: challengeRecord.metadata?.webauthnChallenge ?? '',
      });
      credentialId = verification.credentialId;
      this.assertPasskeyAuthenticatorAllowed(verification.aaguid, 'enrollment');

      const existingCredential = await this.userAuthenticatorRepository.findByCredentialId(verification.credentialId);
      if (existingCredential && existingCredential.userId !== user.id && !existingCredential.revokedAt) {
        throw new Error('This passkey is already registered to another account');
      }

      const now = new Date();
      const authenticator: UserAuthenticator = {
        id: existingCredential?.id ?? crypto.randomUUID(),
        userId: user.id,
        type: 'webauthn',
        provider: 'passkey',
        credentialId: verification.credentialId,
        publicKey: verification.publicKey,
        signCount: verification.counter,
        transports: verification.transports,
        aaguid: verification.aaguid,
        nickname: challengeRecord.metadata?.passkeyNickname,
        backedUp: verification.backedUp,
        deviceType: verification.deviceType,
        createdAt: existingCredential?.createdAt ?? now,
        updatedAt: now,
        lastUsedAt: null,
        revokedAt: null,
      };

      await this.authTokenAppService.markUsed(challengeRecord.id, input.ip, input.userAgent);
      await this.userAuthenticatorRepository.save(authenticator);

      await this.securityEventService.record({
        userId: user.id,
        eventType: 'passkey_enrolled',
        severity: 'info',
        outcome: 'success',
        ip: input.ip,
        userAgent: input.userAgent,
        metadata: {
          authenticatorId: authenticator.id,
          deviceType: authenticator.deviceType,
          backedUp: authenticator.backedUp,
          role: user.role,
          userType: user.type,
        },
      });

      await this.createNotificationBestEffort({
        userId: user.id,
        type: 'security.passkey_enrolled',
        title: this.buildPasskeyNotificationTitle('Passkey added', authenticator),
        preview: this.buildPasskeyEnrollmentPreview(authenticator),
        priority: 'high',
        sourceType: 'authenticator',
        sourceId: authenticator.id,
        metadata: {
          authenticatorId: authenticator.id,
          passkeyLabel: this.getPasskeyNotificationLabel(authenticator),
          deviceType: authenticator.deviceType,
          backedUp: authenticator.backedUp,
          role: user.role,
          userType: user.type,
        },
      }, 'passkey_enrolled');

      await this.sendCredentialSecurityEmailBestEffort(
        user,
        'passkey_enrolled',
        (email) => this.emailService.sendPasskeyEnrolledEmail(email, {
          name: user.name,
          label: this.getPasskeyNotificationLabel(authenticator),
          deviceType: authenticator.deviceType,
          backedUp: authenticator.backedUp,
        }),
      );

      this.loggerService.info('Completed passkey enrollment', {
        userId: user.id,
        authenticatorId: authenticator.id,
        deviceType: authenticator.deviceType,
        backedUp: authenticator.backedUp,
      });

      return await this.toPasskeyAuthenticatorResponse(authenticator);
    } catch (error) {
      await this.securityEventService.record({
        userId: user.id,
        eventType: 'passkey_enrollment_failed',
        severity: 'warning',
        outcome: 'failure',
        ip: input.ip,
        userAgent: input.userAgent,
        metadata: {
          credentialId,
          role: user.role,
          userType: user.type,
          reason: error instanceof Error ? error.message : String(error),
        },
      });

      this.loggerService.warn('Failed passkey enrollment', {
        userId: user.id,
        credentialId,
        reason: error instanceof Error ? error.message : String(error),
      });

      throw error;
    }
  }

  private async createNotificationBestEffort(
    input: Parameters<NotificationAppService['createNotification']>[0],
    context: string,
  ): Promise<void> {
    try {
      await this.notificationAppService.createNotification(input);
    } catch (error) {
      this.loggerService.warn('[AuthAppServiceImpl] Failed to create notification', {
        context,
        userId: input.userId,
        type: input.type,
        sourceId: input.sourceId ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async sendCredentialSecurityEmailBestEffort(
    user: Pick<User, 'id' | 'email' | 'name'>,
    context: string,
    send: (email: string) => Promise<void>,
  ): Promise<void> {
    const email = await this.resolveUserEmail(user);
    if (!email) {
      return;
    }

    try {
      await send(email);
    } catch (error) {
      this.loggerService.warn('[AuthAppServiceImpl] Failed to send credential security email', {
        context,
        userId: user.id,
        email,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async resolveUserEmail(user: Pick<User, 'id' | 'email'>): Promise<string | null> {
    if (user.email?.trim()) {
      return user.email.trim().toLowerCase();
    }

    const identities = await this.userService.getUserIdentities(user.id);
    const emailIdentity = identities.find((identity) => identity.provider === 'email' && identity.email?.trim());
    return emailIdentity?.email?.trim().toLowerCase() ?? null;
  }

  private getPasskeyNotificationLabel(authenticator: Pick<UserAuthenticator, 'nickname' | 'deviceType'>): string {
    const nickname = authenticator.nickname?.trim();
    if (nickname) {
      return nickname;
    }

    if (authenticator.deviceType === 'multiDevice') {
      return 'Synced passkey';
    }

    if (authenticator.deviceType === 'singleDevice') {
      return 'Device-bound passkey';
    }

    return 'Passkey';
  }

  private buildPasskeyNotificationTitle(baseTitle: string, authenticator: Pick<UserAuthenticator, 'nickname' | 'deviceType'>): string {
    const label = this.getPasskeyNotificationLabel(authenticator);
    return label === 'Passkey' ? baseTitle : `${baseTitle}: ${label}`;
  }

  private buildPasskeyEnrollmentPreview(authenticator: Pick<UserAuthenticator, 'nickname' | 'deviceType'>): string {
    const label = this.getPasskeyNotificationLabel(authenticator);

    if (authenticator.nickname?.trim()) {
      return `Passkey "${label}" was added to your account.`;
    }

    if (label === 'Synced passkey' || label === 'Device-bound passkey') {
      return `A ${label.toLowerCase()} was added to your account.`;
    }

    return 'A new passkey was added to your account.';
  }

  public async startPasskeyStepUp(input: { actorUserId: string; action: PasskeyStepUpAction; ip: string; userAgent: string; operationRequestId?: string }): Promise<StartPasskeyStepUpResponse> {
    this.assertPasskeyStepUpEnabled();
    this.assertPasskeyPolicyAllowsAnyUsage('verification');

    const user = await this.getActiveUser(input.actorUserId);
    const authenticators = await this.userAuthenticatorRepository.findActiveByUserId(user.id);
    const passkeys = authenticators.filter(
      (authenticator) => authenticator.type === 'webauthn'
        && authenticator.credentialId
        && authenticator.publicKey
        && this.isPasskeyAuthenticatorAllowed(authenticator.aaguid),
    );
    if (passkeys.length === 0) {
      throw new AppError(409, 'No enrolled passkey is available for this account.', {
        code: 'passkey_not_enrolled',
        details: { action: input.action },
      });
    }

    await Promise.all([
      this.revokeActiveTokens(user.id, 'passkey_step_up_challenge'),
      this.revokeActiveTokens(user.id, 'passkey_step_up_verification', (token) => token.metadata?.requestedAction === input.action),
    ]);

    const options = await this.passkeyWebAuthnService.generateAuthenticationOptions({
      userVerification: 'required',
    });

    const rawToken = this.createOpaqueToken();
    const expiresAt = this.buildTokenExpiry(this.configService.getOptionalNumber('auth.webauthn.challengeTtlMinutes') ?? 5);

    await this.authTokenAppService.create({
      userId: user.id,
      tokenHash: this.hashOpaqueToken(rawToken),
      type: 'passkey_step_up_challenge',
      expiresAt,
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider: 'passkey',
        requestedAction: input.action,
        operationRequestId: input.operationRequestId,
        webauthnChallenge: options.challenge,
      },
    });

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'passkey_step_up_challenge_created',
      severity: 'info',
      outcome: 'success',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { action: input.action, authenticatorCount: passkeys.length },
    });

    this.loggerService.info('Issued passkey step-up challenge', {
      userId: user.id,
      action: input.action,
      authenticatorCount: passkeys.length,
      expiresAt: expiresAt.toISOString(),
    });

    return {
      action: input.action,
      challengeToken: rawToken,
      expiresAt: expiresAt.toISOString(),
      options,
    };
  }

  public async completePasskeyStepUp(input: { actorUserId: string; action: PasskeyStepUpAction; challengeToken: string; response: any; ip: string; userAgent: string; operationRequestId?: string; verificationTokenOverride?: string }): Promise<CompletePasskeyStepUpResponse> {
    this.assertPasskeyStepUpEnabled();

    const user = await this.getActiveUser(input.actorUserId);
    const credentialId = typeof input.response?.id === 'string' ? input.response.id : undefined;
    let authenticatorId: string | undefined;

    try {
      const challengeRecord = await this.getValidOpaqueTokenRecord(input.challengeToken, 'passkey_step_up_challenge');
      if (challengeRecord.userId !== user.id
        || challengeRecord.metadata?.requestedAction !== input.action
        || challengeRecord.metadata?.operationRequestId !== input.operationRequestId) {
        throw new Error('Invalid or expired passkey verification challenge');
      }

      if (!credentialId) {
        throw new Error('Invalid passkey authentication response');
      }

      const authenticator = await this.userAuthenticatorRepository.findByCredentialId(credentialId);
      if (!authenticator || authenticator.userId !== user.id || authenticator.revokedAt || !authenticator.publicKey || !authenticator.credentialId) {
        throw new Error('Passkey credential is not available for this account');
      }
      authenticatorId = authenticator.id;
      this.assertPasskeyAuthenticatorAllowed(authenticator.aaguid, 'verification');

      const verification = await this.passkeyWebAuthnService.verifyAuthenticationResponse({
        response: input.response,
        expectedChallenge: challengeRecord.metadata?.webauthnChallenge ?? '',
        credential: {
          id: authenticator.credentialId,
          publicKey: authenticator.publicKey,
          counter: authenticator.signCount ?? 0,
          transports: authenticator.transports as any,
        },
        requireUserVerification: true,
      });
      await this.authTokenAppService.markUsed(challengeRecord.id, input.ip, input.userAgent);
      if (!(await this.userAuthenticatorRepository.recordPasskeyUse(authenticator.id, {
        signCount: verification.newCounter,
        backedUp: verification.backedUp,
        deviceType: verification.deviceType,
        usedAt: new Date(),
      }))) {
        throw new Error('Passkey is no longer active');
      }

      const verificationToken = await this.createPasskeyStepUpVerificationToken(
        user.id,
        input.action,
        authenticator.id,
        input.ip,
        input.userAgent,
        input.verificationTokenOverride,
      );

      await this.securityEventService.record({
        userId: user.id,
        eventType: 'passkey_step_up_succeeded',
        severity: 'info',
        outcome: 'success',
        ip: input.ip,
        userAgent: input.userAgent,
        metadata: { action: input.action, authenticatorId: authenticator.id, role: user.role, userType: user.type },
      });

      this.loggerService.info('Completed passkey step-up', {
        userId: user.id,
        action: input.action,
        authenticatorId: authenticator.id,
      });

      return {
        action: input.action,
        verificationToken: verificationToken.rawToken,
        expiresAt: verificationToken.expiresAt.toISOString(),
        authenticatorId: authenticator.id,
      };
    } catch (error) {
      await this.securityEventService.record({
        userId: user.id,
        eventType: 'passkey_step_up_failed',
        severity: 'warning',
        outcome: 'failure',
        ip: input.ip,
        userAgent: input.userAgent,
        metadata: {
          action: input.action,
          authenticatorId,
          credentialId,
          role: user.role,
          userType: user.type,
          reason: error instanceof Error ? error.message : String(error),
        },
      });

      this.loggerService.warn('Failed passkey step-up', {
        userId: user.id,
        action: input.action,
        authenticatorId,
        credentialId,
        reason: error instanceof Error ? error.message : String(error),
      });

      throw error;
    }
  }

  public async createHostedPasskeyAccountAccess(input: {
    actorUserId: string;
    sessionId: string;
    clientId: string;
    action: HostedPasskeyAccountAccessAction;
    nickname?: string;
    redirectUri: string;
    ip: string;
    userAgent: string;
  }): Promise<HostedPasskeyAccountAccessStartResponse> {
    if (input.clientId !== 'gaia-winui' && !this.isHostedNativeRequest(input)) {
      throw new AppError(400, 'Hosted passkey Account Access is unavailable for this client.', {
        code: 'unsupported_client',
      });
    }
    this.validateRedirectAccountAccessReturnTarget(input.clientId, input.redirectUri);
    const user = await this.getActiveUser(input.actorUserId);
    const existing = await this.authTokenAppService.findActiveByUserId(user.id, 'self_service_verification_challenge');
    await Promise.all(existing
      .filter(token => token.metadata?.provider === 'passkey' && token.metadata?.requestedAction === input.action)
      .map(token => this.authTokenAppService.markRevoked(token.id)));

    const actionToken = this.createOpaqueToken();
    const expiresAt = this.buildTokenExpiry(this.configService.getOptionalNumber('auth.webauthn.challengeTtlMinutes') ?? 5);
    await this.authTokenAppService.create({
      userId: user.id,
      tokenHash: this.hashOpaqueToken(actionToken),
      type: 'self_service_verification_challenge',
      expiresAt,
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider: 'passkey',
        ...(input.action === 'passkey_enrollment' && input.nickname && { passkeyNickname: input.nickname }),
        requestedAction: input.action,
        redirectUri: input.redirectUri,
        sourceSessionId: input.sessionId,
        sourceClientId: input.clientId,
      },
    });

    const authorizationUrl = new URL('/account-access/passkeys', this.configService.getString('frontendBaseUrl'));
    authorizationUrl.searchParams.set('action_token', actionToken);
    return {
      action: input.action,
      actionToken,
      authorizationUrl: authorizationUrl.toString(),
      expiresAt: expiresAt.toISOString(),
    };
  }

  public async startHostedPasskeyAccountAccess(input: {
    actionToken: string;
    browserAccess?: string;
    nickname?: string;
    ip: string;
    userAgent: string;
  }): Promise<StartPasskeyEnrollmentResponse | StartPasskeyStepUpResponse> {
    const record = await this.getValidHostedPasskeyAccountAccessRecord(
      input.actionToken,
      input.browserAccess,
    );
    const actorUserId = this.requireTokenUserId(record);
    const action = record.metadata!.requestedAction as HostedPasskeyAccountAccessAction;
    if (action === 'passkey_enrollment') {
      return await this.startPasskeyEnrollment({
        actorUserId,
        nickname: record.metadata?.passkeyNickname ?? input.nickname,
        ip: input.ip,
        userAgent: input.userAgent,
        operationRequestId: record.id,
      });
    }
    return await this.startPasskeyStepUp({
      actorUserId,
      action,
      ip: input.ip,
      userAgent: input.userAgent,
      operationRequestId: record.id,
    });
  }

  public async completeHostedPasskeyAccountAccess(input: {
    actionToken: string;
    browserAccess?: string;
    challengeToken: string;
    response: any;
    ip: string;
    userAgent: string;
  }): Promise<HostedPasskeyAccountAccessCompletionResponse> {
    const record = await this.getValidHostedPasskeyAccountAccessRecord(
      input.actionToken,
      input.browserAccess,
    );
    const actorUserId = this.requireTokenUserId(record);
    const action = record.metadata!.requestedAction as HostedPasskeyAccountAccessAction;
    if (action === 'passkey_enrollment') {
      await this.completePasskeyEnrollment({
        actorUserId,
        challengeToken: input.challengeToken,
        response: input.response,
        ip: input.ip,
        userAgent: input.userAgent,
        operationRequestId: record.id,
      });
    } else {
      await this.completePasskeyStepUp({
        actorUserId,
        action,
        challengeToken: input.challengeToken,
        response: input.response,
        ip: input.ip,
        userAgent: input.userAgent,
        operationRequestId: record.id,
        verificationTokenOverride: input.actionToken,
      });
    }
    await this.authTokenAppService.markUsed(record.id, input.ip, input.userAgent);
    return {
      action,
      returnUri: record.metadata!.redirectUri!,
    };
  }

  public async createIdentityLinkToken(input: CreateIdentityLinkTokenInput): Promise<IdentityLinkTokenResponse> {
    const targetUserId = input.targetUserId ?? input.actorUserId;
    if (targetUserId !== input.actorUserId && !this.canManageLinkTarget(input)) {
      throw new Error('Not authorized to create link token for target user');
    }

    const targetUser = await this.userService.findByUserId(targetUserId);
    if (!targetUser) {
      throw new Error('Target user not found');
    }
    if (input.provider === 'discord') {
      this.discordAuthService.validateConfiguration();
    }

    const metadata: AuthTokenMetadata = {
      provider: input.provider,
      redirectUri: input.redirectUri,
      initiatedByUserId: input.actorUserId,
      sourceSessionId: input.sessionId,
      sourceClientId: input.clientId,
      returnTargetKind: input.redirectUri ? 'redirect_uri' : 'native_client',
    };

    this.validateIdentityLinkReturnTarget(input.clientId, input.provider, input.redirectUri);

    const existingTokens = await this.authTokenAppService.findActiveByUserId(targetUserId, 'identity_link');
    await Promise.all(
      existingTokens
        .filter((token) => token.metadata?.provider === input.provider)
        .map((token) => this.authTokenAppService.markRevoked(token.id))
    );

    const rawToken = crypto.randomBytes(32).toString('hex');
    const secret = this.configService.getString('auth.identityLinkTokenHmacKey');
    const tokenHash = crypto.createHmac('sha256', secret).update(rawToken).digest();
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

    await this.authTokenAppService.create({
      userId: targetUser.id,
      tokenHash,
      type: 'identity_link',
      expiresAt,
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata,
    });

    this.loggerService.info('Created identity link token', {
      actorUserId: input.actorUserId,
      targetUserId: targetUser.id,
      provider: input.provider,
      hasRedirectUri: Boolean(input.redirectUri),
    });

    return this.buildIdentityLinkStart(input, rawToken, expiresAt);
  }

  private buildIdentityLinkStart(
    input: CreateIdentityLinkTokenInput,
    rawToken: string,
    expiresAt: Date,
  ): IdentityLinkTokenResponse {
    switch (input.provider) {
      case 'msentra':
        if (this.isHostedNativeRequest(input)) {
          const url = new URL(
            '/account-access/microsoft/link',
            this.configService.getString('frontendBaseUrl'),
          );
          url.searchParams.set('link_token', rawToken);
          url.searchParams.set('return_uri', input.redirectUri!);
          return {
            flow: 'hosted_provider',
            provider: 'msentra',
            authorizationUrl: url.toString(),
            expiresAt: expiresAt.toISOString(),
          };
        }
        return this.buildMsEntraIdentityLinkStart(rawToken, expiresAt);
      case 'apple':
        return this.buildAppleIdentityLinkStart(input, rawToken, expiresAt);
      case 'google':
        return this.buildGoogleIdentityLinkStart(input, rawToken, expiresAt);
      case 'slack':
        return this.redirectIdentityLinkStart(
          'slack',
          this.slackAuthService.generateLinkAuthorizationUrl(rawToken, input.redirectUri),
          expiresAt,
        );
      case 'telegram':
        return this.redirectIdentityLinkStart(
          'telegram',
          this.telegramAuthService.generateLinkAuthorizationUrl(rawToken, input.redirectUri),
          expiresAt,
        );
      case 'discord':
        return this.redirectIdentityLinkStart(
          'discord',
          this.discordAuthService.generateLinkAuthorizationUrl(rawToken, input.redirectUri),
          expiresAt,
        );
    }
  }

  private buildMsEntraIdentityLinkStart(
    rawToken: string,
    expiresAt: Date,
  ): IdentityLinkTokenResponse {
    return this.nativeIdentityLinkStart('msentra', rawToken, expiresAt);
  }

  private buildAppleIdentityLinkStart(
    input: CreateIdentityLinkTokenInput,
    rawToken: string,
    expiresAt: Date,
  ): IdentityLinkTokenResponse {
    if (input.clientId === 'gaia-ios' && !this.isHostedNativeRequest(input)) {
      return this.nativeIdentityLinkStart('apple', rawToken, expiresAt);
    }
    const state = Buffer.from(JSON.stringify({
      clientRedirectURI: input.redirectUri,
      linkToken: rawToken,
    })).toString('base64');
    return this.redirectIdentityLinkStart(
      'apple',
      this.appleAuthService.generateAuthUrl(state),
      expiresAt,
    );
  }

  private buildGoogleIdentityLinkStart(
    input: CreateIdentityLinkTokenInput,
    rawToken: string,
    expiresAt: Date,
  ): IdentityLinkTokenResponse {
    if (input.clientId !== 'gaia-winui' && !this.isHostedNativeRequest(input)) {
      return this.nativeIdentityLinkStart('google', rawToken, expiresAt);
    }
    const url = new URL('/account-access/google/link', this.configService.getString('frontendBaseUrl'));
    url.searchParams.set('link_token', rawToken);
    if (this.isHostedNativeRequest(input))
      url.searchParams.set('nonce', crypto.createHash('sha256').update(rawToken).digest('base64url'));
    if (input.redirectUri) url.searchParams.set('return_uri', input.redirectUri);
    return {
      flow: 'hosted_provider',
      provider: 'google',
      authorizationUrl: url.toString(),
      expiresAt: expiresAt.toISOString(),
    };
  }

  private nativeIdentityLinkStart(
    provider: 'msentra' | 'apple' | 'google',
    linkToken: string,
    expiresAt: Date,
  ): IdentityLinkTokenResponse {
    return {
      flow: 'native_credential',
      provider,
      linkToken,
      expiresAt: expiresAt.toISOString(),
    };
  }

  private redirectIdentityLinkStart(
    provider: 'apple' | 'discord' | 'slack' | 'telegram',
    authorizationUrl: string,
    expiresAt: Date,
  ): IdentityLinkTokenResponse {
    return {
      flow: 'provider_redirect',
      provider,
      authorizationUrl,
      expiresAt: expiresAt.toISOString(),
    };
  }

  private validateIdentityLinkReturnTarget(
    clientId: string,
    provider: IdentityLinkProvider,
    redirectUri?: string,
  ): void {
    if (!redirectUri) {
      if (!this.usesNativeIdentityLinkFlow(clientId, provider)) {
        throw this.invalidIdentityLinkReturnTarget();
      }
      return;
    }

    this.validateRedirectAccountAccessReturnTarget(clientId, redirectUri);
  }

  private usesNativeIdentityLinkFlow(clientId: string, provider: IdentityLinkProvider): boolean {
    if (provider === 'msentra') return true;
    if (provider === 'google') return clientId !== 'gaia-winui';
    return provider === 'apple' && clientId === 'gaia-ios';
  }

  private isHostedNativeRequest(input: { clientId?: string; redirectUri?: string }): boolean {
    if (input.clientId === 'gaia-ios') {
      if (!this.configService.getOptionalStringArray('auth.clients.enabledNativeApps')?.includes('ios')) return false;
      const login = appleHttpsLoginForAccountReturn(input.redirectUri);
      if (login) return this.configService.getOptionalStringArray('auth.clients.mobile.ios.redirectUris')?.includes(login) === true;
      return isAppleAccountAccessReturn(input.redirectUri);
    }

    const client = desktopOrAndroidReturn(input.redirectUri);
    if (!client || client !== input.clientId) return false;
    const platform = client === 'gaia-winui' ? 'windows' : 'android';
    return this.configService.getOptionalStringArray('auth.clients.enabledNativeApps')?.includes(platform) === true;
  }

  private validateRedirectAccountAccessReturnTarget(clientId: string, redirectUri: string): void {
    let target: URL;
    try {
      target = new URL(redirectUri);
    } catch {
      throw this.invalidIdentityLinkReturnTarget();
    }

    if (desktopOrAndroidReturn(redirectUri)) {
      if (!this.isHostedNativeRequest({ clientId, redirectUri })) throw this.invalidIdentityLinkReturnTarget();
      if (clientId === 'gaia-winui') return;

      target.search = '';
    }

    switch (clientId) {
      case 'gaia-ios':
        if (this.isHostedNativeRequest({ clientId, redirectUri })) return;
        this.validateMobileAccountReturn('ios', target);
        return;
      case 'gaia-android':
        this.validateMobileAccountReturn('android', target);
        return;
      case 'gaia-winui':
        if (!this.isWindowsLoopbackAccountReturn(target)) throw this.invalidIdentityLinkReturnTarget();
        return;
    }

    const allowedOrigin = this.configService.getStringArray('frontendAllowedUrls').some(value => {
      try { return new URL(value).origin === target.origin; } catch { return false; }
    });
    if (!allowedOrigin || (clientId !== 'gaia-web' && clientId !== 'gaia-admin-web')) {
      throw this.invalidIdentityLinkReturnTarget();
    }
  }

  private validateMobileAccountReturn(platform: 'ios' | 'android', target: URL): void {
    const callbacks = this.configService.getOptionalStringArray(`auth.clients.mobile.${platform}.redirectUris`) ?? [];
    const loginPath = `/oauth/native/${platform}/callback`;
    const returnPath = `/account-access/native/${platform}/callback`;
    if (!callbacks.some(callback => callback.replace(loginPath, returnPath) === target.toString())) {
      throw this.invalidIdentityLinkReturnTarget();
    }
  }

  private isWindowsLoopbackAccountReturn(target: URL): boolean {
    const clientState = target.searchParams.get('client_state');
    return target.protocol === 'http:'
      && target.hostname === '127.0.0.1'
      && target.pathname === '/account-access/callback'
      && Boolean(target.port)
      && !target.username
      && !target.password
      && target.searchParams.size === 1
      && typeof clientState === 'string'
      && /^[A-Za-z0-9_-]{43}$/.test(clientState)
      && !target.hash;
  }

  private invalidIdentityLinkReturnTarget(): AppError {
    return new AppError(400, 'Invalid Account Access return target.', {
      code: 'invalid_return_target',
    });
  }

  public async getIdentityLinkReturnTarget(
    linkToken: string,
    provider: IdentityLinkProvider,
    browserAccess?: string,
  ): Promise<string | undefined> {
    const record = await this.getValidIdentityLinkRecord(linkToken, provider);
    if (provider !== 'google' && provider !== 'msentra') {
      await this.verifyHostedBrowser(record, browserAccess);
    }
    return record.metadata?.redirectUri;
  }

  public async createExternalIdentityClaimToken(
    input: CreateExternalIdentityClaimTokenInput
  ): Promise<ExternalIdentityClaimTokenResponse> {
    try {
      if (!this.canIssueExternalClaimToken(input)) {
        throw new Error('Not authorized to create external identity claim tokens');
      }

      const provider = this.normalizeExternalClaimProvider(input.provider);
      const metadata: AuthTokenMetadata = {
        provider,
        redirectUri: input.redirectUri,
        initiatedByUserId: input.actorUserId,
        externalProviderUserId: input.providerUserId,
        externalUsername: input.providerUsername,
      };

      const existingTokens = await this.authTokenAppService.findActiveByUserId(input.actorUserId, 'identity_claim');
      await Promise.all(
        existingTokens
          .filter((token) => token.metadata?.provider === provider && token.metadata?.externalProviderUserId === input.providerUserId)
          .map((token) => this.authTokenAppService.markRevoked(token.id))
      );

      const rawToken = crypto.randomBytes(32).toString('hex');
      const secret = this.configService.getString('auth.identityLinkTokenHmacKey');
      const tokenHash = crypto.createHmac('sha256', secret).update(rawToken).digest();
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

      await this.authTokenAppService.create({
        userId: input.actorUserId,
        tokenHash,
        type: 'identity_claim',
        expiresAt,
        requestedIp: input.ip,
        requestedUserAgent: input.userAgent,
        usedAt: null,
        revokedAt: null,
        consumedIp: null,
        consumedUserAgent: null,
        metadata,
      });

      const baseUrl = this.configService.getString('frontendBaseUrl').replace(/\/$/, '');
      const claimUrl = new URL(`${baseUrl}/login`);
      claimUrl.searchParams.set('claimToken', rawToken);
      claimUrl.searchParams.set('claimProvider', provider);

      this.loggerService.info('[ExternalIdentityClaim] Token created', { provider, outcome: 'created' });

      return {
        provider,
        claimToken: rawToken,
        expiresAt: expiresAt.toISOString(),
        claimUrl: claimUrl.toString(),
      };
    } catch (error) {
      this.loggerService.error('[ExternalIdentityClaim] Token creation failed', { outcome: 'failed' });
      throw error;
    }
  }

  public async createExternalIdentityUnlinkToken(
    input: CreateExternalIdentityUnlinkTokenInput
  ): Promise<ExternalIdentityUnlinkTokenResponse> {
    try {
      if (!this.canIssueExternalUnlinkToken(input)) {
        throw new Error('Not authorized to create external identity unlink tokens');
      }

      const provider = this.normalizeExternalIdentityProvider(input.provider);
      const metadata: AuthTokenMetadata = {
        provider,
        redirectUri: input.redirectUri,
        initiatedByUserId: input.actorUserId,
        externalProviderUserId: input.providerUserId,
        externalUsername: input.providerUsername,
      };

      const existingTokens = await this.authTokenAppService.findActiveByUserId(input.actorUserId, 'identity_unlink');
      await Promise.all(
        existingTokens
          .filter((token) => token.metadata?.provider === provider && token.metadata?.externalProviderUserId === input.providerUserId)
          .map((token) => this.authTokenAppService.markRevoked(token.id))
      );

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = this.hashOpaqueToken(rawToken);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

      await this.authTokenAppService.create({
        userId: input.actorUserId,
        tokenHash,
        type: 'identity_unlink',
        expiresAt,
        requestedIp: input.ip,
        requestedUserAgent: input.userAgent,
        usedAt: null,
        revokedAt: null,
        consumedIp: null,
        consumedUserAgent: null,
        metadata,
      });

      const baseUrl = trimTrailingSlashes(this.configService.getString('frontendBaseUrl'));
      const unlinkUrl = new URL(`${baseUrl}/`);
      unlinkUrl.searchParams.set('unlinkToken', rawToken);
      unlinkUrl.searchParams.set('unlinkProvider', provider);
      unlinkUrl.hash = 'settings/linked-accounts';

      this.loggerService.info('[ExternalIdentityUnlink] Token created', { provider, outcome: 'created' });

      return {
        provider,
        unlinkToken: rawToken,
        expiresAt: expiresAt.toISOString(),
        unlinkUrl: unlinkUrl.toString(),
      };
    } catch (error) {
      this.loggerService.error('[ExternalIdentityUnlink] Token creation failed', { outcome: 'failed' });
      throw error;
    }
  }

  public async linkMsEntraIdentity(
    linkToken: string,
    principal: MicrosoftPrincipal,
    browserAccess?: string,
  ): Promise<'linked' | 'already_linked'> {
    try {
      const record = await this.getValidIdentityLinkRecord(linkToken, 'msentra');
      await this.verifyHostedBrowser(record, browserAccess);
      const user = await this.userService.findByUserId(this.requireTokenUserId(record));
      if (!user) {
        throw new Error('User not found');
      }

      const outcome = await this.claimIdentityLink(record.id, user.id, {
        provider: 'msentra',
        providerNamespace: microsoftIdentityNamespace(principal.accountType, principal.tenantId),
        providerUserId: principal.subjectId,
        providerUsername: principal.displayName,
        providerDisplayName: principal.displayName,
        email: principal.email,
        verifiedAt: new Date(),
      });

      const normalizedName = principal.displayName?.trim() || undefined;
      let shouldSave = false;
      if (!user.email) {
        user.email = principal.email.trim().toLowerCase();
        shouldSave = true;
      }
      if ((!user.name || user.name === 'Unknown' || user.name === 'N/A') && normalizedName && normalizedName !== 'Unknown' && normalizedName !== 'N/A') {
        user.name = normalizedName;
        shouldSave = true;
      }
      if (user.status !== 'active') {
        user.status = 'active';
        shouldSave = true;
      }
      if (shouldSave) {
        user.updatedAt = new Date();
        await this.saveIdentityLinkedProfileBestEffort(user, 'msentra');
      }

      this.loggerService.info('[IdentityLink] Microsoft identity linked', { provider: 'msentra', outcome });
      if (outcome === 'linked') await this.sendIdentityLinkedNotification(user, 'msentra');
      return outcome;
    } catch (error) {
      this.loggerService.error('[IdentityLink] Microsoft identity link failed', { provider: 'msentra', outcome: 'failed' });
      throw error;
    }
  }

  public async linkAppleIdentity(linkToken: string, appleUserId: string, email?: string | null, name?: string, expectedContext?: IdentityLinkCompletionContext): Promise<void> {
    try {
      const record = await this.getValidIdentityLinkRecord(linkToken, 'apple');
      const tokenUserId = this.requireTokenUserId(record);
      this.validateIdentityLinkCompletionContext(record, tokenUserId, expectedContext);
      const user = await this.userService.findByUserId(tokenUserId);
      if (!user) {
        throw new Error('User not found');
      }

      await this.claimIdentityLink(record.id, user.id, {
        provider: 'apple',
        providerUserId: appleUserId,
        providerUsername: name,
        providerDisplayName: name,
        email: email ?? undefined,
        verifiedAt: new Date(),
      });

      const normalizedName = name?.trim() || undefined;
      let shouldSave = false;
      if (!user.email && email) {
        user.email = email.trim().toLowerCase();
        shouldSave = true;
      }
      if ((!user.name || user.name === 'Unknown' || user.name === 'N/A') && normalizedName && normalizedName !== 'Unknown' && normalizedName !== 'N/A') {
        user.name = normalizedName;
        shouldSave = true;
      }
      if (user.status !== 'active') {
        user.status = 'active';
        shouldSave = true;
      }
      if (shouldSave) {
        user.updatedAt = new Date();
        await this.saveIdentityLinkedProfileBestEffort(user, 'apple');
      }

      this.loggerService.info('[IdentityLink] Apple identity linked', { provider: 'apple', outcome: 'linked' });
      await this.sendIdentityLinkedNotification(user, 'apple');
    } catch (error) {
      this.loggerService.error('[IdentityLink] Apple identity link failed', { provider: 'apple', outcome: 'failed' });
      throw error;
    }
  }

  public async completeDiscordLink(linkToken: string, code: string): Promise<void> {
    try {
      const record = await this.getValidIdentityLinkRecord(linkToken, 'discord');
      const user = await this.userService.findByUserId(this.requireTokenUserId(record));
      if (!user) {
        throw new Error('User not found');
      }

      const discordIdentity = await this.discordAuthService.exchangeCodeForIdentity(code);
      await this.claimIdentityLink(record.id, user.id, {
        provider: 'discord',
        providerUserId: discordIdentity.id,
        providerUsername: discordIdentity.username,
        providerDisplayName: discordIdentity.global_name || undefined,
        email: discordIdentity.email ?? undefined,
        verifiedAt: new Date(),
      });

      if (!user.name && (discordIdentity.global_name || discordIdentity.username)) {
        user.name = discordIdentity.global_name || discordIdentity.username;
        user.updatedAt = new Date();
        await this.saveIdentityLinkedProfileBestEffort(user, 'discord');
      }

      this.loggerService.info('[IdentityLink] Discord identity linked', { provider: 'discord', outcome: 'linked' });
      await this.sendIdentityLinkedNotification(user, 'discord');
    } catch (error) {
      this.loggerService.error('[IdentityLink] Discord identity link failed', { provider: 'discord', outcome: 'failed' });
      throw error;
    }
  }

  public async completeSlackLink(linkToken: string, code: string, expectedNonce?: string): Promise<void> {
    try {
      const record = await this.getValidIdentityLinkRecord(linkToken, 'slack');
      const user = await this.userService.findByUserId(this.requireTokenUserId(record));
      if (!user) {
        throw new Error('User not found');
      }

      const slackIdentity = await this.slackAuthService.exchangeCodeForIdentity(code, expectedNonce);
      await this.claimIdentityLink(record.id, user.id, {
        provider: 'slack',
        providerUserId: slackIdentity.id,
        providerDisplayName: slackIdentity.name,
        email: slackIdentity.email ?? undefined,
        verifiedAt: new Date(),
      });

      if (!user.name && slackIdentity.name) {
        user.name = slackIdentity.name;
        user.updatedAt = new Date();
        await this.saveIdentityLinkedProfileBestEffort(user, 'slack');
      }

      this.loggerService.info('[IdentityLink] Slack identity linked', { provider: 'slack', outcome: 'linked' });
      await this.sendIdentityLinkedNotification(user, 'slack');
    } catch (error) {
      this.loggerService.error('[IdentityLink] Slack identity link failed', { provider: 'slack', outcome: 'failed' });
      throw error;
    }
  }

  public async completeTelegramLink(linkToken: string, code: string, expectedNonce?: string): Promise<void> {
    try {
      const record = await this.getValidIdentityLinkRecord(linkToken, 'telegram');
      const user = await this.userService.findByUserId(this.requireTokenUserId(record));
      if (!user) {
        throw new Error('User not found');
      }

      const telegramIdentity = await this.telegramAuthService.exchangeCodeForIdentity(code, expectedNonce);
      await this.claimIdentityLink(record.id, user.id, {
        provider: 'telegram',
        providerUserId: telegramIdentity.id,
        providerUsername: telegramIdentity.username,
        providerDisplayName: telegramIdentity.name,
        verifiedAt: new Date(),
      });

      if (!user.name && (telegramIdentity.name || telegramIdentity.username)) {
        user.name = telegramIdentity.name || telegramIdentity.username;
        user.updatedAt = new Date();
        await this.saveIdentityLinkedProfileBestEffort(user, 'telegram');
      }

      this.loggerService.info('[IdentityLink] Telegram identity linked', { provider: 'telegram', outcome: 'linked' });
      await this.sendIdentityLinkedNotification(user, 'telegram');
    } catch (error) {
      this.loggerService.error('[IdentityLink] Telegram identity link failed', { provider: 'telegram', outcome: 'failed' });
      throw error;
    }
  }

  public async completeExternalIdentityClaim(claimToken: string, targetUserId: string): Promise<void> {
    try {
      const record = await this.getValidExternalClaimRecord(claimToken);
      const metadata = record.metadata;
      if (!metadata?.provider || !metadata.externalProviderUserId) {
        throw new Error('Invalid or expired external identity claim token');
      }

      const user = await this.userService.findByUserId(targetUserId);
      if (!user) {
        throw new Error('User not found');
      }

      await this.authTokenAppService.markUsed(record.id);

      await this.userService.claimExternalIdentity(targetUserId, {
        provider: metadata.provider,
        providerUserId: metadata.externalProviderUserId,
        providerUsername: metadata.externalUsername,
        verifiedAt: new Date(),
      });

      if (!user.name && metadata.externalUsername) {
        user.name = metadata.externalUsername;
        user.updatedAt = new Date();
        await this.userService.updateUser(user);
      }

      this.loggerService.info('[AuthAppService] External identity claim completed', {
        provider: metadata.provider,
        outcome: 'linked',
      });
      await this.sendIdentityLinkedNotification(user, metadata.provider);
    } catch (error) {
      this.loggerService.error('[AuthAppService] External identity claim failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  public async completeExternalIdentityUnlink(unlinkToken: string, targetUserId: string): Promise<void> {
    try {
      const record = await this.getValidExternalUnlinkRecord(unlinkToken);
      const metadata = record.metadata;
      if (!metadata?.provider || !metadata.externalProviderUserId) {
        throw new Error('Invalid or expired external identity unlink token');
      }

      const identity = await this.userService.findIdentityByProviderUserId(metadata.provider, metadata.externalProviderUserId);
      if (!identity || identity.userId !== targetUserId) {
        throw new Error('External identity is not linked to the signed-in GAIA account');
      }

      await this.authTokenAppService.markUsed(record.id);
      await this.userService.unlinkIdentity(targetUserId, identity.id);
      this.loggerService.info('[AuthAppService] External identity unlink completed', {
        provider: metadata.provider,
        outcome: 'unlinked',
      });
    } catch (error) {
      this.loggerService.error('[AuthAppService] External identity unlink failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  private async sendIdentityLinkedNotification(user: User, provider: string): Promise<void> {
    try {
      if (!user.email) {
        const identities = await this.userService.getUserIdentities(user.id);
        const emailIdentity = identities.find((identity) => identity.provider === 'email' && identity.email);
        if (!emailIdentity?.email) {
          return;
        }

        user.email = emailIdentity.email;
      }

      await this.emailService.sendLinkedIdentityEmail(user.email, provider, user.name);
    } catch (error) {
      this.loggerService.error(
        `Failed to send linked identity notification email for ${provider} on user ${user.id}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private async saveIdentityLinkedProfileBestEffort(user: User, provider: string): Promise<void> {
    try {
      await this.userService.updateUser(user);
    } catch {
      this.loggerService.warn('[IdentityLink] Linked identity profile enrichment failed', {
        provider,
        userId: user.id,
        outcome: 'follow_up_failed',
      });
    }
  }

  private async completeSelfServiceVerificationForProvider(
    provider: 'msentra' | 'apple' | 'google',
    challengeToken: string,
    providerUserId: string,
    email: string | undefined,
    ip: string,
    userAgent: string,
    providerNamespace?: string,
  ): Promise<CompleteSelfServiceVerificationResponse> {
    try {
      const record = await this.getValidSelfServiceChallengeRecord(challengeToken, provider);
      const user = await this.userService.findByUserId(this.requireTokenUserId(record));
      if (!user || user.status !== 'active') {
        throw new Error('User not found');
      }

      const identities = await this.userService.getUserIdentities(user.id);
      const identity = identities.find(
        (candidate) => candidate.provider === provider
          && candidate.providerUserId === providerUserId
          && (!providerNamespace || candidate.providerNamespace === providerNamespace),
      );
      if (!identity) {
        throw new Error(`The ${provider} account used for verification does not match this GAIA user`);
      }

      if ((provider === 'msentra' || provider === 'google') && email && identity.email && identity.email.toLowerCase() !== email.toLowerCase()) {
        throw new Error(`The ${provider} account used for verification does not match the linked identity`);
      }

      await this.authTokenAppService.markUsed(record.id, ip, userAgent);

      const existingTokens = await this.authTokenAppService.findActiveByUserId(user.id, 'self_service_verification');
      await Promise.all(
        existingTokens
          .filter((token) => token.metadata?.provider === provider)
          .map((token) => this.authTokenAppService.markRevoked(token.id))
      );

      const verification = await this.createSelfServiceVerificationToken(
        user.id,
        provider,
        identity.providerUserId,
        ip,
        userAgent,
      );

      await this.securityEventService.record({
        userId: user.id,
        eventType: 'self_service_verification_succeeded',
        severity: 'info',
        outcome: 'success',
        ip,
        userAgent,
        metadata: { provider, identityId: identity.id },
      });

      return verification;
    } catch (error) {
      await this.securityEventService.record({
        userId: null,
        eventType: 'self_service_verification_failed',
        severity: 'warning',
        outcome: 'failure',
        ip,
        userAgent,
        metadata: { provider, reason: error instanceof Error ? error.message : String(error) },
      });
      throw error;
    }
  }

  private async createSelfServiceVerificationToken(
    userId: string,
    provider: 'msentra' | 'apple' | 'google',
    providerUserId: string,
    ip: string,
    userAgent: string,
  ): Promise<CompleteSelfServiceVerificationResponse> {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const secret = this.configService.getString('auth.identityLinkTokenHmacKey');
    const tokenHash = crypto.createHmac('sha256', secret).update(rawToken).digest();
    const ttlMinutes = this.configService.getOptionalNumber('auth.selfServiceVerification.tokenTtlMinutes') ?? 10;
    const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

    await this.authTokenAppService.create({
      userId,
      tokenHash,
      type: 'self_service_verification',
      expiresAt,
      requestedIp: ip,
      requestedUserAgent: userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider,
        providerUserId,
        requestedAction: 'sensitive_self_service_action',
      },
    });

    return {
      provider,
      providerUserId,
      verificationToken: rawToken,
      expiresAt: expiresAt.toISOString(),
    };
  }

  private async createPasskeyStepUpVerificationToken(
    userId: string,
    action: PasskeyStepUpAction,
    authenticatorId: string,
    ip: string,
    userAgent: string,
    rawTokenOverride?: string,
  ): Promise<{ rawToken: string; expiresAt: Date }> {
    const rawToken = rawTokenOverride ?? this.createOpaqueToken();
    const expiresAt = this.buildTokenExpiry(this.configService.getOptionalNumber('auth.selfServiceVerification.tokenTtlMinutes') ?? 10);

    await this.authTokenAppService.create({
      userId,
      tokenHash: this.hashOpaqueToken(rawToken),
      type: 'passkey_step_up_verification',
      expiresAt,
      requestedIp: ip,
      requestedUserAgent: userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider: 'passkey',
        requestedAction: action,
        authenticatorId,
      },
    });

    return { rawToken, expiresAt };
  }

  private async createTotpStepUpVerificationToken(
    userId: string,
    action: TotpStepUpAction,
    authenticatorId: string,
    method: 'totp' | 'backup_code',
    ip: string,
    userAgent: string,
  ): Promise<{ rawToken: string; expiresAt: Date }> {
    const rawToken = this.createOpaqueToken();
    const expiresAt = this.buildTokenExpiry(this.configService.getOptionalNumber('auth.totp.verificationTokenTtlMinutes') ?? 10);

    await this.authTokenAppService.create({
      userId,
      tokenHash: this.hashOpaqueToken(rawToken),
      type: 'totp_step_up_verification',
      expiresAt,
      requestedIp: ip,
      requestedUserAgent: userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider: 'totp',
        requestedAction: action,
        authenticatorId,
        primaryAuthMethod: method,
      },
    });

    return { rawToken, expiresAt };
  }

  private async assertFreshTotpManagementAssurance(
    userId: string,
    input: {
      actionType: AssuranceAction;
      actionDescription: string;
      authType?: 'apiKey' | 'bearer';
      authIssuedAt?: Date;
      sessionLevel?: AssuranceLevel;
      satisfiedMethods?: string[];
      satisfiedLevels?: AssuranceLevel[];
      passkeyVerificationToken?: string;
      ip: string;
      userAgent: string;
    },
  ): Promise<void> {
    const assuranceRequirement = this.assurancePolicyService.getRequirement(input.actionType);
    const sessionAssurance = this.assuranceEvaluationService.evaluate(input.actionType, {
      userId,
      authType: input.authType,
      authIssuedAt: input.authIssuedAt,
      sessionLevel: input.sessionLevel,
      satisfiedMethods: input.satisfiedMethods,
      satisfiedLevels: input.satisfiedLevels,
    });

    if (this.assurancePolicyService.isEnabled()) {
      if (!sessionAssurance.satisfied && sessionAssurance.reason === 'api_key_disallowed') {
        await this.securityEventService.record({
          userId,
          eventType: 'self_service_verification_failed',
          severity: 'warning',
          outcome: 'failure',
          ip: input.ip,
          userAgent: input.userAgent,
          metadata: {
            actionType: input.actionType,
            reason: 'api_key_disallowed',
            requiredLevel: assuranceRequirement.requiredLevel,
          },
        });
        throw new AppError(403, 'This action requires an interactive user session', {
          code: 'assurance_required',
        });
      }

      if (sessionAssurance.satisfied) {
        await this.securityEventService.record({
          userId,
          eventType: 'self_service_verification_succeeded',
          severity: 'info',
          outcome: 'success',
          ip: input.ip,
          userAgent: input.userAgent,
          metadata: {
            actionType: input.actionType,
            method: 'session',
            requiredLevel: assuranceRequirement.requiredLevel,
            sessionLevel: sessionAssurance.currentLevel,
          },
        });
        return;
      }
    }

    if (input.passkeyVerificationToken) {
      const tokenHash = crypto.createHmac('sha256', this.configService.getString('auth.identityLinkTokenHmacKey'))
        .update(input.passkeyVerificationToken)
        .digest();
      const passkeyVerificationRecord = await this.authTokenAppService.findByTokenHash(tokenHash, 'passkey_step_up_verification');

      if (!passkeyVerificationRecord
        || passkeyVerificationRecord.userId !== userId
        || passkeyVerificationRecord.metadata?.requestedAction !== input.actionType) {
        await this.securityEventService.record({
          userId,
          eventType: 'self_service_verification_failed',
          severity: 'warning',
          outcome: 'failure',
          ip: input.ip,
          userAgent: input.userAgent,
          metadata: { actionType: input.actionType, reason: 'invalid_passkey_verification_token' },
        });
        throw new AppError(403, `Fresh passkey verification is required to ${input.actionDescription}`, {
          code: 'assurance_required',
        });
      }

      this.ensureSatisfiedAssurance(
        input.actionType,
        {
          userId,
          authType: input.authType,
          authIssuedAt: input.authIssuedAt,
          sessionLevel: input.sessionLevel,
          satisfiedMethods: ['passkey'],
          satisfiedLevels: ['phishing_resistant'],
        },
        input.actionDescription,
      );

      await this.authTokenAppService.markUsed(passkeyVerificationRecord.id, input.ip, input.userAgent);
      await this.securityEventService.record({
        userId,
        eventType: 'self_service_verification_succeeded',
        severity: 'info',
        outcome: 'success',
        ip: input.ip,
        userAgent: input.userAgent,
        metadata: {
          actionType: input.actionType,
          method: 'passkey',
          requiredLevel: assuranceRequirement.requiredLevel,
          authenticatorId: passkeyVerificationRecord.metadata?.authenticatorId,
        },
      });

      return;
    }

    await this.securityEventService.record({
      userId,
      eventType: 'self_service_verification_failed',
      severity: 'warning',
      outcome: 'failure',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { actionType: input.actionType, reason: 'assurance_required' },
    });

    throw new AppError(403, `Recent sign-in is required to ${input.actionDescription}`, {
      code: 'assurance_required',
    });
  }

  private ensureSatisfiedAssurance(
    actionType: AssuranceAction,
    context: AssuranceContext,
    actionDescription: string,
  ): void {
    const assurance = this.assuranceEvaluationService.evaluate(actionType, context);
    if (assurance.satisfied) {
      return;
    }

    if (assurance.reason === 'api_key_disallowed') {
      throw new AppError(403, 'This action requires an interactive user session', {
        code: 'assurance_required',
      });
    }

    if (assurance.requiredLevel === 'phishing_resistant') {
      throw new AppError(403, `Passkey verification is required to ${actionDescription}`, {
        code: 'assurance_required',
      });
    }

    throw new AppError(403, `Recent sign-in is required to ${actionDescription}`, {
      code: 'assurance_required',
    });
  }

  private async completePrimaryLogin(
    user: User,
    primaryAuthMethod: 'password' | 'federated',
    authenticationProvider: 'email' | 'google' | 'msentra' | 'apple',
    context?: {
      ip?: string;
      userAgent?: string;
      clientId?: string;
      authenticationAccountType?: 'organization' | 'personal';
      authenticationTenantId?: string;
    },
  ): Promise<AuthLoginResponse> {
    if (await this.shouldRequireTotpForLogin(user.id, primaryAuthMethod)) {
      return this.createTotpLoginChallenge(user.id, primaryAuthMethod, authenticationProvider, context);
    }

    return this.issueTokenResponse(user.id, {
      assuranceLevel: 'baseline',
      authMethods: [primaryAuthMethod],
      authenticationProvider,
      authenticationAccountType: context?.authenticationAccountType,
      authenticationTenantId: context?.authenticationTenantId,
      clientId: context?.clientId ?? 'gaia-web',
      scopes: ['openid', 'profile', 'offline_access'],
      ip: context?.ip,
      userAgent: context?.userAgent,
    });
  }

  private async createTotpLoginChallenge(
    userId: string,
    primaryAuthMethod: 'password' | 'federated',
    authenticationProvider: 'email' | 'google' | 'msentra' | 'apple',
    context?: {
      ip?: string;
      userAgent?: string;
      clientId?: string;
      authenticationAccountType?: 'organization' | 'personal';
      authenticationTenantId?: string;
    },
  ): Promise<TotpLoginChallengeResponse> {
    await this.revokeActiveTokens(userId, 'totp_login_challenge');
    const rawToken = this.createOpaqueToken();
    const expiresAt = this.buildTokenExpiry(this.getTotpLoginChallengeTtlMinutes());
    const backupCodesRemaining = this.areTotpBackupCodesEnabled()
      ? (await this.totpRecoveryCodeRepository.findActiveByUserId(userId)).length
      : 0;

    await this.authTokenAppService.create({
      userId,
      tokenHash: this.hashOpaqueToken(rawToken),
      type: 'totp_login_challenge',
      expiresAt,
      requestedIp: context?.ip ?? null,
      requestedUserAgent: context?.userAgent ?? null,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        provider: 'totp',
        requestedAction: 'login',
        primaryAuthMethod,
        authenticationProvider,
        clientId: context?.clientId,
        authenticationAccountType: context?.authenticationAccountType,
        authenticationTenantId: context?.authenticationTenantId,
      },
    });

    return {
      requiresTotp: true,
      challengeToken: rawToken,
      expiresAt: expiresAt.toISOString(),
      primaryAuthMethod,
      backupCodesRemaining,
    };
  }

  private async issueTokenResponse(
    userId: string,
    sessionContext?: SessionTokenContext & { ip?: string; userAgent?: string },
  ): Promise<TokenResponse> {
    await this.getActiveUser(userId);
    return this.authorizationSessionService.create({
      userId,
      clientId: sessionContext?.clientId ?? 'gaia-web',
      scopes: sessionContext?.scopes ?? ['openid', 'profile', 'offline_access'],
      assuranceLevel: sessionContext?.assuranceLevel ?? 'baseline',
      authenticationMethods: sessionContext?.authMethods ?? ['bearer'],
      authenticationProvider: sessionContext?.authenticationProvider,
      authenticationAccountType: sessionContext?.authenticationAccountType,
      authenticationTenantId: sessionContext?.authenticationTenantId,
      authenticatedAt: sessionContext?.authenticatedAt ?? new Date(),
      ip: sessionContext?.ip,
      userAgent: sessionContext?.userAgent,
    });
  }

  private toAuthenticationProvider(value: unknown): 'email' | 'passkey' | 'google' | 'msentra' | 'apple' | undefined {
    return value === 'email' || value === 'passkey' || value === 'google' || value === 'msentra' || value === 'apple'
      ? value
      : undefined;
  }

  public async linkGoogleIdentity(
    linkToken: string,
    googleUserId: string,
    email: string,
    name?: string,
    recoveryEmailAuthoritative = false,
    expectedContext?: IdentityLinkCompletionContext,
    browserAccess?: string,
  ): Promise<void> {
    try {
      const record = await this.getValidIdentityLinkRecord(linkToken, 'google');
      await this.verifyHostedBrowser(record, browserAccess);
      const tokenUserId = this.requireTokenUserId(record);
      this.validateIdentityLinkCompletionContext(record, tokenUserId, expectedContext);
      const user = await this.userService.findByUserId(tokenUserId);
      if (!user) throw new Error('User not found');

      await this.claimIdentityLink(record.id, user.id, {
        provider: 'google',
        providerUserId: googleUserId,
        providerUsername: name,
        providerDisplayName: name,
        email,
        verifiedAt: new Date(),
      });

      const normalizedName = name?.trim() || undefined;
      let shouldSave = false;
      if (recoveryEmailAuthoritative && !user.email) {
        user.email = email.trim().toLowerCase();
        shouldSave = true;
      }
      if ((!user.name || user.name === 'Unknown' || user.name === 'N/A') && normalizedName) {
        user.name = normalizedName;
        shouldSave = true;
      }
      if (shouldSave) {
        user.updatedAt = new Date();
        await this.saveIdentityLinkedProfileBestEffort(user, 'google');
      }

      this.loggerService.info('[IdentityLink] Google identity linked', { provider: 'google', outcome: 'linked' });
      await this.sendIdentityLinkedNotification(user, 'google');
    } catch (error) {
      this.loggerService.error('[IdentityLink] Google identity link failed', { provider: 'google', outcome: 'failed' });
      throw error;
    }
  }

  private async getValidIdentityLinkRecord(linkToken: string, provider: 'msentra' | 'apple' | 'google' | 'discord' | 'slack' | 'telegram') {
    const secret = this.configService.getString('auth.identityLinkTokenHmacKey');
    const tokenHash = crypto.createHmac('sha256', secret).update(linkToken).digest();
    const record = await this.authTokenAppService.findByTokenHash(tokenHash, 'identity_link');

    if (!record || record.usedAt || record.revokedAt || record.expiresAt <= new Date() || record.metadata?.provider !== provider) {
      throw new Error('Invalid or expired identity link token');
    }

    if (requiresHostedSession(record.metadata.redirectUri)) {
      const user = record.userId ? await this.userService.findByUserId(record.userId) : null;
      if (
        user?.status !== 'active' ||
        !record.metadata.sourceSessionId ||
        !(await this.authorizationSessionService.validateActive(
          record.metadata.sourceSessionId,
          user.id,
          user.authSessionVersion ?? 0,
        ))
      ) {
        throw new AppError(403, 'Start a new linking request from your signed-in GAIA app.', {
          code: 'account_access_session_mismatch',
        });
      }
    }

    return record;
  }

  private async claimIdentityLink(
    tokenRecordId: string,
    userId: string,
    identity: Parameters<UserService['linkIdentity']>[1],
  ): Promise<'linked' | 'already_linked'> {
    const claim = () => this.transactions.execute(async transaction => {
      await this.authTokenAppService.markUsed(tokenRecordId, undefined, undefined, transaction);
      const result = await this.userService.linkIdentityWithOutcome(userId, identity, transaction);
      return result.outcome;
    });
    try {
      return await claim();
    } catch (error) {
      // A concurrent insert rolls back this transaction, including token consumption.
      // Reread the owner once so two independent requests from one account can both succeed.
      if (identity.provider !== 'msentra' || !(error instanceof IdentityLinkConflictError) || !error.cause) throw error;
      return claim();
    }
  }

  private validateIdentityLinkCompletionContext(
    record: NonNullable<Awaited<ReturnType<AuthTokenAppService['findByTokenHash']>>>,
    tokenUserId: string,
    expectedContext?: IdentityLinkCompletionContext,
  ): void {
    if (!expectedContext) return;
    if (tokenUserId !== expectedContext.userId
      || record.metadata?.sourceSessionId !== expectedContext.sessionId
      || record.metadata?.sourceClientId !== expectedContext.clientId) {
      throw new Error('Identity link completion context mismatch');
    }
  }

  private async getValidSelfServiceChallengeRecord(challengeToken: string, provider: 'msentra' | 'apple' | 'google') {
    const record = await this.getValidOpaqueTokenRecord(challengeToken, 'self_service_verification_challenge');

    if (!record || record.metadata?.provider !== provider) {
      throw new Error('Invalid or expired self-service verification challenge');
    }

    return record;
  }

  private async verifyHostedBrowser(
    record: { userId?: string | null; metadata?: AuthTokenMetadata | null },
    access?: string,
  ): Promise<void> {
    if (!requiresHostedSession(record.metadata?.redirectUri)) return;

    const fail = () =>
      new AppError(403, 'Sign in to the same GAIA account in the browser and try again.', {
        code: 'account_access_session_mismatch',
      });

    if (!access || !record.userId || !record.metadata?.sourceSessionId) {
      throw fail();
    }

    const validation = this.tokenService.validateBearerToken(access);
    const claims = validation.decoded;
    if (
      !validation.isValid ||
      claims?.token_use !== 'access' ||
      claims.sub !== record.userId ||
      !claims.sid
    ) {
      throw fail();
    }

    const user = await this.userService.findByUserId(record.userId);
    if (
      user?.status !== 'active' ||
      !hasCurrentAuthSessionVersion(claims.gaiaSessionVersion, user.authSessionVersion) ||
      !(await this.authorizationSessionService.validateActive(
        claims.sid,
        user.id,
        user.authSessionVersion ?? 0,
      )) ||
      !(await this.authorizationSessionService.validateActive(
        record.metadata.sourceSessionId,
        user.id,
        user.authSessionVersion ?? 0,
      ))
    ) {
      throw fail();
    }
  }

  private async getValidHostedPasskeyAccountAccessRecord(actionToken: string, browserAccess?: string) {
    const record = await this.getValidOpaqueTokenRecord(actionToken, 'self_service_verification_challenge');
    const action = record.metadata?.requestedAction;
    if (
      record.metadata?.provider !== 'passkey' ||
      !record.metadata.sourceClientId ||
      (record.metadata?.sourceClientId !== 'gaia-winui' &&
        !this.isHostedNativeRequest({
          clientId: record.metadata?.sourceClientId,
          redirectUri: record.metadata?.redirectUri,
        })) ||
      !record.metadata?.sourceSessionId ||
      !record.metadata?.redirectUri ||
      ![
        'passkey_enrollment',
        'identity_linking',
        'account_email_change',
        'totp_disable',
        'totp_recovery_codes_regeneration',
      ].includes(action ?? '')
    ) {
      throw new AppError(400, 'Invalid or expired Account Access action.', {
        code: 'invalid_account_access_action',
      });
    }
    await this.verifyHostedBrowser(record, browserAccess);
    this.validateRedirectAccountAccessReturnTarget(record.metadata.sourceClientId, record.metadata.redirectUri);
    return record;
  }

  private async getValidExternalClaimRecord(claimToken: string) {
    return await this.getValidOpaqueTokenRecord(claimToken, 'identity_claim');
  }

  private async getValidExternalUnlinkRecord(unlinkToken: string) {
    return await this.getValidOpaqueTokenRecord(unlinkToken, 'identity_unlink');
  }

  private async getValidOpaqueTokenRecord(token: string, type: Parameters<AuthTokenAppService['findByTokenHash']>[1]) {
    const record = await this.authTokenAppService.findByTokenHash(this.hashOpaqueToken(token), type);

    if (!record || record.usedAt || record.revokedAt || record.expiresAt < new Date()) {
      throw new Error(`Invalid or expired ${type.replaceAll('_', ' ')}`);
    }

    return record;
  }

  private requireTokenUserId(record: { userId: string | null }): string {
    if (!record.userId) {
      throw new Error('Token is not associated with a user');
    }

    return record.userId;
  }

  private hashOpaqueToken(token: string): Buffer {
    const secret = this.configService.getString('auth.identityLinkTokenHmacKey');
    return crypto.createHmac('sha256', secret).update(token).digest();
  }

  private createOpaqueToken(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  private buildTokenExpiry(ttlMinutes: number): Date {
    return new Date(Date.now() + ttlMinutes * 60 * 1000);
  }

  private async revokeActiveTokens(
    userId: string,
    type: Parameters<AuthTokenAppService['findActiveByUserId']>[1],
    predicate?: (token: Awaited<ReturnType<AuthTokenAppService['findActiveByUserId']>>[number]) => boolean,
  ): Promise<void> {
    const tokens = await this.authTokenAppService.findActiveByUserId(userId, type);
    await Promise.all(tokens.filter((token) => predicate ? predicate(token) : true).map((token) => this.authTokenAppService.markRevoked(token.id)));
  }

  private async getActiveUser(userId: string): Promise<User> {
    const user = await this.getUserByIdOrThrow(userId);
    if (user.status !== 'active') {
      throw new Error('User not found');
    }

    return user;
  }

  private async getUserByIdOrThrow(userId: string): Promise<User> {
    const user = await this.userService.findByUserId(userId);
    if (!user) {
      throw new Error('User not found');
    }

    return user;
  }

  private assertUserCanSignIn(user: User): void {
    if (user.status === 'pending') {
      throw new AppError(403, 'Please confirm your email before signing in.', { code: 'email_confirmation_required' });
    }

    if (user.status === 'pending_deletion' || user.status === 'purged') {
      throw new AppError(403, 'This account is scheduled for deletion or has already been deleted. Use the recovery email if you need to restore access.', {
        code: 'account_pending_deletion',
      });
    }
  }

  private async assertUserAllowedForPasskeyLogin(user: User): Promise<void> {
    if (this.configService.getString('gaiaAccessMode') !== 'restricted') {
      return;
    }

    const candidateEmails = new Set<string>();
    if (user.email) {
      candidateEmails.add(user.email.trim().toLowerCase());
    }

    const identities = await this.userService.getUserIdentities(user.id);
    for (const identity of identities) {
      if (identity.email) {
        candidateEmails.add(identity.email.trim().toLowerCase());
      }
    }

    for (const email of candidateEmails) {
      if (await this.allowedUserAppService.isAllowed(email)) {
        return;
      }
    }

    throw new AppError(401, 'Unauthorized email', { code: 'unauthorized_email' });
  }

  private async shouldRequireTotpForLogin(userId: string, primaryAuthMethod: 'password' | 'federated'): Promise<boolean> {
    if (!this.isTotpEnabled() || !this.configService.getOptionalBoolean('auth.totp.allowForLogin')) {
      return false;
    }

    const authenticator = await this.getActiveTotpAuthenticator(userId);
    if (!authenticator) {
      return false;
    }

    if (primaryAuthMethod === 'password') {
      return this.configService.getOptionalBoolean('auth.totp.requireForLocalLoginWhenEnrolled') ?? false;
    }

    return this.configService.getOptionalBoolean('auth.totp.requireForFederatedLoginWhenEnrolled') ?? false;
  }

  private async getActiveTotpAuthenticator(userId: string): Promise<UserAuthenticator | null> {
    const authenticators = await this.userAuthenticatorRepository.findActiveByUserId(userId);
    return authenticators.find((authenticator) => (
      authenticator.type === 'totp'
      && !authenticator.revokedAt
      && !!authenticator.secretEncrypted
      && !!authenticator.verifiedAt
    )) ?? null;
  }

  private async requireEnrolledTotpAuthenticator(userId: string): Promise<UserAuthenticator> {
    const authenticator = await this.getActiveTotpAuthenticator(userId);
    if (!authenticator) {
      throw new AppError(400, 'Authenticator app verification is not enabled for this account', {
        code: 'totp_not_enrolled',
      });
    }

    return authenticator;
  }

  private async verifyTotpSubmission(
    userId: string,
    authenticator: UserAuthenticator,
    submittedCode: string,
    context: { ip: string; userAgent: string; flow: 'login' | 'step_up' },
  ): Promise<{ method: 'totp' | 'backup_code' }> {
    if (!authenticator.secretEncrypted) {
      throw new AppError(400, 'Authenticator app secret is unavailable', { code: 'invalid_totp_state' });
    }

    await this.assertTotpVerificationAllowed(userId, context.ip, context.userAgent, context.flow);

    const normalized = this.totpService.normalizeCode(submittedCode);
    const secret = this.totpService.decryptSecret(authenticator.secretEncrypted);
    if (this.totpService.verifyCode(secret, normalized)) {
      return { method: 'totp' };
    }

    if (this.areTotpBackupCodesEnabled()) {
      const recoveryCodes = await this.totpRecoveryCodeRepository.findActiveByUserId(userId);
      for (const recoveryCode of recoveryCodes) {
        if (await this.totpService.verifyBackupCode(normalized, recoveryCode.codeHash)) {
          if (await this.totpRecoveryCodeRepository.markUsed(recoveryCode.id)) {
            return { method: 'backup_code' };
          }
        }
      }
    }

    await this.recordTotpFailure(userId, context.ip, context.userAgent, context.flow, 'invalid_totp_code');
    throw new AppError(400, 'Invalid authenticator app code', { code: 'invalid_totp_code' });
  }

  private async assertTotpVerificationAllowed(
    userId: string,
    ip: string,
    userAgent: string,
    flow: 'enrollment' | 'login' | 'step_up',
  ): Promise<void> {
    const maxFailedAttempts = this.getTotpMaxFailedAttempts();
    const lockoutWindowMinutes = this.getTotpLockoutWindowMinutes();

    if (maxFailedAttempts <= 0 || lockoutWindowMinutes <= 0) {
      return;
    }

    const since = new Date(Date.now() - lockoutWindowMinutes * 60 * 1000);
    const recentFailures = await this.securityEventService.countRecent({
      userId,
      types: ['totp_verification_failed'],
      since,
      outcome: 'failure',
    }) ?? 0;

    if (recentFailures < maxFailedAttempts) {
      return;
    }

    await this.securityEventService.record({
      userId,
      eventType: 'totp_verification_blocked',
      severity: 'warning',
      outcome: 'blocked',
      ip,
      userAgent,
      metadata: { flow, maxFailedAttempts, lockoutWindowMinutes, recentFailures },
    });

    throw new AppError(429, 'Too many invalid authenticator app attempts. Please wait before trying again.', {
      code: 'totp_temporarily_locked',
    });
  }

  private async recordTotpFailure(
    userId: string,
    ip: string,
    userAgent: string,
    flow: 'enrollment' | 'login' | 'step_up',
    reason: string,
  ): Promise<void> {
    await this.securityEventService.record({
      userId,
      eventType: 'totp_verification_failed',
      severity: 'warning',
      outcome: 'failure',
      ip,
      userAgent,
      metadata: { flow, reason },
    });
  }

  private async replaceTotpRecoveryCodes(userId: string): Promise<string[]> {
    if (!this.areTotpBackupCodesEnabled()) {
      await this.totpRecoveryCodeRepository.revokeActiveByUserId(userId);
      return [];
    }

    const recoveryCodes = this.totpService.generateBackupCodes(this.getTotpBackupCodeCount());
    const hashedCodes = await Promise.all(recoveryCodes.map((code) => this.totpService.hashBackupCode(code)));

    await this.totpRecoveryCodeRepository.revokeActiveByUserId(userId);
    await this.totpRecoveryCodeRepository.createMany(
      hashedCodes.map((codeHash) => ({
        userId,
        codeHash,
        usedAt: null,
        revokedAt: null,
      })),
    );

    return recoveryCodes;
  }

  private isTotpEnabled(): boolean {
    return this.configService.getOptionalBoolean('auth.totp.enabled') ?? false;
  }

  private areTotpBackupCodesEnabled(): boolean {
    return this.isTotpEnabled() && (this.configService.getOptionalBoolean('auth.totp.backupCodesEnabled') ?? true);
  }

  private getTotpEnrollmentChallengeTtlMinutes(): number {
    return this.configService.getOptionalNumber('auth.totp.enrollmentChallengeTtlMinutes') ?? 10;
  }

  private getTotpLoginChallengeTtlMinutes(): number {
    return this.configService.getOptionalNumber('auth.totp.loginChallengeTtlMinutes') ?? 10;
  }

  private getTotpBackupCodeCount(): number {
    return this.configService.getOptionalNumber('auth.totp.backupCodeCount') ?? 8;
  }

  private getTotpMaxFailedAttempts(): number {
    return this.configService.getOptionalNumber('auth.totp.maxFailedAttempts') ?? 5;
  }

  private getTotpLockoutWindowMinutes(): number {
    return this.configService.getOptionalNumber('auth.totp.lockoutWindowMinutes') ?? 10;
  }

  private getTotpAlgorithm(): 'SHA1' | 'SHA256' | 'SHA512' {
    return this.configService.getOptional<'SHA1' | 'SHA256' | 'SHA512'>('auth.totp.algorithm') ?? 'SHA1';
  }

  private getTotpDigits(): number {
    return this.configService.getOptionalNumber('auth.totp.digits') ?? 6;
  }

  private getTotpPeriodSeconds(): number {
    return this.configService.getOptionalNumber('auth.totp.periodSeconds') ?? 30;
  }

  private assertTotpEnrollmentEnabled(): void {
    if (!this.isTotpEnabled() || !this.configService.getOptionalBoolean('auth.clients.web.totpEnabled')) {
      throw new AppError(403, 'Authenticator app enrollment is not enabled', { code: 'totp_disabled' });
    }
  }

  private assertTotpLoginEnabled(): void {
    if (!this.isTotpEnabled() || !this.configService.getOptionalBoolean('auth.totp.allowForLogin') || !this.configService.getOptionalBoolean('auth.clients.web.totpEnabled')) {
      throw new AppError(403, 'Authenticator app verification is not enabled for sign-in', { code: 'totp_disabled' });
    }
  }

  private assertTotpStepUpEnabled(): void {
    if (!this.isTotpEnabled() || !this.configService.getOptionalBoolean('auth.totp.allowForStepUp') || !this.configService.getOptionalBoolean('auth.clients.web.totpEnabled')) {
      throw new AppError(403, 'Authenticator app verification is not enabled for this action', { code: 'totp_disabled' });
    }
  }

  private assertPasskeyEnrollmentEnabled(): void {
    if (!this.configService.getOptionalBoolean('auth.webauthn.enabled')) {
      throw new Error('Passkey enrollment is not enabled');
    }
  }

  private assertPasskeyLoginEnabled(): void {
    if (!this.configService.getOptionalBoolean('auth.webauthn.enabled')
      || !this.configService.getOptionalBoolean('auth.clients.web.passkeyLoginEnabled')) {
      throw new Error('Passkey sign-in is not enabled');
    }
  }

  private assertPasskeyStepUpEnabled(): void {
    if (!this.configService.getOptionalBoolean('auth.webauthn.enabled')
      || !this.configService.getOptionalBoolean('auth.clients.web.passkeyStepUpEnabled')) {
      throw new Error('Passkey verification is not enabled');
    }
  }

  private assertPasskeyPolicyAllowsAnyUsage(action: 'enrollment' | 'sign-in' | 'verification'): void {
    if (this.getPasskeyAuthenticatorPolicyMode() === 'none') {
      throw new AppError(403, `Passkey ${action} is disabled by authenticator policy`, {
        code: 'passkey_authenticator_policy_disabled',
      });
    }
  }

  private assertPasskeyAuthenticatorAllowed(aaguid: string | undefined, action: 'enrollment' | 'sign-in' | 'verification'): void {
    if (this.isPasskeyAuthenticatorAllowed(aaguid)) {
      return;
    }

    throw new AppError(403, `This passkey authenticator is not allowed for ${action} by policy`, {
      code: 'passkey_authenticator_not_allowed',
    });
  }

  private isPasskeyAuthenticatorAllowed(aaguid: string | undefined): boolean {
    const mode = this.getPasskeyAuthenticatorPolicyMode();
    if (mode === 'all') {
      return true;
    }

    if (mode === 'none') {
      return false;
    }

    const normalized = normalizePasskeyAaguid(aaguid);
    if (!normalized) {
      return false;
    }

    return this.getAllowedPasskeyAaguids().has(normalized);
  }

  private getPasskeyAuthenticatorPolicyMode(): 'all' | 'none' | 'allow' {
    return this.configService.getOptional<'all' | 'none' | 'allow'>('auth.webauthn.authenticatorPolicy.mode') ?? 'all';
  }

  private getAllowedPasskeyAaguids(): Set<string> {
    return new Set(
      (this.configService.getOptionalStringArray('auth.webauthn.authenticatorPolicy.allowedAaguids') ?? [])
        .map((aaguid) => normalizePasskeyAaguid(aaguid))
        .filter((value): value is string => !!value),
    );
  }

  private async toPasskeyAuthenticatorResponse(authenticator: UserAuthenticator): Promise<PasskeyAuthenticatorResponse> {
    const catalogMetadata = await this.passkeyAaguidCatalogService.resolve(authenticator.aaguid);

    return {
      id: authenticator.id,
      type: authenticator.type,
      nickname: authenticator.nickname,
      vendorName: catalogMetadata?.vendorName,
      authenticatorName: catalogMetadata?.authenticatorName,
      providerIcon: catalogMetadata?.providerIcon,
      providerLogoLight: catalogMetadata?.providerLogoLight,
      providerLogoDark: catalogMetadata?.providerLogoDark,
      deviceType: authenticator.deviceType,
      backedUp: authenticator.backedUp,
      transports: authenticator.transports,
      createdAt: authenticator.createdAt.toISOString(),
      lastUsedAt: authenticator.lastUsedAt?.toISOString(),
    };
  }

  private canManageLinkTarget(input: CreateIdentityLinkTokenInput): boolean {
    return input.actorRole === 'owner'
      || input.actorRole === 'admin'
      || input.actorType === 'service';
  }

  private canIssueExternalClaimToken(input: CreateExternalIdentityClaimTokenInput): boolean {
    return input.actorRole === 'owner'
      || input.actorRole === 'admin'
      || input.actorType === 'service';
  }

  private canIssueExternalUnlinkToken(input: CreateExternalIdentityUnlinkTokenInput): boolean {
    return input.actorRole === 'owner'
      || input.actorRole === 'admin'
      || input.actorType === 'service';
  }

  private normalizeExternalClaimProvider(provider: string): string {
    return this.normalizeExternalIdentityProvider(provider);
  }

  private normalizeExternalIdentityProvider(provider: string): string {
    const normalizedProvider = provider.trim().toLowerCase();
    if (!normalizedProvider) {
      throw new Error('Provider is required');
    }

    if (["email", "msentra", "apple", "service"].includes(normalizedProvider)) {
      throw new Error(`Provider ${normalizedProvider} is not supported for external identity claims`);
    }

    return normalizedProvider;
  }
}
