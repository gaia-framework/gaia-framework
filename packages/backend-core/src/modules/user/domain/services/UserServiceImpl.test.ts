import * as chai from 'chai';
import { expect } from "chai";
import chaiAsPromised from 'chai-as-promised';
import sinon from "sinon";
import { UserServiceImpl } from "./UserServiceImpl.js";
import { UserRepository } from "../ports/repositories/UserRepository.js";
import { UserAuthenticatorRepository } from '../ports/repositories/UserAuthenticatorRepository.js';
import { UserIdentityRepository } from "../ports/repositories/UserIdentityRepository.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { SecurityEventService } from '../../../../core/domain/ports/services/security/SecurityEventService.js';
import { UserCacheService } from "../ports/cache/UserCacheService.js";
import { EmailService } from "../../../../core/domain/ports/services/EmailService.js";
import { User } from "../models/User.js";
import { UserIdentity } from "../models/UserIdentity.js";
import { MsEntraUserRegistrationDto } from "../../../../core/application/dtos/users/responses/UserDto.js";
import { UserRegistrationDto } from "../../application/dtos/requests/UserRegistrationDto.js";
import { UserRepositoryImpl } from "../../infrastructure/persistence/repositories/UserRepositoryImpl.js";
import { UserAuthenticatorRepositoryImpl } from '../../infrastructure/persistence/repositories/UserAuthenticatorRepositoryImpl.js';
import { UserIdentityRepositoryImpl } from "../../infrastructure/persistence/repositories/UserIdentityRepositoryImpl.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { UserTTLCacheService } from "../../infrastructure/services/UserTTLCacheService.js";
import { EmailServiceImpl } from "../../../../core/infrastructure/services/email/EmailServiceImpl.js";
import { SecurityEventServiceImpl } from '../../../../core/infrastructure/services/security/SecurityEventServiceImpl.js';
import { AuthTokenAppService } from "../../../auth/application/services/tokens/AuthTokenAppService.js";
import { AuthTokenAppServiceImpl } from "../../../auth/application/services/tokens/AuthTokenAppServiceImpl.js";
import type { AuthorizationSessionInvalidationPort } from '../../../../shared/application/services/authorization/AuthorizationSessionInvalidationPort.js';
import { ConfigService } from "@gaia-framework/config";
import { EmailAddressReservationRepository } from '../ports/repositories/EmailAddressReservationRepository.js';
import { EmailAddressReservationRepositoryImpl } from '../../infrastructure/persistence/repositories/EmailAddressReservationRepositoryImpl.js';
import { issueEmailAddressReservationToken } from './EmailAddressReservationTokens.js';
import { DuplicateAccountSummary } from '../ports/repositories/UserRepository.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { IdentityLinkConflictError } from '../errors/IdentityLinkConflictError.js';
import { AssurancePolicyService } from '../../../../core/domain/ports/services/assurance/AssurancePolicyService.js';
import { AssurancePolicyServiceImpl } from '../../../../core/infrastructure/services/security/AssurancePolicyServiceImpl.js';
import { AssuranceEvaluationService } from '../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import { AssuranceEvaluationServiceImpl } from '../../../../core/infrastructure/services/security/AssuranceEvaluationServiceImpl.js';
import { AuthToken } from '../../../auth/domain/models/AuthToken.js';
import { SecurityEvent } from '../../../../core/domain/models/SecurityEvent.js';
import { UserAuthenticator } from '../models/UserAuthenticator.js';
import { AccountAccessRecoveryRequestRepository } from '../ports/repositories/AccountAccessRecoveryRequestRepository.js';
import { AccountAccessRecoveryRequestRepositoryImpl } from '../../infrastructure/persistence/repositories/AccountAccessRecoveryRequestRepositoryImpl.js';
import { TotpRecoveryCodeRepository } from '../../../auth/domain/ports/repositories/TotpRecoveryCodeRepository.js';
import { TotpRecoveryCodeRepositoryImpl } from '../../../auth/infrastructure/persistence/repositories/TotpRecoveryCodeRepositoryImpl.js';
import { AccountAccessRecoveryEffect, AccountAccessRecoveryRequest } from '../models/AccountAccessRecoveryRequest.js';
import { NotificationAppService } from '../../../notifications/application/services/notifications/NotificationAppService.js';
import { GoogleIntegrationServiceImpl } from '../../../integrations/application/services/google/GoogleIntegrationServiceImpl.js';

chai.use(chaiAsPromised);

describe("UserServiceImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let userRepository: sinon.SinonStubbedInstance<UserRepository>;
  let userIdentityRepository: sinon.SinonStubbedInstance<UserIdentityRepository>;
  let userAuthenticatorRepository: sinon.SinonStubbedInstance<UserAuthenticatorRepository>;
  let accountAccessRecoveryRequestRepository: sinon.SinonStubbedInstance<AccountAccessRecoveryRequestRepository>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let securityEventService: sinon.SinonStubbedInstance<SecurityEventService>;
  let userCacheService: sinon.SinonStubbedInstance<UserCacheService>;
  let emailService: sinon.SinonStubbedInstance<EmailService>;
  let authTokenAppService: sinon.SinonStubbedInstance<AuthTokenAppService>;
  let authorizationSessionInvalidation: sinon.SinonStubbedInstance<AuthorizationSessionInvalidationPort>;
  let totpRecoveryCodeRepository: sinon.SinonStubbedInstance<TotpRecoveryCodeRepository>;
  let pendingEmailReservationRepository: sinon.SinonStubbedInstance<EmailAddressReservationRepository>;
  let assurancePolicyService: sinon.SinonStubbedInstance<AssurancePolicyService>;
  let assuranceEvaluationService: sinon.SinonStubbedInstance<AssuranceEvaluationService>;
  let notificationAppService: sinon.SinonStubbedInstance<NotificationAppService>;
  let compareStub: sinon.SinonStub;
  let service: UserServiceImpl;
  let configService: sinon.SinonStubbedInstance<ConfigService>;

  const createUser = (overrides: Partial<User> = {}): User => ({
    id: "user-1",
    email: "test@example.com",
    name: "Test",
    status: "active",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    role: "user",
    type: "user",
    ...overrides,
  });

  const createIdentity = (overrides: Partial<UserIdentity> = {}): UserIdentity => ({
    id: "identity-1",
    userId: "user-1",
    provider: "email",
    providerNamespace: 'global',
    providerUserId: "test@example.com",
    email: "test@example.com",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  });

  const createAuthToken = (overrides: Partial<AuthToken> = {}): AuthToken => ({
    id: 'token-1',
    userId: 'user-1',
    tokenHash: Buffer.from('hash'),
    type: 'email_confirmation',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    usedAt: null,
    revokedAt: null,
    requestedIp: null,
    requestedUserAgent: null,
    consumedIp: null,
    consumedUserAgent: null,
    metadata: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  });

  const createSecurityEvent = (overrides: Partial<SecurityEvent> = {}): SecurityEvent => ({
    id: 'security-event-1',
    userId: 'user-1',
    eventType: 'test_event',
    severity: 'info',
    outcome: 'success',
    ip: '1.2.3.4',
    userAgent: 'UA',
    metadata: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  });

  const createAuthenticator = (overrides: Partial<UserAuthenticator> = {}): UserAuthenticator => ({
    id: 'auth-1',
    userId: 'user-1',
    type: 'webauthn',
    provider: 'passkey',
    credentialId: 'credential-1',
    publicKey: 'public-key',
    signCount: 1,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  });

  const createAccountAccessRecoveryRequest = (
    overrides: Partial<AccountAccessRecoveryRequest> = {},
  ): AccountAccessRecoveryRequest => ({
    id: 'access-recovery-1',
    userId: 'user-1',
    email: 'test@example.com',
    recoveryType: 'lost_all_factors',
    requiresAdminApproval: false,
    requestedIp: '1.2.3.4',
    requestedUserAgent: 'UA',
    availableAt: new Date('2026-04-06T00:00:00.000Z'),
    expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000),
    emailVerifiedAt: null,
    approvedAt: null,
    approvedByUserId: null,
    rejectedAt: null,
    rejectedByUserId: null,
    rejectionReason: null,
    canceledAt: null,
    canceledByUserId: null,
    completedAt: null,
    completedByIp: null,
    completedUserAgent: null,
    stateVersion: 0,
    operationToken: null,
    operationExpiresAt: null,
    createdAt: new Date('2026-04-05T00:00:00.000Z'),
    updatedAt: new Date('2026-04-05T00:00:00.000Z'),
    ...overrides,
  });

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    userRepository = sandbox.createStubInstance<UserRepository>(UserRepositoryImpl);
    userIdentityRepository = sandbox.createStubInstance<UserIdentityRepository>(UserIdentityRepositoryImpl);
    userIdentityRepository.transferOwnership.callsFake(async identity => identity);
    userIdentityRepository.findByLocator.resolves(null);
    userIdentityRepository.findAllByProviderEmail.resolves([]);
    userAuthenticatorRepository = sandbox.createStubInstance<UserAuthenticatorRepository>(UserAuthenticatorRepositoryImpl);
    accountAccessRecoveryRequestRepository = sandbox.createStubInstance<AccountAccessRecoveryRequestRepository>(AccountAccessRecoveryRequestRepositoryImpl);
    loggerService = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    securityEventService = sandbox.createStubInstance<SecurityEventServiceImpl>(SecurityEventServiceImpl);
    userCacheService = sandbox.createStubInstance<UserCacheService>(UserTTLCacheService);
    emailService = sandbox.createStubInstance<EmailService>(EmailServiceImpl);
    emailService.isDeliveryEnabled.returns(true);
    authTokenAppService = sandbox.createStubInstance<AuthTokenAppService>(AuthTokenAppServiceImpl);
    authorizationSessionInvalidation = {
      revokeAllSessionsForUser: sandbox.stub().resolves(0),
    } as unknown as sinon.SinonStubbedInstance<AuthorizationSessionInvalidationPort>;
    totpRecoveryCodeRepository = sandbox.createStubInstance<TotpRecoveryCodeRepository>(TotpRecoveryCodeRepositoryImpl);
    pendingEmailReservationRepository = sandbox.createStubInstance<EmailAddressReservationRepositoryImpl>(EmailAddressReservationRepositoryImpl);
    assurancePolicyService = sandbox.createStubInstance<AssurancePolicyServiceImpl>(AssurancePolicyServiceImpl);
    assuranceEvaluationService = sandbox.createStubInstance<AssuranceEvaluationServiceImpl>(AssuranceEvaluationServiceImpl);
    notificationAppService = {
      createNotification: sandbox.stub().resolves({} as any),
      listNotifications: sandbox.stub(),
      getNotification: sandbox.stub(),
      updateNotification: sandbox.stub(),
      markNotificationRead: sandbox.stub(),
      markNotificationUnread: sandbox.stub(),
      archiveNotification: sandbox.stub(),
      deleteNotification: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;
    configService = sandbox.createStubInstance<ConfigService>(ConfigService);
    configService.getString.returns("secret");
    configService.getOptionalNumber.withArgs('auth.emailChanges.confirmationTtlMinutes').returns(30);
    configService.getOptionalNumber.withArgs('auth.emailChanges.resendCooldownSeconds').returns(60);
    configService.getOptionalString.withArgs('runtime.deploymentMode').returns('distributed');
    compareStub = sandbox.stub();

    assurancePolicyService.isEnabled.returns(false);
    assurancePolicyService.getRecentAuthMaxAgeMinutes.returns(15);
    assurancePolicyService.getRequirement.returns({
      action: 'account_deletion',
      requiredLevel: 'elevated',
      allowApiKey: false,
      maxAgeMinutes: 15,
    });
    assurancePolicyService.listProtectedActions.returns([]);
    assuranceEvaluationService.evaluate.callsFake((action, context) => ({
      satisfied: assurancePolicyService.isEnabled()
        ? context.authType !== 'apiKey'
        && ((context.sessionLevel === 'phishing_resistant')
          || (context.satisfiedLevels?.includes('phishing_resistant'))
          || (context.sessionLevel === 'elevated')
          || (context.satisfiedLevels?.includes('elevated'))
          || (context.authType === 'bearer' && !!context.authIssuedAt && (Date.now() - context.authIssuedAt.getTime()) <= 15 * 60 * 1000))
        : true,
      enabled: assurancePolicyService.isEnabled(),
      action,
      requiredLevel: action === 'admin_role_change' ? 'phishing_resistant' : assurancePolicyService.getRequirement(action).requiredLevel,
      currentLevel: context.sessionLevel ?? (context.satisfiedLevels?.includes('phishing_resistant') ? 'phishing_resistant' : context.satisfiedLevels?.includes('elevated') ? 'elevated' : 'baseline'),
      methods: context.satisfiedMethods ?? (context.authType ? [context.authType] : []),
      reason: !assurancePolicyService.isEnabled()
        ? 'disabled'
        : context.authType === 'apiKey'
          ? 'api_key_disallowed'
          : ((context.sessionLevel === 'phishing_resistant')
            || (context.satisfiedLevels?.includes('phishing_resistant'))
            || (context.sessionLevel === 'elevated')
            || (context.satisfiedLevels?.includes('elevated'))
            || (context.authType === 'bearer' && !!context.authIssuedAt && (Date.now() - context.authIssuedAt.getTime()) <= 15 * 60 * 1000))
            ? 'met'
            : 'insufficient_level',
    }));

    securityEventService.record.resolves(createSecurityEvent());
    securityEventService.countRecent.resolves(0);
    authTokenAppService.findActiveByUserId.resolves([]);

    service = new UserServiceImpl(
      userRepository,
      userIdentityRepository,
      userAuthenticatorRepository,
      accountAccessRecoveryRequestRepository,
      loggerService,
      securityEventService,
      userCacheService,
      emailService,
      authTokenAppService,
      authorizationSessionInvalidation,
      totpRecoveryCodeRepository,
      configService,
      assurancePolicyService,
      assuranceEvaluationService,
      pendingEmailReservationRepository,
      notificationAppService,
      compareStub
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('Google integration cleanup during account purge', () => {
    it('revokes Google credentials before purging the user', async () => {
      const google = sandbox.createStubInstance(GoogleIntegrationServiceImpl);
      google.disconnectAll.resolves();
      Object.defineProperty(service, 'googleIntegrations', { value: google });
      userRepository.findByUserId.resolves(createUser());
      userRepository.purgeAndDeleteUser.resolves();

      await service.deleteUser('user-1');

      sinon.assert.calledWithExactly(google.disconnectAll, 'user-1');
      expect(google.disconnectAll.calledBefore(userRepository.purgeAndDeleteUser)).to.equal(true);
    });

    it('retains the user and encrypted credentials when revocation must be retried', async () => {
      const google = sandbox.createStubInstance(GoogleIntegrationServiceImpl);
      google.disconnectAll.rejects(new AppError(502, 'Google revocation must be retried.'));
      Object.defineProperty(service, 'googleIntegrations', { value: google });
      userRepository.findByUserId.resolves(createUser());

      await expect(service.deleteUser('user-1')).to.be.rejectedWith('Google revocation must be retried.');

      sinon.assert.notCalled(userRepository.purgeAndDeleteUser);
    });
  });

  describe('registerUser', () => {
    it("registers a local email user and stores a linked identity", async () => {
      userRepository.findByEmail.resolves(null);
      userIdentityRepository.findByProviderEmail.resolves(null);
      userRepository.registerFirstPartyUser.callsFake(async user => ({ status: 'created', user }));
      pendingEmailReservationRepository.findActiveByEmail.resolves(null);
      pendingEmailReservationRepository.createOrReplace.resolves();
      emailService.sendConfirmationEmail.resolves();

      const dto: UserRegistrationDto = { email: " Test@Example.com ", password: "pass", name: "Test" };

      const user = await service.registerUser(dto, "1.2.3.4", "UA");

      expect(user.email).to.be.undefined;
      sinon.assert.calledOnce(userRepository.registerFirstPartyUser);
      sinon.assert.notCalled(userRepository.save);
      sinon.assert.notCalled(userIdentityRepository.save);
      sinon.assert.calledOnceWithMatch(pendingEmailReservationRepository.createOrReplace, {
        userId: user.id,
        purpose: 'registration',
        email: 'test@example.com',
        previousEmail: null,
        status: 'pending',
      });
      sinon.assert.notCalled(authTokenAppService.create);
      sinon.assert.calledOnceWithExactly(emailService.sendConfirmationEmail, "test@example.com", sinon.match.string);
    });

    it('rejects registration before reserving an email when delivery is disabled', async () => {
      emailService.isDeliveryEnabled.returns(false);

      let failure: unknown;

      try {
        await service.registerUser({ email: 'test@example.com', password: 'pass', name: 'Test' }, '1.2.3.4', 'UA');
      } catch (error) {
        failure = error;
      }

      expect((failure as AppError).code).to.equal('delivery_unavailable');
      sinon.assert.notCalled(userRepository.registerFirstPartyUser);
      sinon.assert.notCalled(pendingEmailReservationRepository.createOrReplace);
    });
  });

  describe('createUser', () => {
    it('creates a service user and identity atomically', async () => {
      userRepository.registerFirstPartyUser.callsFake(async user => ({ status: 'created', user }));

      await service.createUser({
        name: 'Automation',
        provider: 'service',
        role: 'user',
        createdBy: 'owner-1',
        type: 'service',
      });

      sinon.assert.calledOnce(userRepository.registerFirstPartyUser);
      sinon.assert.notCalled(userRepository.save);
      sinon.assert.notCalled(userIdentityRepository.save);
    });

    it('creates an invited email user and identity atomically', async () => {
      userRepository.registerFirstPartyUser.callsFake(async user => ({ status: 'created', user }));
      authTokenAppService.create.resolves(createAuthToken({ type: 'email_confirmation' }));
      emailService.sendConfirmationEmail.resolves();

      await service.createUser({
        email: ' Invited@Example.com ',
        name: 'Invited',
        provider: 'email',
        role: 'user',
        createdBy: 'owner-1',
        type: 'user',
      }, '1.2.3.4', 'UA');

      sinon.assert.calledOnce(userRepository.registerFirstPartyUser);
      sinon.assert.notCalled(userRepository.save);
      sinon.assert.calledOnceWithExactly(
        emailService.sendConfirmationEmail,
        'invited@example.com',
        sinon.match.string,
      );
    });

    it('removes an invited user when confirmation delivery fails', async () => {
      userRepository.registerFirstPartyUser.callsFake(async user => ({ status: 'created', user }));
      userRepository.deleteUser.resolves();
      authTokenAppService.create.resolves(createAuthToken({ type: 'email_confirmation' }));
      emailService.sendConfirmationEmail.rejects(new Error('delivery failed'));

      await expect(service.createUser({
        email: 'invited@example.com',
        name: 'Invited',
        provider: 'email',
        role: 'user',
        createdBy: 'owner-1',
        type: 'user',
      }, '1.2.3.4', 'UA')).to.be.rejectedWith('delivery failed');

      sinon.assert.calledOnce(userRepository.deleteUser);
    });
  });

  describe('requestAccountDeletion', () => {
    it('allows deletion from a fresh elevated session without a second proof', async () => {
      assurancePolicyService.isEnabled.returns(true);
      assurancePolicyService.getRequirement.withArgs('account_deletion').returns({
        action: 'account_deletion',
        requiredLevel: 'elevated',
        allowApiKey: false,
        maxAgeMinutes: 15,
      });

      const user = createUser({ id: 'user-1', email: 'owner@example.com', status: 'active' });
      userRepository.findByUserId.resolves(user);
      userRepository.save.resolves();
      authTokenAppService.create.resolves(createAuthToken({
        id: 'recovery-token',
        userId: user.id,
        type: 'account_recovery',
      }));
      authTokenAppService.findActiveByUserId.resolves([]);
      authorizationSessionInvalidation.revokeAllSessionsForUser.resolves();
      emailService.sendAccountDeletionScheduledEmail.resolves();

      const result = await service.requestAccountDeletion(
        'user-1',
        {
          confirmationText: 'DELETE MY ACCOUNT',
          authType: 'bearer',
          authIssuedAt: new Date(),
          sessionLevel: 'elevated',
          satisfiedLevels: ['elevated'],
          satisfiedMethods: ['password'],
        },
        '1.2.3.4',
        'UA',
      );

      expect(result.scheduledFor).to.be.instanceOf(Date);
      sinon.assert.notCalled(compareStub);
      sinon.assert.notCalled(userIdentityRepository.findByUserId);
    });

    it('schedules recoverable account deletion and revokes active sessions', async () => {
      const user = createUser({ id: 'user-1', email: 'owner@example.com', status: 'active' });
      const emailIdentity = createIdentity({ passwordHash: 'stored-hash', verifiedAt: new Date('2026-01-01T00:00:00.000Z') });

      userRepository.findByUserId.resolves(user);
      userRepository.save.resolves();
      userIdentityRepository.findByUserId.resolves([emailIdentity]);
      compareStub.resolves(true);
      authTokenAppService.create.resolves(createAuthToken({
        id: 'recovery-token',
        userId: user.id,
        type: 'account_recovery',
        expiresAt: new Date(Date.now() + 1000),
      }));
      authTokenAppService.findActiveByUserId.resolves([createAuthToken({ id: 'token-1', type: 'email_confirmation' })]);
      authTokenAppService.markRevoked.resolves();
      authorizationSessionInvalidation.revokeAllSessionsForUser.resolves();
      emailService.sendAccountDeletionScheduledEmail.resolves();

      const result = await service.requestAccountDeletion(
        'user-1',
        {
          confirmationText: 'DELETE MY ACCOUNT',
          currentPassword: 'secret',
          authType: 'bearer',
          authIssuedAt: new Date(),
        },
        '1.2.3.4',
        'UA',
      );

      expect(result.scheduledFor).to.be.instanceOf(Date);
      expect(user.status).to.equal('pending_deletion');
      sinon.assert.calledOnce(authorizationSessionInvalidation.revokeAllSessionsForUser);
    });

    it('accepts current-password step-up when the bearer session is too old', async () => {
      assurancePolicyService.isEnabled.returns(true);
      assurancePolicyService.getRequirement.withArgs('account_deletion').returns({
        action: 'account_deletion',
        requiredLevel: 'elevated',
        allowApiKey: false,
        maxAgeMinutes: 15,
      });

      const user = createUser({ id: 'user-1', email: 'owner@example.com', status: 'active' });
      const emailIdentity = createIdentity({ passwordHash: 'stored-hash', verifiedAt: new Date('2026-01-01T00:00:00.000Z') });

      userRepository.findByUserId.resolves(user);
      userRepository.save.resolves();
      userIdentityRepository.findByUserId.resolves([emailIdentity]);
      compareStub.resolves(true);
      authTokenAppService.create.resolves(createAuthToken({ id: 'recovery-token', userId: user.id, type: 'account_recovery' }));
      authTokenAppService.findActiveByUserId.resolves([]);
      authorizationSessionInvalidation.revokeAllSessionsForUser.resolves();
      emailService.sendAccountDeletionScheduledEmail.resolves();

      const result = await service.requestAccountDeletion(
        'user-1',
        {
          confirmationText: 'DELETE MY ACCOUNT',
          currentPassword: 'secret',
          authType: 'bearer',
          authIssuedAt: new Date(Date.now() - (60 * 60 * 1000)),
        },
        '1.2.3.4',
        'UA',
      );

      expect(result.scheduledFor).to.be.instanceOf(Date);
      sinon.assert.calledOnce(compareStub);
    });

    it('rejects api-key initiated deletion even with a password proof', async () => {
      assurancePolicyService.isEnabled.returns(true);
      assurancePolicyService.getRequirement.withArgs('account_deletion').returns({
        action: 'account_deletion',
        requiredLevel: 'elevated',
        allowApiKey: false,
        maxAgeMinutes: 15,
      });

      const user = createUser({ id: 'user-1', status: 'active' });
      userRepository.findByUserId.resolves(user);

      await expect(service.requestAccountDeletion(
        'user-1',
        {
          confirmationText: 'DELETE MY ACCOUNT',
          currentPassword: 'secret',
          authType: 'apiKey',
        },
        '1.2.3.4',
        'UA',
      )).to.be.rejectedWith('This action requires an interactive user session');
    });

    it('requires a one-time verification token for federated-only destructive actions', async () => {
      const user = createUser({ id: 'user-1', status: 'active' });
      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([
        createIdentity({ provider: 'msentra', providerUserId: 'oid-1', email: 'test@example.com' }),
      ]);

      const request = service.requestAccountDeletion(
        'user-1',
        { confirmationText: 'DELETE MY ACCOUNT' },
        '1.2.3.4',
        'UA',
      );

      await expect(request).to.be.rejectedWith('Fresh identity-provider verification is required to delete this account');
      await request.catch((error: unknown) => {
        expect(error).to.be.instanceOf(AppError);
        expect((error as AppError).statusCode).to.equal(403);
        expect((error as AppError).code).to.equal('assurance_required');
      });
    });

    it('returns assurance_required when an old email session omits its GAIA password', async () => {
      assurancePolicyService.isEnabled.returns(true);
      assurancePolicyService.getRequirement.withArgs('account_deletion').returns({
        action: 'account_deletion',
        requiredLevel: 'elevated',
        allowApiKey: false,
        maxAgeMinutes: 15,
      });

      const user = createUser({ id: 'user-1', status: 'active' });
      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([
        createIdentity({ provider: 'email', passwordHash: 'stored-hash', verifiedAt: new Date() }),
      ]);

      const request = service.requestAccountDeletion(
        'user-1',
        {
          confirmationText: 'DELETE MY ACCOUNT',
          authType: 'bearer',
          authIssuedAt: new Date(Date.now() - (60 * 60 * 1000)),
        },
        '1.2.3.4',
        'UA',
      );

      await expect(request).to.be.rejectedWith('Current password is required to delete this account');
      await request.catch((error: unknown) => {
        expect(error).to.be.instanceOf(AppError);
        expect((error as AppError).statusCode).to.equal(403);
        expect((error as AppError).code).to.equal('assurance_required');
      });
    });

    it('accepts a federated verification token bound to one of multiple linked Microsoft identities', async () => {
      const user = createUser({ id: 'user-1', email: 'owner@example.com', status: 'active' });
      userRepository.findByUserId.resolves(user);
      userRepository.save.resolves();
      userIdentityRepository.findByUserId.resolves([
        createIdentity({ provider: 'msentra', providerUserId: 'oid-1', email: 'first@example.com' }),
        createIdentity({ id: 'msentra-2', provider: 'msentra', providerUserId: 'oid-2', email: 'second@example.com' }),
      ]);
      authTokenAppService.findByTokenHash.resolves(createAuthToken({
        id: 'verification-token-record',
        userId: 'user-1',
        type: 'self_service_verification',
        expiresAt: new Date(Date.now() + 60_000),
        metadata: { provider: 'msentra', providerUserId: 'oid-2' },
      }));
      authTokenAppService.markUsed.resolves();
      authTokenAppService.create.resolves(createAuthToken({
        id: 'recovery-token',
        userId: user.id,
        type: 'account_recovery',
        expiresAt: new Date(Date.now() + 1000),
      }));
      authTokenAppService.findActiveByUserId.resolves([createAuthToken({ id: 'token-1', type: 'email_confirmation' })]);
      authTokenAppService.markRevoked.resolves();
      authorizationSessionInvalidation.revokeAllSessionsForUser.resolves();
      emailService.sendAccountDeletionScheduledEmail.resolves();

      const result = await service.requestAccountDeletion(
        'user-1',
        {
          confirmationText: 'DELETE MY ACCOUNT',
          verificationToken: 'raw-verification-token',
        },
        '1.2.3.4',
        'UA',
      );

      expect(result.scheduledFor).to.be.instanceOf(Date);
      sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, 'verification-token-record', '1.2.3.4', 'UA');
    });

    it('rejects a federated verification token when it belongs to a Microsoft identity that is no longer linked', async () => {
      const user = createUser({ id: 'user-1', status: 'active' });
      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([
        createIdentity({ provider: 'msentra', providerUserId: 'oid-1', email: 'first@example.com' }),
      ]);
      authTokenAppService.findByTokenHash.resolves(createAuthToken({
        id: 'verification-token-record',
        userId: 'user-1',
        type: 'self_service_verification',
        expiresAt: new Date(Date.now() + 60_000),
        metadata: { provider: 'msentra', providerUserId: 'oid-2' },
      }));

      await expect(service.requestAccountDeletion(
        'user-1',
        {
          confirmationText: 'DELETE MY ACCOUNT',
          verificationToken: 'raw-verification-token',
        },
        '1.2.3.4',
        'UA',
      )).to.be.rejectedWith('Fresh identity-provider verification is required to delete this account');
    });

    it('does not revoke the newly issued account recovery token when scheduling deletion', async () => {
      const user = createUser({ id: 'user-1', email: 'test@example.com', status: 'active' });
      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([createIdentity({ passwordHash: 'hashed-password' })]);
      compareStub.resolves(true);
      authTokenAppService.create.resolves(createAuthToken({
        id: 'recovery-token',
        userId: 'user-1',
        type: 'account_recovery',
        expiresAt: new Date('2026-04-06T00:00:00.000Z'),
      }));
      authTokenAppService.findActiveByUserId.resolves([
        createAuthToken({
          id: 'recovery-token',
          userId: 'user-1',
          type: 'account_recovery',
          expiresAt: new Date('2026-04-06T00:00:00.000Z'),
        }),
      ]);
      authorizationSessionInvalidation.revokeAllSessionsForUser.resolves();
      userRepository.save.resolves();
      emailService.sendAccountDeletionScheduledEmail.resolves();

      await service.requestAccountDeletion('user-1', {
        confirmationText: 'DELETE MY ACCOUNT',
        currentPassword: 'secret',
      }, '1.2.3.4', 'UA');

      sinon.assert.neverCalledWithMatch(authTokenAppService.markRevoked, 'recovery-token');
    });
  });

  describe('recoverAccount', () => {
    it('recovers a pending deletion account using a recovery token', async () => {
      const user = createUser({
        id: 'user-1',
        email: 'owner@example.com',
        status: 'pending_deletion',
        deletionRequestedAt: new Date('2026-03-30T00:00:00.000Z'),
        deletionScheduledForAt: new Date('2026-04-06T00:00:00.000Z'),
      });

      authTokenAppService.findAnyByTokenHash.resolves(createAuthToken({
        id: 'recovery-token',
        userId: user.id,
        type: 'account_recovery',
        expiresAt: new Date(Date.now() + 1000),
      }));
      userRepository.findByUserId.resolves(user);
      userRepository.save.resolves();
      authTokenAppService.markUsed.resolves();
      authTokenAppService.findActiveByUserId.resolves([]);
      emailService.sendAccountRecoveredEmail.resolves();

      await service.recoverAccount('raw-token', '1.2.3.4', 'UA');

      expect(user.status).to.equal('active');
      expect(user.deletionScheduledForAt).to.be.null;
      sinon.assert.calledOnce(userRepository.save);
      sinon.assert.calledOnce(authTokenAppService.markUsed);
    });

    it('records and escalates suspicious recovery failures for a known token', async () => {
      const user = createUser({ id: 'user-1', email: 'test@example.com', status: 'active' });
      authTokenAppService.findAnyByTokenHash.resolves(createAuthToken({
        id: 'recovery-token',
        userId: 'user-1',
        type: 'account_recovery',
        expiresAt: new Date(Date.now() - 1000),
      }));
      securityEventService.countRecent.onFirstCall().resolves(3);
      securityEventService.countRecent.onSecondCall().resolves(0);
      userRepository.findByUserId.resolves(user);
      emailService.sendSuspiciousRecoveryAttemptEmail.resolves();

      await expect(service.recoverAccount('expired-token', '1.2.3.4', 'UA')).to.be.rejectedWith('Invalid or expired recovery token');

      sinon.assert.calledOnce(emailService.sendSuspiciousRecoveryAttemptEmail);
    });
  });

  describe('account access recovery', () => {
    it('creates a delayed access recovery request with a durable email effect', async () => {
      const user = createUser({ id: 'user-1', email: 'test@example.com', role: 'user', status: 'active' });
      const request = createAccountAccessRecoveryRequest();

      userRepository.findByEmail.resolves(user);
      accountAccessRecoveryRequestRepository.findActiveByUserId.resolves([]);
      accountAccessRecoveryRequestRepository.create.resolves(request);
      authTokenAppService.findActiveByUserId.resolves([]);
      authTokenAppService.create.resolves(createAuthToken({
        type: 'account_access_recovery' as any,
        metadata: { recoveryRequestId: request.id },
      }));
      emailService.sendAccountAccessRecoveryRequestedEmail.resolves();

      await service.requestAccountAccessRecovery({ email: 'test@example.com', recoveryType: 'lost_all_factors' }, '1.2.3.4', 'UA');

      sinon.assert.calledOnce(accountAccessRecoveryRequestRepository.create);
      const createEffects = accountAccessRecoveryRequestRepository.create.firstCall.args[1];

      expect(createEffects?.map(effect => effect.kind)).to.deep.equal(['requested_email']);
      expect(createEffects?.[0]?.requestId).to.equal(accountAccessRecoveryRequestRepository.create.firstCall.args[0].id);
      sinon.assert.notCalled(emailService.sendAccountAccessRecoveryRequestedEmail);
    });

    it('does not create a new request while an active recovery request is temporarily locked', async () => {
      const clock = sandbox.useFakeTimers({ now: new Date('2026-04-06T02:00:00.000Z'), shouldAdvanceTime: false });
      const user = createUser({ id: 'user-1', email: 'test@example.com', role: 'user', status: 'active' });
      const lockedRequest = createAccountAccessRecoveryRequest({
        lockedAt: new Date('2026-04-05T00:30:00.000Z'),
        lockedUntil: new Date('2026-04-06T04:00:00.000Z'),
        lockReason: 'blocked_attempts',
      });

      userRepository.findByEmail.resolves(user);
      accountAccessRecoveryRequestRepository.findActiveByUserId.resolves([lockedRequest]);

      await service.requestAccountAccessRecovery({ email: 'test@example.com', recoveryType: 'lost_all_factors' }, '1.2.3.4', 'UA');

      sinon.assert.notCalled(accountAccessRecoveryRequestRepository.create);
      sinon.assert.notCalled(emailService.sendAccountAccessRecoveryRequestedEmail);
      clock.restore();
    });

    it('locks a recovery request after repeated blocked request churn', async () => {
      const now = new Date('2026-04-06T01:00:00.000Z');
      const clock = sandbox.useFakeTimers({ now, shouldAdvanceTime: false });
      const user = createUser({ id: 'user-1', email: 'test@example.com', role: 'user', status: 'active' });
      const recentRequest = createAccountAccessRecoveryRequest({
        createdAt: new Date('2026-04-06T00:55:00.000Z'),
        updatedAt: new Date('2026-04-06T00:55:00.000Z'),
      });

      userRepository.findByEmail.resolves(user);
      accountAccessRecoveryRequestRepository.findActiveByUserId.resolves([recentRequest]);
      configService.getOptionalNumber.withArgs('auth.accountAccessRecovery.resendCooldownMinutes').returns(15);
      configService.getOptionalNumber.withArgs('auth.accountAccessRecovery.temporaryLockThreshold').returns(1);
      configService.getOptionalNumber.withArgs('auth.accountAccessRecovery.temporaryLockWindowMinutes').returns(30);
      configService.getOptionalNumber.withArgs('auth.accountAccessRecovery.temporaryLockDurationMinutes').returns(60);
      securityEventService.countRecent.withArgs(sinon.match.has('types', ['account_access_recovery_failed', 'account_access_recovery_request_suppressed'])).resolves(1);
      accountAccessRecoveryRequestRepository.saveIfVersion.resolves(recentRequest);

      await service.requestAccountAccessRecovery({ email: 'test@example.com', recoveryType: 'lost_all_factors' }, '1.2.3.4', 'UA');

      expect(recentRequest.lockedAt).to.be.instanceOf(Date);
      expect(recentRequest.lockedUntil).to.be.instanceOf(Date);
      expect(recentRequest.lockReason).to.equal('blocked_attempts');
      clock.restore();
    });

    it('rotates the recovery token after first email verification', async () => {
      const now = new Date('2026-04-06T02:00:00.000Z');
      const clock = sandbox.useFakeTimers({ now, shouldAdvanceTime: false });
      const request = createAccountAccessRecoveryRequest({
        emailVerifiedAt: null,
      });

      authTokenAppService.findAnyByTokenHash.resolves(createAuthToken({
        id: 'access-token',
        userId: 'user-1',
        type: 'account_access_recovery' as any,
        expiresAt: new Date(Date.now() + 60_000),
        metadata: { recoveryRequestId: request.id },
      }));
      accountAccessRecoveryRequestRepository.findById.resolves(request);
      accountAccessRecoveryRequestRepository.saveIfVersion.resolves(request);
      authTokenAppService.findActiveByUserId.resolves([
        createAuthToken({ id: 'access-token', type: 'account_access_recovery' as any, metadata: { recoveryRequestId: request.id } }),
      ]);
      authTokenAppService.markRevoked.resolves();
      authTokenAppService.create.resolves(createAuthToken({
        id: 'rotated-access-token',
        userId: 'user-1',
        type: 'account_access_recovery' as any,
        metadata: { recoveryRequestId: request.id },
      }));

      const result = await service.getAccountAccessRecoveryStatus('raw-token', '1.2.3.4', 'UA');

      expect(result.emailVerifiedAt).to.be.instanceOf(Date);
      expect(result.replacementToken).to.be.a('string').and.to.have.length.greaterThan(0);
      sinon.assert.calledOnce(authTokenAppService.markRevoked);
      sinon.assert.calledOnce(authTokenAppService.create);
      const effects = accountAccessRecoveryRequestRepository.saveIfVersion.firstCall.args[2];

      expect(effects).to.deep.equal([{
        id: `${request.id}:1:email_verified_security`,
        requestId: request.id,
        kind: 'email_verified_security',
        context: { ip: '1.2.3.4', userAgent: 'UA' },
      }]);
      sinon.assert.notCalled(securityEventService.record);
      clock.restore();
    });

    it('returns temporarily locked status when a recovery request is locked', async () => {
      const clock = sandbox.useFakeTimers({ now: new Date('2026-04-06T02:00:00.000Z'), shouldAdvanceTime: false });
      const request = createAccountAccessRecoveryRequest({
        emailVerifiedAt: new Date('2026-04-05T00:30:00.000Z'),
        lockedAt: new Date('2026-04-05T01:00:00.000Z'),
        lockedUntil: new Date('2026-04-06T04:00:00.000Z'),
        lockReason: 'failed_attempts',
      });

      authTokenAppService.findAnyByTokenHash.resolves(createAuthToken({
        id: 'access-token',
        userId: 'user-1',
        type: 'account_access_recovery' as any,
        expiresAt: new Date(Date.now() + 60_000),
        metadata: { recoveryRequestId: request.id },
      }));
      accountAccessRecoveryRequestRepository.findById.resolves(request);

      const result = await service.getAccountAccessRecoveryStatus('raw-token', '1.2.3.4', 'UA');

      expect(result.status).to.equal('temporarily_locked');
      expect(result.lockedUntil?.toISOString()).to.equal('2026-04-06T04:00:00.000Z');
      clock.restore();
    });

    it('completes a ready access recovery request and revokes authenticators and sessions', async () => {
      const now = new Date('2026-04-06T02:00:00.000Z');
      const clock = sandbox.useFakeTimers({ now, shouldAdvanceTime: false });
      const user = createUser({ id: 'user-1', email: 'test@example.com', role: 'user', status: 'active' });
      const request = createAccountAccessRecoveryRequest({
        availableAt: new Date('2026-04-06T00:00:00.000Z'),
        emailVerifiedAt: new Date('2026-04-05T00:30:00.000Z'),
      });
      const emailIdentity = createIdentity({ provider: 'email', passwordHash: 'old-hash' });

      authTokenAppService.findAnyByTokenHash.resolves(createAuthToken({
        id: 'access-token',
        userId: 'user-1',
        type: 'account_access_recovery' as any,
        expiresAt: new Date(Date.now() + 60_000),
        metadata: { recoveryRequestId: request.id },
      }));
      accountAccessRecoveryRequestRepository.findById.resolves(request);
      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([emailIdentity]);
      accountAccessRecoveryRequestRepository.claimOperation.resolves(createAccountAccessRecoveryRequest({
        ...request,
        stateVersion: 1,
        operationToken: 'operation-1',
        operationExpiresAt: new Date(now.getTime() + 120_000),
      }));
      accountAccessRecoveryRequestRepository.completeRecovery.resolves(createAccountAccessRecoveryRequest({
        ...request,
        stateVersion: 2,
        completedAt: now,
        completedByIp: '1.2.3.4',
        completedUserAgent: 'UA',
      }));
      emailService.sendAccountAccessRecoveryCompletedEmail.resolves();

      await service.completeAccountAccessRecovery('raw-token', 'new-secret-password', '1.2.3.4', 'UA');

      sinon.assert.calledOnce(accountAccessRecoveryRequestRepository.claimOperation);
      sinon.assert.calledOnce(accountAccessRecoveryRequestRepository.completeRecovery);
      sinon.assert.calledWithMatch(
        accountAccessRecoveryRequestRepository.completeRecovery,
        sinon.match.hasNested('effects[0].kind', 'completed_security'),
      );
      sinon.assert.notCalled(emailService.sendAccountAccessRecoveryCompletedEmail);
      expect(request.completedAt).to.be.instanceOf(Date);
      clock.restore();
    });

    it('rejects recovery completion while a request is temporarily locked', async () => {
      const clock = sandbox.useFakeTimers({ now: new Date('2026-04-06T02:00:00.000Z'), shouldAdvanceTime: false });
      const request = createAccountAccessRecoveryRequest({
        emailVerifiedAt: new Date('2026-04-05T00:30:00.000Z'),
        lockedAt: new Date('2026-04-05T01:00:00.000Z'),
        lockedUntil: new Date('2026-04-06T04:00:00.000Z'),
        lockReason: 'failed_attempts',
      });

      authTokenAppService.findAnyByTokenHash.resolves(createAuthToken({
        id: 'access-token',
        userId: 'user-1',
        type: 'account_access_recovery' as any,
        expiresAt: new Date(Date.now() + 60_000),
        metadata: { recoveryRequestId: request.id },
      }));
      accountAccessRecoveryRequestRepository.findById.resolves(request);

      await expect(service.completeAccountAccessRecovery('raw-token', 'new-secret-password', '1.2.3.4', 'UA')).to.be.rejectedWith(
        'Recovery is temporarily locked due to repeated failed or blocked attempts. Refresh the status page and try again later.'
      );

      clock.restore();
    });

    it('approves a pending privileged access recovery request', async () => {
      const clock = sandbox.useFakeTimers({ now: new Date('2026-04-06T02:00:00.000Z'), shouldAdvanceTime: false });
      const user = createUser({ id: 'user-1', email: 'admin@example.com', role: 'admin', status: 'active' });
      const request = createAccountAccessRecoveryRequest({
        email: 'admin@example.com',
        requiresAdminApproval: true,
        emailVerifiedAt: new Date('2026-04-05T01:00:00.000Z'),
        availableAt: new Date('2026-04-05T00:00:00.000Z'),
      });

      accountAccessRecoveryRequestRepository.findById.resolves(request);
      accountAccessRecoveryRequestRepository.saveIfVersion.resolves(request);
      userRepository.findByUserId.resolves(user);
      authTokenAppService.create.resolves(createAuthToken({
        id: 'approval-token',
        userId: 'user-1',
        type: 'account_access_recovery' as any,
        metadata: { recoveryRequestId: request.id },
      }));
      emailService.sendAccountAccessRecoveryDecisionEmail.resolves();

      await service.approveAccountAccessRecoveryRequest(request.id, 'owner-1', '1.2.3.4', 'UA');

      expect(request.approvedByUserId).to.equal('owner-1');
      expect(request.approvedAt).to.be.instanceOf(Date);
      sinon.assert.calledOnce(accountAccessRecoveryRequestRepository.saveIfVersion);
      const approvalEffects = accountAccessRecoveryRequestRepository.saveIfVersion.firstCall.args[2];

      expect(approvalEffects?.map(effect => effect.kind)).to.deep.equal([
        'approved_security',
        'approved_email',
        'approved_notification',
      ]);
      sinon.assert.notCalled(emailService.sendAccountAccessRecoveryDecisionEmail);
      clock.restore();
    });

    it('creates a notification when a privileged recovery request is rejected', async () => {
      const user = createUser({ id: 'user-1', email: 'admin@example.com', role: 'admin', status: 'active' });
      const request = createAccountAccessRecoveryRequest({
        email: 'admin@example.com',
        requiresAdminApproval: true,
        emailVerifiedAt: new Date('2026-04-05T01:00:00.000Z'),
      });

      accountAccessRecoveryRequestRepository.findById.resolves(request);
      accountAccessRecoveryRequestRepository.saveIfVersion.resolves(request);
      userRepository.findByUserId.resolves(user);
      authTokenAppService.findActiveByUserId.resolves([]);
      authTokenAppService.markRevoked.resolves();
      emailService.sendAccountAccessRecoveryDecisionEmail.resolves();

      await service.rejectAccountAccessRecoveryRequest(request.id, 'owner-1', 'identity mismatch', '1.2.3.4', 'UA');

      const rejectionEffects = accountAccessRecoveryRequestRepository.saveIfVersion.firstCall.args[2];

      expect(rejectionEffects?.map(effect => effect.kind)).to.deep.equal([
        'rejected_revoke_tokens',
        'rejected_security',
        'rejected_email',
        'rejected_notification',
      ]);
      sinon.assert.notCalled(notificationAppService.createNotification as sinon.SinonStub);
    });

    it('claims and completes a durable requested-email effect', async () => {
      const request = createAccountAccessRecoveryRequest();
      const user = createUser();
      const effect: AccountAccessRecoveryEffect = {
        id: `${request.id}:0:requested_email`,
        requestId: request.id,
        kind: 'requested_email',
        context: { ip: '1.2.3.4', userAgent: 'UA' },
        status: 'claimed',
        leaseToken: 'lease-1',
        leaseExpiresAt: new Date(Date.now() + 60_000),
        attempts: 1,
        nextAttemptAt: new Date(),
        errorCode: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      accountAccessRecoveryRequestRepository.claimNextEffect.onFirstCall().resolves(effect);
      accountAccessRecoveryRequestRepository.claimNextEffect.onSecondCall().resolves(null);
      accountAccessRecoveryRequestRepository.findById.resolves(request);
      accountAccessRecoveryRequestRepository.beginEffectDelivery.resolves(true);
      accountAccessRecoveryRequestRepository.completeEffect.resolves(true);
      userRepository.findByUserId.resolves(user);
      authTokenAppService.create.resolves(createAuthToken({ type: 'account_access_recovery' as any }));
      emailService.sendAccountAccessRecoveryRequestedEmail.resolves();

      const processed = await service.processAccountAccessRecoveryEffects(2);

      expect(processed).to.equal(1);
      sinon.assert.calledOnce(emailService.sendAccountAccessRecoveryRequestedEmail);
      sinon.assert.calledOnce(accountAccessRecoveryRequestRepository.completeEffect);
    });
  });

  describe('authenticators', () => {
    it('creates a notification when a passkey is revoked', async () => {
      userRepository.findByUserId.resolves(createUser());
      userAuthenticatorRepository.findById.resolves(createAuthenticator({
        id: 'auth-1',
        userId: 'user-1',
        nickname: 'Work MacBook',
        deviceType: 'multiDevice',
      }));
      userAuthenticatorRepository.revoke.resolves();

      await service.revokeUserAuthenticator('user-1', 'auth-1', '1.2.3.4', 'UA');

      sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
        userId: 'user-1',
        type: 'security.passkey_revoked',
        title: 'Passkey removed: Work MacBook',
        preview: 'Passkey "Work MacBook" was removed from your account.',
        sourceId: 'auth-1',
      }));
      sinon.assert.calledOnceWithExactly(emailService.sendPasskeyRevokedEmail, 'test@example.com', {
        name: 'Test',
        label: 'Work MacBook',
        deviceType: 'multiDevice',
      });
    });
  });

  describe('getDuplicateAccountSummary', () => {
    it('returns a duplicate account summary for preview', async () => {
      const user = createUser({ id: 'user-1', email: 'owner@example.com', status: 'active' });
      const summary: DuplicateAccountSummary = {
        conversations: 3,
        integrations: 2,
        apiKeys: 1,
        workspaces: 4,
      };

      userRepository.findByUserId.resolves(user);
      userRepository.getDuplicateAccountSummary.resolves(summary);

      const result = await service.getDuplicateAccountSummary('user-1');

      expect(result).to.deep.equal(summary);
    });
  });

  describe('resendAccountRecoveryEmail', () => {
    it('resends a recovery email for a pending-deletion account without invalidating earlier recovery links', async () => {
      const user = createUser({
        id: 'user-1',
        email: 'test@example.com',
        status: 'pending_deletion',
        deletionScheduledForAt: new Date('2026-04-06T00:00:00.000Z'),
      });
      userRepository.findByEmail.resolves(user);
      authTokenAppService.create.resolves(createAuthToken({
        id: 'new-recovery-token',
        userId: 'user-1',
        type: 'account_recovery',
        expiresAt: new Date('2026-04-06T00:00:00.000Z'),
      }));
      emailService.sendAccountDeletionScheduledEmail.resolves();

      await service.resendAccountRecoveryEmail('test@example.com', '1.2.3.4', 'UA');

      sinon.assert.notCalled(authTokenAppService.findActiveByUserId);
      sinon.assert.notCalled(authTokenAppService.markRevoked);
      sinon.assert.calledOnce(emailService.sendAccountDeletionScheduledEmail);
    });

    it('suppresses recovery email resend while resend cooldown is active', async () => {
      const user = createUser({
        id: 'user-1',
        email: 'test@example.com',
        status: 'pending_deletion',
        deletionScheduledForAt: new Date('2026-04-06T00:00:00.000Z'),
      });
      userRepository.findByEmail.resolves(user);
      configService.getOptionalNumber.withArgs('auth.accountRecovery.resendCooldownMinutes').returns(15);
      securityEventService.countRecent.resolves(1);

      await service.resendAccountRecoveryEmail('test@example.com', '1.2.3.4', 'UA');

      sinon.assert.notCalled(authTokenAppService.findActiveByUserId);
      sinon.assert.notCalled(authTokenAppService.markRevoked);
      sinon.assert.notCalled(emailService.sendAccountDeletionScheduledEmail);
    });
  });

  describe('registerMsEntraUser', () => {
    it('rejects Microsoft first-party sign-in when the email belongs to an existing GAIA user', async () => {
      const existingUser = createUser({ email: 'msentra@example.com', status: 'active' });
      const dto: MsEntraUserRegistrationDto = {
        providerUserId: 'entra-1', providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
        email: 'MsEntra@example.com', name: 'Ms User',
      };

      userIdentityRepository.findByLocator.resolves(null);
      userRepository.findByEmail.resolves(existingUser);

      await expect(service.registerMsEntraUser(dto)).to.be.rejectedWith(
        'A GAIA account with email msentra@example.com already exists. Sign in with that account and link Microsoft from settings.'
      );
    });

    it('rejects returning Microsoft sign-in for a pending-deletion account with an AppError', async () => {
      const existingUser = createUser({ id: 'user-1', email: 'msentra@example.com', status: 'pending_deletion' });
      const existingIdentity = createIdentity({
        userId: 'user-1',
        provider: 'msentra',
        providerUserId: 'entra-1',
        email: 'msentra@example.com',
      });

      userIdentityRepository.findByLocator.resolves(existingIdentity);
      userRepository.findByUserId.resolves(existingUser);

      let caughtError: unknown;

      try {
        await service.registerMsEntraUser({
          providerUserId: 'entra-1', providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
          email: 'msentra@example.com', name: 'Ms User',
        });
      } catch (error) {
        caughtError = error;
      }

      expect(caughtError).to.be.instanceOf(AppError);
      expect((caughtError as AppError).statusCode).to.equal(403);
      expect((caughtError as AppError).message).to.equal('This account is scheduled for deletion. Use the recovery link sent to your email to restore access.');
    });

    it('registers a new Microsoft first-party user when the provider identity and email are both new', async () => {
      const dto: MsEntraUserRegistrationDto = {
        providerUserId: 'entra-1', providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
        email: 'MsEntra@example.com', name: 'Ms User',
      };

      userIdentityRepository.findByLocator.resolves(null);
      userRepository.findByEmail.resolves(null);
      userIdentityRepository.findByProviderEmail.resolves(null);
      userRepository.registerFirstPartyUser.callsFake(async user => ({ status: 'created', user }));
      emailService.sendWelcomeEmail.resolves();

      const result = await service.registerMsEntraUser(dto);

      expect(result.email).to.equal('msentra@example.com');
      expect(result.name).to.equal('Ms User');
      expect(result.status).to.equal('active');
      sinon.assert.calledOnce(userRepository.registerFirstPartyUser);
      sinon.assert.notCalled(userIdentityRepository.save);
      sinon.assert.notCalled(userIdentityRepository.transferOwnership);
      sinon.assert.calledOnceWithExactly(emailService.sendWelcomeEmail, 'msentra@example.com', 'Ms User');
    });

    it('reloads the authoritative identity winner without sending a duplicate welcome email', async () => {
      const winner = createUser({ id: 'winner', email: 'msentra@example.com', name: 'Winner' });
      const identity = createIdentity({
        userId: winner.id,
        provider: 'msentra',
        providerUserId: 'entra-1',
        email: 'msentra@example.com',
      });
      userIdentityRepository.findByLocator.onFirstCall().resolves(null);
      userIdentityRepository.findByLocator.onSecondCall().resolves(identity);
      userRepository.findByEmail.resolves(null);
      userIdentityRepository.findByProviderEmail.resolves(null);
      userRepository.registerFirstPartyUser.resolves({ status: 'existing_identity', user: winner });
      userRepository.findByUserId.resolves(winner);

      const result = await service.registerMsEntraUser({
        providerUserId: 'entra-1',
        providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
        email: 'msentra@example.com',
        name: 'Winner',
      });

      expect(result).to.equal(winner);
      sinon.assert.notCalled(emailService.sendWelcomeEmail);
    });
  });

  describe('registerAppleUser', () => {
    it('does not overwrite an existing canonical name with Apple placeholder data on returning sign-in', async () => {
      const existingUser = createUser({
        id: 'apple-user',
        email: 'owner@example.com',
        name: 'Owner Name',
        status: 'active',
      });
      const existingIdentity = createIdentity({
        id: 'apple-identity',
        userId: 'apple-user',
        provider: 'apple',
        providerUserId: 'apple-1',
        email: 'relay@example.com',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      });

      userIdentityRepository.findByLocator.resolves(existingIdentity);
      userRepository.findByUserId.resolves(existingUser);
      userRepository.save.resolves();
      userIdentityRepository.save.resolves();

      const result = await service.registerAppleUser('apple-1', 'relay@example.com', 'Unknown');

      expect(result).to.equal(existingUser);
      expect(existingUser.name).to.equal('Owner Name');
      expect(existingUser.email).to.equal('owner@example.com');
      sinon.assert.notCalled(emailService.sendWelcomeEmail);
    });
  });

  describe('confirmEmail', () => {
    it('confirms email tokens and marks the linked email identity verified', async () => {
      const issued = issueEmailAddressReservationToken('registration', 'secret');
      pendingEmailReservationRepository.confirm.resolves({
        status: 'confirmed',
        purpose: 'registration',
        userId: 'user-1',
        email: 'test@example.com',
        userName: 'Test',
      });
      emailService.sendWelcomeEmail.resolves();

      await service.confirmEmail(issued.token);

      sinon.assert.calledOnceWithExactly(
        pendingEmailReservationRepository.confirm,
        'registration',
        issued.tokenHash,
        sinon.match.date,
      );
      sinon.assert.calledOnceWithExactly(emailService.sendWelcomeEmail, 'test@example.com', 'Test');
      sinon.assert.notCalled(authTokenAppService.markUsed);
    });
  });

  describe('validateUser', () => {
    it('validates local email credentials against the email identity', async () => {
      const emailIdentity = createIdentity({ passwordHash: 'stored-hash', verifiedAt: new Date('2026-03-30T00:00:00.000Z') });
      const user = createUser();

      userIdentityRepository.findByProviderEmail.resolves(emailIdentity);
      userRepository.findByUserId.resolves(user);
      compareStub.resolves(true);

      const result = await service.validateUser('TEST@example.com', 'pass');

      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(compareStub, 'pass', 'stored-hash');
    });
  });

  describe('linkIdentity', () => {
    it('recognizes the same Microsoft subject and owner independently of the email address', async () => {
      const locator = { provider: 'msentra', providerNamespace: 'entra-consumer', providerUserId: 'subject' } as const;
      const first = await service.linkIdentityWithOutcome('user-1', locator);
      expect(first.outcome).to.equal('linked');
      userIdentityRepository.findByLocator.withArgs(locator).resolves(first.identity);
      const repeated = await service.linkIdentityWithOutcome('user-1', { ...locator, email: 'updated@example.test' });
      expect(repeated.outcome).to.equal('already_linked');
      expect(repeated.identity.id).to.equal(first.identity.id);
      await expect(service.linkIdentityWithOutcome('user-2', locator)).to.be.rejectedWith(IdentityLinkConflictError);
      sinon.assert.calledTwice(userIdentityRepository.save);
    });

    it('creates a new provider identity when linking a provider to a user', async () => {
      userIdentityRepository.findByProviderUserId.resolves(null);
      userIdentityRepository.findByProviderEmail.resolves(null);
      userIdentityRepository.save.resolves();

      const result = await service.linkIdentity('user-1', {
        provider: 'discord',
        providerUserId: 'discord-user-1',
        email: 'discord@example.com',
        verifiedAt: new Date('2026-01-02T00:00:00.000Z'),
      });

      expect(result.provider).to.equal('discord');
      expect(result.providerUserId).to.equal('discord-user-1');
      expect(result.email).to.equal('discord@example.com');
      sinon.assert.calledOnce(userIdentityRepository.save);
    });
  });

  describe('unlinkIdentity', () => {
    it('unlinks a self-service external identity', async () => {
      const discordIdentity = createIdentity({
        id: 'discord-identity',
        provider: 'discord',
        providerUserId: 'discord-123',
        email: undefined,
      });

      userIdentityRepository.findByUserId.resolves([createIdentity(), discordIdentity]);
      userIdentityRepository.delete.resolves();

      await service.unlinkIdentity('user-1', 'discord-identity');

      sinon.assert.calledOnceWithExactly(userIdentityRepository.delete, 'discord-identity');
    });

    it('rejects unlinking a read-only first-party identity', async () => {
      const emailIdentity = createIdentity({
        id: 'email-identity',
        provider: 'email',
        passwordHash: 'stored-hash',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      });

      userIdentityRepository.findByUserId.resolves([emailIdentity]);

      await expect(service.unlinkIdentity('user-1', 'email-identity')).to.be.rejectedWith(
        'email identities are managed separately and cannot be unlinked here'
      );
    });

    it('rejects unlinking the last first-party sign-in method', async () => {
      const msentraIdentity = createIdentity({
        id: 'msentra-identity',
        provider: 'msentra',
        providerUserId: 'entra-1',
        email: 'msentra@example.com',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const discordIdentity = createIdentity({
        id: 'discord-identity',
        provider: 'discord',
        providerUserId: 'discord-123',
        email: undefined,
      });

      userIdentityRepository.findByUserId.resolves([msentraIdentity, discordIdentity]);

      await expect(service.unlinkIdentity('user-1', 'msentra-identity')).to.be.rejectedWith(
        'You must keep at least one first-party sign-in method on your account'
      );
    });

    it('allows unlinking Apple when another first-party sign-in method remains', async () => {
      const emailIdentity = createIdentity({
        id: 'email-identity',
        provider: 'email',
        passwordHash: 'stored-hash',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const appleIdentity = createIdentity({
        id: 'apple-identity',
        provider: 'apple',
        providerUserId: 'apple-123',
        email: 'apple@example.com',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      });

      userIdentityRepository.findByUserId.resolves([emailIdentity, appleIdentity]);
      authTokenAppService.findActiveByUserId.resolves([]);
      userIdentityRepository.delete.resolves();

      await service.unlinkIdentity('user-1', 'apple-identity');

      sinon.assert.calledOnceWithExactly(userIdentityRepository.delete, 'apple-identity');
    });

    it('revokes matching self-service verification tokens when unlinking a Microsoft identity', async () => {
      const emailIdentity = createIdentity({
        id: 'email-identity',
        provider: 'email',
        passwordHash: 'stored-hash',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const msentraIdentity = createIdentity({
        id: 'msentra-identity',
        provider: 'msentra',
        providerUserId: 'entra-2',
        email: 'second@example.com',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      });

      userIdentityRepository.findByUserId.resolves([emailIdentity, msentraIdentity]);
      authTokenAppService.findActiveByUserId.resolves([
        createAuthToken({
          id: 'token-1',
          userId: 'user-1',
          type: 'self_service_verification',
          expiresAt: new Date(Date.now() + 60_000),
          metadata: { provider: 'msentra', providerUserId: 'entra-2' },
        }),
        createAuthToken({
          id: 'token-2',
          userId: 'user-1',
          type: 'self_service_verification',
          expiresAt: new Date(Date.now() + 60_000),
          metadata: { provider: 'msentra', providerUserId: 'entra-1' },
        }),
      ]);
      authTokenAppService.markRevoked.resolves();
      userIdentityRepository.delete.resolves();

      await service.unlinkIdentity('user-1', 'msentra-identity');

      sinon.assert.calledOnceWithExactly(authTokenAppService.markRevoked, 'token-1');
      sinon.assert.calledOnceWithExactly(userIdentityRepository.delete, 'msentra-identity');
    });

    it('revokes matching self-service verification tokens when unlinking a Google identity', async () => {
      const emailIdentity = createIdentity({
        id: 'email-identity',
        provider: 'email',
        passwordHash: 'stored-hash',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const googleIdentity = createIdentity({
        id: 'google-identity',
        provider: 'google',
        providerUserId: 'google-sub-2',
        email: 'second@example.com',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      });

      userIdentityRepository.findByUserId.resolves([emailIdentity, googleIdentity]);
      authTokenAppService.findActiveByUserId.resolves([
        createAuthToken({
          id: 'token-1',
          userId: 'user-1',
          type: 'self_service_verification',
          expiresAt: new Date(Date.now() + 60_000),
          metadata: { provider: 'google', providerUserId: 'google-sub-2' },
        }),
        createAuthToken({
          id: 'token-2',
          userId: 'user-1',
          type: 'self_service_verification',
          expiresAt: new Date(Date.now() + 60_000),
          metadata: { provider: 'google', providerUserId: 'google-sub-1' },
        }),
      ]);
      authTokenAppService.markRevoked.resolves();
      userIdentityRepository.delete.resolves();

      await service.unlinkIdentity('user-1', 'google-identity');

      sinon.assert.calledOnceWithExactly(authTokenAppService.markRevoked, 'token-1');
      sinon.assert.calledOnceWithExactly(userIdentityRepository.delete, 'google-identity');
    });
  });

  describe('updateAuthenticatorNickname', () => {
    it('updates a passkey nickname for an active authenticator owned by the user', async () => {
      const authenticator = createAuthenticator({ nickname: undefined });

      userAuthenticatorRepository.findById.resolves(authenticator);
      userAuthenticatorRepository.save.resolves();

      await service.updateAuthenticatorNickname('user-1', 'auth-1', '  Work laptop  ');

      expect(authenticator.nickname).to.equal('Work laptop');
      sinon.assert.calledOnceWithExactly(userAuthenticatorRepository.save, authenticator);
    });

    it('clears a passkey nickname when the submitted label is blank', async () => {
      const authenticator = createAuthenticator({ nickname: 'Existing label' });

      userAuthenticatorRepository.findById.resolves(authenticator);
      userAuthenticatorRepository.save.resolves();

      await service.updateAuthenticatorNickname('user-1', 'auth-1', '   ');

      expect(authenticator.nickname).to.be.undefined;
      sinon.assert.calledOnceWithExactly(userAuthenticatorRepository.save, authenticator);
    });

    it('rejects passkey nickname updates for missing or foreign authenticators', async () => {
      userAuthenticatorRepository.findById.resolves(createAuthenticator({ userId: 'user-2' }));

      await expect(service.updateAuthenticatorNickname('user-1', 'auth-1', 'Work laptop')).to.be.rejectedWith('Authenticator not found');

      sinon.assert.notCalled(userAuthenticatorRepository.save);
    });
  });

  describe('claimExternalIdentity', () => {
    it('claims an existing external placeholder identity onto the canonical user and refreshes the cache', async () => {
      const targetUser = createUser({ id: 'target-user', email: 'owner@example.com', name: 'Owner' });
      const placeholderUser = createUser({ id: 'placeholder-user', email: undefined, name: 'Discord User' });
      const existingIdentity = createIdentity({
        id: 'discord-identity',
        userId: 'placeholder-user',
        provider: 'discord',
        providerUserId: 'discord-123',
        email: undefined,
      });

      userRepository.findByUserId.onFirstCall().resolves(targetUser);
      userIdentityRepository.findByProviderUserId.resolves(existingIdentity);
      userRepository.findByUserId.onSecondCall().resolves(placeholderUser);
      userIdentityRepository.findByUserId.resolves([existingIdentity]);
      userRepository.purgeAndDeleteUser.resolves();

      const result = await service.claimExternalIdentity('target-user', {
        provider: 'discord',
        providerUserId: 'discord-123',
        verifiedAt: new Date('2026-01-02T00:00:00.000Z'),
      });

      expect(result.userId).to.equal('target-user');
      sinon.assert.calledOnceWithMatch(
        userIdentityRepository.transferOwnership,
        sinon.match({ id: 'discord-identity', userId: 'target-user' }),
        'placeholder-user',
      );
      sinon.assert.notCalled(userIdentityRepository.save);
      sinon.assert.calledOnceWithExactly(userCacheService.setUser, 'discord:discord-123', targetUser);
      sinon.assert.calledOnceWithExactly(userRepository.purgeAndDeleteUser, 'placeholder-user');
    });

    it('purges placeholder-owned data before deleting the placeholder user', async () => {
      const targetUser = createUser({ id: 'target-user', email: 'owner@example.com', name: 'Owner' });
      const placeholderUser = createUser({ id: 'placeholder-user', email: undefined, name: 'Discord User' });
      const existingIdentity = createIdentity({
        id: 'discord-identity',
        userId: 'placeholder-user',
        provider: 'discord',
        providerUserId: 'discord-123',
        email: undefined,
      });

      userRepository.findByUserId.onFirstCall().resolves(targetUser);
      userIdentityRepository.findByProviderUserId.resolves(existingIdentity);
      userRepository.findByUserId.onSecondCall().resolves(placeholderUser);
      userIdentityRepository.findByUserId.resolves([existingIdentity]);
      userRepository.purgeAndDeleteUser.resolves();
      userIdentityRepository.save.resolves();

      const result = await service.claimExternalIdentity('target-user', {
        provider: 'discord',
        providerUserId: 'discord-123',
        verifiedAt: new Date('2026-01-02T00:00:00.000Z'),
      });

      expect(result.userId).to.equal('target-user');
      sinon.assert.calledOnceWithExactly(userRepository.purgeAndDeleteUser, 'placeholder-user');
    });

    it('recovers when a concurrent claim inserts the external identity first', async () => {
      const targetUser = createUser({ id: 'target-user', email: 'owner@example.com', name: 'Owner' });
      const placeholderUser = createUser({ id: 'placeholder-user', email: undefined, name: 'Discord User' });
      const existingIdentity = createIdentity({
        id: 'discord-identity',
        userId: 'placeholder-user',
        provider: 'discord',
        providerUserId: 'discord-123',
        email: undefined,
      });
      const uniqueViolation = Object.assign(new Error('duplicate key value violates unique constraint "user_identities_provider_namespace_user_unique"'), {
        code: '23505',
        constraint: 'user_identities_provider_namespace_user_unique',
      });

      userRepository.findByUserId.onFirstCall().resolves(targetUser);
      userIdentityRepository.findByProviderUserId.onFirstCall().resolves(null);
      userIdentityRepository.findByLocator.resolves(null);
      userIdentityRepository.save.onFirstCall().rejects(uniqueViolation);
      userIdentityRepository.findByProviderUserId.onSecondCall().resolves(existingIdentity);
      userRepository.findByUserId.onSecondCall().resolves(placeholderUser);
      userIdentityRepository.findByUserId.resolves([existingIdentity]);
      userIdentityRepository.save.onSecondCall().resolves();
      userRepository.purgeAndDeleteUser.resolves();

      const result = await service.claimExternalIdentity('target-user', {
        provider: 'discord',
        providerUserId: 'discord-123',
        verifiedAt: new Date('2026-01-02T00:00:00.000Z'),
      });

      expect(result.userId).to.equal('target-user');
      sinon.assert.calledTwice(userIdentityRepository.findByProviderUserId);
      sinon.assert.calledOnce(userIdentityRepository.save);
      sinon.assert.calledOnce(userIdentityRepository.transferOwnership);
      sinon.assert.calledOnceWithExactly(userCacheService.setUser, 'discord:discord-123', targetUser);
      sinon.assert.calledOnceWithExactly(userRepository.purgeAndDeleteUser, 'placeholder-user');
    });

    it('recovers from a SQLite provider identity unique violation during a concurrent claim', async () => {
      const targetUser = createUser({ id: 'target-user', email: 'owner@example.com', name: 'Owner' });
      const placeholderUser = createUser({ id: 'placeholder-user', email: undefined, name: 'Discord User' });
      const existingIdentity = createIdentity({
        id: 'discord-identity',
        userId: 'placeholder-user',
        provider: 'discord',
        providerUserId: 'discord-123',
        email: undefined,
      });
      const uniqueViolation = Object.assign(
        new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed: user_identities.provider, user_identities.providerNamespace, user_identities.providerUserId'),
        { code: 'SQLITE_CONSTRAINT' },
      );

      userRepository.findByUserId.onFirstCall().resolves(targetUser);
      userIdentityRepository.findByProviderUserId.onFirstCall().resolves(null);
      userIdentityRepository.findByLocator.resolves(null);
      userIdentityRepository.save.onFirstCall().rejects(uniqueViolation);
      userIdentityRepository.findByProviderUserId.onSecondCall().resolves(existingIdentity);
      userRepository.findByUserId.onSecondCall().resolves(placeholderUser);
      userIdentityRepository.findByUserId.resolves([existingIdentity]);
      userIdentityRepository.save.onSecondCall().resolves();
      userRepository.purgeAndDeleteUser.resolves();

      const result = await service.claimExternalIdentity('target-user', {
        provider: 'discord',
        providerUserId: 'discord-123',
        verifiedAt: new Date('2026-01-02T00:00:00.000Z'),
      });

      expect(result.userId).to.equal('target-user');
      sinon.assert.calledTwice(userIdentityRepository.findByProviderUserId);
      sinon.assert.calledOnce(userIdentityRepository.save);
      sinon.assert.calledOnce(userIdentityRepository.transferOwnership);
      sinon.assert.calledOnceWithExactly(userCacheService.setUser, 'discord:discord-123', targetUser);
      sinon.assert.calledOnceWithExactly(userRepository.purgeAndDeleteUser, 'placeholder-user');
    });

    it('rejects claiming an external identity that belongs to a non-placeholder user', async () => {
      const targetUser = createUser({ id: 'target-user' });
      const existingUser = createUser({ id: 'existing-user', email: 'existing@example.com' });
      const existingIdentity = createIdentity({
        id: 'discord-identity',
        userId: 'existing-user',
        provider: 'discord',
        providerUserId: 'discord-123',
        email: undefined,
      });

      userRepository.findByUserId.onFirstCall().resolves(targetUser);
      userIdentityRepository.findByProviderUserId.resolves(existingIdentity);
      userRepository.findByUserId.onSecondCall().resolves(existingUser);
      userIdentityRepository.findByUserId.resolves([existingIdentity]);

      let failure: unknown;

      try {
        await service.claimExternalIdentity('target-user', {
          provider: 'discord',
          providerUserId: 'discord-123',
          verifiedAt: new Date('2026-01-02T00:00:00.000Z'),
        });
      } catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(IdentityLinkConflictError);
      expect((failure as IdentityLinkConflictError).code).to.equal('identity_link_conflict');
      expect((failure as Error).message).to.equal('discord identity is already linked to another user');
    });
  });

  describe('updatePassword', () => {
    it('updates the password hash on the linked email identity', async () => {
      const user = createUser({ id: 'user-1' });
      const emailIdentity = createIdentity({ passwordHash: 'old-hash' });
      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([emailIdentity]);
      userIdentityRepository.save.resolves();
      authorizationSessionInvalidation.revokeAllSessionsForUser.resolves();
      authTokenAppService.findActiveByUserId.resolves([]);

      await service.updatePassword('user-1', 'new-password');

      expect(emailIdentity.passwordHash).to.be.a('string');
      expect(emailIdentity.passwordHash).to.not.equal('old-hash');
      sinon.assert.calledOnce(userIdentityRepository.save);
      sinon.assert.callOrder(userRepository.save, userIdentityRepository.save);
      expect(user.authSessionVersion).to.equal(1);
      sinon.assert.calledOnceWithExactly(
        authorizationSessionInvalidation.revokeAllSessionsForUser,
        'user-1',
        'security_state_changed'
      );
    });
  });

  describe('changePassword', () => {
    it('changes the password, revokes refresh tokens, and records a security event', async () => {
      const user = createUser({ id: 'user-1', status: 'active' });
      const emailIdentity = createIdentity({ passwordHash: 'old-hash' });

      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([emailIdentity]);
      compareStub.onFirstCall().resolves(true);
      compareStub.onSecondCall().resolves(false);
      userIdentityRepository.save.resolves();
      authorizationSessionInvalidation.revokeAllSessionsForUser.resolves();

      await service.changePassword(
        'user-1',
        {
          currentPassword: 'old-password',
          newPassword: 'new-password-123',
          authType: 'bearer',
          authIssuedAt: new Date(),
        },
        '1.2.3.4',
        'UA',
      );

      expect(emailIdentity.passwordHash).to.be.a('string');
      expect(emailIdentity.passwordHash).to.not.equal('old-hash');
      sinon.assert.calledOnce(userIdentityRepository.save);
      sinon.assert.callOrder(userRepository.save, userIdentityRepository.save);
      sinon.assert.calledOnceWithExactly(
        authorizationSessionInvalidation.revokeAllSessionsForUser,
        'user-1',
        'security_state_changed'
      );
      sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
        userId: 'user-1',
        eventType: 'password_changed',
        outcome: 'success',
      }));
      sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
        userId: 'user-1',
        type: 'security.password_changed',
      }));
    });

    it('rejects password change for non-email accounts', async () => {
      const user = createUser({ id: 'user-1', status: 'active' });
      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([]);

      await expect(service.changePassword(
        'user-1',
        {
          currentPassword: 'old-password',
          newPassword: 'new-password-123',
          authType: 'bearer',
          authIssuedAt: new Date(),
        },
        '1.2.3.4',
        'UA',
      )).to.be.rejectedWith('Password change is only available for email/password accounts');
    });

    it('rejects when the current password is wrong', async () => {
      const user = createUser({ id: 'user-1', status: 'active' });
      const emailIdentity = createIdentity({ passwordHash: 'old-hash' });
      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([emailIdentity]);
      compareStub.onFirstCall().resolves(false);

      await expect(service.changePassword(
        'user-1',
        {
          currentPassword: 'wrong-password',
          newPassword: 'new-password-123',
          authType: 'bearer',
          authIssuedAt: new Date(),
        },
        '1.2.3.4',
        'UA',
      )).to.be.rejectedWith('Current password is incorrect');

      sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
        userId: 'user-1',
        eventType: 'password_change_failed',
        outcome: 'failure',
      }));
    });
  });

  describe('addEmailSignInMethod', () => {
    it('adds an email sign-in method to an authenticated federated account and sends confirmation', async () => {
      const user = createUser({ id: 'user-1', email: undefined, name: 'Ms User', status: 'active' });

      userRepository.findByUserId.resolves(user);
      userRepository.findByEmail.resolves(null);
      userIdentityRepository.findByUserId.resolves([]);
      userRepository.addEmailSignInMethod.callsFake(async (_user, identity) => ({ status: 'created', identity }));
      emailService.sendConfirmationEmail.resolves();

      const result = await service.addEmailSignInMethod('user-1', 'Owner@example.com', 'password-123', '1.2.3.4', 'UA');

      expect(result.provider).to.equal('email');
      expect(result.email).to.equal('owner@example.com');
      expect(result.passwordHash).to.be.a('string');
      expect(user.email).to.be.undefined;
      sinon.assert.calledOnce(userRepository.addEmailSignInMethod);
      sinon.assert.notCalled(userIdentityRepository.save);
      sinon.assert.notCalled(userRepository.save);
      sinon.assert.calledOnceWithMatch(pendingEmailReservationRepository.createOrReplace, {
        userId: 'user-1',
        purpose: 'email_sign_in',
        email: 'owner@example.com',
        previousEmail: null,
        status: 'pending',
      });
      sinon.assert.notCalled(authTokenAppService.create);
      sinon.assert.calledOnceWithExactly(emailService.sendConfirmationEmail, 'owner@example.com', sinon.match.string);
    });

    it('rejects adding email sign-in when the account already has password auth', async () => {
      const user = createUser({ id: 'user-1', email: 'owner@example.com' });
      const emailIdentity = createIdentity({
        provider: 'email',
        providerUserId: 'owner@example.com',
        email: 'owner@example.com',
        passwordHash: 'stored-hash',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      });

      userRepository.findByUserId.resolves(user);
      userRepository.findByEmail.resolves(user);
      userIdentityRepository.findByUserId.resolves([emailIdentity]);

      await expect(service.addEmailSignInMethod('user-1', 'owner@example.com', 'password-123', '1.2.3.4', 'UA')).to.be.rejectedWith(
        'Email/password sign-in is already enabled for this account'
      );
    });
  });

  describe('updateProfileName', () => {
    it('updates the editable profile name without changing auth identities', async () => {
      const user = createUser({ id: 'user-1', name: 'Old Name' });
      userRepository.findByUserId.resolves(user);
      userRepository.save.resolves();

      const result = await service.updateProfileName('user-1', 'Jarvis Operator');

      expect(result.name).to.equal('Jarvis Operator');
      sinon.assert.calledOnce(userRepository.save);
    });
  });

  describe('resolveExternalUser', () => {
    it('delegates provider-based lookup to the cached user resolver', async () => {
      const user = createUser();
      userCacheService.getUser.resolves(user);

      const result = await service.resolveExternalUser('discord', 'discord-1', 'Discord User');

      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(userCacheService.getUser, 'discord-1', 'Discord User', 'discord');
    });
  });

  describe('findLinkedExternalUser', () => {
    it('returns the active linked user for an external identity', async () => {
      const identity = createIdentity({ provider: 'discord', providerUserId: 'discord-1' });
      const user = createUser({ id: identity.userId });
      const emailIdentity = createIdentity({ id: 'identity-2', userId: user.id, provider: 'email' });

      userIdentityRepository.findByProviderUserId.resolves(identity);
      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([identity, emailIdentity]);

      const result = await service.findLinkedExternalUser('discord', 'discord-1');

      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(userIdentityRepository.findByProviderUserId, 'discord', 'discord-1');
      sinon.assert.calledOnceWithExactly(userRepository.findByUserId, user.id);
    });

    it('returns null when the external identity does not exist', async () => {
      userIdentityRepository.findByProviderUserId.resolves(null);

      const result = await service.findLinkedExternalUser('discord', 'discord-1');

      expect(result).to.be.null;
      sinon.assert.notCalled(userRepository.findByUserId);
    });

    it('returns null for an external-only placeholder user', async () => {
      const identity = createIdentity({ provider: 'discord', providerUserId: 'discord-1' });
      const user = createUser({ id: identity.userId, email: undefined });

      userIdentityRepository.findByProviderUserId.resolves(identity);
      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([identity]);

      const result = await service.findLinkedExternalUser('discord', 'discord-1');

      expect(result).to.be.null;
    });
  });

  describe('resolveDuplicateAccount', () => {
    it('allows duplicate cleanup from a phishing-resistant session without a passkey token', async () => {
      const userId = 'user-123';
      const user = createUser({ id: userId, email: 'dup@example.com', status: 'active' });
      const summary: DuplicateAccountSummary = {
        conversations: 1,
        integrations: 2,
        apiKeys: 3,
        workspaces: 0,
      };

      assurancePolicyService.isEnabled.returns(true);
      assurancePolicyService.getRequirement.withArgs('duplicate_resolution').returns({
        action: 'duplicate_resolution',
        requiredLevel: 'phishing_resistant',
        allowApiKey: false,
        maxAgeMinutes: 15,
      });

      userRepository.findByUserId.resolves(user);
      userRepository.getDuplicateAccountSummary.resolves(summary);
      userRepository.purgeAndDeleteUser.resolves();
      authTokenAppService.findActiveByUserId.resolves([]);
      authorizationSessionInvalidation.revokeAllSessionsForUser.resolves();

      const result = await service.resolveDuplicateAccount(
        userId,
        {
          confirmationText: 'DELETE DUPLICATE ACCOUNT',
          authType: 'bearer',
          authIssuedAt: new Date(),
          sessionLevel: 'phishing_resistant',
          satisfiedLevels: ['phishing_resistant'],
          satisfiedMethods: ['passkey'],
        },
        '1.2.3.4',
        'UA',
      );

      expect(result.summary).to.deep.equal(summary);
      sinon.assert.notCalled(userIdentityRepository.findByUserId);
    });

    it('should revoke all sessions and delete the user', async () => {
      const userId = 'user-123';
      const user = createUser({ id: userId, email: 'dup@example.com', status: 'active' });
      const emailIdentity = createIdentity({ passwordHash: 'stored-hash', verifiedAt: new Date('2026-01-01T00:00:00.000Z') });
      const summary: DuplicateAccountSummary = {
        conversations: 1,
        integrations: 2,
        apiKeys: 3,
        workspaces: 0,
      };
      const tokens: AuthToken[] = [
        createAuthToken({ id: 'token-1', userId, type: 'email_confirmation', tokenHash: Buffer.from('hash-1') }),
        createAuthToken({ id: 'token-2', userId, type: 'email_confirmation', tokenHash: Buffer.from('hash-2') }),
      ];

      userRepository.findByUserId.resolves(user);
      userIdentityRepository.findByUserId.resolves([emailIdentity]);
      compareStub.resolves(true);
      userRepository.getDuplicateAccountSummary.resolves(summary);
      userRepository.purgeAndDeleteUser.resolves();
      authTokenAppService.findActiveByUserId.resolves(tokens);
      authTokenAppService.markRevoked.resolves();
      authorizationSessionInvalidation.revokeAllSessionsForUser.resolves();

      const result = await service.resolveDuplicateAccount(
        userId,
        {
          confirmationText: 'DELETE DUPLICATE ACCOUNT',
          currentPassword: 'secret',
          authType: 'bearer',
          authIssuedAt: new Date(),
        },
        '1.2.3.4',
        'UA',
      );

      expect(authTokenAppService.findActiveByUserId.calledWith(userId)).to.equal(true);
      expect(authTokenAppService.markRevoked.callCount).to.equal(2);
      expect(authorizationSessionInvalidation.revokeAllSessionsForUser.calledWith(userId)).to.equal(true);
      expect(userRepository.purgeAndDeleteUser.calledWith(userId)).to.equal(true);
      expect(result.summary).to.deep.equal(summary);
      sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
        userId: null,
        eventType: 'duplicate_account_resolved',
        metadata: sinon.match({ deletedUserId: userId }),
      }));
    });
  });
});
