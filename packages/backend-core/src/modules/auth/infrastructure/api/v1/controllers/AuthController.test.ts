import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { AuthController } from "./AuthController.js";
import { LoggerService } from "../../../../../../core/domain/ports/services/LoggerService.js";
import { AuthAppService } from "../../../../application/services/auth/AuthAppService.js";
import { AllowedUserAppService } from "../../../../application/services/access-control/AllowedUserAppService.js";
import { WinstonLoggerService } from "../../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { AuthAppServiceImpl } from "../../../../application/services/auth/AuthAppServiceImpl.js";
import { AllowedUserAppServiceImpl } from "../../../../application/services/access-control/AllowedUserAppServiceImpl.js";
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { ConfigService } from '@gaia-framework/config';
import { TurnstileProtectionService } from '../../../../../../core/domain/ports/services/security/TurnstileProtectionService.js';
import { TurnstileProtectionServiceImpl } from '../../../../../../core/infrastructure/services/security/TurnstileProtectionServiceImpl.js';
import { AssuranceEvaluationService } from '../../../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import { AssuranceEvaluationServiceImpl } from '../../../../../../core/infrastructure/services/security/AssuranceEvaluationServiceImpl.js';
import { AuthTokenAppService } from '../../../../application/services/tokens/AuthTokenAppService.js';
import { AuthTokenAppServiceImpl } from '../../../../application/services/tokens/AuthTokenAppServiceImpl.js';
import type { ExternalSessionExchangeService } from '../../../../application/services/external-sessions/ExternalSessionExchangeService.js';
import type { AuthorizationSessionService } from '../../../../application/services/sessions/AuthorizationSessionService.js';
import { BrowserSessionCookieService } from '../services/BrowserSessionCookieService.js';
import type { MicrosoftPrincipal } from '../../../../domain/models/MicrosoftIdentity.js';

use(chaiAsPromised);

describe("AuthController", () => {
  let sandbox: sinon.SinonSandbox;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let authAppServiceStub: sinon.SinonStubbedInstance<AuthAppService>;
  let allowedUserAppServiceStub: sinon.SinonStubbedInstance<AllowedUserAppService>;
  let configServiceStub: sinon.SinonStubbedInstance<ConfigService>;
  let turnstileProtectionServiceStub: sinon.SinonStubbedInstance<TurnstileProtectionService>;
  let assuranceEvaluationServiceStub: sinon.SinonStubbedInstance<AssuranceEvaluationService>;
  let authTokenAppServiceStub: sinon.SinonStubbedInstance<AuthTokenAppService>;
  let externalSessionExchangeServiceStub: sinon.SinonStubbedInstance<ExternalSessionExchangeService>;
  let authorizationSessionServiceStub: sinon.SinonStubbedInstance<AuthorizationSessionService>;
  let browserSessionCookiesStub: sinon.SinonStubbedInstance<BrowserSessionCookieService>;
  let controller: AuthController;
  let req: MockRequest<any> & { userId?: string; user?: any; microsoftPrincipal?: MicrosoftPrincipal; ip?: string };
  let res: MockResponse<any> & { _getJSON?: any };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerServiceStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    authAppServiceStub = sandbox.createStubInstance<AuthAppService>(AuthAppServiceImpl as any);
    allowedUserAppServiceStub = sandbox.createStubInstance<AllowedUserAppService>(AllowedUserAppServiceImpl as any);
    configServiceStub = sandbox.createStubInstance<ConfigService>(ConfigService);
    turnstileProtectionServiceStub = sandbox.createStubInstance<TurnstileProtectionService>(TurnstileProtectionServiceImpl as any);
    assuranceEvaluationServiceStub = sandbox.createStubInstance<AssuranceEvaluationService>(AssuranceEvaluationServiceImpl as any);
    authTokenAppServiceStub = sandbox.createStubInstance<AuthTokenAppService>(AuthTokenAppServiceImpl as any);
    externalSessionExchangeServiceStub = {
      exchange: sandbox.stub(),
      isDelegatedActorActive: sandbox.stub(),
    } as sinon.SinonStubbedInstance<ExternalSessionExchangeService>;
    authorizationSessionServiceStub = {
      create: sandbox.stub(), rotate: sandbox.stub(), revokeByRefreshToken: sandbox.stub(), validateActive: sandbox.stub(), list: sandbox.stub(),
      revoke: sandbox.stub(), revokeOthers: sandbox.stub(), revokeAll: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<AuthorizationSessionService>;
    browserSessionCookiesStub = sandbox.createStubInstance(BrowserSessionCookieService);
    turnstileProtectionServiceStub.enforceIfNeeded.resolves({ allowed: true });
    assuranceEvaluationServiceStub.evaluate.returns({
      satisfied: true,
      enabled: true,
      action: 'identity_linking',
      requiredLevel: 'elevated',
      currentLevel: 'elevated',
      methods: ['bearer'],
      reason: 'met',
    });
    configServiceStub.getOptionalNumber.withArgs('auth.turnstile.forgotPasswordMaxRequestsBeforeChallenge').returns(3);
    configServiceStub.getString.withArgs('auth.identityLinkTokenHmacKey').returns('secret');

    controller = new AuthController(
      loggerServiceStub,
      authAppServiceStub,
      allowedUserAppServiceStub,
      authTokenAppServiceStub,
      assuranceEvaluationServiceStub,
      configServiceStub,
      turnstileProtectionServiceStub,
      authorizationSessionServiceStub,
      browserSessionCookiesStub,
      externalSessionExchangeServiceStub,
    );

    req = nodeMocksHttp.createRequest({
      headers: { 'user-agent': 'test-agent' },
    }) as MockRequest<any> & { userId?: string; user?: any; microsoftPrincipal?: MicrosoftPrincipal; ip?: string };
    req.ip = '1.2.3.4';

    res = nodeMocksHttp.createResponse() as MockResponse<any> & { _getJSON?: any };
    sinon.stub(res, "status").callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, "json").callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('optional request bodies', () => {
    it('starts passkey login without a body', async () => {
      req.body = undefined;
      authAppServiceStub.startPasskeyLogin.resolves({
        challengeToken: 'challenge-token',
        expiresAt: '2026-03-30T12:10:00.000Z',
        options: { challenge: 'login-challenge' },
      });

      await controller.startPasskeyLogin(req, res);

      sinon.assert.calledOnceWithExactly(authAppServiceStub.startPasskeyLogin, {
        ip: '1.2.3.4',
        userAgent: 'test-agent',
      });
      expect(res.statusCode).to.equal(200);
    });

    it('disables TOTP without a body when the session supplies assurance', async () => {
      req.body = undefined;
      req.userId = 'user-1';
      authAppServiceStub.disableTotp.resolves();

      await controller.disableTotp(req, res);

      sinon.assert.calledOnceWithMatch(authAppServiceStub.disableTotp, {
        actorUserId: 'user-1',
        passkeyVerificationToken: undefined,
      });
      expect(res.statusCode).to.equal(204);
    });

    it('regenerates TOTP recovery codes without a body', async () => {
      req.body = undefined;
      req.userId = 'user-1';
      authAppServiceStub.regenerateTotpRecoveryCodes.resolves({ recoveryCodes: ['synthetic-code'] });

      await controller.regenerateTotpRecoveryCodes(req, res);

      sinon.assert.calledOnceWithMatch(authAppServiceStub.regenerateTotpRecoveryCodes, {
        actorUserId: 'user-1',
        passkeyVerificationToken: undefined,
      });
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal({ recoveryCodes: ['synthetic-code'] });
    });

    it('revokes the cookie refresh token without a body', async () => {
      req.body = undefined;
      browserSessionCookiesStub.refresh.returns('cookie-refresh-token');
      authAppServiceStub.invalidateRefreshToken.resolves();

      await controller.logoutUser(req, res);

      sinon.assert.calledOnceWithExactly(authAppServiceStub.invalidateRefreshToken, 'cookie-refresh-token');
      sinon.assert.calledOnceWithExactly(browserSessionCookiesStub.clear, res);
      expect(res.statusCode).to.equal(200);
    });
  });

  describe("confirmEmail", () => {
    it("does not log the one-time confirmation token", async () => {
      const confirmationToken = "one-time-confirmation-secret";
      req.query = { token: confirmationToken };
      authAppServiceStub.confirmEmail.resolves();

      await controller.confirmEmail(req as any, res as any);

      sinon.assert.calledWithExactly(
        loggerServiceStub.info,
        "Received request to confirm email",
      );
      expect(JSON.stringify(loggerServiceStub.info.args)).not.to.contain(confirmationToken);
    });
  });

  describe('disableTotp', () => {
    it('accepts a bodyless request and forwards the verification header', async () => {
      req.userId = 'user-1';
      req.headers['x-passkey-verification-token'] = 'verification-proof';
      req.body = undefined;
      authAppServiceStub.disableTotp.resolves();

      await controller.disableTotp(req as any, res as any);

      expect(res.statusCode).to.equal(204);
      sinon.assert.calledOnceWithMatch(authAppServiceStub.disableTotp, {
        actorUserId: 'user-1', passkeyVerificationToken: 'verification-proof',
      });
    });

    it('rejects an empty verification header before executing the action', async () => {
      req.userId = 'user-1';
      req.headers['x-passkey-verification-token'] = '';

      await controller.disableTotp(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      sinon.assert.notCalled(authAppServiceStub.disableTotp);
    });
  });

  describe('exchangeExternalSession', () => {
    it('returns the bounded delegated-session response from the scoped exchange service', async () => {
      req.user = {
        id: 'bot-1', type: 'service', servicePurpose: 'bot', role: 'user', status: 'active',
        createdAt: new Date(), updatedAt: new Date(),
      };
      req.apiKeyId = 'key-1';
      req.body = { provider: 'discord', providerUserId: 'external-1' };
      externalSessionExchangeServiceStub.exchange.resolves({
        linked: true, user: { id: 'user-1' }, access_token: 'delegated', token_type: 'bearer', expires_in: 900,
      });

      await controller.exchangeExternalSession(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.user.id).to.equal('user-1');
      sinon.assert.calledOnceWithExactly(externalSessionExchangeServiceStub.exchange, {
        actor: req.user, actorApiKeyId: 'key-1', provider: 'discord', providerUserId: 'external-1',
      });
    });

    it('does not accept a caller-supplied canonical user id', async () => {
      req.user = {
        id: 'bot-1', type: 'service', servicePurpose: 'bot', role: 'user', status: 'active',
        createdAt: new Date(), updatedAt: new Date(),
      };
      req.body = { provider: 'discord', providerUserId: 'external-1', userId: 'victim' };

      await controller.exchangeExternalSession(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      sinon.assert.notCalled(externalSessionExchangeServiceStub.exchange);
    });

    it('returns a typed non-retryable authorization failure', async () => {
      req.user = {
        id: 'bot-1', type: 'service', servicePurpose: 'bot', role: 'user', status: 'active',
        createdAt: new Date(), updatedAt: new Date(),
      };
      req.apiKeyId = 'key-1';
      req.body = { provider: 'discord', providerUserId: 'external-1' };
      externalSessionExchangeServiceStub.exchange.rejects(new AppError(
        403,
        'Bot service authorization required',
        { code: 'bot_service_authorization_required', details: { retryable: false } },
      ));

      await controller.exchangeExternalSession(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.code).to.equal('bot_service_authorization_required');
      expect(res._getJSON.retryable).to.equal(false);
    });

    it('propagates unexpected exchange failures to the server error boundary', async () => {
      req.user = {
        id: 'bot-1', type: 'service', servicePurpose: 'bot', role: 'user', status: 'active',
        createdAt: new Date(), updatedAt: new Date(),
      };
      req.apiKeyId = 'key-1';
      req.body = { provider: 'discord', providerUserId: 'external-1' };
      const failure = new Error('database unavailable');
      externalSessionExchangeServiceStub.exchange.rejects(failure);

      await expect(controller.exchangeExternalSession(req as any, res as any)).to.be.rejectedWith(failure);

      expect(res.statusCode).to.equal(200);
    });
  });

  describe('authenticateMsEntraLink', () => {
    beforeEach(() => {
      req.body = { linkToken: 'link-token' };
      req.microsoftPrincipal = microsoftPrincipal();
      allowedUserAppServiceStub.isAllowed.resolves(true as any);
    });

    it('returns the authoritative native callback after a successful Microsoft link', async () => {
      const returnUri = 'https://app.example.test/account-access/native/android/callback';
      authAppServiceStub.getIdentityLinkReturnTarget.resolves(returnUri);
      authAppServiceStub.linkMsEntraIdentity.resolves('already_linked');

      await controller.authenticateMsEntraLink(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal({ linked: true, provider: 'msentra', returnUri, outcome: 'already_linked' });
      sinon.assert.callOrder(
        authAppServiceStub.getIdentityLinkReturnTarget,
        authAppServiceStub.linkMsEntraIdentity,
      );
    });

    it('returns an actionable restricted-access error without exposing the Microsoft email', async () => {
      configServiceStub.getString.withArgs('gaiaAccessMode').returns('restricted');
      allowedUserAppServiceStub.isAllowed.resolves(false as any);

      await controller.authenticateMsEntraLink(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON).to.deep.equal({
        error: 'This Microsoft account is not permitted by this GAIA deployment. Ask an administrator to add it to the allowed-user list.',
        code: 'identity_link_email_not_allowed',
      });
      expect(JSON.stringify(res._getJSON)).not.to.contain(req.microsoftPrincipal.email);
      sinon.assert.notCalled(authAppServiceStub.getIdentityLinkReturnTarget);
      sinon.assert.notCalled(authAppServiceStub.linkMsEntraIdentity);
    });

    it('preserves the recovery instructions for a hosted browser session mismatch', async () => {
      const message = 'Sign in to the same GAIA account in the browser and try again.';
      authAppServiceStub.linkMsEntraIdentity.rejects(
        new AppError(403, message, { code: 'account_access_session_mismatch' }),
      );
      await controller.authenticateMsEntraLink(req as any, res as any);
      expect(res.statusCode).to.equal(403);
      expect(res._getJSON).to.deep.include({ error: message, code: 'account_access_session_mismatch' });
    });

    it('returns a stable conflict when the Microsoft identity belongs to another GAIA account', async () => {
      authAppServiceStub.linkMsEntraIdentity.rejects(new AppError(
        409,
        'msentra identity is already linked to another user',
        { code: 'identity_link_conflict' },
      ));

      await controller.authenticateMsEntraLink(req as any, res as any);

      expect(res.statusCode).to.equal(409);
      expect(res._getJSON).to.deep.equal({
        error: 'This Microsoft account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.',
        code: 'identity_link_conflict',
      });
      sinon.assert.calledOnceWithExactly(
        authAppServiceStub.linkMsEntraIdentity,
        'link-token',
        req.microsoftPrincipal,
      );
    });

    it('keeps unexpected Microsoft link failures sanitized', async () => {
      authAppServiceStub.linkMsEntraIdentity.rejects(new Error('database detail'));

      await controller.authenticateMsEntraLink(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON).to.deep.equal({ error: 'Unable to link Microsoft identity.' });
    });
  });

  describe('external identity provider callbacks', () => {
    const linkToken = 'l'.repeat(64);
    const trustedReturn = 'https://app.example.test/#settings/linked-accounts';
    const providers = [
      { provider: 'discord', label: 'Discord' },
      { provider: 'slack', label: 'Slack' },
      { provider: 'telegram', label: 'Telegram' },
    ] as const;

    const callbackState = () => Buffer.from(JSON.stringify({
      linkToken,
      redirectUri: trustedReturn,
      nonce: 'provider-nonce',
    })).toString('base64url');

    const invokeCallback = async (provider: typeof providers[number]['provider']) => {
      if (provider === 'discord') return controller.discordLinkCallback(req as any, res as any);
      if (provider === 'slack') return controller.slackLinkCallback(req as any, res as any);
      return controller.telegramLinkCallback(req as any, res as any);
    };

    const completionStub = (provider: typeof providers[number]['provider']): sinon.SinonStub => {
      if (provider === 'discord') return authAppServiceStub.completeDiscordLink;
      if (provider === 'slack') return authAppServiceStub.completeSlackLink;
      return authAppServiceStub.completeTelegramLink;
    };

    for (const { provider, label } of providers) {
      it(`returns ${provider} cancellation to the trusted Account Access page`, async () => {
        req.query = { state: callbackState(), error: 'access_denied' };
        authAppServiceStub.getIdentityLinkReturnTarget.withArgs(linkToken, provider).resolves(trustedReturn);

        await invokeCallback(provider);

        expect(res.statusCode).to.equal(302);
        const redirectUrl = new URL(res._getRedirectUrl());
        expect(redirectUrl.origin).to.equal('https://app.example.test');
        expect(redirectUrl.hash).to.equal('#settings/linked-accounts');
        expect(redirectUrl.searchParams.get('linkProvider')).to.equal(provider);
        expect(redirectUrl.searchParams.get('linkStatus')).to.equal('error');
        expect(redirectUrl.searchParams.get('errorCode')).to.equal('identity_link_cancelled');
        expect(redirectUrl.searchParams.get('error')).to.equal(`${label} linking was cancelled.`);
        sinon.assert.notCalled(completionStub(provider));
      });

      it(`returns ${provider} conflicts to the trusted Account Access page`, async () => {
        req.query = { state: callbackState(), code: 'provider-code' };
        authAppServiceStub.getIdentityLinkReturnTarget.withArgs(linkToken, provider).resolves(trustedReturn);
        completionStub(provider).rejects(new AppError(
          409,
          `${provider} identity is already linked to another user`,
          { code: 'identity_link_conflict' },
        ));

        await invokeCallback(provider);

        expect(res.statusCode).to.equal(302);
        const redirectUrl = new URL(res._getRedirectUrl());
        expect(redirectUrl.searchParams.get('linkStatus')).to.equal('error');
        expect(redirectUrl.searchParams.get('errorCode')).to.equal('identity_link_conflict');
        expect(redirectUrl.searchParams.get('error')).to.equal(
          `This ${label} account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.`,
        );
      });
    }

    it('does not redirect a callback without server-bound Account Access state', async () => {
      req.query = { code: 'provider-code' };

      await controller.discordLinkCallback(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getData()).to.equal('Missing Discord authorization state.');
      sinon.assert.notCalled(authAppServiceStub.getIdentityLinkReturnTarget);
      sinon.assert.notCalled(authAppServiceStub.completeDiscordLink);
    });

    it('does not use the provider-carried redirect when the server transaction is invalid', async () => {
      req.query = { state: callbackState(), error: 'access_denied' };
      authAppServiceStub.getIdentityLinkReturnTarget.rejects(new Error('expired token'));

      await controller.discordLinkCallback(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getData()).to.equal('Invalid or expired Discord Account Access request.');
      expect(res._getHeaders().location).to.be.undefined;
      sinon.assert.notCalled(authAppServiceStub.completeDiscordLink);
    });
  });

  describe("startSelfServiceVerification", () => {
    it("returns a typed auth error from local login without converting it to 500", async () => {
      req.body = { email: 'user@example.com', password: 'secret', type: 'bearer' };
      allowedUserAppServiceStub.isAllowed.resolves(true as any);
      authAppServiceStub.loginByEmail.rejects(new AppError(403, 'This account is scheduled for deletion. Use the recovery email if you need to restore access.', {
        code: 'account_pending_deletion',
      }));

      await controller.login(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('This account is scheduled for deletion. Use the recovery email if you need to restore access.');
      expect(res._getJSON.code).to.equal('account_pending_deletion');
    });

    it("should return 400 if the request body is invalid", async () => {
      req.body = { provider: 'github' };

      await controller.startSelfServiceVerification(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.not.be.undefined;
    });

    it("should return 401 if userId is missing", async () => {
      req.body = { provider: 'msentra' };
      req.userId = undefined;

      await controller.startSelfServiceVerification(req as any, res as any);

      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal('Unauthorized');
    });

    it("should start self-service verification and return 200", async () => {
      req.body = { provider: 'msentra', redirectUri: 'http://localhost:3000/settings' };
      req.userId = 'user-1';
      authAppServiceStub.startSelfServiceVerification.resolves({
        provider: 'msentra',
        challengeToken: 'challenge-token',
        expiresAt: '2026-03-30T12:10:00.000Z',
      });

      await controller.startSelfServiceVerification(req as any, res as any);

      sinon.assert.calledOnceWithExactly(authAppServiceStub.startSelfServiceVerification, {
        actorUserId: 'user-1',
        provider: 'msentra',
        redirectUri: 'http://localhost:3000/settings',
        ip: '1.2.3.4',
        userAgent: 'test-agent',
      });
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.challengeToken).to.equal('challenge-token');
    });

    it("should return 400 when the app service rejects the request", async () => {
      req.body = { provider: 'apple' };
      req.userId = 'user-1';
      authAppServiceStub.startSelfServiceVerification.rejects(new Error('No linked apple sign-in method is available for this account'));

      await controller.startSelfServiceVerification(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.equal('No linked apple sign-in method is available for this account');
    });
  });

  describe("passkeyLogin", () => {
    it("starts a passkey login challenge and returns 200", async () => {
      req.body = {};
      authAppServiceStub.startPasskeyLogin.resolves({
        challengeToken: 'challenge-token',
        expiresAt: '2026-03-30T12:10:00.000Z',
        options: { challenge: 'login-challenge' } as any,
      });

      await controller.startPasskeyLogin(req as any, res as any);

      sinon.assert.calledOnceWithExactly(authAppServiceStub.startPasskeyLogin, {
        ip: '1.2.3.4',
        userAgent: 'test-agent',
      });
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.challengeToken).to.equal('challenge-token');
    });

    it("completes passkey login and sets auth cookies", async () => {
      req.body = { challengeToken: 'challenge-token', response: { id: 'credential-1' } };
      authAppServiceStub.completePasskeyLogin.resolves({
        access_token: 'access-token',
        token_type: 'Bearer',
        expires_in: 900,
        refresh_token: 'refresh-token',
        scope: 'openid profile offline_access',
        session: { id: 'session-1', clientId: 'gaia-web', clientLabel: 'GAIA Web', scopes: ['openid'], assuranceLevel: 'baseline',
          createdAt: new Date().toISOString(), lastUsedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), current: true },
      });
      browserSessionCookiesStub.createCsrfToken.returns('csrf-token');

      await controller.completePasskeyLogin(req as any, res as any);

      sinon.assert.calledOnceWithExactly(authAppServiceStub.completePasskeyLogin, {
        challengeToken: 'challenge-token',
        response: sinon.match({ id: 'credential-1' }),
        ip: '1.2.3.4',
        userAgent: 'test-agent',
        clientId: 'gaia-web',
      });
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.csrfToken).to.equal('csrf-token');
    });
  });

  describe('startPasskeyEnrollment', () => {
    it('returns 403 when recent interactive assurance is missing', async () => {
      req.body = {};
      req.userId = 'user-1';
      req.authType = 'apiKey';
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'identity_linking',
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        methods: ['apiKey'],
        reason: 'api_key_disallowed',
      });

      await controller.startPasskeyEnrollment(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('API keys cannot be used to enroll passkeys.');
      sinon.assert.notCalled(authAppServiceStub.startPasskeyEnrollment);
    });
  });

  describe('startPasskeyStepUp', () => {
    it('accepts account email change as a protected action', async () => {
      req.body = { action: 'account_email_change' };
      req.userId = 'user-1';
      authAppServiceStub.startPasskeyStepUp.resolves({
        action: 'account_email_change',
        challengeToken: 'challenge-token',
        options: { challenge: 'challenge' },
        expiresAt: '2026-08-22T12:05:00.000Z',
      });

      await controller.startPasskeyStepUp(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      sinon.assert.calledOnceWithMatch(authAppServiceStub.startPasskeyStepUp, {
        actorUserId: 'user-1',
        action: 'account_email_change',
      });
    });

    it('preserves the typed no-passkey response for clients', async () => {
      req.body = { action: 'admin_credential_management' };
      req.userId = 'owner-1';
      authAppServiceStub.startPasskeyStepUp.rejects(new AppError(
        409,
        'No enrolled passkey is available for this account.',
        {
          code: 'passkey_not_enrolled',
          details: { action: 'admin_credential_management' },
        },
      ));

      await controller.startPasskeyStepUp(req as any, res as any);

      expect(res.statusCode).to.equal(409);
      expect(res._getJSON).to.deep.include({
        code: 'passkey_not_enrolled',
        error: 'No enrolled passkey is available for this account.',
      });
      expect(res._getJSON.details.action).to.equal('admin_credential_management');
    });
  });

  describe('startTotpStepUp', () => {
    it('accepts account email change as a protected action', async () => {
      req.body = { action: 'account_email_change' };
      req.userId = 'user-1';
      authAppServiceStub.startTotpStepUp.resolves({
        action: 'account_email_change',
        challengeToken: 'challenge-token',
        expiresAt: '2026-08-22T12:05:00.000Z',
      });

      await controller.startTotpStepUp(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      sinon.assert.calledOnceWithMatch(authAppServiceStub.startTotpStepUp, {
        actorUserId: 'user-1',
        action: 'account_email_change',
      });
    });
  });

  describe('hosted passkey Account Access', () => {
    it('creates a client-bound action for an authenticated WinUI session', async () => {
      const callback = `http://127.0.0.1:54321/account-access/callback?client_state=${'a'.repeat(43)}`;
      req.userId = 'user-1';
      req.sessionId = 'session-1';
      req.clientId = 'gaia-winui';
      req.authType = 'bearer';
      req.body = { action: 'passkey_enrollment', redirectUri: callback };
      authAppServiceStub.createHostedPasskeyAccountAccess.resolves({
        action: 'passkey_enrollment',
        actionToken: 'action-token',
        authorizationUrl: 'https://gaia.test/account-access/passkeys?action_token=action-token',
        expiresAt: '2026-08-22T12:05:00.000Z',
      });

      await controller.createHostedPasskeyAccountAccess(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      sinon.assert.calledOnceWithExactly(authAppServiceStub.createHostedPasskeyAccountAccess, {
        actorUserId: 'user-1',
        sessionId: 'session-1',
        clientId: 'gaia-winui',
        action: 'passkey_enrollment',
        redirectUri: callback,
        ip: '1.2.3.4',
        userAgent: 'test-agent',
      });
    });

    it('does not expose internal completion failures', async () => {
      req.body = {
        actionToken: 'action-token',
        challengeToken: 'challenge-token',
        response: { id: 'credential-1' },
      };
      authAppServiceStub.completeHostedPasskeyAccountAccess.rejects(new Error('provider detail'));

      await controller.completeHostedPasskeyAccountAccess(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON).to.deep.equal({ error: 'Unable to complete passkey Account Access.' });
      expect(JSON.stringify(loggerServiceStub.warn.args)).not.to.contain('provider detail');
    });
  });

  describe('startTotpEnrollment', () => {
    it('allows authenticated bearer sessions to start authenticator app enrollment', async () => {
      req.userId = 'user-1';
      req.authType = 'bearer';
      authAppServiceStub.startTotpEnrollment.resolves({
        challengeToken: 'totp-challenge',
        expiresAt: '2026-03-30T12:10:00.000Z',
        secret: 'SECRET123',
        issuer: 'GAIA',
        accountName: 'user@example.com',
        otpauthUri: 'otpauth://totp/GAIA:user@example.com?secret=SECRET123',
        algorithm: 'SHA1',
        digits: 6,
        periodSeconds: 30,
      });
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'identity_linking',
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'auth_too_old',
      });

      await controller.startTotpEnrollment(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      sinon.assert.calledOnceWithExactly(authAppServiceStub.startTotpEnrollment, {
        actorUserId: 'user-1',
        ip: '1.2.3.4',
        userAgent: 'test-agent',
      });
    });

    it('returns 403 for api-key sessions when starting authenticator app enrollment', async () => {
      req.userId = 'user-1';
      req.authType = 'apiKey';

      await controller.startTotpEnrollment(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('API keys cannot be used to enroll authenticator app verification.');
      sinon.assert.notCalled(authAppServiceStub.startTotpEnrollment);
    });
  });

  describe('createIdentityLinkToken', () => {
    it('returns 403 when identity-link assurance is not satisfied', async () => {
      req.body = { provider: 'msentra' };
      req.userId = 'user-1';
      req.user = { role: 'user', type: 'user' };
      req.authType = 'bearer';
      req.sessionId = 'session-1';
      req.clientId = 'gaia-web';
      req.authIssuedAt = new Date(Date.now() - (60 * 60 * 1000));
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'identity_linking',
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'auth_too_old',
      });

      await controller.createIdentityLinkToken(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('Please sign in again before linking another sign-in method.');
      sinon.assert.notCalled(authAppServiceStub.createIdentityLinkToken);
    });

    it('accepts a valid passkey verification token when the session is stale', async () => {
      req.body = { provider: 'msentra', passkeyVerificationToken: 'passkey-token' };
      req.userId = 'user-1';
      req.user = { role: 'user', type: 'user' } as any;
      req.authType = 'bearer';
      req.sessionId = 'session-1';
      req.clientId = 'gaia-web';
      req.authIssuedAt = new Date(Date.now() - (60 * 60 * 1000));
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
      authAppServiceStub.createIdentityLinkToken.resolves({
        flow: 'native_credential',
        provider: 'msentra',
        linkToken: 'link-token',
        expiresAt: '2026-03-30T12:10:00.000Z',
      });

      await controller.createIdentityLinkToken(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      sinon.assert.calledOnce(authAppServiceStub.createIdentityLinkToken);
      sinon.assert.calledOnce(authTokenAppServiceStub.markUsed);
    });
  });

  describe("completeMsEntraSelfServiceVerification", () => {
    it("should return 400 if the request body is invalid", async () => {
      req.body = {};

      await controller.completeMsEntraSelfServiceVerification(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.not.be.undefined;
    });

    it("should return 401 if the Microsoft user context is missing", async () => {
      req.body = { challengeToken: 'challenge-token' };
      req.microsoftPrincipal = undefined;

      await controller.completeMsEntraSelfServiceVerification(req as any, res as any);

      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal('Unauthorized');
    });

    it("should complete Microsoft self-service verification and return 200", async () => {
      req.body = { challengeToken: 'challenge-token' };
      req.microsoftPrincipal = microsoftPrincipal({ subjectId: 'oid-1', email: 'user@example.com' });
      authAppServiceStub.completeMsEntraSelfServiceVerification.resolves({
        provider: 'msentra',
        providerUserId: 'oid-1',
        verificationToken: 'verification-token',
        expiresAt: '2026-03-30T12:10:00.000Z',
      });

      await controller.completeMsEntraSelfServiceVerification(req as any, res as any);

      sinon.assert.calledOnceWithExactly(
        authAppServiceStub.completeMsEntraSelfServiceVerification,
        'challenge-token', req.microsoftPrincipal, '1.2.3.4', 'test-agent',
      );
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.verificationToken).to.equal('verification-token');
    });

    it("should use preferred_username when email is unavailable", async () => {
      req.body = { challengeToken: 'challenge-token' };
      req.microsoftPrincipal = microsoftPrincipal({ subjectId: 'oid-1', email: 'fallback@example.com' });
      authAppServiceStub.completeMsEntraSelfServiceVerification.resolves({
        provider: 'msentra',
        providerUserId: 'oid-1',
        verificationToken: 'verification-token',
        expiresAt: '2026-03-30T12:10:00.000Z',
      });

      await controller.completeMsEntraSelfServiceVerification(req as any, res as any);

      sinon.assert.calledOnceWithExactly(
        authAppServiceStub.completeMsEntraSelfServiceVerification,
        'challenge-token', req.microsoftPrincipal, '1.2.3.4', 'test-agent',
      );
      expect(res.statusCode).to.equal(200);
    });

    it("should return 400 when verification completion fails", async () => {
      req.body = { challengeToken: 'challenge-token' };
      req.microsoftPrincipal = microsoftPrincipal({ subjectId: 'oid-1', email: 'user@example.com' });
      authAppServiceStub.completeMsEntraSelfServiceVerification.rejects(new Error('Invalid or expired self-service verification challenge'));

      await controller.completeMsEntraSelfServiceVerification(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.equal('Invalid or expired self-service verification challenge');
    });
  });

  describe("forgotPassword", () => {
    it("returns 400 when email is missing", async () => {
      req.body = {};

      await controller.forgotPassword(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.equal('Bad Request: Missing email');
    });

    it("returns a generic success message when the request is accepted", async () => {
      req.body = { email: 'user@example.com' };
      authAppServiceStub.sendPasswordResetEmail.resolves();

      await controller.forgotPassword(req as any, res as any);

      sinon.assert.calledOnceWithExactly(authAppServiceStub.sendPasswordResetEmail, 'user@example.com', '1.2.3.4', 'test-agent');
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.message).to.equal('If an account with that email exists, a password reset link has been sent.');
    });

    it("returns a Turnstile challenge when the abuse threshold is exceeded", async () => {
      req.body = { email: 'user@example.com' };
      turnstileProtectionServiceStub.enforceIfNeeded.resolves({
        allowed: false,
        message: 'Additional verification is required before another password reset email can be sent.',
        details: {
          provider: 'turnstile',
          siteKey: 'site-key',
          action: 'forgot_password',
          route: 'forgot_password',
          trigger: 'threshold_exceeded',
          errorCodes: [],
        },
      });

      await controller.forgotPassword(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.code).to.equal('turnstile_required');
      expect(res._getJSON.details.siteKey).to.equal('site-key');
      sinon.assert.notCalled(authAppServiceStub.sendPasswordResetEmail);
    });

    it("accepts forgot-password after a successful Turnstile verification", async () => {
      req.body = { email: 'user@example.com', turnstileToken: 'token' };
      authAppServiceStub.sendPasswordResetEmail.resolves();

      await controller.forgotPassword(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      sinon.assert.calledOnce(authAppServiceStub.sendPasswordResetEmail);
    });

    it("returns 500 for real password reset delivery failures", async () => {
      req.body = { email: 'user@example.com' };
      authAppServiceStub.sendPasswordResetEmail.rejects(new Error('smtp down'));

      await controller.forgotPassword(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.equal('An error occurred while sending the password reset email.');
    });
  });
});

function microsoftPrincipal(overrides: Partial<MicrosoftPrincipal> = {}): MicrosoftPrincipal {
  return {
    accountType: 'organization',
    tenantId: '00000000-0000-4000-8000-000000000001',
    subjectId: 'microsoft-user-1',
    email: 'linked@example.com',
    displayName: 'Linked User',
    delegatedScopes: ['api.access'],
    ...overrides,
  };
}
