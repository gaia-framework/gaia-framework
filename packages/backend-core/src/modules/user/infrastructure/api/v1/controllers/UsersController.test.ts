import { expect } from 'chai';
import sinon from 'sinon';
import nodeMocksHttp, { MockRequest, MockResponse } from 'node-mocks-http';
import { UsersController } from './UsersController.js';
import { UserAppService } from '../../../../application/services/UserAppService.js';
import { ApiKeyAppService } from '../../../../../auth/application/services/api-keys/ApiKeyAppService.js';
import { AllowedUserAppService } from '../../../../../auth/application/services/access-control/AllowedUserAppService.js';
import { UserAppServiceImpl } from '../../../../application/services/UserAppServiceImpl.js';
import { ApiKeyAppServiceImpl } from '../../../../../auth/application/services/api-keys/ApiKeyAppServiceImpl.js';
import { AllowedUserAppServiceImpl } from '../../../../../auth/application/services/access-control/AllowedUserAppServiceImpl.js';
import { ConfigService } from '@gaia-framework/config';
import { TurnstileProtectionService } from '../../../../../../core/domain/ports/services/security/TurnstileProtectionService.js';
import { TurnstileProtectionServiceImpl } from '../../../../../../core/infrastructure/services/security/TurnstileProtectionServiceImpl.js';
import { AssuranceEvaluationService } from '../../../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import { AssuranceEvaluationServiceImpl } from '../../../../../../core/infrastructure/services/security/AssuranceEvaluationServiceImpl.js';
import { PasskeyAaguidCatalogService } from '../../../../../auth/application/services/passkeys/PasskeyAaguidCatalogService.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { AuthTokenAppService } from '../../../../../auth/application/services/tokens/AuthTokenAppService.js';
import { AuthTokenAppServiceImpl } from '../../../../../auth/application/services/tokens/AuthTokenAppServiceImpl.js';
import { UserEventStore } from '../../../../../../core/domain/ports/repositories/users/UserEventStore.js';
import { UserEventBus } from '../../../../../../core/domain/services/user-events/UserEventBus.js';
import { LoggerService } from '../../../../../../core/domain/ports/services/LoggerService.js';
import { WinstonLoggerService } from '../../../../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import type { AccountEmailChangeService } from '../../../../application/services/AccountEmailChangeService.js';

describe('UsersController', () => {
  let sandbox: sinon.SinonSandbox;
  let userAppServiceStub: sinon.SinonStubbedInstance<UserAppService>;
  let apiKeyAppServiceStub: sinon.SinonStubbedInstance<ApiKeyAppService>;
  let allowedUserAppServiceStub: sinon.SinonStubbedInstance<AllowedUserAppService>;
  let configServiceStub: sinon.SinonStubbedInstance<ConfigService>;
  let turnstileProtectionServiceStub: sinon.SinonStubbedInstance<TurnstileProtectionService>;
  let assuranceEvaluationServiceStub: sinon.SinonStubbedInstance<AssuranceEvaluationService>;
  let passkeyAaguidCatalogServiceStub: sinon.SinonStubbedInstance<PasskeyAaguidCatalogService>;
  let authTokenAppServiceStub: sinon.SinonStubbedInstance<AuthTokenAppService>;
  let userEventBusStub: sinon.SinonStubbedInstance<UserEventBus>;
  let userEventStoreStub: sinon.SinonStubbedInstance<UserEventStore>;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let accountEmailChanges: {
    getStatus: sinon.SinonStub;
    request: sinon.SinonStub;
    resend: sinon.SinonStub;
    cancel: sinon.SinonStub;
    confirm: sinon.SinonStub;
  };
  let controller: UsersController;
  let req: MockRequest<any> & { userId?: string; ip?: string };
  let res: MockResponse<any> & { _getJSON?: any };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    userAppServiceStub = sandbox.createStubInstance<UserAppService>(UserAppServiceImpl as any);
    apiKeyAppServiceStub = sandbox.createStubInstance<ApiKeyAppService>(ApiKeyAppServiceImpl);
    allowedUserAppServiceStub = sandbox.createStubInstance<AllowedUserAppService>(AllowedUserAppServiceImpl as any);
    configServiceStub = sandbox.createStubInstance<ConfigService>(ConfigService);
    turnstileProtectionServiceStub = sandbox.createStubInstance<TurnstileProtectionService>(TurnstileProtectionServiceImpl as any);
    assuranceEvaluationServiceStub = sandbox.createStubInstance<AssuranceEvaluationService>(AssuranceEvaluationServiceImpl as any);
    authTokenAppServiceStub = sandbox.createStubInstance<AuthTokenAppService>(AuthTokenAppServiceImpl as any);
    loggerServiceStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService as any);
    userEventBusStub = {
      publish: sandbox.stub().resolves(),
      subscribe: sandbox.stub().resolves(() => {}),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    userEventStoreStub = {
      append: sandbox.stub(),
      listAfter: sandbox.stub().resolves([]),
      listPending: sandbox.stub().resolves([]),
      markDelivered: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserEventStore>;
    passkeyAaguidCatalogServiceStub = {
      resolve: sandbox.stub().resolves(undefined),
      resolveMany: sandbox.stub().resolves(new Map()),
    } as unknown as sinon.SinonStubbedInstance<PasskeyAaguidCatalogService>;
    turnstileProtectionServiceStub.enforceIfNeeded.resolves({ allowed: true });
    assuranceEvaluationServiceStub.evaluate.returns({
      satisfied: true,
      enabled: true,
      action: 'api_key_creation',
      requiredLevel: 'elevated',
      currentLevel: 'elevated',
      methods: ['bearer'],
      reason: 'met',
    });
    configServiceStub.getOptionalNumber.withArgs('auth.turnstile.recoveryResendMaxRequestsBeforeChallenge').returns(3);
    configServiceStub.getString.withArgs('auth.identityLinkTokenHmacKey').returns('secret');
    accountEmailChanges = {
      getStatus: sandbox.stub(),
      request: sandbox.stub(),
      resend: sandbox.stub(),
      cancel: sandbox.stub(),
      confirm: sandbox.stub(),
    };

    controller = new UsersController(
      userAppServiceStub,
      accountEmailChanges as unknown as AccountEmailChangeService,
      apiKeyAppServiceStub,
      allowedUserAppServiceStub,
      passkeyAaguidCatalogServiceStub,
      authTokenAppServiceStub,
      assuranceEvaluationServiceStub,
      configServiceStub,
      turnstileProtectionServiceStub,
      loggerServiceStub,
      userEventBusStub,
      userEventStoreStub,
    );

    req = nodeMocksHttp.createRequest({
      headers: { 'user-agent': 'test-agent' },
    }) as MockRequest<any> & { userId?: string; ip?: string };
    req.ip = '1.2.3.4';
    res = nodeMocksHttp.createResponse() as MockResponse<any> & { _getJSON?: any };
    sinon.stub(res, 'status').callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, 'json').callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('revokeApiKey', () => {
    it('ends the response only after the owned key has been revoked', async () => {
      req.userId = 'user-1';
      req.params = { keyId: 'key-1' };
      let complete!: () => void;
      apiKeyAppServiceStub.revokeApiKey.returns(new Promise<void>(resolve => { complete = resolve; }));

      const pending = controller.revokeApiKey(req, res);
      sinon.assert.calledOnceWithExactly(apiKeyAppServiceStub.revokeApiKey, 'user-1', 'key-1');
      expect(res._isEndCalled()).to.equal(false);

      complete();
      await pending;

      expect(res.statusCode).to.equal(204);
      expect(res._isEndCalled()).to.equal(true);
      expect(res._getData()).to.equal('');
    });

    it('rejects a missing authenticated owner without revoking a key', async () => {
      req.params = { keyId: 'key-1' };

      await controller.revokeApiKey(req, res);

      expect(res.statusCode).to.equal(401);
      sinon.assert.notCalled(apiKeyAppServiceStub.revokeApiKey);
    });

    it('does not acknowledge a failed revocation as successful', async () => {
      req.userId = 'user-1';
      req.params = { keyId: 'key-1' };
      apiKeyAppServiceStub.revokeApiKey.rejects(new Error('Not authorized to revoke this key'));

      await controller.revokeApiKey(req, res);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON).to.deep.equal({
        error: 'An error ocurred while revoking your API key Error: Not authorized to revoke this key',
      });
    });
  });

  describe('getCurrentUser', () => {
    it('prevents stale browser cache for the authenticated user payload', async () => {
      req.userId = 'user-1';
      (req as any).user = {
        id: 'user-1',
        email: 'user@example.com',
        role: 'user',
        type: 'user',
        status: 'active',
      };
      (res as any).setHeader = sandbox.stub();
      userAppServiceStub.getUserIdentities.resolves([]);
      userAppServiceStub.getUserAuthenticators.resolves([]);

      await controller.getCurrentUser(req as any, res as any);

      sinon.assert.calledWithExactly((res as any).setHeader, 'Cache-Control', 'no-store');
      expect(res.statusCode).to.equal(200);
    });
  });

  describe('resendRecoveryEmail', () => {
    it('opens an authenticated user event stream and writes SSE payloads', async () => {
      const writes: string[] = [];
      req.userId = 'user-1';
      (res as any).setHeader = sandbox.stub();
      (res as any).flushHeaders = sandbox.stub();
      (res as any).flush = sandbox.stub();
      (res as any).write = sandbox.stub().callsFake((chunk: string) => {
        writes.push(chunk);
        return true;
      });
      (res as any).end = sandbox.stub();

      userEventBusStub.subscribe.callsFake(async (_userId, listener) => {
        listener({
          id: 'event-1',
          userId: 'user-1',
          sequence: 7,
          family: 'conversation',
          type: 'conversation.metadata.updated',
          aggregateType: 'conversation',
          aggregateId: 'conversation-1',
          payloadVersion: 1,
          payload: {
            conversationId: 'conversation-1',
            reason: 'activity',
          },
          occurredAt: new Date('2026-04-14T12:00:00.000Z'),
          createdAt: new Date('2026-04-14T12:00:00.000Z'),
        } as any);

        return () => {};
      });

      await controller.getMyEvents(req as any, res as any);

      sinon.assert.calledOnceWithExactly(userEventBusStub.subscribe, 'user-1', sinon.match.func);
      expect(writes.join('')).to.contain('event: conversation.metadata.updated');
      expect(writes.join('')).to.contain('"conversationId":"conversation-1"');
      sinon.assert.notCalled(userEventStoreStub.listAfter as sinon.SinonStub);
    });

    it('replays durable events only when the client provides a cursor', async () => {
      const writes: string[] = [];
      req.userId = 'user-1';
      req.headers = { 'last-event-id': '5', 'user-agent': 'test-agent' } as any;
      (res as any).setHeader = sandbox.stub();
      (res as any).flushHeaders = sandbox.stub();
      (res as any).flush = sandbox.stub();
      (res as any).write = sandbox.stub().callsFake((chunk: string) => {
        writes.push(chunk);
        return true;
      });
      (res as any).end = sandbox.stub();
      configServiceStub.getOptionalString.withArgs('userEvents.deliveryMode').returns('durable');
      configServiceStub.getBoolean.withArgs('cache.redis.enabled').returns(true);
      userEventStoreStub.listAfter.onFirstCall().resolves([{
        id: 'event-6',
        userId: 'user-1',
        sequence: 6,
        family: 'notification',
        type: 'notification.created',
        aggregateType: 'notification',
        aggregateId: 'notification-1',
        payloadVersion: 1,
        payload: { notification: { id: 'notification-1' } },
        occurredAt: new Date('2026-04-14T12:00:00.000Z'),
        createdAt: new Date('2026-04-14T12:00:00.000Z'),
      } as any]).onSecondCall().resolves([]);

      await controller.getMyEvents(req as any, res as any);

      sinon.assert.called(userEventStoreStub.listAfter as sinon.SinonStub);
      expect(writes.join('')).to.contain('event: notification.created');
    });

    it('returns a generic success response when no challenge is required', async () => {
      req.body = { email: 'user@example.com' };
      userAppServiceStub.resendAccountRecoveryEmail.resolves();

      await controller.resendRecoveryEmail(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.message).to.equal('If the account is pending deletion, a recovery email will be sent shortly.');
    });

    it('returns a Turnstile challenge when the abuse threshold is exceeded', async () => {
      req.body = { email: 'user@example.com' };
      turnstileProtectionServiceStub.enforceIfNeeded.resolves({
        allowed: false,
        message: 'Additional verification is required before another recovery email can be sent.',
        details: {
          provider: 'turnstile',
          siteKey: 'site-key',
          action: 'account_recovery_resend',
          route: 'account_recovery_resend',
          trigger: 'threshold_exceeded',
          errorCodes: [],
        },
      });

      await controller.resendRecoveryEmail(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.code).to.equal('turnstile_required');
      expect(res._getJSON.details.siteKey).to.equal('site-key');
      sinon.assert.notCalled(userAppServiceStub.resendAccountRecoveryEmail);
    });

    it('accepts resend after a successful Turnstile verification', async () => {
      req.body = { email: 'user@example.com', turnstileToken: 'token' };
      userAppServiceStub.resendAccountRecoveryEmail.resolves();

      await controller.resendRecoveryEmail(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      sinon.assert.calledOnce(userAppServiceStub.resendAccountRecoveryEmail);
    });
  });

  describe('createApiKey', () => {
    it('returns the raw secret in the existing personal-key response shape', async () => {
      req.userId = 'user-1';
      req.authType = 'bearer';
      req.authIssuedAt = new Date();
      req.body = { name: 'my key' };
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: true,
        enabled: true,
        action: 'api_key_creation',
        requiredLevel: 'elevated',
        currentLevel: 'elevated',
        methods: ['bearer'],
        reason: 'met',
      });
      apiKeyAppServiceStub.createApiKey.resolves({
        apiKey: { id: 'key-1' } as any,
        secret: 'sk-gaia-key-1.secret',
      });

      await controller.createApiKey(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal({ apiKey: 'sk-gaia-key-1.secret' });
    });

    it('returns 403 when assurance is not satisfied', async () => {
      req.userId = 'user-1';
      req.authType = 'bearer';
      req.authIssuedAt = new Date(Date.now() - (60 * 60 * 1000));
      req.body = { name: 'my key' };
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'api_key_creation',
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'auth_too_old',
      });

      await controller.createApiKey(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('Please sign in again before creating an API key.');
      sinon.assert.notCalled(apiKeyAppServiceStub.createApiKey);
    });
  });

  describe('requestAccountDeletion', () => {
    it('returns 403 when assurance is not satisfied', async () => {
      req.userId = 'user-1';
      req.authType = 'apiKey';
      req.body = { confirmationText: 'DELETE MY ACCOUNT' };
      userAppServiceStub.requestAccountDeletion.rejects(new AppError(403, 'This action requires an interactive user session', {
        code: 'assurance_required',
      }));

      await controller.requestAccountDeletion(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('This action requires an interactive user session');
      expect(res._getJSON.code).to.equal('assurance_required');
    });
  });

  describe('changePassword', () => {
    it('changes the password for an authenticated local account', async () => {
      req.userId = 'user-1';
      req.authType = 'bearer';
      req.authIssuedAt = new Date();
      req.body = { currentPassword: 'old-password', newPassword: 'new-password-123' };
      userAppServiceStub.changePassword.resolves();

      await controller.changePassword(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.message).to.equal('Password changed successfully. Sign in again on other devices.');
      sinon.assert.calledOnceWithExactly(
        userAppServiceStub.changePassword,
        'user-1',
        sinon.match({
          currentPassword: 'old-password',
          newPassword: 'new-password-123',
          authType: 'bearer',
        }),
        '1.2.3.4',
        'test-agent',
      );
    });

    it('returns app errors from the password change flow', async () => {
      req.userId = 'user-1';
      req.body = { currentPassword: 'wrong-password', newPassword: 'new-password-123' };
      userAppServiceStub.changePassword.rejects(new AppError(400, 'Current password is incorrect', {
        code: 'invalid_password_change',
      }));

      await controller.changePassword(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.equal('Current password is incorrect');
      expect(res._getJSON.code).to.equal('invalid_password_change');
    });
  });

  describe('account access recovery', () => {
    it('returns a generic success response for recovery requests', async () => {
      req.body = { email: 'user@example.com', recoveryType: 'lost_all_factors' };
      userAppServiceStub.requestAccountAccessRecovery.resolves();

      await controller.requestAccountAccessRecovery(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.message).to.equal('If a recoverable account exists, a recovery email will be sent shortly.');
      sinon.assert.calledOnceWithExactly(
        userAppServiceStub.requestAccountAccessRecovery,
        { email: 'user@example.com', recoveryType: 'lost_all_factors' },
        '1.2.3.4',
        'test-agent'
      );
    });

    it('keeps recovery request responses generic when the service throws', async () => {
      req.body = { email: 'user@example.com', recoveryType: 'lost_all_factors' };
      userAppServiceStub.requestAccountAccessRecovery.rejects(new Error('boom'));

      await controller.requestAccountAccessRecovery(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.message).to.equal('If a recoverable account exists, a recovery email will be sent shortly.');
    });

    it('returns 400 for an invalid recovery request payload', async () => {
      req.body = { email: 'user@example.com', recoveryType: 'bad_type' };

      await controller.requestAccountAccessRecovery(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      sinon.assert.notCalled(userAppServiceStub.requestAccountAccessRecovery);
    });

    it('returns recovery status for a valid token', async () => {
      const status = {
        requestId: 'recovery-1',
        userId: 'user-1',
        email: 'user@example.com',
        recoveryType: 'lost_all_factors',
        status: 'pending_delay',
        requiresAdminApproval: false,
        availableAt: new Date('2026-04-06T00:00:00.000Z'),
        expiresAt: new Date('2026-04-09T00:00:00.000Z'),
        createdAt: new Date('2026-04-05T00:00:00.000Z'),
      };
      req.body = { token: 'token-1' };
      userAppServiceStub.getAccountAccessRecoveryStatus.resolves(status as any);

      await controller.getAccountAccessRecoveryStatus(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.equal(status);
      sinon.assert.calledOnceWithExactly(userAppServiceStub.getAccountAccessRecoveryStatus, 'token-1', '1.2.3.4', 'test-agent');
    });

    it('completes recovery for a valid payload', async () => {
      req.body = { token: 'token-1', newPassword: 'new-password' };
      userAppServiceStub.completeAccountAccessRecovery.resolves();

      await controller.completeAccountAccessRecovery(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.message).to.equal('Account access recovered successfully');
      sinon.assert.calledOnceWithExactly(userAppServiceStub.completeAccountAccessRecovery, 'token-1', 'new-password', '1.2.3.4', 'test-agent');
    });

    it('cancels recovery for a valid token', async () => {
      req.body = { token: 'token-1' };
      userAppServiceStub.cancelAccountAccessRecovery.resolves();

      await controller.cancelAccountAccessRecovery(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.message).to.equal('Recovery request canceled successfully');
      sinon.assert.calledOnceWithExactly(userAppServiceStub.cancelAccountAccessRecovery, 'token-1', '1.2.3.4', 'test-agent');
    });
  });

  describe('addEmailSignInMethod', () => {
    it('returns 403 when recent interactive assurance is missing', async () => {
      req.userId = 'user-1';
      req.authType = 'apiKey';
      req.body = { email: 'user@example.com', password: 'secret123' };
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'identity_linking',
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        methods: ['apiKey'],
        reason: 'api_key_disallowed',
      });

      await controller.addEmailSignInMethod(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('API keys cannot be used to add a sign-in method.');
      sinon.assert.notCalled(userAppServiceStub.addEmailSignInMethod);
    });
  });

  describe('revokeAuthenticator', () => {
    it('returns 403 when recent interactive assurance is missing', async () => {
      req.userId = 'user-1';
      req.authType = 'bearer';
      req.authIssuedAt = new Date(Date.now() - (60 * 60 * 1000));
      req.params = { authenticatorId: 'auth-1' } as any;
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'identity_linking',
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'auth_too_old',
      });

      await controller.revokeAuthenticator(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('Please sign in again before revoking a passkey.');
      sinon.assert.notCalled(userAppServiceStub.revokeUserAuthenticator);
    });

    it('returns the typed final-owner conflict', async () => {
      req.userId = 'owner-1';
      req.authType = 'bearer';
      req.sessionLevel = 'elevated';
      req.params = { authenticatorId: 'auth-1' } as any;
      userAppServiceStub.revokeUserAuthenticator.rejects(new AppError(
        409,
        'At least one active owner must remain.',
        { code: 'last_owner_required' },
      ));

      await controller.revokeAuthenticator(req as any, res as any);

      expect(res.statusCode).to.equal(409);
      expect(res._getJSON.code).to.equal('last_owner_required');
    });
  });

  describe('account email changes', () => {
    it('binds a request to the authenticated session and returns pending status', async () => {
      req.userId = 'user-1';
      req.sessionId = 'session-1';
      req.authType = 'bearer';
      req.authIssuedAt = new Date('2026-08-21T12:00:00.000Z');
      req.sessionLevel = 'elevated';
      req.body = { newEmail: 'new@example.com', currentPassword: 'secret' };
      accountEmailChanges.request.resolves({
        status: 'pending',
        email: 'new@example.com',
        expiresAt: '2026-08-21T12:30:00.000Z',
        resendAvailableAt: '2026-08-21T12:01:00.000Z',
        resendCount: 0,
      });

      await controller.requestAccountEmailChange(req as any, res as any);

      expect(res.statusCode).to.equal(202);
      sinon.assert.calledOnceWithMatch(accountEmailChanges.request, {
        userId: 'user-1',
        initiatingSessionId: 'session-1',
        newEmail: 'new@example.com',
        currentPassword: 'secret',
        authType: 'bearer',
      });
    });

    it('rejects stale payload fields instead of silently accepting them', async () => {
      req.userId = 'user-1';
      req.sessionId = 'session-1';
      req.body = { newEmail: 'new@example.com', visibility: 'private' };

      await controller.requestAccountEmailChange(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.code).to.equal('invalid_request');
      sinon.assert.notCalled(accountEmailChanges.request);
    });

    it('confirms a mailbox token without requiring an authenticated session', async () => {
      req.body = { token: 'confirmation-token' };
      accountEmailChanges.confirm.resolves({ status: 'confirmed' });

      await controller.confirmAccountEmailChange(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal({ status: 'confirmed' });
      sinon.assert.calledOnceWithExactly(
        accountEmailChanges.confirm,
        'confirmation-token',
        '1.2.3.4',
        'test-agent',
      );
    });
  });

  describe('unlinkIdentity', () => {
    it('accepts a valid passkey verification token when the session is stale', async () => {
      req.userId = 'user-1';
      req.user = { id: 'user-1', role: 'user', type: 'user' } as any;
      req.authType = 'bearer';
      req.authIssuedAt = new Date(Date.now() - (60 * 60 * 1000));
      req.params = { identityId: 'identity-1' } as any;
      req.headers['x-passkey-verification-token'] = 'passkey-token';
      assuranceEvaluationServiceStub.evaluate.onFirstCall().returns({
        satisfied: false,
        enabled: true,
        action: 'identity_linking',
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'auth_too_old',
      });
      assuranceEvaluationServiceStub.evaluate.onSecondCall().returns({
        satisfied: true,
        enabled: true,
        action: 'identity_linking',
        requiredLevel: 'elevated',
        currentLevel: 'phishing_resistant',
        methods: ['passkey'],
        reason: 'met',
      });
      authTokenAppServiceStub.findByTokenHash.resolves({
        id: 'token-1',
        userId: 'user-1',
        metadata: { requestedAction: 'identity_linking' },
      } as any);
      userAppServiceStub.unlinkIdentity.resolves();

      await controller.unlinkIdentity(req as any, res as any);

      expect(res.statusCode).to.equal(204);
      sinon.assert.calledOnceWithExactly(userAppServiceStub.unlinkIdentity, 'user-1', 'identity-1');
      sinon.assert.calledOnce(authTokenAppServiceStub.markUsed);
    });

    it('returns the typed final-owner conflict', async () => {
      req.userId = 'owner-1';
      req.authType = 'bearer';
      req.sessionLevel = 'elevated';
      req.params = { identityId: 'identity-1' } as any;
      req.body = {};
      userAppServiceStub.unlinkIdentity.rejects(new AppError(
        409,
        'At least one active owner must remain.',
        { code: 'last_owner_required' },
      ));

      await controller.unlinkIdentity(req as any, res as any);

      expect(res.statusCode).to.equal(409);
      expect(res._getJSON.code).to.equal('last_owner_required');
    });
  });

  describe('updateAuthenticatorNickname', () => {
    it('updates the nickname and returns the refreshed current user payload', async () => {
      req.userId = 'user-1';
      req.user = {
        id: 'user-1',
        email: 'user@example.com',
        name: 'User',
        role: 'user',
        type: 'user',
        status: 'active',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      } as any;
      req.params = { authenticatorId: 'auth-1' } as any;
      req.body = { nickname: 'Work laptop' };
      userAppServiceStub.updateAuthenticatorNickname.resolves();
      userAppServiceStub.getUserIdentities.resolves([]);
      userAppServiceStub.getUserAuthenticators.resolves([]);

      await controller.updateAuthenticatorNickname(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      sinon.assert.calledOnceWithExactly(userAppServiceStub.updateAuthenticatorNickname, 'user-1', 'auth-1', 'Work laptop');
    });

    it('returns 404 when the authenticator is missing', async () => {
      req.userId = 'user-1';
      req.params = { authenticatorId: 'auth-1' } as any;
      req.body = { nickname: 'Work laptop' };
      userAppServiceStub.updateAuthenticatorNickname.rejects(new Error('Authenticator not found'));

      await controller.updateAuthenticatorNickname(req as any, res as any);

      expect(res.statusCode).to.equal(404);
      expect(res._getJSON.error).to.equal('Authenticator not found');
    });

    it('returns 400 when the nickname payload is invalid', async () => {
      req.userId = 'user-1';
      req.params = { authenticatorId: 'auth-1' } as any;
      req.body = { nickname: 'x'.repeat(81) };

      await controller.updateAuthenticatorNickname(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      sinon.assert.notCalled(userAppServiceStub.updateAuthenticatorNickname);
    });
  });
});
