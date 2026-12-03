import { IdentityLinkConflictError } from '../../../../user/domain/errors/IdentityLinkConflictError.js';
import * as chai from "chai";
import { expect } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";

chai.use(chaiAsPromised);
import { AuthAppServiceImpl } from "./AuthAppServiceImpl.js";
import { UserService } from "../../../../user/domain/services/UserService.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { TokenService } from "../../../../../shared/interfaces/TokenService.js";
import { UserAppService } from "../../../../user/application/services/UserAppService.js";
import { User } from "../../../../user/domain/models/User.js";
import { UserIdentity } from "../../../../user/domain/models/UserIdentity.js";
import { BearerTokenInfo } from "../../../../../shared/types/authTypes.js";
import { UserServiceImpl } from "../../../../user/domain/services/UserServiceImpl.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { TokenServiceImpl } from "../../../infrastructure/services/TokenServiceImpl.js";
import { UserAppServiceImpl } from "../../../../user/application/services/UserAppServiceImpl.js";
import { EmailService } from "../../../../../core/domain/ports/services/EmailService.js";
import { EmailServiceImpl } from "../../../../../core/infrastructure/services/email/EmailServiceImpl.js";
import { AuthTokenAppService } from "../tokens/AuthTokenAppService.js";
import { AuthTokenAppServiceImpl } from "../tokens/AuthTokenAppServiceImpl.js";
import { AuthToken } from "../../../domain/models/AuthToken.js";
import { ConfigService } from "@gaia-framework/config";
import { DiscordAuthService } from "../providers/DiscordAuthService.js";
import { SlackAuthService } from "../providers/SlackAuthService.js";
import { TelegramAuthService } from "../providers/TelegramAuthService.js";
import { AppleAuthService } from "../providers/AppleAuthService.js";
import { SecurityEventService } from '../../../../../core/domain/ports/services/security/SecurityEventService.js';
import { SecurityEventServiceImpl } from '../../../../../core/infrastructure/services/security/SecurityEventServiceImpl.js';
import { UserAuthenticatorRepository } from '../../../../user/domain/ports/repositories/UserAuthenticatorRepository.js';
import { UserAuthenticatorRepositoryImpl } from '../../../../user/infrastructure/persistence/repositories/UserAuthenticatorRepositoryImpl.js';
import { PasskeyWebAuthnService } from '../passkeys/PasskeyWebAuthnService.js';
import { PasskeyWebAuthnServiceImpl } from '../passkeys/PasskeyWebAuthnServiceImpl.js';
import { AllowedUserAppService } from '../access-control/AllowedUserAppService.js';
import { AllowedUserAppServiceImpl } from '../access-control/AllowedUserAppServiceImpl.js';
import { PasskeyAaguidCatalogService } from '../passkeys/PasskeyAaguidCatalogService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { TotpRecoveryCodeRepository } from '../../../domain/ports/repositories/TotpRecoveryCodeRepository.js';
import { TotpService } from '../totp/TotpService.js';
import { UserAuthenticator } from '../../../../user/domain/models/UserAuthenticator.js';
import { AssuranceEvaluationService } from '../../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import { AssurancePolicyService } from '../../../../../core/domain/ports/services/assurance/AssurancePolicyService.js';
import { NotificationAppService } from '../../../../notifications/application/services/notifications/NotificationAppService.js';
import { AuthorizationSessionService } from '../sessions/AuthorizationSessionService.js';
import type { DatabaseTransactionContext, DatabaseUnitOfWork } from '../../../../../shared/persistence/DatabaseUnitOfWork.js';

describe("AuthAppServiceImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let userService: sinon.SinonStubbedInstance<UserService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let tokenService: sinon.SinonStubbedInstance<TokenService>;
  let userAppService: sinon.SinonStubbedInstance<UserAppService>;
  let emailService: sinon.SinonStubbedInstance<EmailService>;
  let authTokenAppService: sinon.SinonStubbedInstance<AuthTokenAppService>;
  let userAuthenticatorRepository: sinon.SinonStubbedInstance<UserAuthenticatorRepository>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let appleAuthService: sinon.SinonStubbedInstance<AppleAuthService>;
  let discordAuthService: sinon.SinonStubbedInstance<DiscordAuthService>;
  let slackAuthService: sinon.SinonStubbedInstance<SlackAuthService>;
  let telegramAuthService: sinon.SinonStubbedInstance<TelegramAuthService>;
  let passkeyWebAuthnService: sinon.SinonStubbedInstance<PasskeyWebAuthnService>;
  let passkeyAaguidCatalogService: sinon.SinonStubbedInstance<PasskeyAaguidCatalogService>;
  let totpRecoveryCodeRepository: sinon.SinonStubbedInstance<TotpRecoveryCodeRepository>;
  let totpService: sinon.SinonStubbedInstance<TotpService>;
  let allowedUserAppService: sinon.SinonStubbedInstance<AllowedUserAppService>;
  let securityEventService: sinon.SinonStubbedInstance<SecurityEventService>;
  let assuranceEvaluationService: sinon.SinonStubbedInstance<AssuranceEvaluationService>;
  let assurancePolicyService: sinon.SinonStubbedInstance<AssurancePolicyService>;
  let notificationAppService: sinon.SinonStubbedInstance<NotificationAppService>;
  let authorizationSessionService: sinon.SinonStubbedInstance<AuthorizationSessionService>;
  let transactions: DatabaseUnitOfWork;
  let transactionContext: DatabaseTransactionContext;
  let service: AuthAppServiceImpl;

  const createUser = (overrides: Partial<User> = {}): User => ({
    id: "user-1",
    email: "test@example.com",
    name: "Test User",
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
    verifiedAt: new Date("2026-01-01T00:00:00.000Z"),
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  });

  const createAuthToken = (overrides: Partial<AuthToken> = {}): AuthToken => ({
    id: "token-1",
    userId: "user-1",
    tokenHash: Buffer.from("hash"),
    type: "email_confirmation",
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    usedAt: null,
    revokedAt: null,
    requestedIp: null,
    requestedUserAgent: null,
    consumedIp: null,
    consumedUserAgent: null,
    metadata: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  });

  const createAuthenticator = (overrides: Partial<UserAuthenticator> = {}): UserAuthenticator => ({
    id: 'authenticator-1',
    userId: 'user-1',
    type: 'webauthn',
    signCount: 0,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  });

  const stubGeneratedTokens = (_userId = "user-1") => {
    const accessTokenInfo: BearerTokenInfo = {
      token: "access-token",
      type: "bearer",
      issuedAt: new Date("2026-01-01T00:00:00.000Z"),
      expiresAt: new Date("2026-01-01T01:00:00.000Z"),
    };
    tokenService.generateBearerToken.returns(accessTokenInfo);
    authorizationSessionService.create.resolves({
      access_token: "access-token", token_type: "Bearer", expires_in: 900,
      refresh_token: "refresh-token", scope: "openid profile offline_access",
      session: {
        id: "session-1", clientId: "gaia-web", clientLabel: "GAIA Web", scopes: ["openid", "profile", "offline_access"],
        assuranceLevel: "baseline", createdAt: new Date().toISOString(), lastUsedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(), current: true,
      },
    });
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    userService = sandbox.createStubInstance<UserService>(UserServiceImpl);
    loggerService = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    tokenService = sandbox.createStubInstance<TokenService>(TokenServiceImpl);
    userAppService = sandbox.createStubInstance<UserAppService>(UserAppServiceImpl);
    emailService = sandbox.createStubInstance<EmailService>(EmailServiceImpl);
    emailService.isDeliveryEnabled.returns(true);
    authTokenAppService = sandbox.createStubInstance<AuthTokenAppService>(AuthTokenAppServiceImpl);
    userAuthenticatorRepository = sandbox.createStubInstance<UserAuthenticatorRepository>(UserAuthenticatorRepositoryImpl);
    configService = sandbox.createStubInstance<ConfigService>(ConfigService);
    appleAuthService = {
      generateAuthUrl: sandbox.stub(),
      createAppleClientSecret: sandbox.stub(),
      exchangeCodeForTokens: sandbox.stub(),
      decodeIdToken: sandbox.stub(),
      verifyIdToken: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<AppleAuthService>;
    discordAuthService = {
      validateConfiguration: sandbox.stub(),
      generateLinkAuthorizationUrl: sandbox.stub(),
      exchangeCodeForIdentity: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<DiscordAuthService>;
    slackAuthService = {
      generateLinkAuthorizationUrl: sandbox.stub(),
      exchangeCodeForIdentity: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<SlackAuthService>;
    telegramAuthService = {
      generateLinkAuthorizationUrl: sandbox.stub(),
      exchangeCodeForIdentity: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<TelegramAuthService>;
    passkeyWebAuthnService = sandbox.createStubInstance<PasskeyWebAuthnService>(PasskeyWebAuthnServiceImpl as any);
    passkeyAaguidCatalogService = {
      resolve: sandbox.stub().resolves(undefined),
      resolveMany: sandbox.stub().resolves(new Map()),
    } as unknown as sinon.SinonStubbedInstance<PasskeyAaguidCatalogService>;
    totpRecoveryCodeRepository = {
      createMany: sandbox.stub().resolves([]),
      findActiveByUserId: sandbox.stub().resolves([]),
      markUsed: sandbox.stub().resolves(),
      revokeActiveByUserId: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<TotpRecoveryCodeRepository>;
    totpService = {
      generateEnrollment: sandbox.stub(),
      verifyCode: sandbox.stub().returns(false),
      encryptSecret: sandbox.stub().returns('encrypted-secret'),
      decryptSecret: sandbox.stub().returns('plain-secret'),
      generateBackupCodes: sandbox.stub().returns([]),
      hashBackupCode: sandbox.stub().resolves('hashed-code'),
      verifyBackupCode: sandbox.stub().resolves(false),
      normalizeCode: sandbox.stub().callsFake((code: string) => code),
    } as unknown as sinon.SinonStubbedInstance<TotpService>;
    allowedUserAppService = sandbox.createStubInstance<AllowedUserAppService>(AllowedUserAppServiceImpl as any);
    securityEventService = sandbox.createStubInstance<SecurityEventService>(SecurityEventServiceImpl as any);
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
    authorizationSessionService = {
      create: sandbox.stub(),
      rotate: sandbox.stub(),
      revokeByRefreshToken: sandbox.stub(),
      validateActive: sandbox.stub(),
      list: sandbox.stub(),
      revoke: sandbox.stub(),
      revokeOthers: sandbox.stub(),
      revokeAll: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<AuthorizationSessionService>;
    transactionContext = {} as DatabaseTransactionContext;
    transactions = {
      execute: sandbox.stub().callsFake(async work => work(transactionContext)),
    } as unknown as DatabaseUnitOfWork;
    assuranceEvaluationService = {
      evaluate: sandbox.stub().returns({
        satisfied: true,
        enabled: true,
        action: 'account_deletion',
        currentLevel: 'phishing_resistant',
        requiredLevel: 'baseline',
        methods: ['passkey'],
        reason: 'met',
      }),
    } as unknown as sinon.SinonStubbedInstance<AssuranceEvaluationService>;
    assurancePolicyService = {
      isEnabled: sandbox.stub().returns(true),
      getRecentAuthMaxAgeMinutes: sandbox.stub().returns(15),
      getRequirement: sandbox.stub().returns({
        action: 'account_deletion',
        requiredLevel: 'baseline',
        allowApiKey: false,
        allowTotp: true,
      }),
      listProtectedActions: sandbox.stub().returns([]),
    } as unknown as sinon.SinonStubbedInstance<AssurancePolicyService>;
    allowedUserAppService.isAllowed.resolves(true);

    configService.getString.callsFake((key) => {
      switch (key) {
        case "auth.passwordResetTokenHmacKey":
          return "password-reset-secret";
        case "auth.emailConfirmationTokenHmacKey":
          return "email-confirmation-secret";
        case "auth.identityLinkTokenHmacKey":
          return "identity-link-secret";
        case "frontendBaseUrl":
          return "http://localhost:3000";
        default:
          return "test-value";
      }
    });
    configService.getStringArray.withArgs('frontendAllowedUrls').returns(['http://localhost:3000']);

    service = new AuthAppServiceImpl(
      userService,
      loggerService,
      tokenService,
      userAppService,
      emailService,
      configService,
      authTokenAppService,
      userAuthenticatorRepository,
      appleAuthService,
      discordAuthService,
      slackAuthService,
      telegramAuthService,
      passkeyWebAuthnService,
      passkeyAaguidCatalogService,
      totpRecoveryCodeRepository,
      totpService,
      allowedUserAppService,
      securityEventService,
      assuranceEvaluationService,
      assurancePolicyService,
      notificationAppService,
      authorizationSessionService,
      transactions,
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('requires an OAuth client when rotating a refresh token', async () => {
    await expect(service.validateRefreshToken('refresh-token')).to.be.rejectedWith('OAuth client is required');
    sinon.assert.notCalled(authorizationSessionService.rotate);
  });

  it("logs in a valid email user and returns access and refresh tokens", async () => {
    const user = createUser();
    userService.validateUserByEmail.resolves(user);
    userService.findByUserId.resolves(user);
    stubGeneratedTokens();

    const result = await service.loginByEmail("test@example.com", "pass");

    if ('requiresTotp' in result) {
      throw new Error('Expected token response');
    }

    expect(result.access_token).to.equal("access-token");
    expect(result.refresh_token).to.equal("refresh-token");
    sinon.assert.calledOnce(authorizationSessionService.create);
  });

  it('delegates refresh rotation to the authorization-session service', async () => {
    authorizationSessionService.rotate.resolves({
      access_token: 'access-token', token_type: 'Bearer', expires_in: 900, refresh_token: 'refresh-token', scope: 'cli',
      session: { id: 'session-1', clientId: 'gaia-cli', clientLabel: 'GAIA CLI', scopes: ['cli'], assuranceLevel: 'baseline',
        createdAt: new Date().toISOString(), lastUsedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), current: true },
    });
    await service.validateRefreshToken('refresh-token', 'gaia-cli');
    sinon.assert.calledWithExactly(authorizationSessionService.rotate, 'refresh-token', 'gaia-cli');
  });

  it("rejects email login when the user is pending", async () => {
    userService.validateUserByEmail.resolves(createUser({ status: "pending" }));

    await expect(service.loginByEmail("test@example.com", "pass")).to.be.rejectedWith(
      "Please confirm your email before signing in."
    );
  });

  it("logs in a Microsoft Entra user via user registration flow", async () => {
    const tenantId = '00000000-0000-4000-8000-000000000001';
    configService.getOptionalString.withArgs('auth.providers.msentra.appRegistrationTenantId').returns(tenantId);
    userAppService.registerMsEntraUser.resolves(createUser({ id: "msentra-user" }));
    userService.findByUserId.resolves(createUser({ id: 'msentra-user' }));
    stubGeneratedTokens("msentra-user");

    const result = await service.loginWithMsEntra({
      accountType: 'organization',
      tenantId,
      subjectId: '00000000-0000-4000-8000-000000000002',
      email: 'test@example.com',
      displayName: 'Ms User',
      delegatedScopes: ['api.access'],
    });

    if ('requiresTotp' in result) {
      throw new Error('Expected token response');
    }

    expect(result.access_token).to.equal("access-token");
    sinon.assert.calledOnceWithExactly(userAppService.registerMsEntraUser, {
      providerUserId: '00000000-0000-4000-8000-000000000002',
      providerNamespace: `entra-org:${tenantId}`,
      email: 'test@example.com',
      name: 'Ms User',
    });
    sinon.assert.calledWith(authorizationSessionService.create, sinon.match({
      authenticationProvider: 'msentra',
      authenticationAccountType: 'organization',
      authenticationTenantId: tenantId,
    }));
  });

  it('registers a newly allowed organization under its tenant-qualified namespace', async () => {
    const appTenantId = '00000000-0000-4000-8000-000000000001';
    const otherTenantId = '00000000-0000-4000-8000-000000000003';
    configService.getOptionalString.withArgs('auth.providers.msentra.appRegistrationTenantId').returns(appTenantId);
    userAppService.registerMsEntraUser.resolves(createUser({ id: 'msentra-user' }));
    userService.findByUserId.resolves(createUser({ id: 'msentra-user' }));
    stubGeneratedTokens('msentra-user');

    await service.loginWithMsEntra({
      accountType: 'organization', tenantId: otherTenantId,
      subjectId: '00000000-0000-4000-8000-000000000002',
      email: 'test@example.com', delegatedScopes: ['api.access'],
    });

    sinon.assert.calledWith(userAppService.registerMsEntraUser, sinon.match({
      providerNamespace: `entra-org:${otherTenantId}`,
    }));
  });

  it('returns a totp challenge when local login requires an enrolled authenticator app', async () => {
    userService.validateUserByEmail.resolves(createUser());
    userAuthenticatorRepository.findActiveByUserId.resolves([
      createAuthenticator({
        type: 'totp',
        secretEncrypted: 'encrypted-secret',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: 'totp_login_challenge' as any, userId: 'user-1' }));
    configService.getOptionalBoolean.callsFake((key) => {
      if (key === 'auth.totp.enabled' || key === 'auth.totp.allowForLogin' || key === 'auth.totp.requireForLocalLoginWhenEnrolled') {
        return true;
      }
      return undefined;
    });

    const result = await service.loginByEmail('test@example.com', 'pass');

    expect('requiresTotp' in result && result.requiresTotp).to.equal(true);
    if ('requiresTotp' in result && result.requiresTotp) {
      expect(result.primaryAuthMethod).to.equal('password');
    }
    sinon.assert.calledOnce(authTokenAppService.create);
  });

  it('completes a totp login challenge and issues an elevated session', async () => {
    stubGeneratedTokens();
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      type: 'totp_login_challenge' as any,
      userId: 'user-1',
      metadata: { primaryAuthMethod: 'password' },
    }));
    userAuthenticatorRepository.findActiveByUserId.resolves([
      createAuthenticator({
        type: 'totp',
        secretEncrypted: 'encrypted-secret',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);
    userService.findByUserId.resolves(createUser());
    totpService.normalizeCode.returns('123456');
    totpService.decryptSecret.returns('plain-secret');
    totpService.verifyCode.returns(true);
    configService.getOptionalBoolean.callsFake((key) => {
      if (key === 'auth.totp.enabled' || key === 'auth.totp.allowForLogin' || key === 'auth.clients.web.totpEnabled') {
        return true;
      }
      return undefined;
    });

    const result = await service.completeTotpLogin({
      challengeToken: 'challenge-token',
      code: '123456',
      ip: '127.0.0.1',
      userAgent: 'test-agent',
    });

    expect(result.access_token).to.equal('access-token');
    sinon.assert.calledOnce(userAuthenticatorRepository.save);
    sinon.assert.calledOnce(authTokenAppService.markUsed);
  });

  it('records a totp verification failure before rejecting an invalid login code', async () => {
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      type: 'totp_login_challenge' as any,
      userId: 'user-1',
      metadata: { primaryAuthMethod: 'password' },
    }));
    userAuthenticatorRepository.findActiveByUserId.resolves([
      createAuthenticator({
        type: 'totp',
        secretEncrypted: 'encrypted-secret',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);
    totpService.normalizeCode.returns('123456');
    totpService.decryptSecret.returns('plain-secret');
    totpService.verifyCode.returns(false);
    securityEventService.countRecent.resolves(0);
    configService.getOptionalBoolean.callsFake((key) => {
      if (key === 'auth.totp.enabled' || key === 'auth.totp.allowForLogin' || key === 'auth.clients.web.totpEnabled') {
        return true;
      }
      if (key === 'auth.totp.backupCodesEnabled') {
        return false;
      }
      return undefined;
    });
    configService.getOptionalNumber.callsFake((key) => {
      if (key === 'auth.totp.maxFailedAttempts') {
        return 5;
      }
      if (key === 'auth.totp.lockoutWindowMinutes') {
        return 10;
      }
      return undefined;
    });

    await expect(service.completeTotpLogin({
      challengeToken: 'challenge-token',
      code: '123456',
      ip: '127.0.0.1',
      userAgent: 'test-agent',
    })).to.be.rejectedWith('Invalid authenticator app code');

    sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
      eventType: 'totp_verification_failed',
      outcome: 'failure',
      metadata: sinon.match({ flow: 'login', reason: 'invalid_totp_code' }),
    }));
  });

  it('blocks totp login after too many recent failures within the lockout window', async () => {
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      type: 'totp_login_challenge' as any,
      userId: 'user-1',
      metadata: { primaryAuthMethod: 'password' },
    }));
    userAuthenticatorRepository.findActiveByUserId.resolves([
      createAuthenticator({
        type: 'totp',
        secretEncrypted: 'encrypted-secret',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);
    securityEventService.countRecent.resolves(5);
    configService.getOptionalBoolean.callsFake((key) => {
      if (key === 'auth.totp.enabled' || key === 'auth.totp.allowForLogin' || key === 'auth.clients.web.totpEnabled') {
        return true;
      }
      return undefined;
    });
    configService.getOptionalNumber.callsFake((key) => {
      if (key === 'auth.totp.maxFailedAttempts') {
        return 5;
      }
      if (key === 'auth.totp.lockoutWindowMinutes') {
        return 10;
      }
      return undefined;
    });

    await expect(service.completeTotpLogin({
      challengeToken: 'challenge-token',
      code: '123456',
      ip: '127.0.0.1',
      userAgent: 'test-agent',
    })).to.be.rejectedWith('Too many invalid authenticator app attempts. Please wait before trying again.');

    sinon.assert.notCalled(totpService.verifyCode);
    sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
      eventType: 'totp_verification_blocked',
      outcome: 'blocked',
      metadata: sinon.match({ flow: 'login', maxFailedAttempts: 5, lockoutWindowMinutes: 10 }),
    }));
  });

  it("delegates email confirmation to the user service", async () => {
    userService.confirmEmail.resolves();

    await service.confirmEmail("confirm-token");

    sinon.assert.calledOnceWithExactly(userService.confirmEmail, "confirm-token");
  });

  it("starts a Microsoft self-service verification challenge for a linked identity", async () => {
    userService.findByUserId.resolves(createUser());
    userService.getUserIdentities.resolves([createIdentity({
      provider: 'msentra',
      providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
      providerUserId: 'oid-1',
      email: 'test@example.com',
    })]);
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: 'self_service_verification_challenge' as any }));
    securityEventService.record.resolves({} as any);

    const result = await service.startSelfServiceVerification({
      actorUserId: 'user-1',
      provider: 'msentra',
      redirectUri: 'http://localhost:3000/settings',
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    expect(result.provider).to.equal('msentra');
    expect(result.challengeToken).to.be.a('string');
    sinon.assert.calledOnce(authTokenAppService.create);
  });

  it("completes a Microsoft self-service verification challenge for the matching linked identity", async () => {
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      type: 'self_service_verification_challenge' as any,
      metadata: { provider: 'msentra' },
    }));
    userService.findByUserId.resolves(createUser());
    userService.getUserIdentities.resolves([createIdentity({
      provider: 'msentra',
      providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
      providerUserId: 'oid-1',
      email: 'test@example.com',
    })]);
    authTokenAppService.markUsed.resolves();
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: 'self_service_verification' as any }));
    securityEventService.record.resolves({} as any);

    const result = await service.completeMsEntraSelfServiceVerification('challenge-token', {
      accountType: 'organization', tenantId: '00000000-0000-4000-8000-000000000001',
      subjectId: 'oid-1', email: 'test@example.com', delegatedScopes: ['api.access'],
    }, '1.2.3.4', 'UA');

    expect(result.provider).to.equal('msentra');
    expect(result.providerUserId).to.equal('oid-1');
    expect(result.verificationToken).to.be.a('string');
    sinon.assert.calledOnce(securityEventService.record);
  });

  it('completes Microsoft self-service verification for one of multiple linked Microsoft identities', async () => {
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      type: 'self_service_verification_challenge' as any,
      metadata: { provider: 'msentra' },
    }));
    userService.findByUserId.resolves(createUser());
    userService.getUserIdentities.resolves([
      createIdentity({
        id: 'identity-1',
        provider: 'msentra',
        providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
        providerUserId: 'oid-1',
        email: 'first@example.com',
      }),
      createIdentity({
        id: 'identity-2',
        provider: 'msentra',
        providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
        providerUserId: 'oid-2',
        email: 'second@example.com',
      }),
    ]);
    authTokenAppService.markUsed.resolves();
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: 'self_service_verification' as any }));
    securityEventService.record.resolves({} as any);

    const result = await service.completeMsEntraSelfServiceVerification('challenge-token', {
      accountType: 'organization', tenantId: '00000000-0000-4000-8000-000000000001',
      subjectId: 'oid-2', email: 'second@example.com', delegatedScopes: ['api.access'],
    }, '1.2.3.4', 'UA');

    expect(result.provider).to.equal('msentra');
    expect(result.providerUserId).to.equal('oid-2');
    sinon.assert.calledWithMatch(authTokenAppService.create, sinon.match({
      metadata: sinon.match({
        provider: 'msentra',
        providerUserId: 'oid-2',
      }),
    }));
  });

  it('starts a passkey login challenge without a prior user session', async () => {
    authTokenAppService.create.resolves(createAuthToken({ userId: null, type: 'passkey_login_challenge' as any }));
    passkeyWebAuthnService.generateAuthenticationOptions.resolves({
      challenge: 'login-challenge',
    } as any);
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);
    configService.getOptionalBoolean.withArgs('auth.clients.web.passkeyLoginEnabled').returns(true);
    configService.getOptionalNumber.withArgs('auth.webauthn.challengeTtlMinutes').returns(5);
    securityEventService.record.resolves({} as any);

    const result = await service.startPasskeyLogin({
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    expect(result.challengeToken).to.be.a('string');
    expect(result.options.challenge).to.equal('login-challenge');
    sinon.assert.calledOnce(passkeyWebAuthnService.generateAuthenticationOptions);
  });

  it('completes passkey login and issues bearer and refresh tokens', async () => {
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      userId: null,
      type: 'passkey_login_challenge' as any,
      metadata: { webauthnChallenge: 'login-challenge' },
    }));
    userAuthenticatorRepository.findByCredentialId.resolves({
      id: 'auth-1',
      userId: 'user-1',
      type: 'webauthn',
      provider: 'passkey',
      credentialId: 'credential-1',
      publicKey: Buffer.from('public-key').toString('base64url'),
      signCount: 1,
      transports: ['internal'] as any,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      lastUsedAt: null,
      revokedAt: null,
    });
    userService.findByUserId.resolves(createUser());
    userService.getUserIdentities.resolves([createIdentity()]);
    passkeyWebAuthnService.verifyAuthenticationResponse.resolves({
      credentialId: 'credential-1',
      newCounter: 2,
      backedUp: true,
      deviceType: 'multiDevice',
    });
    userAuthenticatorRepository.recordPasskeyUse.resolves(true);
    authTokenAppService.markUsed.resolves();
    securityEventService.record.resolves({} as any);
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);
    configService.getOptionalBoolean.withArgs('auth.clients.web.passkeyLoginEnabled').returns(true);
    stubGeneratedTokens();

    const result = await service.completePasskeyLogin({
      challengeToken: 'challenge-token',
      response: { id: 'credential-1' },
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    expect(result.access_token).to.equal('access-token');
    expect(result.refresh_token).to.equal('refresh-token');
    sinon.assert.calledOnce(userAuthenticatorRepository.recordPasskeyUse);
    sinon.assert.calledOnce(authorizationSessionService.create);
  });

  it('starts passkey enrollment for an active user', async () => {
    userService.findByUserId.resolves(createUser());
    userAuthenticatorRepository.findActiveByUserId.resolves([]);
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: 'passkey_enrollment_challenge' as any }));
    passkeyWebAuthnService.generateRegistrationOptions.resolves({
      challenge: 'registration-challenge',
      rp: { id: 'gaia.local', name: 'GAIA' },
      user: { id: 'user-1', name: 'test@example.com', displayName: 'Test User' },
      pubKeyCredParams: [],
    } as any);
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);
    configService.getOptionalNumber.withArgs('auth.webauthn.challengeTtlMinutes').returns(5);
    securityEventService.record.resolves({} as any);

    const result = await service.startPasskeyEnrollment({
      actorUserId: 'user-1',
      nickname: 'Laptop',
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    expect(result.challengeToken).to.be.a('string');
    expect(result.options.challenge).to.equal('registration-challenge');
    sinon.assert.calledOnce(passkeyWebAuthnService.generateRegistrationOptions);
  });

  it('rejects passkey enrollment start when authenticator policy disables passkeys', async () => {
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);
    configService.getOptional.withArgs('auth.webauthn.authenticatorPolicy.mode').returns('none');

    await expect(service.startPasskeyEnrollment({
      actorUserId: 'user-1',
      ip: '1.2.3.4',
      userAgent: 'UA',
    })).to.be.rejectedWith('Passkey enrollment is disabled by authenticator policy');

    sinon.assert.notCalled(passkeyWebAuthnService.generateRegistrationOptions);
  });

  it('records a failed passkey enrollment attempt when verification fails', async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'passkey-enrollment-token',
      type: 'passkey_enrollment_challenge' as any,
      metadata: { webauthnChallenge: 'registration-challenge' },
    }));
    passkeyWebAuthnService.verifyRegistrationResponse.rejects(new Error('registration verification failed'));
    securityEventService.record.resolves({} as any);
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);

    await expect(service.completePasskeyEnrollment({
      actorUserId: 'user-1',
      challengeToken: 'challenge-token',
      response: { id: 'credential-1' },
      ip: '1.2.3.4',
      userAgent: 'UA',
    })).to.be.rejectedWith('registration verification failed');

    sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
      userId: 'user-1',
      eventType: 'passkey_enrollment_failed',
      outcome: 'failure',
      metadata: sinon.match({ reason: 'registration verification failed' }),
    }));
  });

  it('rejects passkey enrollment completion when the authenticator AAGUID is not allowed', async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'passkey-enrollment-token',
      type: 'passkey_enrollment_challenge' as any,
      metadata: { webauthnChallenge: 'registration-challenge' },
    }));
    passkeyWebAuthnService.verifyRegistrationResponse.resolves({
      credentialId: 'credential-1',
      publicKey: Buffer.from('public-key').toString('base64url'),
      counter: 1,
      transports: ['internal'],
      aaguid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      backedUp: false,
      deviceType: 'singleDevice',
    });
    securityEventService.record.resolves({} as any);
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);
    configService.getOptional.withArgs('auth.webauthn.authenticatorPolicy.mode').returns('allow');
    configService.getOptionalStringArray.withArgs('auth.webauthn.authenticatorPolicy.allowedAaguids').returns([
      '08987058-cadc-4b81-b6e1-30de50dcbe96',
    ]);

    await expect(service.completePasskeyEnrollment({
      actorUserId: 'user-1',
      challengeToken: 'challenge-token',
      response: { id: 'credential-1' },
      ip: '1.2.3.4',
      userAgent: 'UA',
    })).to.be.rejectedWith('This passkey authenticator is not allowed for enrollment by policy');

    sinon.assert.notCalled(userAuthenticatorRepository.save);
  });

  it('creates a notification after passkey enrollment succeeds', async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'passkey-enrollment-token',
      type: 'passkey_enrollment_challenge' as any,
      metadata: { webauthnChallenge: 'registration-challenge', passkeyNickname: 'Laptop' },
    }));
    passkeyWebAuthnService.verifyRegistrationResponse.resolves({
      credentialId: 'credential-1',
      publicKey: Buffer.from('public-key').toString('base64url'),
      counter: 1,
      transports: ['internal'],
      aaguid: '08987058-cadc-4b81-b6e1-30de50dcbe96',
      backedUp: true,
      deviceType: 'multiDevice',
    });
    userAuthenticatorRepository.findByCredentialId.resolves(null);
    userAuthenticatorRepository.save.resolves();
    authTokenAppService.markUsed.resolves();
    securityEventService.record.resolves({} as any);
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);
    configService.getOptional.withArgs('auth.webauthn.authenticatorPolicy.mode').returns('allow');
    configService.getOptionalStringArray.withArgs('auth.webauthn.authenticatorPolicy.allowedAaguids').returns([
      '08987058-cadc-4b81-b6e1-30de50dcbe96',
    ]);

    const result = await service.completePasskeyEnrollment({
      actorUserId: 'user-1',
      challengeToken: 'challenge-token',
      response: { id: 'credential-1' },
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    expect(result.id).to.be.a('string');
    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: 'user-1',
      type: 'security.passkey_enrolled',
      title: 'Passkey added: Laptop',
      preview: 'Passkey "Laptop" was added to your account.',
      sourceId: sinon.match.string,
    }));
    sinon.assert.calledOnceWithExactly(emailService.sendPasskeyEnrolledEmail, 'test@example.com', {
      name: 'Test User',
      label: 'Laptop',
      deviceType: 'multiDevice',
      backedUp: true,
    });
  });

  it('creates a notification after TOTP enrollment succeeds', async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'totp-enrollment-token',
      type: 'totp_enrollment_challenge' as any,
      metadata: { totpSecretEncrypted: 'encrypted-secret' },
    }));
    totpService.decryptSecret.withArgs('encrypted-secret').returns('decrypted-secret');
    totpService.verifyCode.withArgs('decrypted-secret', '123456').returns(true);
    totpService.generateBackupCodes.returns(['code-1', 'code-2']);
    totpService.hashBackupCode.onFirstCall().resolves('hash-1');
    totpService.hashBackupCode.onSecondCall().resolves('hash-2');
    userAuthenticatorRepository.save.resolves();
    authTokenAppService.markUsed.resolves();
    totpRecoveryCodeRepository.revokeActiveByUserId.resolves();
    totpRecoveryCodeRepository.createMany.resolves();
    securityEventService.record.resolves({} as any);
    configService.getOptionalBoolean.withArgs('auth.totp.enabled').returns(true);
    configService.getOptionalBoolean.withArgs('auth.clients.web.totpEnabled').returns(true);
    configService.getOptionalBoolean.withArgs('auth.totp.backupCodesEnabled').returns(true);

    const result = await service.completeTotpEnrollment({
      actorUserId: 'user-1',
      challengeToken: 'challenge-token',
      code: '123456',
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    expect(result.authenticatorId).to.be.a('string');
    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: 'user-1',
      type: 'security.totp_enrolled',
      title: 'Authenticator app enabled',
      preview: 'Authenticator app verification is now enabled for your account. 2 recovery codes were generated for backup sign-in.',
      sourceId: sinon.match.string,
    }));
    sinon.assert.calledOnceWithExactly(emailService.sendTotpEnrolledEmail, 'test@example.com', {
      name: 'Test User',
      recoveryCodeCount: 2,
    });
  });

  it('rejects passkey login when the stored authenticator AAGUID is not allowed', async () => {
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      userId: null,
      type: 'passkey_login_challenge' as any,
      metadata: { webauthnChallenge: 'login-challenge' },
    }));
    userAuthenticatorRepository.findByCredentialId.resolves({
      id: 'auth-1',
      userId: 'user-1',
      type: 'webauthn',
      provider: 'passkey',
      credentialId: 'credential-1',
      publicKey: Buffer.from('public-key').toString('base64url'),
      signCount: 1,
      transports: ['internal'] as any,
      aaguid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      lastUsedAt: null,
      revokedAt: null,
    });
    userService.findByUserId.resolves(createUser());
    userService.getUserIdentities.resolves([createIdentity()]);
    securityEventService.record.resolves({} as any);
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);
    configService.getOptionalBoolean.withArgs('auth.clients.web.passkeyLoginEnabled').returns(true);
    configService.getOptional.withArgs('auth.webauthn.authenticatorPolicy.mode').returns('allow');
    configService.getOptionalStringArray.withArgs('auth.webauthn.authenticatorPolicy.allowedAaguids').returns([
      '08987058-cadc-4b81-b6e1-30de50dcbe96',
    ]);

    await expect(service.completePasskeyLogin({
      challengeToken: 'challenge-token',
      response: { id: 'credential-1' },
      ip: '1.2.3.4',
      userAgent: 'UA',
    })).to.be.rejectedWith('This passkey authenticator is not allowed for sign-in by policy');

    sinon.assert.notCalled(userAuthenticatorRepository.save);
    sinon.assert.notCalled(passkeyWebAuthnService.verifyAuthenticationResponse);
  });

  it('creates an action-scoped passkey verification token after step-up succeeds', async () => {
    userService.findByUserId.resolves(createUser());
    userAuthenticatorRepository.findActiveByUserId.resolves([{
      id: 'auth-1',
      userId: 'user-1',
      type: 'webauthn',
      provider: 'passkey',
      credentialId: 'credential-1',
      publicKey: Buffer.from('public-key').toString('base64url'),
      signCount: 1,
      transports: ['internal'] as any,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      lastUsedAt: null,
      revokedAt: null,
    }]);
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: 'passkey_step_up_challenge' as any }));
    passkeyWebAuthnService.generateAuthenticationOptions.resolves({
      challenge: 'step-up-challenge',
      allowCredentials: [],
    } as any);
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);
    configService.getOptionalBoolean.withArgs('auth.clients.web.passkeyStepUpEnabled').returns(true);
    configService.getOptionalNumber.withArgs('auth.webauthn.challengeTtlMinutes').returns(5);
    securityEventService.record.resolves({} as any);

    const start = await service.startPasskeyStepUp({
      actorUserId: 'user-1',
      action: 'account_deletion',
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    sinon.assert.calledWithMatch(passkeyWebAuthnService.generateAuthenticationOptions, {
      userVerification: 'required',
    });

    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'passkey-challenge',
      type: 'passkey_step_up_challenge' as any,
      metadata: { requestedAction: 'account_deletion', webauthnChallenge: 'step-up-challenge' },
    }));
    userAuthenticatorRepository.findByCredentialId.resolves({
      id: 'auth-1',
      userId: 'user-1',
      type: 'webauthn',
      provider: 'passkey',
      credentialId: 'credential-1',
      publicKey: Buffer.from('public-key').toString('base64url'),
      signCount: 1,
      transports: ['internal'] as any,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      lastUsedAt: null,
      revokedAt: null,
    });
    passkeyWebAuthnService.verifyAuthenticationResponse.resolves({
      credentialId: 'credential-1',
      newCounter: 2,
      backedUp: true,
      deviceType: 'multiDevice',
    });
    authTokenAppService.create.resolves(createAuthToken({ type: 'passkey_step_up_verification' as any }));
    userAuthenticatorRepository.recordPasskeyUse.resolves(true);
    authTokenAppService.markUsed.resolves();
    configService.getOptionalNumber.withArgs('auth.selfServiceVerification.tokenTtlMinutes').returns(10);

    const completion = await service.completePasskeyStepUp({
      actorUserId: 'user-1',
      action: 'account_deletion',
      challengeToken: start.challengeToken,
      response: { id: 'credential-1' },
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    expect(completion.action).to.equal('account_deletion');
    expect(completion.verificationToken).to.be.a('string');
    sinon.assert.calledTwice(authTokenAppService.create);
  });

  it('filters disallowed authenticators out of passkey step-up start', async () => {
    userService.findByUserId.resolves(createUser());
    userAuthenticatorRepository.findActiveByUserId.resolves([{
      id: 'auth-1',
      userId: 'user-1',
      type: 'webauthn',
      provider: 'passkey',
      credentialId: 'credential-1',
      publicKey: Buffer.from('public-key').toString('base64url'),
      signCount: 1,
      transports: ['internal'] as any,
      aaguid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      lastUsedAt: null,
      revokedAt: null,
    }]);
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);
    configService.getOptionalBoolean.withArgs('auth.clients.web.passkeyStepUpEnabled').returns(true);
    configService.getOptional.withArgs('auth.webauthn.authenticatorPolicy.mode').returns('allow');
    configService.getOptionalStringArray.withArgs('auth.webauthn.authenticatorPolicy.allowedAaguids').returns([
      '08987058-cadc-4b81-b6e1-30de50dcbe96',
    ]);

    const result = service.startPasskeyStepUp({
      actorUserId: 'user-1',
      action: 'account_deletion',
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    await expect(result).to.be.rejectedWith('No enrolled passkey is available for this account.');
    await result.catch(error => {
      expect(error).to.be.instanceOf(AppError);
      expect(error).to.include({ statusCode: 409, code: 'passkey_not_enrolled' });
    });

    sinon.assert.notCalled(passkeyWebAuthnService.generateAuthenticationOptions);
  });

  it('records a failed passkey step-up attempt when assertion verification fails', async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'passkey-step-up-token',
      type: 'passkey_step_up_challenge' as any,
      metadata: { requestedAction: 'account_deletion', webauthnChallenge: 'step-up-challenge' },
    }));
    userAuthenticatorRepository.findByCredentialId.resolves({
      id: 'auth-1',
      userId: 'user-1',
      type: 'webauthn',
      provider: 'passkey',
      credentialId: 'credential-1',
      publicKey: Buffer.from('public-key').toString('base64url'),
      signCount: 1,
      transports: ['internal'] as any,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      lastUsedAt: null,
      revokedAt: null,
    });
    passkeyWebAuthnService.verifyAuthenticationResponse.rejects(new Error('authentication verification failed'));
    securityEventService.record.resolves({} as any);
    configService.getOptionalBoolean.withArgs('auth.webauthn.enabled').returns(true);
    configService.getOptionalBoolean.withArgs('auth.clients.web.passkeyStepUpEnabled').returns(true);

    await expect(service.completePasskeyStepUp({
      actorUserId: 'user-1',
      action: 'account_deletion',
      challengeToken: 'challenge-token',
      response: { id: 'credential-1' },
      ip: '1.2.3.4',
      userAgent: 'UA',
    })).to.be.rejectedWith('authentication verification failed');

    sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
      userId: 'user-1',
      eventType: 'passkey_step_up_failed',
      outcome: 'failure',
      metadata: sinon.match({
        action: 'account_deletion',
        authenticatorId: 'auth-1',
        credentialId: 'credential-1',
        reason: 'authentication verification failed',
      }),
    }));
  });

  it('creates a WinUI-hosted passkey enrollment action bound to the session and callback', async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: 'self_service_verification_challenge' }));
    configService.getOptionalNumber.withArgs('auth.webauthn.challengeTtlMinutes').returns(5);
    const callback = `http://127.0.0.1:54321/account-access/callback?client_state=${'a'.repeat(43)}`;

    const result = await service.createHostedPasskeyAccountAccess({
      actorUserId: 'user-1',
      sessionId: 'session-1',
      clientId: 'gaia-winui',
      action: 'passkey_enrollment',
      nickname: 'Native nickname',
      redirectUri: callback,
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    expect(result.action).to.equal('passkey_enrollment');
    expect(new URL(result.authorizationUrl).pathname).to.equal('/account-access/passkeys');
    expect(new URL(result.authorizationUrl).searchParams.get('action_token')).to.equal(result.actionToken);
    sinon.assert.calledWithMatch(authTokenAppService.create, {
      userId: 'user-1',
      type: 'self_service_verification_challenge',
      metadata: sinon.match({
        provider: 'passkey',
        requestedAction: 'passkey_enrollment',
        passkeyNickname: 'Native nickname',
        redirectUri: callback,
        sourceSessionId: 'session-1',
        sourceClientId: 'gaia-winui',
      }),
    });
  });

  it('binds a hosted passkey start to its one-time Account Access action', async () => {
    const callback = `http://127.0.0.1:54321/account-access/callback?client_state=${'a'.repeat(43)}`;
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'hosted-action-1',
      type: 'self_service_verification_challenge',
      metadata: {
        provider: 'passkey',
        requestedAction: 'passkey_enrollment',
        passkeyNickname: 'Native nickname',
        redirectUri: callback,
        sourceSessionId: 'session-1',
        sourceClientId: 'gaia-winui',
      },
    }));
    const enrollment = sandbox.stub(service, 'startPasskeyEnrollment').resolves({
      challengeToken: 'challenge-token',
      expiresAt: '2026-08-22T12:05:00.000Z',
      options: { challenge: 'challenge' } as any,
    });

    await service.startHostedPasskeyAccountAccess({
      actionToken: 'hosted-action-token',
      nickname: 'Desktop passkey',
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    sinon.assert.calledOnceWithExactly(enrollment, {
      actorUserId: 'user-1',
      nickname: 'Native nickname',
      ip: '1.2.3.4',
      userAgent: 'UA',
      operationRequestId: 'hosted-action-1',
    });
  });

  it('rejects unregistered or malformed iOS HTTPS returns before creating a hosted action', async () => {
    const root = 'https://chat.example.test';
    const state = 's'.repeat(43);
    configService.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns(['ios']);
    configService.getOptionalStringArray.withArgs('auth.clients.mobile.ios.redirectUris').returns([root + '/oauth/native/ios/callback']);
    const valid = root + '/account-access/native/ios/callback?client_state=' + state;
    for (const redirectUri of [valid.replace(root, 'https://other.example'), valid + '&extra=1',
      valid.replace(state, 'short'), valid + '#fragment', valid.replace(root, root + ':443')]) {
      await expect(service.createHostedPasskeyAccountAccess({
        actorUserId: 'user-1', sessionId: 'test-session', clientId: 'gaia-ios',
        action: 'passkey_enrollment', nickname: 'QA', redirectUri, ip: '127.0.0.1', userAgent: 'test',
      })).to.be.rejectedWith('unavailable for this client');
    }
    sinon.assert.notCalled(authTokenAppService.create);
  });

  for (const base of ['com.gaiaframework.gaia:/account-access/callback', 'https://chat.example.test/account-access/native/ios/callback']) {
    it('requires the initiating Apple account and active native session for ' + base, async () => {
      configService.getOptionalStringArray.withArgs('auth.clients.mobile.ios.redirectUris').returns(['https://chat.example.test/oauth/native/ios/callback']);
      const redirectUri = `${base}?client_state=${'b'.repeat(43)}`;
      configService.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns(['ios']);
      authTokenAppService.findByTokenHash.resolves(createAuthToken({
        type: 'self_service_verification_challenge',
        metadata: { provider: 'passkey', requestedAction: 'passkey_enrollment', redirectUri,
          sourceSessionId: 'app-session', sourceClientId: 'gaia-ios' },
      }));
      const enrollment = sandbox.stub(service, 'startPasskeyEnrollment').resolves({
        challengeToken: 'test-challenge', expiresAt: '2099-01-01T00:00:00Z', options: { challenge: 'challenge' } as any,
      });
      userService.findByUserId.resolves(createUser());
      const input = { actionToken: 'action', browserAccess: 'cookie', ip: '127.0.0.1', userAgent: 'test' };
      const browserClaims = { token_use: 'access', sid: 'browser-session', sub: 'user-1' };
      tokenService.validateBearerToken.returns({ isValid: true, decoded: { ...browserClaims, sub: 'other-user' } });
      await expect(service.startHostedPasskeyAccountAccess(input)).to.be.rejectedWith('same GAIA account');
      tokenService.validateBearerToken.returns({ isValid: true, decoded: browserClaims });
      authorizationSessionService.validateActive.withArgs('browser-session', 'user-1', 0).resolves(true);
      authorizationSessionService.validateActive.withArgs('app-session', 'user-1', 0).resolves(false);
      await expect(service.startHostedPasskeyAccountAccess(input)).to.be.rejectedWith('same GAIA account');
      sinon.assert.notCalled(enrollment);
      authorizationSessionService.validateActive.withArgs('app-session', 'user-1', 0).resolves(true);
      await service.startHostedPasskeyAccountAccess(input);
      sinon.assert.calledOnce(enrollment);
    });
  }

  for (const action of ['account_email_change', 'totp_disable', 'totp_recovery_codes_regeneration'] as const) {
    it(`binds hosted Apple ${action} start and completion to the original account and operation`, async () => {
      const redirectUri = `com.gaiaframework.gaia:/account-access/callback?client_state=${'a'.repeat(43)}`;
      const input = {
        actionToken: 'hosted-action',
        browserAccess: 'cookie',
        ip: '127.0.0.1',
        userAgent: 'test',
      };
      const verification = { challengeToken: 'challenge', response: { id: 'credential' } };
      configService.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns(['ios']);
      userService.findByUserId.resolves(createUser());
      authTokenAppService.findByTokenHash.resolves(
        createAuthToken({
          id: 'operation',
          type: 'self_service_verification_challenge',
          metadata: {
            provider: 'passkey',
            requestedAction: action,
            redirectUri,
            sourceSessionId: 'native-session',
            sourceClientId: 'gaia-ios',
          },
        }),
      );
      tokenService.validateBearerToken.returns({
        isValid: true,
        decoded: { token_use: 'access', sid: 'browser-session', sub: 'user-1' },
      });
      authorizationSessionService.validateActive.withArgs('browser-session', 'user-1', 0).resolves(true);
      const nativeSession = authorizationSessionService.validateActive.withArgs(
        'native-session',
        'user-1',
        0,
      );
      nativeSession.resolves(true);
      const start = sandbox.stub(service, 'startPasskeyStepUp').resolves();
      const complete = sandbox.stub(service, 'completePasskeyStepUp').resolves();
      const expected = {
        actorUserId: 'user-1',
        action,
        ip: input.ip,
        userAgent: input.userAgent,
        operationRequestId: 'operation',
      };

      await service.startHostedPasskeyAccountAccess(input);
      sinon.assert.calledOnceWithExactly(start, expected);
      nativeSession.resolves(false);
      await expect(
        service.completeHostedPasskeyAccountAccess({ ...input, ...verification }),
      ).to.be.rejectedWith('same GAIA account');
      sinon.assert.notCalled(complete);
      sinon.assert.notCalled(authTokenAppService.markUsed);

      nativeSession.resolves(true);
      const result = await service.completeHostedPasskeyAccountAccess({ ...input, ...verification });
      expect(result).to.deep.equal({ action, returnUri: redirectUri });
      sinon.assert.calledOnceWithExactly(complete, {
        ...expected,
        ...verification,
        verificationTokenOverride: input.actionToken,
      });
      sinon.assert.calledOnceWithExactly(
        authTokenAppService.markUsed,
        'operation',
        input.ip,
        input.userAgent,
      );
    });
  }

  it('completes hosted passkey step-up with the action token as the scoped verification token', async () => {
    const callback = `http://127.0.0.1:54321/account-access/callback?client_state=${'a'.repeat(43)}`;
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'hosted-action-1',
      type: 'self_service_verification_challenge',
      metadata: {
        provider: 'passkey',
        requestedAction: 'identity_linking',
        redirectUri: callback,
        sourceSessionId: 'session-1',
        sourceClientId: 'gaia-winui',
      },
    }));
    const stepUp = sandbox.stub(service, 'completePasskeyStepUp').resolves({
      action: 'identity_linking',
      verificationToken: 'hosted-action-token',
      expiresAt: '2026-08-22T12:10:00.000Z',
      authenticatorId: 'authenticator-1',
    });
    authTokenAppService.markUsed.resolves();

    const result = await service.completeHostedPasskeyAccountAccess({
      actionToken: 'hosted-action-token',
      challengeToken: 'challenge-token',
      response: { id: 'credential-1' },
      ip: '1.2.3.4',
      userAgent: 'UA',
    });

    expect(result).to.deep.equal({ action: 'identity_linking', returnUri: callback });
    sinon.assert.calledOnceWithExactly(stepUp, {
      actorUserId: 'user-1',
      action: 'identity_linking',
      challengeToken: 'challenge-token',
      response: { id: 'credential-1' },
      ip: '1.2.3.4',
      userAgent: 'UA',
      operationRequestId: 'hosted-action-1',
      verificationTokenOverride: 'hosted-action-token',
    });
    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, 'hosted-action-1', '1.2.3.4', 'UA');
  });

  it('rejects disabling TOTP from a stale bearer session without fresh verification', async () => {
    userService.findByUserId.resolves(createUser());
    userAuthenticatorRepository.findActiveByUserId.resolves([
      createAuthenticator({
        type: 'totp',
        secretEncrypted: 'encrypted-secret',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      } as Partial<UserAuthenticator>),
    ]);
    securityEventService.record.resolves({} as any);
    assurancePolicyService.getRequirement.callsFake((action) => ({
      action,
      requiredLevel: action === 'totp_disable' ? 'elevated' : 'baseline',
      allowApiKey: false,
      allowTotp: action === 'totp_disable' ? false : true,
    }));
    assuranceEvaluationService.evaluate.callsFake((action) => ({
      satisfied: false,
      enabled: true,
      action,
      requiredLevel: 'elevated',
      currentLevel: 'baseline',
      methods: ['bearer', 'password'],
      reason: 'auth_too_old',
    }));

    await expect(service.disableTotp({
      actorUserId: 'user-1',
      ip: '1.2.3.4',
      userAgent: 'UA',
      authType: 'bearer',
      authIssuedAt: new Date('2025-01-01T00:00:00.000Z'),
      sessionLevel: 'baseline',
      satisfiedMethods: ['password'],
      satisfiedLevels: ['baseline'],
    })).to.be.rejectedWith('Recent sign-in is required to disable authenticator app verification');

    sinon.assert.notCalled(userAuthenticatorRepository.revoke);
    sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
      userId: 'user-1',
      eventType: 'self_service_verification_failed',
      outcome: 'failure',
      metadata: sinon.match({ actionType: 'totp_disable', reason: 'assurance_required' }),
    }));
  });

  it('allows disabling TOTP with a valid passkey verification token scoped to that action', async () => {
    userService.findByUserId.resolves(createUser());
    userAuthenticatorRepository.findActiveByUserId.resolves([
      createAuthenticator({
        id: 'totp-auth-1',
        type: 'totp',
        secretEncrypted: 'encrypted-secret',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      } as Partial<UserAuthenticator>),
    ]);
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'passkey-verify-record',
      userId: 'user-1',
      type: 'passkey_step_up_verification' as any,
      metadata: { requestedAction: 'totp_disable', authenticatorId: 'passkey-auth-1' },
    }));
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.markUsed.resolves();
    securityEventService.record.resolves({} as any);
    assurancePolicyService.getRequirement.callsFake((action) => ({
      action,
      requiredLevel: action === 'totp_disable' ? 'elevated' : 'baseline',
      allowApiKey: false,
      allowTotp: action === 'totp_disable' ? false : true,
    }));
    assuranceEvaluationService.evaluate.callsFake((action, context) => {
      if (action === 'totp_disable' && context.satisfiedMethods?.includes('passkey')) {
        return {
          satisfied: true,
          enabled: true,
          action,
          requiredLevel: 'elevated',
          currentLevel: 'phishing_resistant',
          methods: ['passkey'],
          reason: 'met',
        };
      }

      return {
        satisfied: false,
        enabled: true,
        action,
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        methods: ['bearer', 'password'],
        reason: 'auth_too_old',
      };
    });

    await service.disableTotp({
      actorUserId: 'user-1',
      ip: '1.2.3.4',
      userAgent: 'UA',
      authType: 'bearer',
      authIssuedAt: new Date('2025-01-01T00:00:00.000Z'),
      sessionLevel: 'baseline',
      satisfiedMethods: ['password'],
      satisfiedLevels: ['baseline'],
      passkeyVerificationToken: 'raw-passkey-token',
    });

    sinon.assert.calledOnce(userAuthenticatorRepository.revoke);
    sinon.assert.calledWith(userAuthenticatorRepository.revoke, 'totp-auth-1', sinon.match.instanceOf(Date));
    sinon.assert.calledWith(authTokenAppService.markUsed, 'passkey-verify-record', '1.2.3.4', 'UA');
    sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
      userId: 'user-1',
      eventType: 'self_service_verification_succeeded',
      outcome: 'success',
      metadata: sinon.match({ actionType: 'totp_disable', method: 'passkey' }),
    }));
    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: 'user-1',
      type: 'security.totp_disabled',
      preview: 'Authenticator app verification was disabled for your account. Existing recovery codes and pending authenticator challenges were revoked.',
      sourceId: 'totp-auth-1',
    }));
    sinon.assert.calledOnceWithExactly(emailService.sendTotpDisabledEmail, 'test@example.com', {
      name: 'Test User',
      recoveryCodesRevoked: true,
      challengesRevoked: true,
    });
  });

  it('rejects recovery-code regeneration when the passkey verification token is scoped to a different action', async () => {
    userService.findByUserId.resolves(createUser());
    userAuthenticatorRepository.findActiveByUserId.resolves([
      createAuthenticator({
        type: 'totp',
        secretEncrypted: 'encrypted-secret',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      } as Partial<UserAuthenticator>),
    ]);
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'passkey-verify-record',
      userId: 'user-1',
      type: 'passkey_step_up_verification' as any,
      metadata: { requestedAction: 'account_deletion', authenticatorId: 'passkey-auth-1' },
    }));
    securityEventService.record.resolves({} as any);
    assurancePolicyService.getRequirement.callsFake((action) => ({
      action,
      requiredLevel: action === 'totp_recovery_codes_regeneration' ? 'elevated' : 'baseline',
      allowApiKey: false,
      allowTotp: action === 'totp_recovery_codes_regeneration' ? false : true,
    }));
    assuranceEvaluationService.evaluate.callsFake((action) => ({
      satisfied: false,
      enabled: true,
      action,
      requiredLevel: 'elevated',
      currentLevel: 'baseline',
      methods: ['bearer', 'password'],
      reason: 'auth_too_old',
    }));

    await expect(service.regenerateTotpRecoveryCodes({
      actorUserId: 'user-1',
      ip: '1.2.3.4',
      userAgent: 'UA',
      authType: 'bearer',
      authIssuedAt: new Date('2025-01-01T00:00:00.000Z'),
      sessionLevel: 'baseline',
      satisfiedMethods: ['password'],
      satisfiedLevels: ['baseline'],
      passkeyVerificationToken: 'raw-passkey-token',
    })).to.be.rejectedWith('Fresh passkey verification is required to regenerate authenticator recovery codes');

    sinon.assert.notCalled(totpRecoveryCodeRepository.createMany);
    sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
      userId: 'user-1',
      eventType: 'self_service_verification_failed',
      outcome: 'failure',
      metadata: sinon.match({
        actionType: 'totp_recovery_codes_regeneration',
        reason: 'invalid_passkey_verification_token',
      }),
    }));
  });

  it('sends a security email after regenerating TOTP recovery codes', async () => {
    userService.findByUserId.resolves(createUser());
    userAuthenticatorRepository.findActiveByUserId.resolves([
      createAuthenticator({
        id: 'totp-authenticator-1',
        type: 'totp',
        secretEncrypted: 'encrypted-secret',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      } as Partial<UserAuthenticator>),
      createAuthenticator({
        id: 'passkey-auth-1',
        type: 'webauthn',
        nickname: 'Work MacBook',
        verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      } as Partial<UserAuthenticator>),
    ]);
    authTokenAppService.findByTokenHash.resolves(createAuthToken({
      id: 'passkey-verify-record',
      userId: 'user-1',
      type: 'passkey_step_up_verification' as any,
      metadata: { requestedAction: 'totp_recovery_codes_regeneration', authenticatorId: 'passkey-auth-1' },
    }));
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.markUsed.resolves();
    securityEventService.record.resolves({} as any);
    configService.getOptionalBoolean.withArgs('auth.totp.enabled').returns(true);
    configService.getOptionalBoolean.withArgs('auth.totp.backupCodesEnabled').returns(true);
    configService.getOptionalNumber.withArgs('auth.totp.backupCodeCount').returns(2);
    totpService.generateBackupCodes.returns(['alpha', 'bravo']);
    totpService.hashBackupCode.onFirstCall().resolves('hash-1');
    totpService.hashBackupCode.onSecondCall().resolves('hash-2');
    totpRecoveryCodeRepository.revokeActiveByUserId.resolves();
    totpRecoveryCodeRepository.createMany.resolves();
    assurancePolicyService.getRequirement.callsFake((action) => ({
      action,
      requiredLevel: action === 'totp_recovery_codes_regeneration' ? 'elevated' : 'baseline',
      allowApiKey: false,
      allowTotp: action === 'totp_recovery_codes_regeneration' ? false : true,
    }));
    assuranceEvaluationService.evaluate.callsFake((action, context) => {
      if (action === 'totp_recovery_codes_regeneration' && context.satisfiedMethods?.includes('passkey')) {
        return {
          satisfied: true,
          enabled: true,
          action,
          requiredLevel: 'elevated',
          currentLevel: 'phishing_resistant',
          methods: ['passkey'],
          reason: 'met',
        };
      }

      return {
        satisfied: false,
        enabled: true,
        action,
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        methods: ['bearer', 'password'],
        reason: 'auth_too_old',
      };
    });

    const result = await service.regenerateTotpRecoveryCodes({
      actorUserId: 'user-1',
      ip: '1.2.3.4',
      userAgent: 'UA',
      authType: 'bearer',
      authIssuedAt: new Date('2025-01-01T00:00:00.000Z'),
      sessionLevel: 'baseline',
      satisfiedMethods: ['password'],
      satisfiedLevels: ['baseline'],
      passkeyVerificationToken: 'raw-passkey-token',
    });

    expect(result.recoveryCodes).to.deep.equal(['alpha', 'bravo']);
    sinon.assert.calledOnceWithExactly(emailService.sendTotpRecoveryCodesRegeneratedEmail, 'test@example.com', {
      name: 'Test User',
      recoveryCodeCount: 2,
    });
    sinon.assert.calledWithMatch(securityEventService.record, sinon.match({
      userId: 'user-1',
      eventType: 'totp_recovery_codes_regenerated',
      outcome: 'success',
      metadata: sinon.match({
        recoveryCodeCount: 2,
      }),
    }));
  });

  it("sends a password reset email using the linked email identity", async () => {
    const identity = createIdentity();
    userService.findIdentityByProviderEmail.resolves(identity);
    userService.findByUserId.resolves(createUser());
    authTokenAppService.create.resolves(createAuthToken({ type: "password_reset" }));
    emailService.sendPasswordResetEmail.resolves();

    await service.sendPasswordResetEmail("test@example.com", "1.2.3.4", "UA");

    sinon.assert.calledOnceWithExactly(userService.findIdentityByProviderEmail, "email", "test@example.com");
    sinon.assert.calledOnceWithExactly(userService.findByUserId, identity.userId);
    sinon.assert.calledOnce(authTokenAppService.create);
    sinon.assert.calledOnceWithExactly(emailService.sendPasswordResetEmail, "test@example.com", sinon.match.string);
    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: 'user-1',
      type: 'security.password_reset_requested',
      title: 'Password reset requested',
    }));
  });

  it("silently ignores password reset for unknown email addresses", async () => {
    userService.findIdentityByProviderEmail.resolves(null);

    await service.sendPasswordResetEmail(" Missing@Example.com ", "1.2.3.4", "UA");

    sinon.assert.calledOnceWithExactly(userService.findIdentityByProviderEmail, "email", "missing@example.com");
    sinon.assert.notCalled(authTokenAppService.create);
    sinon.assert.notCalled(emailService.sendPasswordResetEmail);
  });

  it("silently ignores password reset for non-active accounts", async () => {
    userService.findIdentityByProviderEmail.resolves(createIdentity());
    userService.findByUserId.resolves(createUser({ status: 'pending_deletion' }));

    await service.sendPasswordResetEmail("test@example.com", "1.2.3.4", "UA");

    sinon.assert.notCalled(authTokenAppService.create);
    sinon.assert.notCalled(emailService.sendPasswordResetEmail);
  });

  it("revokes a password reset token if delivering the email fails", async () => {
    userService.findIdentityByProviderEmail.resolves(createIdentity());
    userService.findByUserId.resolves(createUser());
    authTokenAppService.create.resolves(createAuthToken({ id: "password-reset-token", type: "password_reset" }));
    emailService.sendPasswordResetEmail.rejects(new Error("smtp down"));
    authTokenAppService.markRevoked.resolves();

    await expect(service.sendPasswordResetEmail("test@example.com", "1.2.3.4", "UA")).to.be.rejectedWith(
      "Unable to send password reset email at this time"
    );

    sinon.assert.calledOnceWithExactly(authTokenAppService.markRevoked, "password-reset-token");
  });

  it("resets a password when the user has an email identity", async () => {
    authTokenAppService.findByTokenHash.resolves(createAuthToken({ id: "reset-token", type: "password_reset" }));
    userService.findByUserId.resolves(createUser());
    userService.getUserIdentities.resolves([createIdentity()]);
    authTokenAppService.markUsed.resolves();
    userService.updatePassword.resolves();

    await service.resetPassword("raw-token", "new-password", "1.2.3.4", "UA");

    sinon.assert.calledOnce(authTokenAppService.findByTokenHash);
    sinon.assert.calledOnceWithExactly(userService.getUserIdentities, "user-1");
    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "reset-token", "1.2.3.4", "UA");
    sinon.assert.calledOnceWithExactly(userService.updatePassword, "user-1", "new-password");
    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: 'user-1',
      type: 'security.password_reset_completed',
      title: 'Password reset completed',
    }));
  });

  it("rejects password reset for accounts without an email identity", async () => {
    authTokenAppService.findByTokenHash.resolves(createAuthToken({ type: "password_reset" }));
    userService.findByUserId.resolves(createUser());
    userService.getUserIdentities.resolves([
      createIdentity({ provider: "discord", providerUserId: "discord-1", email: undefined }),
    ]);

    await expect(service.resetPassword("raw-token", "new-password", "1.2.3.4", "UA")).to.be.rejectedWith(
      "Password reset is only available for email-based accounts"
    );
  });

  it("creates a Microsoft link token and revokes existing active link tokens for that provider", async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findActiveByUserId.resolves([
      createAuthToken({ id: "old-msentra", type: "identity_link", metadata: { provider: "msentra" } }),
      createAuthToken({ id: "old-discord", type: "identity_link", metadata: { provider: "discord" } }),
    ]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_link", metadata: { provider: "msentra" } }));

    const result = await service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "msentra",
      clientId: "gaia-web",
      sessionId: "session-1",
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.provider).to.equal("msentra");
    expect(result.flow).to.equal("native_credential");
    if (result.flow !== 'native_credential') throw new Error('Expected native credential flow');
    expect(result.linkToken).to.be.a('string');
    sinon.assert.calledOnceWithExactly(authTokenAppService.markRevoked, "old-msentra");
    sinon.assert.calledWithMatch(authTokenAppService.create, {
      metadata: sinon.match({
        sourceClientId: 'gaia-web',
        returnTargetKind: 'native_client',
      }),
    });
  });

  it("allows WinUI Microsoft native linking without inventing a browser callback", async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_link", metadata: { provider: "msentra" } }));

    const result = await service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "msentra",
      clientId: "gaia-winui",
      sessionId: "session-1",
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.flow).to.equal('native_credential');
    sinon.assert.calledWithMatch(authTokenAppService.create, {
      metadata: sinon.match({
        provider: 'msentra',
        sourceClientId: 'gaia-winui',
        returnTargetKind: 'native_client',
      }),
    });
  });

  it("returns a native Microsoft credential flow to Android without reopening hosted login", async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_link", metadata: { provider: "msentra" } }));
    const result = await service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "msentra",
      clientId: "gaia-android",
      sessionId: "session-1",
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.flow).to.equal('native_credential');
    if (result.flow !== 'native_credential') throw new Error('Expected native credential flow');
    expect(result.provider).to.equal('msentra');
    expect(result.linkToken).to.be.a('string');
    sinon.assert.calledWithMatch(authTokenAppService.create, {
      metadata: sinon.match({
        provider: 'msentra',
        sourceSessionId: 'session-1',
        sourceClientId: 'gaia-android',
        returnTargetKind: 'native_client',
      }),
    });
  });

  it("returns a native Google credential flow to Android without reopening hosted login", async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_link", metadata: { provider: "google" } }));

    const result = await service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "google",
      clientId: "gaia-android",
      sessionId: "session-1",
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.flow).to.equal('native_credential');
    if (result.flow !== 'native_credential') throw new Error('Expected native credential flow');
    expect(result.provider).to.equal('google');
    expect(result.linkToken).to.be.a('string');
    sinon.assert.calledWithMatch(authTokenAppService.create, {
      metadata: sinon.match({
        provider: 'google',
        sourceSessionId: 'session-1',
        sourceClientId: 'gaia-android',
        returnTargetKind: 'native_client',
      }),
    });
  });

  for (const [clientId, flagKey, base] of [
    ['gaia-winui', 'windows', 'http://127.0.0.1:54321/account-access/callback'],
    ['gaia-android', 'android', 'https://connect.example.test/account-access/native/android/callback'],
  ] as const) {
    const redirectUri = `${base}?client_state=${'q'.repeat(43)}&native_mode=self_hosted`;

    it(`requires enabled discovery and a registered return for ${clientId} hosted linking`, async () => {
      userService.findByUserId.resolves(createUser());
      authTokenAppService.findActiveByUserId.resolves([]);
      authTokenAppService.create.resolves(createAuthToken({ type: 'identity_link', metadata: { provider: 'google' } }));
      const request = { actorUserId: 'user-1', provider: 'google' as const, clientId, sessionId: 'session-1', redirectUri,
        ip: '127.0.0.1', userAgent: 'test' };
      configService.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns([]);
      await expect(service.createIdentityLinkToken(request)).to.be.rejectedWith('Invalid Account Access return target');
      configService.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns([flagKey]);
      await expect(service.createIdentityLinkToken({ ...request, clientId: clientId === 'gaia-winui' ? 'gaia-android' : 'gaia-winui' }))
        .to.be.rejectedWith('Invalid Account Access return target');
      if (clientId === 'gaia-android') {
        configService.getOptionalStringArray.withArgs('auth.clients.mobile.android.redirectUris').returns([]);
        await expect(service.createIdentityLinkToken(request)).to.be.rejectedWith('Invalid Account Access return target');
        configService.getOptionalStringArray.withArgs('auth.clients.mobile.android.redirectUris')
          .returns(['https://connect.example.test/oauth/native/android/callback']);
      }
      sinon.assert.notCalled(authTokenAppService.create);
      expect((await service.createIdentityLinkToken(request)).flow).to.equal('hosted_provider');
      sinon.assert.calledWithMatch(authTokenAppService.create, { metadata: sinon.match({ redirectUri, sourceClientId: clientId }) });
    });

    it(`requires the same signed-in browser account for ${clientId} hosted passkeys`, async () => {
      configService.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns([flagKey]);
      authTokenAppService.findByTokenHash.resolves(createAuthToken({
        type: 'self_service_verification_challenge',
        metadata: { provider: 'passkey', requestedAction: 'passkey_enrollment', redirectUri,
          sourceSessionId: 'native-session', sourceClientId: clientId },
      }));
      const enrollment = sandbox.stub(service, 'startPasskeyEnrollment').resolves();
      userService.findByUserId.resolves(createUser());
      configService.getOptionalStringArray.withArgs('auth.clients.mobile.android.redirectUris')
        .returns(['https://connect.example.test/oauth/native/android/callback']);
      const request = { actionToken: 'action', ip: '127.0.0.1', userAgent: 'test' };
      await expect(service.startHostedPasskeyAccountAccess(request)).to.be.rejectedWith('same GAIA account');
      const claims = { token_use: 'access', sid: 'browser-session', sub: 'other-user' };
      tokenService.validateBearerToken.returns({ isValid: true, decoded: claims });
      await expect(service.startHostedPasskeyAccountAccess({ ...request, browserAccess: 'cookie' })).to.be.rejectedWith('same GAIA account');
      sinon.assert.notCalled(enrollment);
      sinon.assert.notCalled(authTokenAppService.markUsed);
      tokenService.validateBearerToken.returns({ isValid: true, decoded: { ...claims, sub: 'user-1' } });
      authorizationSessionService.validateActive.resolves(true);
      await service.startHostedPasskeyAccountAccess({ ...request, browserAccess: 'cookie' });
      sinon.assert.calledOnce(enrollment);
    });
  }

  for (const provider of ['msentra', 'google'] as const) {
    it('starts the hosted ' + provider + ' flow for a registered iOS HTTPS return', async () => {
      userService.findByUserId.resolves(createUser());
      authTokenAppService.findActiveByUserId.resolves([]);
      configService.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns(['ios']);
      configService.getOptionalStringArray.withArgs('auth.clients.mobile.ios.redirectUris')
        .returns(['https://signed.example/oauth/native/ios/callback']);
      const redirectUri = 'https://signed.example/account-access/native/ios/callback?client_state=' + 'g'.repeat(43);
      const input = { actorUserId: 'user-1', sessionId: 'app-session', clientId: 'gaia-ios', provider, redirectUri,
        ip: '127.0.0.1', userAgent: 'test' };

      const result = await service.createIdentityLinkToken(input);
      if (result.flow !== 'hosted_provider') throw new Error('Expected hosted provider flow');
      expect(new URL(result.authorizationUrl).searchParams.get('return_uri')).to.equal(redirectUri);
      sinon.assert.calledWithMatch(authTokenAppService.create, {
        metadata: sinon.match({ sourceSessionId: 'app-session', sourceClientId: 'gaia-ios', redirectUri }),
      });
    });
  }

  it("rejects Android Account Access callback substitution", async () => {
    userService.findByUserId.resolves(createUser());
    configService.getOptionalStringArray.withArgs('auth.clients.mobile.android.redirectUris').returns([
      'https://app.example.test/oauth/native/android/callback',
    ]);

    await expect(service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "google",
      clientId: "gaia-android",
      sessionId: "session-1",
      redirectUri: "https://evil.example/account-access/native/android/callback",
      ip: "1.2.3.4",
      userAgent: "UA",
    })).to.be.rejectedWith("Invalid Account Access return target.");

    sinon.assert.notCalled(authTokenAppService.create);
  });

  it("creates a Discord link token and returns an authorization URL", async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_link", metadata: { provider: "discord" } }));
    discordAuthService.generateLinkAuthorizationUrl.returns("https://discord.example/authorize");

    const result = await service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "discord",
      clientId: "gaia-web",
      sessionId: "session-1",
      redirectUri: "http://localhost:3000/settings",
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.flow).to.equal('provider_redirect');
    if (result.flow !== 'provider_redirect') throw new Error('Expected provider redirect flow');
    expect(result.authorizationUrl).to.equal("https://discord.example/authorize");
    sinon.assert.calledOnce(discordAuthService.validateConfiguration);
    sinon.assert.calledOnce(discordAuthService.generateLinkAuthorizationUrl);
  });

  it("binds a WinUI hosted Google link to an exact loopback callback and client state", async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_link", metadata: { provider: "google" } }));
    const callback = `http://127.0.0.1:54321/account-access/callback?client_state=${'a'.repeat(43)}`;

    const result = await service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "google",
      clientId: "gaia-winui",
      sessionId: "session-1",
      redirectUri: callback,
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.flow).to.equal('hosted_provider');
    sinon.assert.calledWithMatch(authTokenAppService.create, {
      metadata: sinon.match({
        provider: 'google',
        redirectUri: callback,
        sourceSessionId: 'session-1',
        sourceClientId: 'gaia-winui',
      }),
    });
  });

  it("rejects a WinUI Account Access callback without its correlation state", async () => {
    userService.findByUserId.resolves(createUser());

    await expect(service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "google",
      clientId: "gaia-winui",
      sessionId: "session-1",
      redirectUri: "http://127.0.0.1:54321/account-access/callback",
      ip: "1.2.3.4",
      userAgent: "UA",
    })).to.be.rejectedWith("Invalid Account Access return target.");

    sinon.assert.notCalled(authTokenAppService.create);
  });

  it("rejects a missing redirect-based Account Access callback with a typed client error", async () => {
    userService.findByUserId.resolves(createUser());

    let failure: unknown;
    try {
      await service.createIdentityLinkToken({
        actorUserId: "user-1",
        provider: "apple",
        clientId: "gaia-winui",
        sessionId: "session-1",
        ip: "1.2.3.4",
        userAgent: "UA",
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AppError);
    expect((failure as AppError).statusCode).to.equal(400);
    expect((failure as AppError).code).to.equal("invalid_return_target");
    sinon.assert.notCalled(authTokenAppService.create);
  });

  it('rejects password recovery before creating a token when delivery is disabled', async () => {
    emailService.isDeliveryEnabled.returns(false);

    let failure: unknown;
    try {
      await service.sendPasswordResetEmail('test@example.com', '1.2.3.4', 'UA');
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AppError);
    expect((failure as AppError).code).to.equal('delivery_unavailable');
    sinon.assert.notCalled(userService.findIdentityByProviderEmail);
    sinon.assert.notCalled(authTokenAppService.create);
  });

  it("rejects an unconfigured Discord link before changing durable link tokens", async () => {
    userService.findByUserId.resolves(createUser());
    discordAuthService.validateConfiguration.throws(new Error("Discord identity linking is not configured."));

    await expect(service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "discord",
      clientId: "gaia-web",
      sessionId: "session-1",
      redirectUri: "http://localhost:3000/settings",
      ip: "1.2.3.4",
      userAgent: "UA",
    })).to.be.rejectedWith("Discord identity linking is not configured.");

    sinon.assert.calledOnceWithExactly(userService.findByUserId, "user-1");
    sinon.assert.notCalled(authTokenAppService.findActiveByUserId);
    sinon.assert.notCalled(authTokenAppService.markRevoked);
    sinon.assert.notCalled(authTokenAppService.create);
  });

  it("creates an Apple link token and returns an authorization URL", async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_link", metadata: { provider: "apple" } }));
    appleAuthService.generateAuthUrl.returns("https://apple.example/authorize");

    const result = await service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "apple",
      clientId: "gaia-web",
      sessionId: "session-1",
      redirectUri: "http://localhost:3000/settings",
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.flow).to.equal('provider_redirect');
    if (result.flow !== 'provider_redirect') throw new Error('Expected provider redirect flow');
    expect(result.authorizationUrl).to.equal("https://apple.example/authorize");
    sinon.assert.calledOnce(appleAuthService.generateAuthUrl);
  });

  it("creates a Slack link token and returns an authorization URL", async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_link", metadata: { provider: "slack" } }));
    slackAuthService.generateLinkAuthorizationUrl.returns("https://slack.example/authorize");

    const result = await service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "slack",
      clientId: "gaia-web",
      sessionId: "session-1",
      redirectUri: "http://localhost:3000/settings",
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.flow).to.equal('provider_redirect');
    if (result.flow !== 'provider_redirect') throw new Error('Expected provider redirect flow');
    expect(result.authorizationUrl).to.equal("https://slack.example/authorize");
    sinon.assert.calledOnce(slackAuthService.generateLinkAuthorizationUrl);
  });

  it("creates a Telegram link token and returns an authorization URL", async () => {
    userService.findByUserId.resolves(createUser());
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_link", metadata: { provider: "telegram" } }));
    telegramAuthService.generateLinkAuthorizationUrl.returns("https://telegram.example/authorize");

    const result = await service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "telegram",
      clientId: "gaia-web",
      sessionId: "session-1",
      redirectUri: "http://localhost:3000/settings",
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.flow).to.equal('provider_redirect');
    if (result.flow !== 'provider_redirect') throw new Error('Expected provider redirect flow');
    expect(result.authorizationUrl).to.equal("https://telegram.example/authorize");
    sinon.assert.calledOnce(telegramAuthService.generateLinkAuthorizationUrl);
  });

  it("rejects redirect-based linking when no return target is supplied", async () => {
    userService.findByUserId.resolves(createUser());

    await expect(service.createIdentityLinkToken({
      actorUserId: "user-1",
      provider: "telegram",
      clientId: "gaia-web",
      sessionId: "session-1",
      ip: "1.2.3.4",
      userAgent: "UA",
    })).to.be.rejectedWith("Invalid Account Access return target.");

    sinon.assert.notCalled(authTokenAppService.create);
  });

  it("creates a generic external identity claim token for bot-initiated linking", async () => {
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_claim", metadata: { provider: "discord" } }));

    const result = await service.createExternalIdentityClaimToken({
      actorUserId: "admin-user",
      actorRole: "admin",
      provider: "discord",
      providerUserId: "discord-123",
      providerUsername: "Discord User",
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.provider).to.equal("discord");
    expect(result.claimUrl).to.contain("/login?claimToken=");
    sinon.assert.calledOnce(authTokenAppService.create);
  });

  it("creates a generic external identity unlink token for bot-initiated unlinking", async () => {
    authTokenAppService.findActiveByUserId.resolves([]);
    authTokenAppService.create.resolves(createAuthToken({ type: "identity_unlink", metadata: { provider: "discord" } }));

    const result = await service.createExternalIdentityUnlinkToken({
      actorUserId: "admin-user",
      actorRole: "admin",
      provider: "discord",
      providerUserId: "discord-123",
      providerUsername: "Discord User",
      ip: "1.2.3.4",
      userAgent: "UA",
    });

    expect(result.provider).to.equal("discord");
    expect(result.unlinkUrl).to.contain("unlinkToken=");
    expect(result.unlinkUrl).to.contain("#settings/linked-accounts");
    sinon.assert.calledOnce(authTokenAppService.create);
  });

  for (const outcome of ['linked', 'already_linked'] as const) {
    it(`completes a Microsoft link with outcome ${outcome}`, async () => {
      const tenantId = '00000000-0000-4000-8000-000000000001';
      configService.getOptionalString.withArgs('auth.providers.msentra.appRegistrationTenantId').returns(tenantId);
      const user = createUser({ email: undefined, name: undefined, status: "pending" });
      authTokenAppService.findByTokenHash.resolves(
        createAuthToken({ type: "identity_link", metadata: { provider: "msentra" } })
      );
      userService.findByUserId.resolves(user);
      userService.linkIdentityWithOutcome.resolves({ identity: createIdentity({ provider: "msentra", providerUserId: "oid-1" }), outcome });
      userService.updateUser.resolves();
      authTokenAppService.markUsed.resolves();
      const actual = await service.linkMsEntraIdentity("link-token", {
        accountType: 'organization', tenantId,
        subjectId: 'oid-1', email: ' MsEntra@Example.com ', displayName: 'Ms User', delegatedScopes: ['api.access'],
      });

      expect(actual).to.equal(outcome);
      expect(user.email).to.equal("msentra@example.com");
      expect(user.name).to.equal("Ms User");
      expect(user.status).to.equal("active");
      sinon.assert.calledOnceWithExactly(userService.linkIdentityWithOutcome, user.id, sinon.match({
        provider: 'msentra',
        providerNamespace: `entra-org:${tenantId}`,
        providerUserId: 'oid-1',
      }), transactionContext);
      sinon.assert.calledOnce(userService.updateUser);
      sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "token-1", undefined, undefined, transactionContext);
      if (outcome === 'linked') {
        sinon.assert.calledOnceWithExactly(emailService.sendLinkedIdentityEmail, "msentra@example.com", "msentra", "Ms User");
      } else {
        sinon.assert.notCalled(emailService.sendLinkedIdentityEmail);
      }
    });
  }

  it('rereads Microsoft ownership after a concurrent unique insert rolls back', async () => {
    const user = createUser({ email: 'member@example.test', status: 'active' });
    authTokenAppService.findByTokenHash.resolves(createAuthToken({ type: 'identity_link', metadata: { provider: 'msentra' } }));
    userService.findByUserId.resolves(user);
    userService.linkIdentityWithOutcome.onFirstCall().rejects(new IdentityLinkConflictError('msentra', 'identity', {
      cause: new Error('unique constraint'),
    }));
    userService.linkIdentityWithOutcome.onSecondCall().resolves({ identity: createIdentity(), outcome: 'already_linked' });

    const outcome = await service.linkMsEntraIdentity('link-token', {
      accountType: 'personal', tenantId: '9188040d-6c67-4c5b-b112-36a304b66dad',
      subjectId: 'subject', email: 'member@example.test', delegatedScopes: ['api.access'],
    });
    expect(outcome).to.equal('already_linked');
    sinon.assert.calledTwice(authTokenAppService.markUsed);
    sinon.assert.notCalled(emailService.sendLinkedIdentityEmail);
  });

  it("links an Apple identity and activates the user when needed", async () => {
    const user = createUser({ email: undefined, name: undefined, status: "pending" });
    authTokenAppService.findByTokenHash.resolves(
      createAuthToken({ type: "identity_link", metadata: { provider: "apple" } })
    );
    userService.findByUserId.resolves(user);
    userService.linkIdentityWithOutcome.resolves({ identity: createIdentity({ provider: "apple", providerUserId: "apple-1" }), outcome: "linked" });
    userService.updateUser.resolves();
    authTokenAppService.markUsed.resolves();

    await service.linkAppleIdentity("link-token", "apple-1", " Apple@Example.com ", "Apple User");

    expect(user.email).to.equal("apple@example.com");
    expect(user.name).to.equal("Apple User");
    expect(user.status).to.equal("active");
    sinon.assert.calledOnceWithExactly(userService.linkIdentityWithOutcome, user.id, {
      provider: "apple",
      providerUserId: "apple-1",
      providerUsername: "Apple User",
      providerDisplayName: "Apple User",
      email: " Apple@Example.com ",
      verifiedAt: sinon.match.date,
    }, transactionContext);
    sinon.assert.calledOnce(userService.updateUser);
    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "token-1", undefined, undefined, transactionContext);
    sinon.assert.calledOnceWithExactly(emailService.sendLinkedIdentityEmail, "apple@example.com", "apple", "Apple User");
  });

  it("completes Discord linking and backfills the user name when available", async () => {
    const user = createUser({ name: undefined });
    authTokenAppService.findByTokenHash.resolves(
      createAuthToken({ type: "identity_link", metadata: { provider: "discord" } })
    );
    userService.findByUserId.resolves(user);
    discordAuthService.exchangeCodeForIdentity.resolves({
      id: "discord-1",
      username: "discord-user",
      global_name: "Discord User",
      email: "discord@example.com",
    });
    userService.linkIdentityWithOutcome.resolves({ identity: createIdentity({ provider: "discord", providerUserId: "discord-1" }), outcome: "linked" });
    userService.updateUser.resolves();
    authTokenAppService.markUsed.resolves();

    await service.completeDiscordLink("link-token", "discord-code");

    expect(user.name).to.equal("Discord User");
    sinon.assert.callOrder(discordAuthService.exchangeCodeForIdentity, authTokenAppService.markUsed);
    sinon.assert.calledOnceWithExactly(userService.linkIdentityWithOutcome, user.id, {
      provider: "discord",
      providerUserId: "discord-1",
      providerUsername: "discord-user",
      providerDisplayName: "Discord User",
      email: "discord@example.com",
      verifiedAt: sinon.match.date,
    }, transactionContext);
    sinon.assert.calledOnce(userService.updateUser);
    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "token-1", undefined, undefined, transactionContext);
    sinon.assert.calledOnceWithExactly(emailService.sendLinkedIdentityEmail, "test@example.com", "discord", "Discord User");
  });

  it("completes Slack linking and backfills the user name when available", async () => {
    const user = createUser({ name: undefined });
    authTokenAppService.findByTokenHash.resolves(
      createAuthToken({ type: "identity_link", metadata: { provider: "slack" } })
    );
    userService.findByUserId.resolves(user);
    slackAuthService.exchangeCodeForIdentity.resolves({
      id: "slack-1",
      name: "Slack User",
      email: "slack@example.com",
      teamId: "team-1",
      emailVerified: true,
    });
    userService.linkIdentityWithOutcome.resolves({ identity: createIdentity({ provider: "slack", providerUserId: "slack-1" }), outcome: "linked" });
    userService.updateUser.resolves();
    authTokenAppService.markUsed.resolves();

    await service.completeSlackLink("link-token", "slack-code", "nonce-1");

    expect(user.name).to.equal("Slack User");
    sinon.assert.callOrder(slackAuthService.exchangeCodeForIdentity, authTokenAppService.markUsed);
    sinon.assert.calledOnceWithExactly(slackAuthService.exchangeCodeForIdentity, "slack-code", "nonce-1");
    sinon.assert.calledOnceWithExactly(userService.linkIdentityWithOutcome, user.id, {
      provider: "slack",
      providerUserId: "slack-1",
      providerDisplayName: "Slack User",
      email: "slack@example.com",
      verifiedAt: sinon.match.date,
    }, transactionContext);
    sinon.assert.calledOnce(userService.updateUser);
    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "token-1", undefined, undefined, transactionContext);
    sinon.assert.calledOnceWithExactly(emailService.sendLinkedIdentityEmail, "test@example.com", "slack", "Slack User");
  });

  it("completes Telegram linking and backfills the user name when available", async () => {
    const user = createUser({ name: undefined });
    authTokenAppService.findByTokenHash.resolves(
      createAuthToken({ type: "identity_link", metadata: { provider: "telegram" } })
    );
    userService.findByUserId.resolves(user);
    telegramAuthService.exchangeCodeForIdentity.resolves({
      id: "telegram-1",
      username: "telegram_user",
      name: "Telegram User",
    });
    userService.linkIdentityWithOutcome.resolves({ identity: createIdentity({ provider: "telegram", providerUserId: "telegram-1" }), outcome: "linked" });
    userService.updateUser.resolves();
    authTokenAppService.markUsed.resolves();

    await service.completeTelegramLink("link-token", "telegram-code", "nonce-1");

    expect(user.name).to.equal("Telegram User");
    sinon.assert.callOrder(telegramAuthService.exchangeCodeForIdentity, authTokenAppService.markUsed);
    sinon.assert.calledOnceWithExactly(telegramAuthService.exchangeCodeForIdentity, "telegram-code", "nonce-1");
    sinon.assert.calledOnceWithExactly(userService.linkIdentityWithOutcome, user.id, {
      provider: "telegram",
      providerUserId: "telegram-1",
      providerUsername: "telegram_user",
      providerDisplayName: "Telegram User",
      verifiedAt: sinon.match.date,
    }, transactionContext);
    sinon.assert.calledOnce(userService.updateUser);
    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "token-1", undefined, undefined, transactionContext);
    sinon.assert.calledOnceWithExactly(emailService.sendLinkedIdentityEmail, "test@example.com", "telegram", "Telegram User");
  });

  it("completes an external identity claim against the authenticated user", async () => {
    const user = createUser({ id: "target-user", name: undefined });
    authTokenAppService.findByTokenHash.resolves(
      createAuthToken({
        userId: "admin-user",
        type: "identity_claim",
        metadata: {
          provider: "discord",
          externalProviderUserId: "discord-123",
          externalUsername: "Discord User",
        },
      })
    );
    userService.findByUserId.resolves(user);
    userService.claimExternalIdentity.resolves(createIdentity({ provider: "discord", providerUserId: "discord-123" }));
    userService.updateUser.resolves();
    authTokenAppService.markUsed.resolves();

    await service.completeExternalIdentityClaim("claim-token", "target-user");

    sinon.assert.calledOnceWithExactly(userService.claimExternalIdentity, "target-user", {
      provider: "discord",
      providerUserId: "discord-123",
      providerUsername: "Discord User",
      verifiedAt: sinon.match.date,
    });
    expect(user.name).to.equal("Discord User");
    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "token-1");
    sinon.assert.calledOnceWithExactly(emailService.sendLinkedIdentityEmail, "test@example.com", "discord", "Discord User");
  });

  it("completes an external identity unlink against the authenticated owner of that identity", async () => {
    const discordIdentity = createIdentity({
      id: "discord-identity",
      userId: "target-user",
      provider: "discord",
      providerUserId: "discord-123",
    });
    authTokenAppService.findByTokenHash.resolves(
      createAuthToken({
        userId: "admin-user",
        type: "identity_unlink",
        metadata: {
          provider: "discord",
          externalProviderUserId: "discord-123",
          externalUsername: "Discord User",
        },
      })
    );
    userService.findIdentityByProviderUserId.resolves(discordIdentity);
    userService.unlinkIdentity.resolves();
    authTokenAppService.markUsed.resolves();

    await service.completeExternalIdentityUnlink("unlink-token", "target-user");

    sinon.assert.calledOnceWithExactly(userService.findIdentityByProviderUserId, "discord", "discord-123");
    sinon.assert.calledOnceWithExactly(userService.unlinkIdentity, "target-user", "discord-identity");
    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "token-1");
  });

  it("rejects external identity unlink completion for a different signed-in user", async () => {
    authTokenAppService.findByTokenHash.resolves(
      createAuthToken({
        userId: "admin-user",
        type: "identity_unlink",
        metadata: {
          provider: "discord",
          externalProviderUserId: "discord-123",
        },
      })
    );
    userService.findIdentityByProviderUserId.resolves(createIdentity({
      id: "discord-identity",
      userId: "actual-owner",
      provider: "discord",
      providerUserId: "discord-123",
    }));

    await expect(service.completeExternalIdentityUnlink("unlink-token", "target-user")).to.be.rejectedWith(
      "External identity is not linked to the signed-in GAIA account"
    );

    sinon.assert.notCalled(userService.unlinkIdentity);
    sinon.assert.notCalled(authTokenAppService.markUsed);
  });

  it("does not fail linking when the notification email cannot be sent", async () => {
    const user = createUser({ email: "notify@example.com" });
    authTokenAppService.findByTokenHash.resolves(
      createAuthToken({ type: "identity_link", metadata: { provider: "discord" } })
    );
    userService.findByUserId.resolves(user);
    discordAuthService.exchangeCodeForIdentity.resolves({
      id: "discord-1",
      username: "discord-user",
      global_name: undefined,
      email: undefined,
    });
    userService.linkIdentityWithOutcome.resolves({ identity: createIdentity({ provider: "discord", providerUserId: "discord-1" }), outcome: "linked" });
    authTokenAppService.markUsed.resolves();
    emailService.sendLinkedIdentityEmail.rejects(new Error("smtp down"));

    await service.completeDiscordLink("link-token", "discord-code");

    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "token-1", undefined, undefined, transactionContext);
    sinon.assert.calledOnceWithExactly(emailService.sendLinkedIdentityEmail, "notify@example.com", "discord", "Test User");
  });

  it("does not report a failed link when post-link profile enrichment fails", async () => {
    const user = createUser({ email: "notify@example.com", name: undefined });
    authTokenAppService.findByTokenHash.resolves(
      createAuthToken({ type: "identity_link", metadata: { provider: "discord" } })
    );
    userService.findByUserId.resolves(user);
    discordAuthService.exchangeCodeForIdentity.resolves({
      id: "discord-1",
      username: "discord-user",
      global_name: "Discord User",
      email: undefined,
    });
    userService.linkIdentityWithOutcome.resolves({ identity: createIdentity({ provider: "discord", providerUserId: "discord-1" }), outcome: "linked" });
    authTokenAppService.markUsed.resolves();
    userService.updateUser.rejects(new Error("profile storage unavailable"));

    await service.completeDiscordLink("link-token", "discord-code");

    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "token-1", undefined, undefined, transactionContext);
    sinon.assert.calledOnce(userService.updateUser);
    sinon.assert.calledWithMatch(loggerService.warn, '[IdentityLink] Linked identity profile enrichment failed', {
      provider: 'discord',
      userId: 'user-1',
      outcome: 'follow_up_failed',
    });
  });

  it("does not report a failed link when notification address lookup fails", async () => {
    const user = createUser({ email: undefined });
    authTokenAppService.findByTokenHash.resolves(
      createAuthToken({ type: "identity_link", metadata: { provider: "discord" } })
    );
    userService.findByUserId.resolves(user);
    discordAuthService.exchangeCodeForIdentity.resolves({
      id: "discord-1",
      username: "discord-user",
      global_name: undefined,
      email: undefined,
    });
    userService.linkIdentityWithOutcome.resolves({ identity: createIdentity({ provider: "discord", providerUserId: "discord-1" }), outcome: "linked" });
    authTokenAppService.markUsed.resolves();
    userService.getUserIdentities.rejects(new Error("identity lookup unavailable"));

    await service.completeDiscordLink("link-token", "discord-code");

    sinon.assert.calledOnceWithExactly(authTokenAppService.markUsed, "token-1", undefined, undefined, transactionContext);
    sinon.assert.calledWithMatch(
      loggerService.error,
      sinon.match('Failed to send linked identity notification email for discord on user user-1'),
    );
  });
});
