import bcrypt from 'bcrypt';
import { v4 as uuidv4 } from 'uuid';
import { inject, injectable, optional } from 'inversify';
import * as crypto from 'node:crypto';
import { MsEntraUserRegistrationDto } from '../../../../core/application/dtos/users/responses/UserDto.js';
import { EmailService } from '../../../../core/domain/ports/services/EmailService.js';
import { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import { SecurityEventService } from '../../../../core/domain/ports/services/security/SecurityEventService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { UserRegistrationDto } from '../../application/dtos/requests/UserRegistrationDto.js';
import UserTypes from '../../infrastructure/di/types.js';
import { Role, ServicePurpose, User, UserType } from '../models/User.js';
import { AccountAccessRecoveryEffect, AccountAccessRecoveryEffectInput, AccountAccessRecoveryEffectKind, AccountAccessRecoveryRequest, deriveAccountAccessRecoveryStatus } from '../models/AccountAccessRecoveryRequest.js';
import {
  GLOBAL_IDENTITY_NAMESPACE,
  type ProviderIdentityNamespace,
  UserIdentity,
} from '../models/UserIdentity.js';
import { AccountAccessRecoveryRequestRepository } from '../ports/repositories/AccountAccessRecoveryRequestRepository.js';
import { UserRepository } from '../ports/repositories/UserRepository.js';
import { UserAuthenticatorRepository } from '../ports/repositories/UserAuthenticatorRepository.js';
import { UserIdentityRepository } from '../ports/repositories/UserIdentityRepository.js';
import type { EmailAddressReservationRepository } from '../ports/repositories/EmailAddressReservationRepository.js';
import type { EmailAddressReservation } from '../models/EmailAddressReservation.js';
import { issueEmailAddressReservationToken, parseAndHashEmailAddressReservationToken } from './EmailAddressReservationTokens.js';
import { UserCacheService } from '../ports/cache/UserCacheService.js';
import { DuplicateAccountSummary } from '../ports/repositories/UserRepository.js';
import { type IdentityLinkResult, type LinkIdentityInput, ChangePasswordInput, RequestAccountDeletionInput, RequestAccountDeletionResult, ResolveDuplicateAccountInput, SelfServiceActionVerificationInput, UserService } from './UserService.js';
import AuthTypes from '../../../auth/infrastructure/di/types.js';
import { AuthTokenAppService } from '../../../auth/application/services/tokens/AuthTokenAppService.js';
import { TotpRecoveryCodeRepository } from '../../../auth/domain/ports/repositories/TotpRecoveryCodeRepository.js';
import { ConfigService } from '@gaia-framework/config';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { AssurancePolicyService } from '../../../../core/domain/ports/services/assurance/AssurancePolicyService.js';
import { AssuranceEvaluationService } from '../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import { AssuranceAction, AssuranceContext, AssuranceLevel } from '../../../../core/domain/models/Assurance.js';
import { AccountAccessRecoveryStatusResult, RequestAccountAccessRecoveryInput } from './UserService.js';
import NotificationTypes from '../../../notifications/infrastructure/di/types.js';
import { NotificationAppService } from '../../../notifications/application/services/notifications/NotificationAppService.js';
import type { MetricsService } from '../../../../core/domain/ports/metrics/MetricsService.js';
import type { AuthorizationSessionInvalidationPort } from '../../../../shared/application/services/authorization/AuthorizationSessionInvalidationPort.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { DatabaseTransactionContext } from '../../../../shared/persistence/DatabaseUnitOfWork.js';
import { IdentityLinkConflictError } from '../errors/IdentityLinkConflictError.js';
import type { GoogleIntegrationService } from '../../../../shared/integrations/google/GoogleIntegrationService.js';

const FIRST_PARTY_SIGN_IN_PROVIDERS = new Set(['email', 'msentra', 'apple', 'google']);
const SELF_SERVICE_READ_ONLY_PROVIDERS = new Set(['email', 'service']);
const ACCOUNT_DELETION_CONFIRMATION_TEXT = 'DELETE MY ACCOUNT';
const DUPLICATE_ACCOUNT_CONFIRMATION_TEXT = 'DELETE DUPLICATE ACCOUNT';

@injectable()
export class UserServiceImpl implements UserService {
  @inject(SharedTypes.GoogleIntegrationService) @optional()
  private readonly googleIntegrations?: GoogleIntegrationService;
  @inject(CoreTypes.MetricsService) @optional()
  private readonly metricsService?: MetricsService;

  constructor(
    @inject(UserTypes.UserRepository) private readonly userRepository: UserRepository,
    @inject(UserTypes.UserIdentityRepository) private readonly userIdentityRepository: UserIdentityRepository,
    @inject(UserTypes.UserAuthenticatorRepository) private readonly userAuthenticatorRepository: UserAuthenticatorRepository,
    @inject(UserTypes.AccountAccessRecoveryRequestRepository) private readonly accountAccessRecoveryRequestRepository: AccountAccessRecoveryRequestRepository,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.SecurityEventService) private readonly securityEventService: SecurityEventService,
    @inject(CoreTypes.UserCacheService) private readonly userCacheService: UserCacheService,
    @inject(CoreTypes.EmailService) private readonly emailService: EmailService,
    @inject(AuthTypes.AuthTokenAppService) private readonly authTokenAppService: AuthTokenAppService,
    @inject(SharedTypes.AuthorizationSessionInvalidationPort) private readonly authorizationSessionInvalidation: AuthorizationSessionInvalidationPort,
    @inject(AuthTypes.TotpRecoveryCodeRepository) private readonly totpRecoveryCodeRepository: TotpRecoveryCodeRepository,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.AssurancePolicyService) private readonly assurancePolicyService: AssurancePolicyService,
    @inject(CoreTypes.AssuranceEvaluationService) private readonly assuranceEvaluationService: AssuranceEvaluationService,
    @inject(UserTypes.EmailAddressReservationRepository) private readonly emailAddressReservationRepository: EmailAddressReservationRepository,
    @inject(NotificationTypes.NotificationAppService) private readonly notificationAppService: NotificationAppService,
    private readonly compareFn: (data: string | Buffer, encrypted: string) => Promise<boolean> = bcrypt.compare
  ) {}

  async registerUser(dto: UserRegistrationDto, ip: string, userAgent: string): Promise<User> {
    try {
      this.assertEmailDeliveryAvailable();
      const normalizedEmail = this.normalizeEmail(dto.email);
      const now = new Date();
      const ttlMinutes = this.configService.getOptionalNumber('auth.emailChanges.confirmationTtlMinutes') ?? 30;
      const expiresAt = new Date(now.getTime() + ttlMinutes * 60 * 1000);
      const existingIdentity = await this.userIdentityRepository.findByProviderEmail('email', normalizedEmail);
      const existingUser = await this.userRepository.findByEmail(normalizedEmail)
        ?? (existingIdentity ? await this.userRepository.findByUserId(existingIdentity.userId) : null);
      const pending = await this.emailAddressReservationRepository.findActiveByEmail(normalizedEmail, now);
      const conflictingIdentity = await this.findConflictingVerifiedEmailIdentity(normalizedEmail);

      if (existingUser || existingIdentity || conflictingIdentity || pending) {
        const resumed = await this.resumePendingRegistration(existingUser, pending, normalizedEmail, now, expiresAt, ip, userAgent);
        if (resumed) return resumed;
        throw new AppError(409, 'That email address is unavailable.', { code: 'email_unavailable' });
      }

      return await this.createPendingRegistration(dto, normalizedEmail, now, expiresAt, ip, userAgent);
    } catch (error: any) {
      this.loggerService.error('User registration failed', {
        category: error instanceof Error ? error.name : 'unknown_error',
      });
      throw error;
    }
  }

  async registerMsEntraUser(dto: MsEntraUserRegistrationDto): Promise<User> {
    return this.registerOrLinkFirstPartyIdentity(
      'msentra',
      dto.providerUserId,
      dto.email,
      dto.name,
      true,
      dto.providerNamespace,
    );
  }

  async registerAppleUser(providerUserId: string, email?: string | null, name?: string): Promise<User> {
    return this.registerOrLinkFirstPartyIdentity('apple', providerUserId, email, name);
  }

  async registerGoogleUser(
    providerUserId: string,
    email: string,
    name: string | undefined,
    recoveryEmailAuthoritative: boolean,
    _ip?: string,
    _userAgent?: string,
  ): Promise<User> {
    const user = await this.registerOrLinkFirstPartyIdentity(
      'google',
      providerUserId,
      email,
      name,
      recoveryEmailAuthoritative,
    );

    if (!recoveryEmailAuthoritative && this.emailService.isDeliveryEnabled()) {
      const normalizedEmail = this.normalizeEmail(email);
      const identities = await this.userIdentityRepository.findByUserId(user.id);
      let emailIdentity = identities.find(identity => identity.provider === 'email');
      if (!emailIdentity) {
        const identityCreatedAt = new Date();
        emailIdentity = {
          id: uuidv4(),
          userId: user.id,
          provider: 'email',
          providerNamespace: GLOBAL_IDENTITY_NAMESPACE,
          providerUserId: normalizedEmail,
          email: normalizedEmail,
          createdAt: identityCreatedAt,
          updatedAt: identityCreatedAt,
        };
        await this.userIdentityRepository.save(emailIdentity);
        const now = new Date();
        const issued = this.issueEmailConfirmationToken('email_sign_in');
        await this.emailAddressReservationRepository.createOrReplace({
          id: uuidv4(), userId: user.id, purpose: 'email_sign_in', email: normalizedEmail,
          previousEmail: user.email ?? null, expectedUserStateVersion: user.stateVersion ?? 0,
          initiatingSessionId: null, tokenHash: issued.tokenHash, resendCount: 0,
          resendAvailableAt: this.emailReservationResendAvailableAt(now), createdAt: now, updatedAt: now,
          expiresAt: this.emailReservationExpiry(now), status: 'pending',
        });
        await this.emailService.sendConfirmationEmail(normalizedEmail, issued.token);
      }
    }

    return user;
  }

  async addEmailSignInMethod(userId: string, email: string, password: string, _ip: string, _userAgent: string): Promise<UserIdentity> {
    this.assertEmailDeliveryAvailable();
    const user = await this.userRepository.findByUserId(userId);
    if (!user) {
      throw new Error('User not found');
    }

    const normalizedEmail = this.normalizeEmail(email);
    const existingUser = await this.userRepository.findByEmail(normalizedEmail);
    if (existingUser && existingUser.id !== userId) {
      throw new AppError(409, 'That email address is unavailable.', { code: 'email_unavailable' });
    }
    if (await this.findConflictingVerifiedEmailIdentity(normalizedEmail, userId)) {
      throw new AppError(409, 'That email address is unavailable.', { code: 'email_unavailable' });
    }
    const activeReservation = await this.emailAddressReservationRepository.findActiveByEmail(normalizedEmail);
    if (activeReservation && activeReservation.userId !== userId) {
      throw new AppError(409, 'That email address is unavailable.', { code: 'email_unavailable' });
    }

    const identities = await this.userIdentityRepository.findByUserId(userId);
    const existingEmailIdentity = identities.find((identity) => identity.provider === 'email');
    if (existingEmailIdentity?.passwordHash) {
      throw new Error('Email/password sign-in is already enabled for this account');
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const now = new Date();
    const emailIdentity: UserIdentity = {
      id: existingEmailIdentity?.id ?? uuidv4(),
      userId,
      provider: 'email',
      providerNamespace: GLOBAL_IDENTITY_NAMESPACE,
      providerUserId: normalizedEmail,
      email: normalizedEmail,
      passwordHash: hashedPassword,
      createdAt: existingEmailIdentity?.createdAt ?? now,
      updatedAt: now,
    };
    const registration = await this.userRepository.addEmailSignInMethod(user, emailIdentity);
    if (registration.status === 'user_not_found') throw new Error('User not found');
    if (registration.status === 'user_changed') throw new Error('User changed concurrently');
    if (registration.status === 'already_enabled') {
      throw new Error('Email/password sign-in is already enabled for this account');
    }
    if (registration.status === 'email_conflict') {
      throw new AppError(409, 'That email address is unavailable.', { code: 'email_unavailable' });
    }

    const issued = this.issueEmailConfirmationToken('email_sign_in');
    const expiresAt = this.emailReservationExpiry(now);
    await this.emailAddressReservationRepository.createOrReplace({
      id: uuidv4(),
      userId,
      purpose: 'email_sign_in',
      email: normalizedEmail,
      previousEmail: user.email ?? null,
      expectedUserStateVersion: user.stateVersion ?? 0,
      initiatingSessionId: null,
      tokenHash: issued.tokenHash,
      resendCount: 0,
      resendAvailableAt: this.emailReservationResendAvailableAt(now),
      createdAt: now,
      updatedAt: now,
      expiresAt,
      status: 'pending',
    });
    this.loggerService.debug('Email sign-in confirmation token created');
    await this.emailService.sendConfirmationEmail(normalizedEmail, issued.token);

    return registration.identity;
  }

  async updateProfileName(userId: string, name: string): Promise<User> {
    const user = await this.userRepository.findByUserId(userId);
    if (!user) {
      throw new Error('User not found');
    }

    const normalizedName = this.normalizeProfileName(name);
    user.name = normalizedName;
    user.updatedAt = new Date();
    await this.userRepository.save(user);
    return user;
  }

  async confirmEmail(token: string): Promise<void> {
    const parsed = parseAndHashEmailAddressReservationToken(
      token,
      this.configService.getString('auth.emailConfirmationTokenHmacKey'),
    );
    if (!parsed || parsed.purpose === 'account_email_change') throw new Error('Invalid or expired token');
    const result = await this.emailAddressReservationRepository.confirm(parsed.purpose, parsed.tokenHash, new Date());
    if (result.status !== 'confirmed') throw new Error('Invalid or expired token');
    if (result.purpose === 'registration') {
      await this.emailService.sendWelcomeEmail(result.email, result.userName);
    }
  }

  async verifyAccountEmailChange(
    userId: string,
    input: SelfServiceActionVerificationInput,
    ip: string,
    userAgent: string,
  ): Promise<void> {
    await this.assertFreshSelfServiceVerification(
      userId,
      input,
      undefined,
      'change the account email',
      'account_email_change',
      ip,
      userAgent,
    );
  }

  async validateUser(email: string, password: string): Promise<User | null> {
    try {
      const normalizedEmail = this.normalizeEmail(email);
      const identity = await this.userIdentityRepository.findByProviderEmail('email', normalizedEmail);
      if (!identity?.passwordHash || !identity.verifiedAt) {
        return null;
      }

      const user = await this.userRepository.findByUserId(identity.userId);
      if (user && await this.compareFn(password, identity.passwordHash)) {
        return user;
      }

      return null;
    } catch (error) {
      this.loggerService.error('Error validating user:', error);
      throw error;
    }
  }

  async validateUserByEmail(email: string, password: string): Promise<User | null> {
    return this.validateUser(email, password);
  }

  async findByUserId(userId: string): Promise<User | null> {
    return this.userRepository.findByUserId(userId);
  }

  async findByProviderId(provider: any, providerId: any): Promise<User | null> {
    const identity = await this.userIdentityRepository.findByProviderUserId(provider, providerId);
    if (!identity) {
      return null;
    }

    return this.userRepository.findByUserId(identity.userId);
  }

  async findLinkedExternalUser(provider: string, providerUserId: string): Promise<User | null> {
    const identity = await this.userIdentityRepository.findByProviderUserId(provider, providerUserId);
    if (!identity) {
      this.loggerService.info('[UserService] External identity lookup blocked', {
        provider,
        outcome: 'not_linked',
        reason: 'identity_not_found',
      });
      return null;
    }

    const user = await this.userRepository.findByUserId(identity.userId);
    if (!user || user.status !== 'active') {
      this.loggerService.info('[UserService] External identity lookup blocked', {
        provider,
        outcome: 'not_linked',
        reason: user ? 'user_not_active' : 'user_not_found',
      });
      return null;
    }

    const identities = await this.userIdentityRepository.findByUserId(user.id);
    if (this.isClaimableExternalPlaceholder(user, identities, identity.id)) {
      this.loggerService.info('[UserService] External identity lookup blocked', {
        provider,
        outcome: 'not_linked',
        reason: 'claimable_external_placeholder',
      });
      return null;
    }

    this.loggerService.info('[UserService] External identity lookup allowed', {
      provider,
      outcome: 'linked',
      identityCount: identities.length,
    });

    return user;
  }

  async findIdentityByProviderUserId(provider: string, providerUserId: string): Promise<UserIdentity | null> {
    return this.userIdentityRepository.findByProviderUserId(provider, providerUserId);
  }

  async findIdentityByProviderEmail(provider: string, email: string): Promise<UserIdentity | null> {
    return this.userIdentityRepository.findByProviderEmail(provider, this.normalizeEmail(email));
  }

  async getUserAuthenticators(userId: string) {
    return this.userAuthenticatorRepository.findActiveByUserId(userId);
  }

  async updateAuthenticatorNickname(userId: string, authenticatorId: string, nickname?: string): Promise<void> {
    const authenticator = await this.userAuthenticatorRepository.findById(authenticatorId);
    if (!authenticator || authenticator.userId !== userId || authenticator.revokedAt) {
      throw new Error('Authenticator not found');
    }

    authenticator.nickname = this.normalizeAuthenticatorNickname(nickname);
    authenticator.updatedAt = new Date();
    await this.userAuthenticatorRepository.save(authenticator);
  }

  async revokeUserAuthenticator(userId: string, authenticatorId: string, ip?: string, userAgent?: string): Promise<void> {
    const authenticator = await this.userAuthenticatorRepository.findById(authenticatorId);
    if (!authenticator || authenticator.userId !== userId || authenticator.revokedAt) {
      throw new Error('Authenticator not found');
    }

    const revokedAt = new Date();
    await this.userAuthenticatorRepository.revoke(authenticatorId, revokedAt);
    await this.securityEventService.record({
      userId,
      eventType: 'passkey_revoked',
      severity: 'warning',
      outcome: 'success',
      ip: ip ?? null,
      userAgent: userAgent ?? null,
      metadata: { authenticatorId },
    });

    await this.createNotificationBestEffort({
      userId,
      type: 'security.passkey_revoked',
      title: this.buildPasskeyNotificationTitle('Passkey removed', authenticator),
      preview: this.buildPasskeyRemovalPreview(authenticator),
      priority: 'high',
      sourceType: 'authenticator',
      sourceId: authenticatorId,
      metadata: {
        authenticatorId,
        passkeyLabel: this.getPasskeyNotificationLabel(authenticator),
        deviceType: authenticator.deviceType,
      },
    }, 'passkey_revoked');

    const user = await this.userRepository.findByUserId(userId);
    if (user) {
      await this.sendCredentialSecurityEmailBestEffort(
        user,
        'passkey_revoked',
        (email) => this.emailService.sendPasskeyRevokedEmail(email, {
          name: user.name,
          label: this.getPasskeyNotificationLabel(authenticator),
          deviceType: authenticator.deviceType,
        }),
      );
    }
  }

  async findByRole(role: string): Promise<User[] | null> {
    return this.userRepository.findByRole(role);
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.userRepository.findByEmail(this.normalizeEmail(email));
  }

  async updateUser(user: User): Promise<void> {
    user.updatedAt = new Date();
    await this.userRepository.save(user);
  }

  async resolveExternalUser(provider: any, providerId: any, providerUsername: string): Promise<User> {
    return this.userCacheService.getUser(providerId, providerUsername, provider);
  }

  async getUserProviderSummaries(): Promise<Pick<UserIdentity, 'userId' | 'provider'>[]> {
    return this.userIdentityRepository.getUserProviderSummaries();
  }

  async getUserIdentities(userId: string): Promise<UserIdentity[]> {
    return this.userIdentityRepository.findByUserId(userId);
  }

  async unlinkIdentity(userId: string, identityId: string): Promise<void> {
    const identities = await this.userIdentityRepository.findByUserId(userId);
    const identity = identities.find((candidate) => candidate.id === identityId);

    if (!identity) {
      throw new Error('Identity not found');
    }

    if (SELF_SERVICE_READ_ONLY_PROVIDERS.has(identity.provider)) {
      throw new Error(`${identity.provider} identities are managed separately and cannot be unlinked here`);
    }

    if (FIRST_PARTY_SIGN_IN_PROVIDERS.has(identity.provider)) {
      const hasAlternativeSignIn = identities.some((candidate) => candidate.id !== identity.id && this.isUsableFirstPartyIdentity(candidate));
      if (!hasAlternativeSignIn) {
        throw new Error('You must keep at least one first-party sign-in method on your account');
      }
    }

    if (identity.provider === 'msentra' || identity.provider === 'apple' || identity.provider === 'google') {
      const activeVerificationTokens = await this.authTokenAppService.findActiveByUserId(userId, 'self_service_verification');
      await Promise.all(
        activeVerificationTokens
          .filter((token) => token.metadata?.provider === identity.provider)
          .filter((token) => !token.metadata?.providerUserId || token.metadata.providerUserId === identity.providerUserId)
          .map((token) => this.authTokenAppService.markRevoked(token.id))
      );
    }

    await this.userIdentityRepository.delete(identity.id);
  }

  async linkIdentity(
    userId: string,
    identity: LinkIdentityInput,
    transaction?: DatabaseTransactionContext,
  ): Promise<UserIdentity> {
    return (await this.linkIdentityWithOutcome(userId, identity, transaction)).identity;
  }

  async linkIdentityWithOutcome(
    userId: string,
    identity: LinkIdentityInput,
    transaction?: DatabaseTransactionContext,
  ): Promise<IdentityLinkResult> {
    const providerUserId = identity.provider === 'email'
      ? this.normalizeEmail(identity.providerUserId)
      : identity.providerUserId;
    const providerNamespace = identity.providerNamespace ?? GLOBAL_IDENTITY_NAMESPACE;
    if (identity.provider === 'msentra' && providerNamespace === GLOBAL_IDENTITY_NAMESPACE) {
      throw new Error('Microsoft identities require a tenant-qualified namespace.');
    }
    const providerUsername = identity.providerUsername?.trim() || undefined;
    const providerDisplayName = identity.providerDisplayName?.trim() || undefined;
    const normalizedEmail = identity.email ? this.normalizeEmail(identity.email) : undefined;

    const existingByProviderUserId = await this.userIdentityRepository.findByLocator({
      provider: identity.provider,
      providerNamespace,
      providerUserId,
    }, transaction);
    if (existingByProviderUserId && existingByProviderUserId.userId !== userId) {
      throw new IdentityLinkConflictError(identity.provider, 'identity');
    }

    if (normalizedEmail && identity.provider !== 'msentra') {
      const existingByEmail = await this.userIdentityRepository.findByProviderEmail(identity.provider, normalizedEmail, transaction);
      if (existingByEmail && existingByEmail.userId !== userId) {
        throw new IdentityLinkConflictError(identity.provider, 'email');
      }
    }

    const now = new Date();
    const record: UserIdentity = existingByProviderUserId ?? {
      id: uuidv4(),
      userId,
      provider: identity.provider as any,
      providerNamespace,
      providerUserId,
      providerUsername,
      providerDisplayName,
      email: normalizedEmail,
      passwordHash: identity.passwordHash,
      verifiedAt: identity.verifiedAt,
      createdAt: now,
      updatedAt: now,
    };

    record.userId = userId;
    record.provider = identity.provider as any;
    record.providerNamespace = providerNamespace;
    record.providerUserId = providerUserId;
    record.providerUsername = providerUsername ?? record.providerUsername;
    record.providerDisplayName = providerDisplayName ?? record.providerDisplayName;
    record.email = normalizedEmail;
    if (typeof identity.passwordHash !== 'undefined') {
      record.passwordHash = identity.passwordHash;
    }
    if (typeof identity.verifiedAt !== 'undefined') {
      record.verifiedAt = identity.verifiedAt;
    }
    record.updatedAt = now;

    await this.userIdentityRepository.save(record, transaction);
    return { identity: record, outcome: existingByProviderUserId ? 'already_linked' : 'linked' };
  }

  async claimExternalIdentity(userId: string, identity: {
    provider: string;
    providerUserId: string;
    providerUsername?: string;
    providerDisplayName?: string;
    email?: string;
    verifiedAt?: Date;
  }): Promise<UserIdentity> {
    const targetUser = await this.userRepository.findByUserId(userId);
    if (!targetUser) {
      throw new Error('User not found');
    }

    let sourceUser: User | null = null;
    let sourceIdentities: UserIdentity[] = [];

    const normalizedProviderUserId = identity.provider === 'email'
      ? this.normalizeEmail(identity.providerUserId)
      : identity.providerUserId;
    const providerUsername = identity.providerUsername?.trim() || undefined;
    const providerDisplayName = identity.providerDisplayName?.trim() || undefined;
    const normalizedEmail = identity.email ? this.normalizeEmail(identity.email) : undefined;

    let existingIdentity = await this.userIdentityRepository.findByProviderUserId(identity.provider, normalizedProviderUserId);
    if (!existingIdentity) {
      try {
        const linkedIdentity = await this.linkIdentity(userId, {
          provider: identity.provider,
          providerUserId: normalizedProviderUserId,
          providerUsername,
          providerDisplayName,
          email: normalizedEmail,
          verifiedAt: identity.verifiedAt,
        });

        await this.userCacheService.setUser(`${identity.provider}:${normalizedProviderUserId}`, targetUser);
        return linkedIdentity;
      } catch (error) {
        if (!this.isProviderUserIdUniqueViolation(error)) {
          throw error;
        }

        existingIdentity = await this.userIdentityRepository.findByProviderUserId(identity.provider, normalizedProviderUserId);
        if (!existingIdentity) {
          throw error;
        }
      }
    }

    if (existingIdentity.userId !== userId) {
      sourceUser = await this.userRepository.findByUserId(existingIdentity.userId);
      sourceIdentities = await this.userIdentityRepository.findByUserId(existingIdentity.userId);

      if (!sourceUser || !this.isClaimableExternalPlaceholder(sourceUser, sourceIdentities, existingIdentity.id)) {
        throw new IdentityLinkConflictError(identity.provider, 'identity');
      }

    }

    if (normalizedEmail) {
      const existingByEmail = await this.userIdentityRepository.findByProviderEmail(identity.provider, normalizedEmail);
      if (existingByEmail && existingByEmail.id !== existingIdentity.id && existingByEmail.userId !== userId) {
        throw new IdentityLinkConflictError(identity.provider, 'email');
      }
    }

    existingIdentity.userId = userId;
    existingIdentity.providerUsername = providerUsername ?? existingIdentity.providerUsername;
    existingIdentity.providerDisplayName = providerDisplayName ?? existingIdentity.providerDisplayName;
    existingIdentity.email = normalizedEmail;
    if (typeof identity.verifiedAt !== 'undefined') {
      existingIdentity.verifiedAt = identity.verifiedAt;
    }
    existingIdentity.updatedAt = new Date();

    if (sourceUser) {
      const transferred = await this.userIdentityRepository.transferOwnership(existingIdentity, sourceUser.id);
      if (!transferred) {
        const winner = await this.userIdentityRepository.findById(existingIdentity.id);
        if (winner?.userId !== userId) {
          throw new Error(`${identity.provider} identity was claimed concurrently by another user`);
        }
        existingIdentity = winner;
      } else {
        existingIdentity = transferred;
      }
    } else {
      await this.userIdentityRepository.save(existingIdentity);
    }
    await this.userCacheService.setUser(`${identity.provider}:${normalizedProviderUserId}`, targetUser);

    if (sourceUser) {
      await this.cleanupClaimedPlaceholderUserIfSafe(sourceUser, sourceIdentities, existingIdentity, identity.provider);
    }

    return existingIdentity;
  }

  async updateUserRole(userId: string, role: string): Promise<void> {
    const user = await this.userRepository.findByUserId(userId);
    if (!user) {
      throw new Error('User not found');
    }

    const validRoles = ['user', 'admin', 'owner'];
    if (!validRoles.includes(role)) {
      throw new Error('Invalid role type');
    }

    user.role = role as Role;
    user.updatedAt = new Date();
    await this.userRepository.save(user);
  }

  async getUsers(): Promise<User[]> {
    return this.userRepository.getUsers();
  }

  async getActiveBotServiceUserIds(): Promise<string[]> {
    return this.userRepository.getActiveBotServiceUserIds();
  }

  async createUser(
    options: {
      email?: string;
      name: string;
      provider: string;
      role: string;
      createdBy: string;
      type: UserType;
      servicePurpose?: ServicePurpose;
    },
    _ip?: string,
    _userAgent?: string
  ): Promise<User> {
    const normalizedEmail = options.email ? this.normalizeEmail(options.email) : undefined;
    if (normalizedEmail && options.provider !== 'service') {
      this.assertEmailDeliveryAvailable();
    }
    const newUser: User = {
      id: uuidv4(),
      email: options.provider === 'service' ? normalizedEmail : undefined,
      name: options.name,
      status: options.provider === 'service' ? 'active' : 'pending',
      createdAt: new Date(),
      updatedAt: new Date(),
      role: options.role as Role,
      createdBy: options.createdBy,
      type: options.type,
      servicePurpose: options.type === 'service' ? options.servicePurpose ?? 'general' : null,
    };

    const identity = this.createInitialUserIdentity(newUser, options.provider, normalizedEmail);
    if (identity) {
      const registration = await this.userRepository.registerFirstPartyUser(newUser, identity);
      if (registration.status !== 'created') {
        throw new Error('User already exists');
      }
    } else {
      await this.userRepository.save(newUser);
    }

    if (normalizedEmail && options.provider !== 'service') {
      try {
        const now = new Date();
        const issued = this.issueEmailConfirmationToken('registration');
        await this.emailAddressReservationRepository.createOrReplace({
          id: uuidv4(), userId: newUser.id, purpose: 'registration', email: normalizedEmail,
          previousEmail: null, expectedUserStateVersion: newUser.stateVersion ?? 0,
          initiatingSessionId: null, tokenHash: issued.tokenHash, resendCount: 0,
          resendAvailableAt: this.emailReservationResendAvailableAt(now), createdAt: now, updatedAt: now,
          expiresAt: this.emailReservationExpiry(now), status: 'pending',
        });
        this.loggerService.debug('Email confirmation token created');

        await this.emailService.sendConfirmationEmail(normalizedEmail, issued.token);
        this.loggerService.info('Email confirmation sent');
      } catch (error) {
        await this.userRepository.deleteUser(newUser.id);
        throw error;
      }
    }
    return newUser;
  }

  private async resumePendingRegistration(
    existingUser: User | null,
    pending: EmailAddressReservation | null,
    normalizedEmail: string,
    now: Date,
    expiresAt: Date,
    _ip: string,
    _userAgent: string,
  ): Promise<User | null> {
    if (existingUser?.status !== 'pending') return null;
    const identities = await this.userIdentityRepository.findByUserId(existingUser.id);
    const emailIdentity = identities.find(identity => identity.provider === 'email' && identity.email === normalizedEmail);
    if (!emailIdentity || emailIdentity.verifiedAt) return null;

    if (pending && pending.userId !== existingUser.id) {
      throw new Error('User already exists');
    }

    const issued = this.issueEmailConfirmationToken('registration');
    await this.emailAddressReservationRepository.createOrReplace({
      id: uuidv4(),
      userId: existingUser.id,
      purpose: 'registration',
      email: normalizedEmail,
      previousEmail: null,
      expectedUserStateVersion: existingUser.stateVersion ?? 0,
      initiatingSessionId: null,
      tokenHash: issued.tokenHash,
      resendCount: pending ? pending.resendCount + 1 : 0,
      resendAvailableAt: this.emailReservationResendAvailableAt(now),
      createdAt: now,
      updatedAt: now,
      expiresAt,
      status: 'pending',
    });
    await this.emailService.sendConfirmationEmail(normalizedEmail, issued.token);
    this.loggerService.info('Resent confirmation for a pending user');
    return existingUser;
  }

  private async createPendingRegistration(
    dto: UserRegistrationDto,
    normalizedEmail: string,
    now: Date,
    expiresAt: Date,
    _ip: string,
    _userAgent: string,
  ): Promise<User> {
    const newUser: User = {
      id: uuidv4(),
      email: undefined,
      name: dto.name,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      role: 'user',
      type: 'user',
      deletionRequestedAt: null,
      deletionScheduledForAt: null,
      purgedAt: null,
    };
    const emailIdentity: UserIdentity = {
      id: uuidv4(),
      userId: newUser.id,
      provider: 'email',
      providerNamespace: GLOBAL_IDENTITY_NAMESPACE,
      providerUserId: normalizedEmail,
      email: normalizedEmail,
      passwordHash: await bcrypt.hash(dto.password, 10),
      createdAt: now,
      updatedAt: now,
    };
    const registration = await this.userRepository.registerFirstPartyUser(newUser, emailIdentity);
    if (registration.status !== 'created') throw new Error('User already exists');

    const issued = this.issueEmailConfirmationToken('registration');
    await this.emailAddressReservationRepository.createOrReplace({
      id: uuidv4(),
      userId: newUser.id,
      purpose: 'registration',
      email: normalizedEmail,
      previousEmail: null,
      expectedUserStateVersion: newUser.stateVersion ?? 0,
      initiatingSessionId: null,
      tokenHash: issued.tokenHash,
      resendCount: 0,
      resendAvailableAt: this.emailReservationResendAvailableAt(now),
      createdAt: now,
      updatedAt: now,
      expiresAt,
      status: 'pending',
    });
    await this.emailService.sendConfirmationEmail(normalizedEmail, issued.token);
    this.loggerService.info('Email confirmation sent');
    return newUser;
  }

  private issueEmailConfirmationToken(purpose: 'registration' | 'email_sign_in') {
    return issueEmailAddressReservationToken(
      purpose,
      this.configService.getString('auth.emailConfirmationTokenHmacKey'),
    );
  }

  private assertEmailDeliveryAvailable(): void {
    if (!this.emailService.isDeliveryEnabled()) {
      throw new AppError(503, 'Outbound email delivery is unavailable on this deployment.', {
        code: 'delivery_unavailable',
      });
    }
  }

  private emailReservationExpiry(now: Date): Date {
    const ttlMinutes = this.configService.getOptionalNumber('auth.emailChanges.confirmationTtlMinutes')
      ?? 30;
    return new Date(now.getTime() + ttlMinutes * 60_000);
  }

  private emailReservationResendAvailableAt(now: Date): Date {
    const cooldownSeconds = this.configService.getOptionalNumber('auth.emailChanges.resendCooldownSeconds') ?? 60;
    return new Date(now.getTime() + cooldownSeconds * 1_000);
  }

  private createInitialUserIdentity(user: User, provider: string, emailOverride?: string): UserIdentity | null {
    const now = new Date();
    if (provider === 'service') {
      return {
        id: uuidv4(),
        userId: user.id,
        provider: 'service',
        providerNamespace: GLOBAL_IDENTITY_NAMESPACE,
        providerUserId: user.id,
        providerUsername: user.name,
        providerDisplayName: user.name,
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
      };
    }
    const identityEmail = emailOverride ?? user.email;
    if (!identityEmail) return null;
    return {
      id: uuidv4(),
      userId: user.id,
      provider: 'email',
      providerNamespace: GLOBAL_IDENTITY_NAMESPACE,
      providerUserId: identityEmail,
      email: identityEmail,
      createdAt: now,
      updatedAt: now,
    };
  }

  async deleteUser(userId: string): Promise<void> {
    const user = await this.userRepository.findByUserId(userId);

    if (!user) {
      throw new Error('User not found');
    }

    await this.purgeUserWithIntegrations(userId);
  }

  async requestAccountDeletion(userId: string, input: RequestAccountDeletionInput, ip: string, userAgent: string): Promise<RequestAccountDeletionResult> {
    const user = await this.userRepository.findByUserId(userId);
    if (!user) {
      throw new Error('User not found');
    }

    if (user.role === 'owner') {
      throw new Error('Owner accounts cannot self-delete through the account settings flow');
    }

    if (user.status === 'pending_deletion') {
      throw new Error('Account deletion is already scheduled');
    }

    if (user.status !== 'active') {
      throw new Error('Only active accounts can be scheduled for deletion');
    }

    this.assertEmailDeliveryAvailable();
    await this.assertFreshSelfServiceVerification(userId, input, ACCOUNT_DELETION_CONFIRMATION_TEXT, 'delete this account', 'account_deletion', ip, userAgent);

    const recoveryWindowHours = this.configService.getOptionalNumber('auth.accountDeletion.recoveryWindowHours') ?? 24 * 7;
    const now = new Date();
    const scheduledFor = new Date(now.getTime() + recoveryWindowHours * 60 * 60 * 1000);
    const recoveryToken = await this.generateAccountRecoveryToken(user, scheduledFor, ip, userAgent);

    user.status = 'pending_deletion';
    user.deletionRequestedAt = now;
    user.deletionScheduledForAt = scheduledFor;
    user.updatedAt = now;
    await this.userRepository.save(user);

    await this.revokeUserSessions(user.id);

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'account_deletion_requested',
      severity: 'warning',
      outcome: 'success',
      ip,
      userAgent,
      metadata: { scheduledFor: scheduledFor.toISOString() },
    });

    if (user.email) {
      this.loggerService.info('Sending account deletion recovery email', {
        scheduledFor: scheduledFor.toISOString(),
      });
      try {
        await this.emailService.sendAccountDeletionScheduledEmail(user.email, recoveryToken, scheduledFor, user.name);
        this.loggerService.info('Account deletion recovery email sent', {
          scheduledFor: scheduledFor.toISOString(),
        });
      } catch (error) {
        this.loggerService.warn('Account deletion recovery email failed', {
          category: error instanceof Error ? error.name : 'unknown_error',
        });
      }
    }

    return { scheduledFor };
  }

  async requestAccountAccessRecovery(input: RequestAccountAccessRecoveryInput, ip: string, userAgent: string): Promise<void> {
    this.assertEmailDeliveryAvailable();
    const normalizedEmail = this.normalizeEmail(input.email);
    const user = await this.userRepository.findByEmail(normalizedEmail);

    await this.securityEventService.record({
      userId: user?.id ?? null,
      eventType: 'account_access_recovery_requested',
      severity: 'warning',
      outcome: 'success',
      ip,
      userAgent,
      metadata: { recoveryType: input.recoveryType },
    });

    if (!user || !user.email || user.status !== 'active') {
      return;
    }

    const existingRequests = await this.getActiveAccountAccessRecoveryRequests(user.id, ip, userAgent);
    const lockedRequest = existingRequests.find((request) => this.isAccountAccessRecoveryLocked(request));
    if (lockedRequest) {
      await this.recordAccountAccessRecoveryBlockedByLock(lockedRequest, 'request', ip, userAgent);
      return;
    }

    const resendCooldownMinutes = this.configService.getOptionalNumber('auth.accountAccessRecovery.resendCooldownMinutes') ?? 15;
    const now = new Date();
    const recentRequest = existingRequests.find((request) => (now.getTime() - request.createdAt.getTime()) < resendCooldownMinutes * 60 * 1000);
    if (recentRequest) {
      await this.securityEventService.record({
        userId: user.id,
        eventType: 'account_access_recovery_request_suppressed',
        severity: 'warning',
        outcome: 'blocked',
        ip,
        userAgent,
        metadata: { recoveryType: input.recoveryType, cooldownMinutes: resendCooldownMinutes },
      });
      await this.maybeLockAccountAccessRecoveryRequest(recentRequest, 'blocked_attempts', ip, userAgent, now);
      return;
    }

    for (const request of existingRequests) {
      request.canceledAt = now;
      request.updatedAt = now;
      await this.persistAccountAccessRecoveryRequest(request);
    }
    await this.revokeAccountAccessRecoveryTokens(user.id);

    const requiresAdminApproval = this.requiresPrivilegedRecoveryApproval(user.role);
    const delayMinutes = requiresAdminApproval
      ? (this.configService.getOptionalNumber('auth.accountAccessRecovery.privilegedRecoveryDelayMinutes') ?? 240)
      : (this.configService.getOptionalNumber('auth.accountAccessRecovery.userRecoveryDelayMinutes') ?? 60);
    const ttlHours = this.configService.getOptionalNumber('auth.accountAccessRecovery.tokenTtlHours') ?? 72;
    const requestId = uuidv4();
    await this.accountAccessRecoveryRequestRepository.create({
      id: requestId,
      userId: user.id,
      email: normalizedEmail,
      recoveryType: input.recoveryType,
      requiresAdminApproval,
      requestedIp: ip,
      requestedUserAgent: userAgent,
      availableAt: new Date(now.getTime() + delayMinutes * 60 * 1000),
      expiresAt: new Date(now.getTime() + ttlHours * 60 * 60 * 1000),
      emailVerifiedAt: null,
      approvedAt: null,
      approvedByUserId: null,
      rejectedAt: null,
      rejectedByUserId: null,
      rejectionReason: null,
      canceledAt: null,
      canceledByUserId: null,
      lockedAt: null,
      lockedUntil: null,
      lockReason: null,
      completedAt: null,
      completedByIp: null,
      completedUserAgent: null,
      stateVersion: 0,
      operationToken: null,
      operationExpiresAt: null,
    }, this.createAccountAccessRecoveryEffects(requestId, 0, ['requested_email'], { ip, userAgent }));

    await this.processRecoveryEffectsAfterCommit();
  }

  async getAccountAccessRecoveryStatus(token: string, ip: string, userAgent: string): Promise<AccountAccessRecoveryStatusResult> {
    const request = await this.resolveAccountAccessRecoveryRequestFromToken(token, ip, userAgent);
    const now = new Date();
    let replacementToken: string | null = null;

    await this.releaseExpiredAccountAccessRecoveryLockIfNeeded(request, ip, userAgent, now);

    if (!request.emailVerifiedAt) {
      request.emailVerifiedAt = now;
      request.updatedAt = now;
      await this.persistAccountAccessRecoveryRequest(
        request,
        ['email_verified_security'],
        { ip, userAgent },
      );

      // Replace the original emailed token with a continuation token after first verification.
      replacementToken = await this.issueAccountAccessRecoveryToken(request, ip, userAgent);
      await this.processRecoveryEffectsAfterCommit();
    }

    return this.toAccountAccessRecoveryStatusResult(request, now, replacementToken);
  }

  async completeAccountAccessRecovery(token: string, newPassword: string, ip: string, userAgent: string): Promise<void> {
    const request = await this.resolveAccountAccessRecoveryRequestFromToken(token, ip, userAgent);
    const now = new Date();
    await this.releaseExpiredAccountAccessRecoveryLockIfNeeded(request, ip, userAgent, now);
    const status = deriveAccountAccessRecoveryStatus(request, now);

    if (!request.emailVerifiedAt) {
      request.emailVerifiedAt = now;
      await this.persistAccountAccessRecoveryRequest(
        request,
        ['email_verified_security'],
        { ip, userAgent },
      );
    }

    if (status === 'temporarily_locked') {
      await this.recordAccountAccessRecoveryBlockedByLock(request, 'complete', ip, userAgent);
      throw new Error('Recovery is temporarily locked due to repeated failed or blocked attempts. Refresh the status page and try again later.');
    }

    if (status !== 'ready' && deriveAccountAccessRecoveryStatus(request, now) !== 'ready') {
      await this.recordAccountAccessRecoveryFailureAndMaybeNotify(request, 'request_not_ready', ip, userAgent);
      throw new Error('This recovery request is not ready to complete');
    }

    const user = await this.userRepository.findByUserId(request.userId);
    if (!user || user.status !== 'active') {
      await this.recordAccountAccessRecoveryFailureAndMaybeNotify(request, 'user_not_found', ip, userAgent);
      throw new Error('User not found');
    }

    const operationToken = uuidv4();
    const claimed = await this.accountAccessRecoveryRequestRepository.claimOperation(
      request.id,
      request.stateVersion,
      operationToken,
      new Date(now.getTime() + 2 * 60 * 1000),
      now,
    );
    if (!claimed) {
      throw new Error('This recovery request changed while completion was starting');
    }

    const normalizedEmail = user.email ? this.normalizeEmail(user.email) : request.email;
    const passwordHash = await bcrypt.hash(newPassword, 10);
    const completed = await this.accountAccessRecoveryRequestRepository.completeRecovery({
      requestId: request.id,
      expectedVersion: claimed.stateVersion,
      operationToken,
      userId: user.id,
      normalizedEmail,
      passwordHash,
      completedAt: now,
      completedByIp: ip,
      completedUserAgent: userAgent,
      effects: this.createAccountAccessRecoveryEffects(
        request.id,
        claimed.stateVersion + 1,
        ['completed_security', 'completed_email'],
        { ip, userAgent },
      ),
    });
    if (!completed) {
      throw new Error('This recovery request changed before completion could commit');
    }
    Object.assign(request, completed);

    await this.processRecoveryEffectsAfterCommit();
  }

  async cancelAccountAccessRecovery(token: string, ip: string, userAgent: string): Promise<void> {
    const request = await this.resolveAccountAccessRecoveryRequestFromToken(token, ip, userAgent);
    await this.releaseExpiredAccountAccessRecoveryLockIfNeeded(request, ip, userAgent);
    const status = deriveAccountAccessRecoveryStatus(request);
    if (status === 'completed' || status === 'rejected' || status === 'canceled' || status === 'expired') {
      throw new Error('This recovery request can no longer be canceled');
    }

    const now = new Date();
    request.canceledAt = now;
    request.updatedAt = now;
    await this.persistAccountAccessRecoveryRequest(
      request,
      ['canceled_revoke_tokens', 'canceled_security'],
      { ip, userAgent },
    );
    await this.processRecoveryEffectsAfterCommit();
  }

  async listPendingAccountAccessRecoveryApprovals(_actorUserId: string): Promise<AccountAccessRecoveryStatusResult[]> {
    const limit = this.configService.getOptionalNumber('auth.accountAccessRecovery.approvalListLimit') ?? 100;
    const now = new Date();
    const requests = await this.accountAccessRecoveryRequestRepository.listPendingPrivilegedApproval(now, limit);
    return requests.map((request) => this.toAccountAccessRecoveryStatusResult(request, now));
  }

  async approveAccountAccessRecoveryRequest(requestId: string, actorUserId: string, ip: string, userAgent: string): Promise<void> {
    const request = await this.accountAccessRecoveryRequestRepository.findById(requestId);
    if (!request) {
      throw new Error('Recovery request not found');
    }

    await this.releaseExpiredAccountAccessRecoveryLockIfNeeded(request, ip, userAgent);

    if (deriveAccountAccessRecoveryStatus(request) !== 'pending_admin_approval') {
      throw new Error('Recovery request is not awaiting approval');
    }

    const now = new Date();
    request.approvedAt = now;
    request.approvedByUserId = actorUserId;
    request.updatedAt = now;
    await this.persistAccountAccessRecoveryRequest(
      request,
      ['approved_security', 'approved_email', 'approved_notification'],
      { ip, userAgent, actorUserId },
    );
    await this.processRecoveryEffectsAfterCommit();
  }

  async rejectAccountAccessRecoveryRequest(requestId: string, actorUserId: string, reason: string | undefined, ip: string, userAgent: string): Promise<void> {
    const request = await this.accountAccessRecoveryRequestRepository.findById(requestId);
    if (!request) {
      throw new Error('Recovery request not found');
    }

    await this.releaseExpiredAccountAccessRecoveryLockIfNeeded(request, ip, userAgent);

    const status = deriveAccountAccessRecoveryStatus(request);
    if (status === 'completed' || status === 'canceled' || status === 'rejected' || status === 'expired') {
      throw new Error('Recovery request can no longer be rejected');
    }

    const now = new Date();
    request.rejectedAt = now;
    request.rejectedByUserId = actorUserId;
    request.rejectionReason = reason?.trim() || null;
    request.updatedAt = now;
    await this.persistAccountAccessRecoveryRequest(
      request,
      ['rejected_revoke_tokens', 'rejected_security', 'rejected_email', 'rejected_notification'],
      { ip, userAgent, actorUserId },
    );
    await this.processRecoveryEffectsAfterCommit();
  }

  async recoverAccount(token: string, ip: string, userAgent: string): Promise<void> {
    const secret = this.configService.getString('auth.emailConfirmationTokenHmacKey');
    const tokenHash = crypto.createHmac('sha256', secret).update(token).digest();
    const record = await this.authTokenAppService.findAnyByTokenHash(tokenHash, 'account_recovery');

    if (!record) {
      await this.recordRecoveryFailureAndMaybeNotify(undefined, 'unknown_token', ip, userAgent);
      throw new Error('Invalid or expired recovery token');
    }

    if (record.usedAt || record.revokedAt || record.expiresAt < new Date()) {
      await this.recordRecoveryFailureAndMaybeNotify(record, 'inactive_token', ip, userAgent);
      throw new Error('Invalid or expired recovery token');
    }

    const userId = this.requireTokenUserId(record);
    const user = await this.userRepository.findByUserId(userId);
    if (!user) {
      await this.recordRecoveryFailureAndMaybeNotify(record, 'user_not_found', ip, userAgent);
      throw new Error('User not found');
    }

    if (user.status !== 'pending_deletion') {
      await this.recordRecoveryFailureAndMaybeNotify(record, 'invalid_account_state', ip, userAgent);
      throw new Error('This account is not pending deletion');
    }

    await this.authTokenAppService.markUsed(record.id, ip, userAgent);

    user.status = 'active';
    user.deletionRequestedAt = null;
    user.deletionScheduledForAt = null;
    user.purgedAt = null;
    user.updatedAt = new Date();
    await this.userRepository.save(user);
    await this.securityEventService.record({
      userId: user.id,
      eventType: 'account_recovery_succeeded',
      severity: 'info',
      outcome: 'success',
      ip,
      userAgent,
      metadata: { tokenId: record.id },
    });

    const activeRecoveryTokens = await this.authTokenAppService.findActiveByUserId(user.id, 'account_recovery');
    for (const candidate of activeRecoveryTokens) {
      if (candidate.id !== record.id) {
        await this.authTokenAppService.markRevoked(candidate.id);
      }
    }

    if (user.email) {
      await this.emailService.sendAccountRecoveredEmail(user.email, user.name);
    }
  }

  async resendAccountRecoveryEmail(email: string, ip: string, userAgent: string): Promise<void> {
    this.assertEmailDeliveryAvailable();
    const normalizedEmail = this.normalizeEmail(email);
    const user = await this.userRepository.findByEmail(normalizedEmail);

    if (!user || user.status !== 'pending_deletion' || !user.email || !user.deletionScheduledForAt) {
      this.loggerService.info('Ignoring recovery email resend because no account is eligible');
      return;
    }

    const resendCooldownMinutes = this.configService.getOptionalNumber('auth.accountRecovery.resendCooldownMinutes') ?? 15;
    const resendSince = new Date(Date.now() - resendCooldownMinutes * 60 * 1000);
    const recentResends = await this.securityEventService.countRecent({
      userId: user.id,
      types: ['account_recovery_email_resent'],
      since: resendSince,
      outcome: 'success',
    });

    if (recentResends > 0) {
      await this.securityEventService.record({
        userId: user.id,
        eventType: 'account_recovery_email_resend_suppressed',
        severity: 'warning',
        outcome: 'blocked',
        ip,
        userAgent,
        metadata: { cooldownMinutes: resendCooldownMinutes },
      });
      this.loggerService.info('Suppressing recovery email resend because its cooldown is active');
      return;
    }

    const recoveryToken = await this.generateAccountRecoveryToken(user, user.deletionScheduledForAt, ip, userAgent);

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'account_recovery_email_resent',
      severity: 'info',
      outcome: 'success',
      ip,
      userAgent,
      metadata: { scheduledFor: user.deletionScheduledForAt.toISOString() },
    });

    this.loggerService.info('Resending account deletion recovery email', {
      scheduledFor: user.deletionScheduledForAt.toISOString(),
    });
    try {
      await this.emailService.sendAccountDeletionScheduledEmail(user.email, recoveryToken, user.deletionScheduledForAt, user.name);
      this.loggerService.info('Account deletion recovery email resent', {
        scheduledFor: user.deletionScheduledForAt.toISOString(),
      });
    } catch (error) {
      this.loggerService.warn('Account deletion recovery email resend failed', {
        category: error instanceof Error ? error.name : 'unknown_error',
      });
    }
  }

  async getDuplicateAccountSummary(userId: string): Promise<DuplicateAccountSummary> {
    const user = await this.userRepository.findByUserId(userId);
    if (!user) {
      throw new Error('User not found');
    }

    if (user.role === 'owner') {
      throw new Error('Owner accounts cannot use duplicate account resolution');
    }

    if (user.status !== 'active') {
      throw new Error('Only active accounts can use duplicate account resolution');
    }

    return this.userRepository.getDuplicateAccountSummary(userId);
  }

  async resolveDuplicateAccount(
    userId: string,
    input: ResolveDuplicateAccountInput,
    _ip: string,
    _userAgent: string
  ): Promise<{ summary: DuplicateAccountSummary }> {
    const user = await this.userRepository.findByUserId(userId);

    if (!user) {
      throw new Error('User not found');
    }

    if (user.role === 'owner') {
      throw new Error('Owner accounts cannot use duplicate account resolution');
    }

    if (user.status !== 'active') {
      throw new Error('Only active accounts can use duplicate account resolution');
    }

    await this.assertFreshSelfServiceVerification(
      userId,
      input,
      DUPLICATE_ACCOUNT_CONFIRMATION_TEXT,
      'delete this duplicate account',
      'duplicate_resolution',
      _ip,
      _userAgent
    );

    const summary = await this.userRepository.getDuplicateAccountSummary(userId);

    this.loggerService.info('Resolving duplicate account deletion', {
      userId,
      conversations: summary.conversations,
      integrations: summary.integrations,
      apiKeys: summary.apiKeys,
      workspaces: summary.workspaces,
    });

    await this.revokeUserSessions(userId);
    await this.purgeUserWithIntegrations(userId);

    await this.securityEventService.record({
      userId: null,
      eventType: 'duplicate_account_resolved',
      severity: 'critical',
      outcome: 'success',
      ip: _ip,
      userAgent: _userAgent,
      metadata: {
        deletedUserId: userId,
        conversations: summary.conversations,
        integrations: summary.integrations,
        apiKeys: summary.apiKeys,
        workspaces: summary.workspaces,
      },
    });

    this.loggerService.info('Resolved duplicate account deletion', {
      deletedUserId: userId,
    });

    return { summary };
  }

  async updatePassword(userId: string, newPassword: string): Promise<void> {
    const identities = await this.userIdentityRepository.findByUserId(userId);
    const emailIdentity = identities.find((identity) => identity.provider === 'email');
    if (!emailIdentity) {
      throw new Error('Email identity not found');
    }

    emailIdentity.passwordHash = await bcrypt.hash(newPassword, 10);
    emailIdentity.updatedAt = new Date();

    await this.invalidateUserSessions(userId);
    await this.userIdentityRepository.save(emailIdentity);
    this.loggerService.info('Password updated');
  }

  async changePassword(userId: string, input: ChangePasswordInput, ip: string, userAgent: string): Promise<void> {
    const user = await this.getActiveUserOrThrow(userId);
    const identities = await this.userIdentityRepository.findByUserId(user.id);
    const emailIdentity = identities.find((identity) => identity.provider === 'email' && identity.passwordHash);

    if (!emailIdentity?.passwordHash) {
      throw new AppError(400, 'Password change is only available for email/password accounts', {
        code: 'password_change_unavailable',
      });
    }

    const normalizedNewPassword = input.newPassword.trim();
    if (!normalizedNewPassword) {
      throw new AppError(400, 'New password is required', { code: 'invalid_password_change' });
    }

    const sessionAssurance = this.assuranceEvaluationService.evaluate('password_change', {
      userId: user.id,
      authType: input.authType,
      authIssuedAt: input.authIssuedAt,
      sessionLevel: input.sessionLevel,
      satisfiedMethods: input.satisfiedMethods,
      satisfiedLevels: input.satisfiedLevels,
    });

    if (this.assurancePolicyService.isEnabled() && !sessionAssurance.satisfied && sessionAssurance.reason === 'api_key_disallowed') {
      await this.securityEventService.record({
        userId: user.id,
        eventType: 'password_change_failed',
        severity: 'warning',
        outcome: 'failure',
        ip,
        userAgent,
        metadata: { reason: 'api_key_disallowed', role: user.role, userType: user.type },
      });
      throw new AppError(403, 'Password changes require an interactive user session', {
        code: 'assurance_required',
      });
    }

    if (!input.currentPassword) {
      await this.securityEventService.record({
        userId: user.id,
        eventType: 'password_change_failed',
        severity: 'warning',
        outcome: 'failure',
        ip,
        userAgent,
        metadata: { reason: 'missing_current_password', role: user.role, userType: user.type },
      });
      throw new AppError(400, 'Current password is required', { code: 'invalid_password_change' });
    }

    const currentPasswordValid = await this.compareFn(input.currentPassword, emailIdentity.passwordHash);
    if (!currentPasswordValid) {
      await this.securityEventService.record({
        userId: user.id,
        eventType: 'password_change_failed',
        severity: 'warning',
        outcome: 'failure',
        ip,
        userAgent,
        metadata: { reason: 'invalid_current_password', role: user.role, userType: user.type },
      });
      throw new AppError(400, 'Current password is incorrect', { code: 'invalid_password_change' });
    }

    const reusingExistingPassword = await this.compareFn(normalizedNewPassword, emailIdentity.passwordHash);
    if (reusingExistingPassword) {
      await this.securityEventService.record({
        userId: user.id,
        eventType: 'password_change_failed',
        severity: 'warning',
        outcome: 'failure',
        ip,
        userAgent,
        metadata: { reason: 'password_reuse', role: user.role, userType: user.type },
      });
      throw new AppError(400, 'New password must be different from the current password', {
        code: 'invalid_password_change',
      });
    }

    this.ensureSatisfiedAssurance(
      'password_change',
      {
        userId: user.id,
        authType: input.authType,
        authIssuedAt: input.authIssuedAt,
        sessionLevel: input.sessionLevel,
        satisfiedMethods: ['password'],
        satisfiedLevels: ['elevated'],
      },
      'change the account password',
    );

    emailIdentity.passwordHash = await bcrypt.hash(normalizedNewPassword, 10);
    emailIdentity.updatedAt = new Date();

    await this.invalidateUserSessions(user.id, user);
    await this.userIdentityRepository.save(emailIdentity);

    await this.securityEventService.record({
      userId: user.id,
      eventType: 'password_changed',
      severity: 'info',
      outcome: 'success',
      ip,
      userAgent,
      metadata: { method: 'current_password', role: user.role, userType: user.type },
    });

    await this.createNotificationBestEffort({
      userId: user.id,
      type: 'security.password_changed',
      title: 'Password changed',
      preview: 'Your account password was changed successfully.',
      priority: 'high',
      sourceType: 'security_event',
      sourceId: user.id,
      metadata: { method: 'current_password', role: user.role, userType: user.type },
    }, 'password_changed');

    this.loggerService.info('Password changed');
  }

  private async invalidateUserSessions(userId: string, knownUser?: User): Promise<void> {
    const user = knownUser ?? await this.userRepository.findByUserId(userId);
    if (!user) throw new Error('User not found');
    user.authSessionVersion = (user.authSessionVersion ?? 0) + 1;
    user.updatedAt = new Date();
    await this.userRepository.save(user);
    await this.authorizationSessionInvalidation.revokeAllSessionsForUser(userId, 'security_state_changed');
    const activeTokens = await this.authTokenAppService.findActiveByUserId(userId);
    await Promise.all(activeTokens.map(token => this.authTokenAppService.markRevoked(token.id)));
  }

  private async createNotificationBestEffort(
    input: Parameters<NotificationAppService['createNotification']>[0],
    context: string,
  ): Promise<void> {
    try {
      await this.notificationAppService.createNotification(input);
    } catch (error) {
      this.loggerService.warn('[UserServiceImpl] Failed to create notification', {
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
      this.loggerService.warn('[UserServiceImpl] Failed to send credential security email', {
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

    const identities = await this.userIdentityRepository.findByUserId(user.id);
    const emailIdentity = identities.find((identity) => identity.provider === 'email' && identity.email?.trim());
    return emailIdentity?.email?.trim().toLowerCase() ?? null;
  }

  private getPasskeyNotificationLabel(authenticator: { nickname?: string; deviceType?: string }): string {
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

  private buildPasskeyNotificationTitle(baseTitle: string, authenticator: { nickname?: string; deviceType?: string }): string {
    const label = this.getPasskeyNotificationLabel(authenticator);
    return label === 'Passkey' ? baseTitle : `${baseTitle}: ${label}`;
  }

  private buildPasskeyRemovalPreview(authenticator: { nickname?: string; deviceType?: string }): string {
    const label = this.getPasskeyNotificationLabel(authenticator);

    if (authenticator.nickname?.trim()) {
      return `Passkey "${label}" was removed from your account.`;
    }

    if (label === 'Synced passkey' || label === 'Device-bound passkey') {
      return `A ${label.toLowerCase()} was removed from your account.`;
    }

    return 'A passkey was removed from your account.';
  }

  private async getActiveUserOrThrow(userId: string): Promise<User> {
    const user = await this.userRepository.findByUserId(userId);
    if (!user) {
      throw new Error('User not found');
    }

    if (user.status !== 'active') {
      throw new AppError(400, 'Password changes are only available for active users', {
        code: 'password_change_unavailable',
      });
    }

    return user;
  }

  private async registerOrLinkFirstPartyIdentity(
    provider: string,
    providerUserId: string,
    email?: string | null,
    name?: string,
    recoveryEmailAuthoritative = true,
    providerNamespace: ProviderIdentityNamespace = GLOBAL_IDENTITY_NAMESPACE,
  ): Promise<User> {
    const normalizedEmail = email ? this.normalizeEmail(email) : undefined;
    const existingIdentity = await this.userIdentityRepository.findByLocator({ provider, providerNamespace, providerUserId });
    if (existingIdentity) {
      const user = await this.userRepository.findByUserId(existingIdentity.userId);
      if (!user) {
        throw new Error('User not found for existing identity');
      }

      let shouldSave = false;
      if (normalizedEmail && recoveryEmailAuthoritative && !user.email) {
        user.email = normalizedEmail;
        shouldSave = true;
      }
      const normalizedName = this.normalizePersonName(name);
      if (this.shouldAdoptCanonicalName(user.name, normalizedName)) {
        user.name = normalizedName;
        shouldSave = true;
      }
      if (user.status === 'pending_deletion') {
        throw new AppError(403, 'This account is scheduled for deletion. Use the recovery link sent to your email to restore access.', {
          code: 'account_pending_deletion',
        });
      }
      if (user.status !== 'active') {
        user.status = 'active';
        shouldSave = true;
      }
      if (shouldSave) {
        user.updatedAt = new Date();
        await this.userRepository.save(user);
      }

      if (existingIdentity.providerUsername !== normalizedName
        || existingIdentity.providerDisplayName !== normalizedName
        || (normalizedEmail && existingIdentity.email !== normalizedEmail)
        || !existingIdentity.verifiedAt) {
        existingIdentity.providerUsername = normalizedName ?? existingIdentity.providerUsername;
        existingIdentity.providerDisplayName = normalizedName ?? existingIdentity.providerDisplayName;
        existingIdentity.email = normalizedEmail ?? existingIdentity.email;
        existingIdentity.verifiedAt = new Date();
        existingIdentity.updatedAt = new Date();
        await this.userIdentityRepository.save(existingIdentity);
      }

      return user;
    }

    if (!normalizedEmail) {
      throw new Error(
        `${this.getProviderDisplayName(provider)} did not provide an email for a new GAIA account. Sign in with an existing method and link ${this.getProviderDisplayName(provider)} from settings.`
      );
    }

    const existingUser = await this.userRepository.findByEmail(normalizedEmail);
    if (existingUser) {
      throw new Error(
        `A GAIA account with email ${normalizedEmail} already exists. Sign in with that account and link ${this.getProviderDisplayName(provider)} from settings.`
      );
    }

    const existingProviderEmailIdentity = provider === 'msentra'
      ? null
      : await this.userIdentityRepository.findByProviderEmail(provider, normalizedEmail);
    if (existingProviderEmailIdentity) {
      throw new IdentityLinkConflictError(provider, 'email');
    }

    const normalizedName = this.normalizePersonName(name);
    const now = new Date();
    const user: User = {
      id: uuidv4(),
      email: recoveryEmailAuthoritative ? normalizedEmail : undefined,
      name: normalizedName,
      status: 'active',
      createdAt: now,
      updatedAt: now,
      role: 'user',
      type: 'user'
    };
    const registration = await this.userRepository.registerFirstPartyUser(user, {
      id: uuidv4(),
      userId: user.id,
      provider,
      providerNamespace,
      providerUserId,
      providerUsername: normalizedName,
      providerDisplayName: normalizedName,
      email: normalizedEmail,
      verifiedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    if (registration.status === 'email_conflict') {
      throw new Error(
        `A GAIA account with email ${normalizedEmail} already exists. Sign in with that account and link ${this.getProviderDisplayName(provider)} from settings.`
      );
    }
    if (registration.status === 'existing_identity') {
      return this.registerOrLinkFirstPartyIdentity(
        provider,
        providerUserId,
        normalizedEmail,
        name,
        recoveryEmailAuthoritative,
        providerNamespace,
      );
    }

    this.loggerService.info('Federated user registered and activated', { provider });
    await this.emailService.sendWelcomeEmail(normalizedEmail, user.name);

    return user;
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private async findConflictingVerifiedEmailIdentity(email: string, allowedUserId?: string): Promise<UserIdentity | null> {
    for (const provider of FIRST_PARTY_SIGN_IN_PROVIDERS) {
      const identities = await this.userIdentityRepository.findAllByProviderEmail(provider, email);
      const conflict = identities.find(identity => identity.verifiedAt && identity.userId !== allowedUserId);
      if (conflict) return conflict;
    }
    return null;
  }

  private async generateAccountRecoveryToken(user: User, scheduledFor: Date, ip?: string, userAgent?: string): Promise<string> {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const secret = this.configService.getString('auth.emailConfirmationTokenHmacKey');
    const tokenHash = crypto.createHmac('sha256', secret).update(rawToken).digest();

    await this.authTokenAppService.create({
      userId: user.id,
      tokenHash,
      type: 'account_recovery',
      expiresAt: scheduledFor,
      requestedIp: ip,
      requestedUserAgent: userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        scheduledDeletionAt: scheduledFor.toISOString(),
      },
    });

    return rawToken;
  }

  private async issueAccountAccessRecoveryToken(
    request: AccountAccessRecoveryRequest,
    ip?: string,
    userAgent?: string,
    revokeExisting: boolean = true,
  ): Promise<string> {
    if (revokeExisting) {
      await this.revokeAccountAccessRecoveryTokens(request.userId, request.id);
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const secret = this.configService.getString('auth.emailConfirmationTokenHmacKey');
    const tokenHash = crypto.createHmac('sha256', secret).update(rawToken).digest();

    await this.authTokenAppService.create({
      userId: request.userId,
      tokenHash,
      type: 'account_access_recovery',
      expiresAt: request.expiresAt,
      requestedIp: ip,
      requestedUserAgent: userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        recoveryRequestId: request.id,
        scheduledDeletionAt: undefined,
      },
    });

    return rawToken;
  }

  private async resolveAccountAccessRecoveryRequestFromToken(token: string, ip: string, userAgent: string): Promise<AccountAccessRecoveryRequest> {
    const secret = this.configService.getString('auth.emailConfirmationTokenHmacKey');
    const tokenHash = crypto.createHmac('sha256', secret).update(token).digest();
    const record = await this.authTokenAppService.findAnyByTokenHash(tokenHash, 'account_access_recovery');

    if (!record || record.usedAt || record.revokedAt || record.expiresAt < new Date()) {
      await this.recordAccountAccessRecoveryFailureAndMaybeNotify(undefined, 'invalid_or_expired_token', ip, userAgent);
      throw new Error('Invalid or expired recovery token');
    }

    const requestId = record.metadata?.recoveryRequestId;
    if (!requestId) {
      await this.recordAccountAccessRecoveryFailureAndMaybeNotify(undefined, 'missing_request_id', ip, userAgent);
      throw new Error('Invalid recovery token');
    }

    const request = await this.accountAccessRecoveryRequestRepository.findById(requestId);
    if (!request) {
      await this.recordAccountAccessRecoveryFailureAndMaybeNotify(undefined, 'request_not_found', ip, userAgent);
      throw new Error('Recovery request not found');
    }

    return request;
  }

  private async getActiveAccountAccessRecoveryRequests(
    userId: string,
    ip: string,
    userAgent: string,
  ): Promise<AccountAccessRecoveryRequest[]> {
    const requests = await this.accountAccessRecoveryRequestRepository.findActiveByUserId(userId);
    for (const request of requests) {
      await this.releaseExpiredAccountAccessRecoveryLockIfNeeded(request, ip, userAgent);
    }

    return requests;
  }

  private async revokeUserSessions(userId: string): Promise<void> {
    const authTokens = await this.authTokenAppService.findActiveByUserId(userId);
    for (const token of authTokens) {
      if (token.type === 'account_recovery') {
        continue;
      }

      await this.authTokenAppService.markRevoked(token.id);
    }

    await this.authorizationSessionInvalidation.revokeAllSessionsForUser(userId, 'account_access_revoked');
  }

  private async revokeAccountAccessRecoveryTokens(userId: string, requestId?: string): Promise<void> {
    const tokens = await this.authTokenAppService.findActiveByUserId(userId, 'account_access_recovery');
    await Promise.all(tokens
      .filter((token) => !requestId || token.metadata?.recoveryRequestId === requestId)
      .map((token) => this.authTokenAppService.markRevoked(token.id)));
  }

  private async assertFreshSelfServiceVerification(
    userId: string,
    input: {
      currentPassword?: string;
      verificationToken?: string;
      passkeyVerificationToken?: string;
      totpVerificationToken?: string;
      confirmationText?: string;
      authType?: 'apiKey' | 'bearer';
      authIssuedAt?: Date;
      sessionLevel?: AssuranceLevel;
      satisfiedMethods?: string[];
      satisfiedLevels?: AssuranceLevel[];
    },
    expectedConfirmationText: string | undefined,
    actionDescription: string,
    actionType: AssuranceAction,
    ip?: string,
    userAgent?: string,
  ): Promise<void> {
    const assuranceRequirement = this.assurancePolicyService.getRequirement(actionType);

    if (expectedConfirmationText !== undefined && input.confirmationText !== expectedConfirmationText) {
      await this.securityEventService.record({
        userId,
        eventType: 'self_service_verification_failed',
        severity: 'warning',
        outcome: 'failure',
        ip: ip ?? null,
        userAgent: userAgent ?? null,
        metadata: { actionType, reason: 'confirmation_text_mismatch' },
      });
      throw new Error('Confirmation text did not match');
    }

    const sessionAssurance = this.assuranceEvaluationService.evaluate(actionType, {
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
          ip: ip ?? null,
          userAgent: userAgent ?? null,
          metadata: {
            actionType,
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
          ip: ip ?? null,
          userAgent: userAgent ?? null,
          metadata: {
            actionType,
            method: 'session',
            requiredLevel: assuranceRequirement.requiredLevel,
            sessionLevel: sessionAssurance.currentLevel,
          },
        });
        return;
      }

      if (assuranceRequirement.requiredLevel === 'phishing_resistant' && !input.passkeyVerificationToken) {
        await this.securityEventService.record({
          userId,
          eventType: 'self_service_verification_failed',
          severity: 'warning',
          outcome: 'failure',
          ip: ip ?? null,
          userAgent: userAgent ?? null,
          metadata: {
            actionType,
            reason: 'missing_passkey_verification',
            requiredLevel: assuranceRequirement.requiredLevel,
          },
        });
        throw new AppError(403, `Passkey verification is required to ${actionDescription}`, {
          code: 'assurance_required',
        });
      }
    }

    if (input.passkeyVerificationToken) {
      const tokenHash = crypto.createHmac('sha256', this.configService.getString('auth.identityLinkTokenHmacKey'))
        .update(input.passkeyVerificationToken)
        .digest();
      const passkeyVerificationRecord = await this.authTokenAppService.findByTokenHash(tokenHash, 'passkey_step_up_verification');

      if (!passkeyVerificationRecord
        || passkeyVerificationRecord.userId !== userId
        || passkeyVerificationRecord.metadata?.requestedAction !== actionType) {
        await this.securityEventService.record({
          userId,
          eventType: 'self_service_verification_failed',
          severity: 'warning',
          outcome: 'failure',
          ip: ip ?? null,
          userAgent: userAgent ?? null,
          metadata: { actionType, reason: 'invalid_passkey_verification_token' },
        });
        throw new Error(`Fresh passkey verification is required to ${actionDescription}`);
      }

      this.ensureSatisfiedAssurance(
        actionType,
        {
          userId,
          authType: input.authType,
          authIssuedAt: input.authIssuedAt,
          sessionLevel: input.sessionLevel,
          satisfiedMethods: ['passkey'],
          satisfiedLevels: ['phishing_resistant'],
        },
        actionDescription,
      );

      await this.authTokenAppService.markUsed(passkeyVerificationRecord.id, ip, userAgent);
      await this.securityEventService.record({
        userId,
        eventType: 'self_service_verification_succeeded',
        severity: 'info',
        outcome: 'success',
        ip: ip ?? null,
        userAgent: userAgent ?? null,
        metadata: {
          actionType,
          method: 'passkey',
          requiredLevel: assuranceRequirement.requiredLevel,
          authenticatorId: passkeyVerificationRecord.metadata?.authenticatorId,
        },
      });

      return;
    }

    if (input.totpVerificationToken) {
      const tokenHash = crypto.createHmac('sha256', this.configService.getString('auth.identityLinkTokenHmacKey'))
        .update(input.totpVerificationToken)
        .digest();
      const totpVerificationRecord = await this.authTokenAppService.findByTokenHash(tokenHash, 'totp_step_up_verification');

      if (!totpVerificationRecord
        || totpVerificationRecord.userId !== userId
        || totpVerificationRecord.metadata?.requestedAction !== actionType) {
        await this.securityEventService.record({
          userId,
          eventType: 'self_service_verification_failed',
          severity: 'warning',
          outcome: 'failure',
          ip: ip ?? null,
          userAgent: userAgent ?? null,
          metadata: { actionType, reason: 'invalid_totp_verification_token' },
        });
        throw new Error(`Fresh authenticator app verification is required to ${actionDescription}`);
      }

      const verificationMethod = totpVerificationRecord.metadata?.primaryAuthMethod === 'backup_code'
        ? 'backup_code'
        : 'totp';

      this.ensureSatisfiedAssurance(
        actionType,
        {
          userId,
          authType: input.authType,
          authIssuedAt: input.authIssuedAt,
          sessionLevel: input.sessionLevel,
          satisfiedMethods: [verificationMethod],
          satisfiedLevels: ['elevated'],
        },
        actionDescription,
      );

      await this.authTokenAppService.markUsed(totpVerificationRecord.id, ip, userAgent);
      await this.securityEventService.record({
        userId,
        eventType: 'self_service_verification_succeeded',
        severity: 'info',
        outcome: 'success',
        ip: ip ?? null,
        userAgent: userAgent ?? null,
        metadata: {
          actionType,
          method: verificationMethod,
          requiredLevel: assuranceRequirement.requiredLevel,
          authenticatorId: totpVerificationRecord.metadata?.authenticatorId,
        },
      });

      return;
    }

    const identities = await this.userIdentityRepository.findByUserId(userId);
    const emailIdentity = identities.find((identity) => identity.provider === 'email' && identity.passwordHash);
    if (emailIdentity?.passwordHash) {
      if (!input.currentPassword) {
        await this.securityEventService.record({
          userId,
          eventType: 'self_service_verification_failed',
          severity: 'warning',
          outcome: 'failure',
          ip: ip ?? null,
          userAgent: userAgent ?? null,
          metadata: { actionType, reason: 'missing_password' },
        });
        throw new AppError(403, `Current password is required to ${actionDescription}`, {
          code: 'assurance_required',
        });
      }

      const isValidPassword = await this.compareFn(input.currentPassword, emailIdentity.passwordHash);
      if (!isValidPassword) {
        await this.securityEventService.record({
          userId,
          eventType: 'self_service_verification_failed',
          severity: 'warning',
          outcome: 'failure',
          ip: ip ?? null,
          userAgent: userAgent ?? null,
          metadata: { actionType, reason: 'invalid_password' },
        });
        throw new Error('Current password is incorrect');
      }

      this.ensureSatisfiedAssurance(
        actionType,
        {
          userId,
          authType: input.authType,
          authIssuedAt: input.authIssuedAt,
          sessionLevel: input.sessionLevel,
          satisfiedMethods: ['password'],
          satisfiedLevels: ['elevated'],
        },
        actionDescription,
      );

      await this.securityEventService.record({
        userId,
        eventType: 'self_service_verification_succeeded',
        severity: 'info',
        outcome: 'success',
        ip: ip ?? null,
        userAgent: userAgent ?? null,
        metadata: { actionType, method: 'password', requiredLevel: assuranceRequirement.requiredLevel },
      });

      return;
    }

    if (!input.verificationToken) {
      await this.securityEventService.record({
        userId,
        eventType: 'self_service_verification_failed',
        severity: 'warning',
        outcome: 'failure',
        ip: ip ?? null,
        userAgent: userAgent ?? null,
        metadata: { actionType, reason: 'missing_verification_token' },
      });
      throw new AppError(403, `Fresh identity-provider verification is required to ${actionDescription}`, {
        code: 'assurance_required',
      });
    }

    const secret = this.configService.getString('auth.identityLinkTokenHmacKey');
    const tokenHash = crypto.createHmac('sha256', secret).update(input.verificationToken).digest();
    const verificationRecord = await this.authTokenAppService.findByTokenHash(tokenHash, 'self_service_verification');

    if (!verificationRecord || verificationRecord.userId !== userId) {
      await this.securityEventService.record({
        userId,
        eventType: 'self_service_verification_failed',
        severity: 'warning',
        outcome: 'failure',
        ip: ip ?? null,
        userAgent: userAgent ?? null,
        metadata: { actionType, reason: 'invalid_verification_token' },
      });
      throw new Error(`Fresh identity-provider verification is required to ${actionDescription}`);
    }

    const verificationProvider = verificationRecord.metadata?.provider;
    const verificationProviderUserId = verificationRecord.metadata?.providerUserId;
    const hasMatchingIdentity = identities.some(
      (identity) => identity.provider === verificationProvider
        && (!verificationProviderUserId || identity.providerUserId === verificationProviderUserId),
    );

    if (!verificationProvider || !hasMatchingIdentity) {
      await this.securityEventService.record({
        userId,
        eventType: 'self_service_verification_failed',
        severity: 'warning',
        outcome: 'failure',
        ip: ip ?? null,
        userAgent: userAgent ?? null,
        metadata: { actionType, reason: 'verification_identity_unlinked' },
      });
      throw new Error(`Fresh identity-provider verification is required to ${actionDescription}`);
    }

    this.ensureSatisfiedAssurance(
      actionType,
      {
        userId,
        authType: input.authType,
        authIssuedAt: input.authIssuedAt,
        sessionLevel: input.sessionLevel,
        satisfiedMethods: ['federated'],
        satisfiedLevels: ['elevated'],
      },
      actionDescription,
    );

    await this.authTokenAppService.markUsed(verificationRecord.id, ip, userAgent);
    await this.securityEventService.record({
      userId,
      eventType: 'self_service_verification_succeeded',
      severity: 'info',
      outcome: 'success',
      ip: ip ?? null,
      userAgent: userAgent ?? null,
      metadata: {
        actionType,
        method: 'identity_provider',
        provider: verificationProvider,
        providerUserId: verificationProviderUserId,
        requiredLevel: assuranceRequirement.requiredLevel,
      },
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

  private async recordRecoveryFailureAndMaybeNotify(
    record: { id: string; userId: string | null } | undefined,
    reason: string,
    ip: string,
    userAgent: string,
  ): Promise<void> {
    await this.securityEventService.record({
      userId: record?.userId ?? null,
      eventType: 'account_recovery_failed',
      severity: 'warning',
      outcome: 'failure',
      ip,
      userAgent,
      metadata: { reason, tokenId: record?.id ?? null },
    });

    if (!record?.userId) {
      return;
    }

    const windowMinutes = this.configService.getOptionalNumber('auth.accountRecovery.suspiciousFailuresWindowMinutes') ?? 30;
    const threshold = this.configService.getOptionalNumber('auth.accountRecovery.suspiciousFailuresThreshold') ?? 3;
    const since = new Date(Date.now() - windowMinutes * 60 * 1000);
    const recentFailures = await this.securityEventService.countRecent({
      userId: record.userId,
      types: ['account_recovery_failed'],
      since,
      outcome: 'failure',
    });

    if (recentFailures < threshold) {
      return;
    }

    const cooldownMinutes = this.configService.getOptionalNumber('auth.accountRecovery.suspiciousAlertCooldownMinutes') ?? 240;
    const alertSince = new Date(Date.now() - cooldownMinutes * 60 * 1000);
    const priorAlerts = await this.securityEventService.countRecent({
      userId: record.userId,
      types: ['account_recovery_suspicious_alert_sent'],
      since: alertSince,
      outcome: 'alerted',
    });

    if (priorAlerts > 0) {
      return;
    }

    const user = await this.userRepository.findByUserId(record.userId);
    if (user?.email) {
      try {
        await this.emailService.sendSuspiciousRecoveryAttemptEmail(user.email, {
          attemptCount: recentFailures,
          windowMinutes,
          name: user.name,
          occurredAt: new Date(),
        });
      } catch (error) {
        this.loggerService.warn('Suspicious recovery activity email failed', {
          category: error instanceof Error ? error.name : 'unknown_error',
        });
      }
    }

    await this.securityEventService.record({
      userId: record.userId,
      eventType: 'account_recovery_suspicious_alert_sent',
      severity: 'critical',
      outcome: 'alerted',
      ip,
      userAgent,
      metadata: { attemptCount: recentFailures, windowMinutes },
    });
  }

  private async recordAccountAccessRecoveryFailureAndMaybeNotify(
    request: AccountAccessRecoveryRequest | undefined,
    reason: string,
    ip: string,
    userAgent: string,
  ): Promise<void> {
    await this.securityEventService.record({
      userId: request?.userId ?? null,
      eventType: 'account_access_recovery_failed',
      severity: 'warning',
      outcome: 'failure',
      ip,
      userAgent,
      metadata: { reason, requestId: request?.id ?? null },
    });

    if (request) {
      await this.maybeLockAccountAccessRecoveryRequest(request, 'failed_attempts', ip, userAgent);
    }

    if (!request?.userId) {
      return;
    }

    const windowMinutes = this.configService.getOptionalNumber('auth.accountAccessRecovery.suspiciousFailuresWindowMinutes') ?? 30;
    const threshold = this.configService.getOptionalNumber('auth.accountAccessRecovery.suspiciousFailuresThreshold') ?? 3;
    const since = new Date(Date.now() - windowMinutes * 60 * 1000);
    const recentFailures = await this.securityEventService.countRecent({
      userId: request.userId,
      types: ['account_access_recovery_failed'],
      since,
      outcome: 'failure',
    });

    if (recentFailures < threshold) {
      return;
    }

    const cooldownMinutes = this.configService.getOptionalNumber('auth.accountAccessRecovery.suspiciousAlertCooldownMinutes') ?? 240;
    const alertSince = new Date(Date.now() - cooldownMinutes * 60 * 1000);
    const priorAlerts = await this.securityEventService.countRecent({
      userId: request.userId,
      types: ['account_access_recovery_suspicious_alert_sent'],
      since: alertSince,
      outcome: 'alerted',
    });

    if (priorAlerts > 0) {
      return;
    }

    const user = await this.userRepository.findByUserId(request.userId);
    if (user?.email) {
      try {
        await this.emailService.sendSuspiciousRecoveryAttemptEmail(user.email, {
          attemptCount: recentFailures,
          windowMinutes,
          name: user.name,
          occurredAt: new Date(),
        });
      } catch (error) {
        this.loggerService.warn('Suspicious access recovery activity email failed', {
          category: error instanceof Error ? error.name : 'unknown_error',
        });
      }
    }

    await this.securityEventService.record({
      userId: request.userId,
      eventType: 'account_access_recovery_suspicious_alert_sent',
      severity: 'critical',
      outcome: 'alerted',
      ip,
      userAgent,
      metadata: { attemptCount: recentFailures, windowMinutes },
    });
  }

  private isAccountAccessRecoveryLocked(request: AccountAccessRecoveryRequest, now: Date = new Date()): boolean {
    return Boolean(request.lockedUntil && request.lockedUntil > now);
  }

  private async recordAccountAccessRecoveryBlockedByLock(
    request: AccountAccessRecoveryRequest,
    route: 'request' | 'status' | 'complete',
    ip: string,
    userAgent: string,
  ): Promise<void> {
    await this.securityEventService.record({
      userId: request.userId,
      eventType: 'account_access_recovery_blocked_by_lock',
      severity: 'warning',
      outcome: 'blocked',
      ip,
      userAgent,
      metadata: {
        requestId: request.id,
        route,
        lockedUntil: request.lockedUntil?.toISOString() ?? null,
      },
    });
  }

  private async releaseExpiredAccountAccessRecoveryLockIfNeeded(
    request: AccountAccessRecoveryRequest,
    ip: string,
    userAgent: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    if (!request.lockedUntil || request.lockedUntil > now) {
      return false;
    }

    const priorLockedUntil = request.lockedUntil;
    const priorLockReason = request.lockReason;
    request.lockedAt = null;
    request.lockedUntil = null;
    request.lockReason = null;
    request.updatedAt = now;
    await this.persistAccountAccessRecoveryRequest(request);

    await this.securityEventService.record({
      userId: request.userId,
      eventType: 'account_access_recovery_lock_expired',
      severity: 'info',
      outcome: 'success',
      ip,
      userAgent,
      metadata: {
        requestId: request.id,
        priorLockedUntil: priorLockedUntil.toISOString(),
        priorLockReason,
      },
    });

    return true;
  }

  private async maybeLockAccountAccessRecoveryRequest(
    request: AccountAccessRecoveryRequest,
    reason: 'failed_attempts' | 'blocked_attempts' | 'suspicious_churn',
    ip: string,
    userAgent: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    await this.releaseExpiredAccountAccessRecoveryLockIfNeeded(request, ip, userAgent, now);
    if (this.isAccountAccessRecoveryLocked(request, now)) {
      return false;
    }

    const threshold = this.configService.getOptionalNumber('auth.accountAccessRecovery.temporaryLockThreshold') ?? 3;
    const windowMinutes = this.configService.getOptionalNumber('auth.accountAccessRecovery.temporaryLockWindowMinutes') ?? 30;
    const durationMinutes = this.configService.getOptionalNumber('auth.accountAccessRecovery.temporaryLockDurationMinutes') ?? 60;

    if (threshold <= 0 || windowMinutes <= 0 || durationMinutes <= 0) {
      return false;
    }

    const since = new Date(now.getTime() - windowMinutes * 60 * 1000);
    const recentSignals = await this.securityEventService.countRecent({
      userId: request.userId,
      types: ['account_access_recovery_failed', 'account_access_recovery_request_suppressed'],
      since,
    });

    if (recentSignals < threshold) {
      return false;
    }

    request.lockedAt = now;
    request.lockedUntil = new Date(now.getTime() + durationMinutes * 60 * 1000);
    request.lockReason = reason;
    request.updatedAt = now;
    await this.persistAccountAccessRecoveryRequest(request);

    await this.securityEventService.record({
      userId: request.userId,
      eventType: 'account_access_recovery_locked',
      severity: 'critical',
      outcome: 'blocked',
      ip,
      userAgent,
      metadata: {
        requestId: request.id,
        reason,
        threshold,
        windowMinutes,
        durationMinutes,
        recentSignals,
        lockedUntil: request.lockedUntil.toISOString(),
      },
    });

    return true;
  }

  private requiresPrivilegedRecoveryApproval(role: Role): boolean {
    const requirePrivilegedApproval = this.configService.getOptionalBoolean('auth.accountAccessRecovery.requirePrivilegedApprovalForAdminRoles') ?? true;
    if (!requirePrivilegedApproval) {
      return false;
    }

    return role === 'admin' || role === 'owner';
  }

  private toAccountAccessRecoveryStatusResult(
    request: AccountAccessRecoveryRequest,
    now: Date = new Date(),
    replacementToken: string | null = null,
  ): AccountAccessRecoveryStatusResult {
    return {
      requestId: request.id,
      userId: request.userId,
      email: request.email,
      recoveryType: request.recoveryType,
      status: deriveAccountAccessRecoveryStatus(request, now),
      requiresAdminApproval: request.requiresAdminApproval,
      availableAt: request.availableAt,
      expiresAt: request.expiresAt,
      createdAt: request.createdAt,
      emailVerifiedAt: request.emailVerifiedAt ?? null,
      approvedAt: request.approvedAt ?? null,
      rejectedAt: request.rejectedAt ?? null,
      rejectionReason: request.rejectionReason ?? null,
      canceledAt: request.canceledAt ?? null,
      lockedUntil: request.lockedUntil ?? null,
      completedAt: request.completedAt ?? null,
      replacementToken,
    };
  }

  private normalizePersonName(name?: string | null): string | undefined {
    const trimmedName = name?.trim();
    if (!trimmedName) {
      return undefined;
    }

    const normalized = trimmedName.toLowerCase();
    if (normalized === 'unknown' || normalized === 'n/a') {
      return undefined;
    }

    return trimmedName;
  }

  private normalizeProfileName(name: string): string {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new Error('Name is required');
    }

    if (trimmedName.length > 120) {
      throw new Error('Name must be 120 characters or fewer');
    }

    return trimmedName;
  }

  private normalizeAuthenticatorNickname(nickname?: string): string | undefined {
    const trimmedNickname = nickname?.trim();
    return trimmedNickname ? trimmedNickname : undefined;
  }

  private shouldAdoptCanonicalName(currentName?: string | null, nextName?: string): boolean {
    if (!nextName) {
      return false;
    }

    const normalizedCurrent = this.normalizePersonName(currentName);
    return !normalizedCurrent;
  }

  private async cleanupClaimedPlaceholderUserIfSafe(
    sourceUser: User,
    sourceIdentities: UserIdentity[],
    claimedIdentity: UserIdentity,
    provider: string,
  ): Promise<void> {
    if (!this.isClaimableExternalPlaceholder(sourceUser, sourceIdentities, claimedIdentity.id)) {
      return;
    }

    try {
      await this.purgeUserWithIntegrations(sourceUser.id);

      this.loggerService.info('Purged an external placeholder user after identity claim', { provider });
    } catch (error) {
      this.loggerService.warn('External placeholder-user cleanup failed after identity claim', {
        provider,
        category: error instanceof Error ? error.name : 'unknown_error',
      });
    }
  }

  private async purgeUserWithIntegrations(userId: string): Promise<void> {
    await this.googleIntegrations?.disconnectAll(userId);
    await this.userRepository.purgeAndDeleteUser(userId);
  }

  private isClaimableExternalPlaceholder(user: User, identities: UserIdentity[], identityId: string): boolean {
    return user.role === 'user'
      && user.type === 'user'
      && !user.email
      && identities.length === 1
      && identities[0]?.id === identityId;
  }

  async processAccountAccessRecoveryEffects(limit: number = 25, abortSignal?: AbortSignal): Promise<number> {
    let processed = 0;
    for (; processed < limit; processed += 1) {
      abortSignal?.throwIfAborted();
      const now = new Date();
      const leaseToken = uuidv4();
      const effect = await this.accountAccessRecoveryRequestRepository.claimNextEffect(
        now,
        leaseToken,
        new Date(now.getTime() + 2 * 60 * 1000),
      );
      if (!effect) break;
      this.metricsService?.incrementCounter('account_recovery_effect_claims_total', 1, {
        kind: effect.kind,
      });
      await this.processClaimedRecoveryEffect(effect, leaseToken, abortSignal);
    }
    return processed;
  }

  private async processClaimedRecoveryEffect(
    effect: AccountAccessRecoveryEffect,
    leaseToken: string,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    try {
      const delivery = await this.prepareAccountAccessRecoveryEffect(effect);
      abortSignal?.throwIfAborted();
      if (!await this.beginRecoveryEffectDelivery(effect, leaseToken, delivery.ambiguousOnFailure)) return;
      if (!await this.invokeRecoveryEffect(effect, leaseToken, delivery)) return;
      const completed = await this.accountAccessRecoveryRequestRepository.completeEffect(effect.id, leaseToken, new Date());
      this.recordRecoveryEffectOutcome(effect, completed ? 'completed' : 'claim_lost');
    } catch (error) {
      await this.deferRecoveryEffect(effect, leaseToken, error);
    }
  }

  private async beginRecoveryEffectDelivery(
    effect: AccountAccessRecoveryEffect,
    leaseToken: string,
    ambiguousOnFailure: boolean,
  ): Promise<boolean> {
    if (!ambiguousOnFailure) return true;
    return this.accountAccessRecoveryRequestRepository.beginEffectDelivery(effect.id, leaseToken, new Date());
  }

  private async invokeRecoveryEffect(
    effect: AccountAccessRecoveryEffect,
    leaseToken: string,
    delivery: { invoke: () => Promise<void>; ambiguousOnFailure: boolean },
  ): Promise<boolean> {
    try {
      await delivery.invoke();
      return true;
    } catch (error) {
      if (!delivery.ambiguousOnFailure) throw error;
      await this.accountAccessRecoveryRequestRepository.markEffectOutcomeUnknown(
        effect.id,
        leaseToken,
        'delivery_acknowledgement_unknown',
        new Date(),
      );
      this.recordRecoveryEffectOutcome(effect, 'outcome_unknown');
      return false;
    }
  }

  private async deferRecoveryEffect(
    effect: AccountAccessRecoveryEffect,
    leaseToken: string,
    error: unknown,
  ): Promise<void> {
    const errorCode = 'effect_preparation_failed';
    if (effect.attempts >= 5) {
      await this.accountAccessRecoveryRequestRepository.failEffect(effect.id, leaseToken, errorCode, new Date());
      this.recordRecoveryEffectOutcome(effect, 'failed');
    } else {
      const retryAt = new Date(Date.now() + Math.min(60_000, 1000 * (2 ** effect.attempts)));
      await this.accountAccessRecoveryRequestRepository.retryEffect(effect.id, leaseToken, retryAt, errorCode, new Date());
      this.recordRecoveryEffectOutcome(effect, 'retried');
    }
    this.loggerService.warn('[UserService] Account access recovery effect deferred', {
      effectId: effect.id,
      kind: effect.kind,
      attempts: effect.attempts,
      category: error instanceof Error ? error.name : 'unknown_error',
    });
  }

  private async prepareAccountAccessRecoveryEffect(effect: AccountAccessRecoveryEffect): Promise<{
    invoke: () => Promise<void>;
    ambiguousOnFailure: boolean;
  }> {
    const request = await this.accountAccessRecoveryRequestRepository.findById(effect.requestId);
    if (!request) throw new Error('Recovery effect request is unavailable');
    const user = await this.userRepository.findByUserId(request.userId);
    const ip = this.effectContextString(effect, 'ip') ?? request.requestedIp ?? undefined;
    const userAgent = this.effectContextString(effect, 'userAgent') ?? request.requestedUserAgent ?? undefined;
    const actorUserId = this.effectContextString(effect, 'actorUserId');

    switch (effect.kind) {
      case 'requested_email': {
        if (!user?.email) throw new Error('Recovery email target is unavailable');
        const token = await this.issueAccountAccessRecoveryToken(request, ip, userAgent);
        return {
          ambiguousOnFailure: true,
          invoke: () => this.emailService.sendAccountAccessRecoveryRequestedEmail(user.email!, token, {
            availableAt: request.availableAt,
            requiresAdminApproval: request.requiresAdminApproval,
            recoveryType: request.recoveryType,
            name: user.name,
          }),
        };
      }
      case 'email_verified_security':
        return {
          ambiguousOnFailure: true,
          invoke: () => this.securityEventService.record({
            userId: request.userId,
            eventType: 'account_access_recovery_email_verified',
            severity: 'info',
            outcome: 'success',
            ip,
            userAgent,
            metadata: { requestId: request.id, recoveryType: request.recoveryType },
          }).then(() => undefined),
        };
      case 'completed_security':
        return {
          ambiguousOnFailure: true,
          invoke: () => this.securityEventService.record({
            userId: request.userId,
            eventType: 'account_access_recovery_completed',
            severity: 'critical',
            outcome: 'success',
            ip,
            userAgent,
            metadata: { requestId: request.id, recoveryType: request.recoveryType },
          }).then(() => undefined),
        };
      case 'completed_email':
        if (!user?.email) throw new Error('Recovery completion email target is unavailable');
        return {
          ambiguousOnFailure: true,
          invoke: () => this.emailService.sendAccountAccessRecoveryCompletedEmail(user.email!, user.name),
        };
      case 'canceled_revoke_tokens':
      case 'rejected_revoke_tokens':
        return { ambiguousOnFailure: false, invoke: () => this.revokeAccountAccessRecoveryTokens(request.userId) };
      case 'canceled_security':
        return {
          ambiguousOnFailure: true,
          invoke: () => this.securityEventService.record({
            userId: request.userId,
            eventType: 'account_access_recovery_canceled',
            severity: 'warning',
            outcome: 'success',
            ip,
            userAgent,
            metadata: { requestId: request.id, recoveryType: request.recoveryType },
          }).then(() => undefined),
        };
      case 'approved_security':
      case 'rejected_security': {
        const approved = effect.kind === 'approved_security';
        return {
          ambiguousOnFailure: true,
          invoke: () => this.securityEventService.record({
            userId: request.userId,
            eventType: approved ? 'account_access_recovery_admin_approved' : 'account_access_recovery_admin_rejected',
            severity: 'critical',
            outcome: 'success',
            ip,
            userAgent,
            metadata: {
              requestId: request.id,
              recoveryType: request.recoveryType,
              actorUserId,
              ...(approved ? {} : { reason: request.rejectionReason }),
            },
          }).then(() => undefined),
        };
      }
      case 'approved_email': {
        if (!user?.email) throw new Error('Recovery decision email target is unavailable');
        const token = await this.issueAccountAccessRecoveryToken(request, ip, userAgent, false);
        return {
          ambiguousOnFailure: true,
          invoke: () => this.emailService.sendAccountAccessRecoveryDecisionEmail(user.email!, {
            approved: true,
            token,
            availableAt: request.availableAt,
            recoveryType: request.recoveryType,
            name: user.name,
          }),
        };
      }
      case 'rejected_email':
        if (!user?.email) throw new Error('Recovery decision email target is unavailable');
        return {
          ambiguousOnFailure: true,
          invoke: () => this.emailService.sendAccountAccessRecoveryDecisionEmail(user.email!, {
            approved: false,
            recoveryType: request.recoveryType,
            name: user.name,
            reason: request.rejectionReason,
          }),
        };
      case 'approved_notification':
      case 'rejected_notification': {
        const approved = effect.kind === 'approved_notification';
        return {
          ambiguousOnFailure: true,
          invoke: () => this.notificationAppService.createNotification({
            userId: request.userId,
            type: approved ? 'account_access_recovery.approved' : 'account_access_recovery.rejected',
            title: approved ? 'Account recovery approved' : 'Account recovery rejected',
            preview: this.accountAccessRecoveryDecisionPreview(approved, request.rejectionReason),
            priority: 'high',
            sourceType: 'account_access_recovery',
            sourceId: request.id,
            metadata: {
              requestId: request.id,
              recoveryType: request.recoveryType,
              ...(approved
                ? { availableAt: request.availableAt.toISOString() }
                : { rejectionReason: request.rejectionReason }),
            },
            ...(approved ? {
              action: {
                type: 'open_account_recovery',
                targetId: request.id,
                label: 'Continue recovery',
              },
            } : {}),
          }).then(() => undefined),
        };
      }
    }
  }

  private effectContextString(effect: AccountAccessRecoveryEffect, key: string): string | undefined {
    const value = effect.context[key];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }

  private accountAccessRecoveryDecisionPreview(approved: boolean, rejectionReason: string | null | undefined): string {
    if (approved) return 'Your account access recovery request was approved.';
    return rejectionReason
      ? `Your account access recovery request was rejected: ${rejectionReason}`
      : 'Your account access recovery request was rejected.';
  }

  private recordRecoveryEffectOutcome(effect: AccountAccessRecoveryEffect, outcome: string): void {
    this.metricsService?.incrementCounter('account_recovery_effect_outcomes_total', 1, {
      kind: effect.kind,
      outcome,
    });
  }

  private createAccountAccessRecoveryEffects(
    requestId: string,
    transitionVersion: number,
    kinds: AccountAccessRecoveryEffectKind[],
    context: Record<string, unknown>,
  ): AccountAccessRecoveryEffectInput[] {
    return kinds.map(kind => ({
      id: `${requestId}:${transitionVersion}:${kind}`,
      requestId,
      kind,
      context,
    }));
  }

  private async processRecoveryEffectsAfterCommit(): Promise<void> {
    if ((this.configService.getOptionalString('runtime.deploymentMode') ?? 'standalone') !== 'standalone') return;
    await this.processAccountAccessRecoveryEffects(25).catch(error => {
      this.loggerService.warn('[UserService] Account access recovery effects remain durably queued', {
        category: error instanceof Error ? error.name : 'unknown_error',
      });
    });
  }

  private async persistAccountAccessRecoveryRequest(
    request: AccountAccessRecoveryRequest,
    effectKinds: AccountAccessRecoveryEffectKind[] = [],
    effectContext: Record<string, unknown> = {},
  ): Promise<void> {
    const expectedVersion = request.stateVersion;
    const effects = this.createAccountAccessRecoveryEffects(request.id, expectedVersion + 1, effectKinds, effectContext);
    const persisted = await this.accountAccessRecoveryRequestRepository.saveIfVersion(request, expectedVersion, effects);
    if (persisted === null) {
      const winner = await this.accountAccessRecoveryRequestRepository.findById(request.id);
      if (winner) Object.assign(request, winner);
      throw new Error('Recovery request changed concurrently');
    }

    // A few unit-test doubles predate the returned-row contract. Production
    // repositories always return the authoritative row.
    if (persisted) Object.assign(request, persisted);
    else request.stateVersion = expectedVersion + 1;
  }

  private isProviderUserIdUniqueViolation(error: unknown): boolean {
    const candidate = error as { code?: string; constraint?: string; message?: string };
    const code = candidate.code;
    const message = candidate.message ?? '';
    if (code === '23505') {
      return candidate.constraint === 'user_identities_provider_namespace_user_unique'
        || message.includes('user_identities_provider_namespace_user_unique');
    }

    return code === 'SQLITE_CONSTRAINT'
      && message.includes(
        'UNIQUE constraint failed: user_identities.provider, user_identities.providerNamespace, user_identities.providerUserId',
      );
  }

  private isUsableFirstPartyIdentity(identity: UserIdentity): boolean {
    if (identity.provider === 'email') {
      return Boolean(identity.passwordHash && identity.verifiedAt);
    }

    return FIRST_PARTY_SIGN_IN_PROVIDERS.has(identity.provider);
  }

  private getProviderDisplayName(provider: string): string {
    switch (provider) {
      case 'msentra':
        return 'Microsoft';
      case 'apple':
        return 'Apple';
      case 'google':
        return 'Google';
      default:
        return provider;
    }
  }

  private requireTokenUserId(record: { userId: string | null }): string {
    if (!record.userId) {
      throw new Error('Token is not associated with a user');
    }

    return record.userId;
  }
}
