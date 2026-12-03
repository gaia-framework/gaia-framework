import { expect } from 'chai';
import nodeMocksHttp from 'node-mocks-http';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { GoogleAuthService } from '../../../../application/services/providers/GoogleAuthService.js';
import type { BrowserSessionCookieService } from '../services/BrowserSessionCookieService.js';
import type { MicrosoftIdentityGateway } from '../../../../application/ports/MicrosoftIdentityGateway.js';
import type { GoogleRedirectResultCookieService } from '../services/GoogleRedirectResultCookieService.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { GoogleAuthController } from './GoogleAuthController.js';
import type { LoggerService } from '../../../../../../core/domain/ports/services/LoggerService.js';

describe('GoogleAuthController', () => {
  let sandbox: sinon.SinonSandbox;
  let googleAuthService: GoogleAuthService;
  let configService: ConfigService;
  let microsoftIdentityGateway: MicrosoftIdentityGateway;
  let controller: GoogleAuthController;
  let browserSessionCookies: BrowserSessionCookieService;
  let googleRedirectResults: GoogleRedirectResultCookieService;
  let loggerService: LoggerService;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    googleAuthService = {
      createChallenge: sandbox.stub().resolves({
        challengeToken: 'challenge-token',
        nonce: 'nonce-token',
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
      complete: sandbox.stub(),
      completeNativeLink: sandbox.stub(),
      completeHostedLink: sandbox.stub(),
    };
    configService = {
      getBoolean: sandbox.stub().callsFake((key: string) => key === 'auth.providers.google.enabled'),
      getOptionalString: sandbox.stub().callsFake((key: string) => ({
        'auth.providers.google.clientId': '123-example.apps.googleusercontent.com',
        'auth.providers.google.redirectUri': 'https://api.gaiaframework.com/v1/auth/google/redirect',
        'auth.providers.google.stateCookieDomain': 'gaiaframework.com',
      })[key]),
      getString: sandbox.stub().withArgs('auth.providers.google.redirectCompletionUri')
        .returns('https://app.example.test/auth/google/redirect-complete'),
      getStringArray: sandbox.stub().withArgs('frontendAllowedUrls')
        .returns(['https://app.example.test']),
    } as unknown as ConfigService;
    microsoftIdentityGateway = {
      policy: {
        enabled: true,
        appClientId: 'microsoft-client',
        appRegistrationTenantId: '11111111-1111-1111-1111-111111111111',
        organizationTenantPolicy: { mode: 'single', allowedTenantIds: [] },
        enablePersonalAccounts: false,
        requiredDelegatedScopes: ['api.access'],
        authority: 'https://login.microsoftonline.com/11111111-1111-1111-1111-111111111111',
      },
      verifyHumanCredential: sandbox.stub(),
      isSessionAllowed: sandbox.stub().returns(true),
    };
    browserSessionCookies = {
      access: sandbox.stub(),
      replace: sandbox.stub(),
      createCsrfToken: sandbox.stub().returns('csrf-token'),
    } as unknown as BrowserSessionCookieService;
    googleRedirectResults = {
      set: sandbox.stub(),
      consume: sandbox.stub(),
    } as unknown as GoogleRedirectResultCookieService;
    loggerService = {
      warn: sandbox.stub(),
    } as unknown as LoggerService;
    controller = new GoogleAuthController(
      googleAuthService,
      browserSessionCookies,
      microsoftIdentityGateway,
      configService,
      googleRedirectResults,
      loggerService,
    );
  });

  afterEach(() => sandbox.restore());

  it('publishes only safe enabled-provider capability metadata', () => {
    const req = nodeMocksHttp.createRequest();
    const res = nodeMocksHttp.createResponse();

    controller.capabilities(req, res);

    expect(res.statusCode).to.equal(200);
    expect(res._getJSONData().methods.google).to.deep.equal({
      enabled: true,
      clientId: '123-example.apps.googleusercontent.com',
      redirectUri: 'https://api.gaiaframework.com/v1/auth/google/redirect',
      stateCookieDomain: 'gaiaframework.com',
    });
    expect(res._getJSONData().methods.microsoft).to.deep.equal({
      enabled: true,
      authority: 'https://login.microsoftonline.com/11111111-1111-1111-1111-111111111111',
      organizationalAccounts: true,
      personalAccounts: false,
    });
    expect(JSON.stringify(res._getJSONData())).not.to.include('allowedTenantIds');
    expect(res._getJSONData().features).to.deep.equal({
      accountEmailChange: { enabled: false },
      registrationEmailConfirmation: { enabled: false },
      passwordRecovery: { enabled: false },
    });
    expect(JSON.stringify(res._getJSONData())).not.to.include('secret');
  });

  it('keeps email authentication separate from outbound-delivery capabilities', () => {
    (configService.getBoolean as sinon.SinonStub).callsFake((key: string) => ({
      'auth.providers.google.enabled': true,
      gaiaAuthEmailEnabled: false,
      'email.enabled': true,
    })[key] ?? false);
    const req = nodeMocksHttp.createRequest();
    const res = nodeMocksHttp.createResponse();

    controller.capabilities(req, res);

    const body = res._getJSONData();
    expect(body.methods.email).to.deep.equal({ enabled: false });
    expect(body.features).to.deep.equal({
      accountEmailChange: { enabled: true },
      registrationEmailConfirmation: { enabled: false },
      passwordRecovery: { enabled: false },
    });
  });

  for (const combination of [
    { authentication: false, delivery: false, registration: false, recovery: false, change: false },
    { authentication: false, delivery: true, registration: false, recovery: false, change: true },
    { authentication: true, delivery: false, registration: false, recovery: false, change: false },
    { authentication: true, delivery: true, registration: true, recovery: true, change: true },
  ]) {
    it(`reports authentication=${combination.authentication} and delivery=${combination.delivery} independently`, () => {
      (configService.getBoolean as sinon.SinonStub).callsFake((key: string) => ({
        'auth.providers.google.enabled': true,
        gaiaAuthEmailEnabled: combination.authentication,
        'email.enabled': combination.delivery,
      })[key] ?? false);
      const res = nodeMocksHttp.createResponse();

      controller.capabilities(nodeMocksHttp.createRequest(), res);

      const body = res._getJSONData();
      expect(body.methods.email.enabled).to.equal(combination.authentication);
      expect(body.features.accountEmailChange.enabled).to.equal(combination.change);
      expect(body.features.registrationEmailConfirmation.enabled).to.equal(combination.registration);
      expect(body.features.passwordRecovery.enabled).to.equal(combination.recovery);
    });
  }

  it('rejects a public login challenge from an untrusted origin', async () => {
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: { purpose: 'login' },
      headers: { origin: 'https://app.example.test.evil.test' },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.createChallenge(req, res);

    expect(res.statusCode).to.equal(403);
    expect(res._getJSONData().code).to.equal('untrusted_browser_origin');
    sinon.assert.notCalled(googleAuthService.createChallenge as sinon.SinonStub);
  });

  it('creates a login challenge for an exact configured browser origin and client', async () => {
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: { purpose: 'login' },
      headers: {
        origin: 'https://app.example.test',
        'sec-fetch-site': 'same-site',
        'x-gaia-client': 'gaia-admin-web',
      },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.createChallenge(req, res);

    expect(res.statusCode).to.equal(201);
    sinon.assert.calledWith(googleAuthService.createChallenge as sinon.SinonStub, {
      purpose: 'login',
      clientId: 'gaia-admin-web',
      userId: undefined,
      sessionId: undefined,
      authorizationToken: undefined,
    });
  });

  it('accepts an exact configured origin through a cross-site CORS deployment', async () => {
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: { purpose: 'login' },
      headers: {
        origin: 'https://app.example.test',
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
      },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.createChallenge(req, res);

    expect(res.statusCode).to.equal(201);
    sinon.assert.calledOnce(googleAuthService.createChallenge as sinon.SinonStub);
  });

  it('rejects a cross-site navigation even when its origin is configured', async () => {
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: { purpose: 'login' },
      headers: {
        origin: 'https://app.example.test',
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.createChallenge(req, res);

    expect(res.statusCode).to.equal(403);
    expect(res._getJSONData().code).to.equal('untrusted_browser_origin');
    sinon.assert.notCalled(googleAuthService.createChallenge as sinon.SinonStub);
  });

  it('completes a hosted Google link from an exact configured browser origin', async () => {
    (googleAuthService.completeHostedLink as sinon.SinonStub).resolves({
      provider: 'google',
      returnUri: 'http://127.0.0.1:54321/account-access/callback',
    });
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: {
        linkToken: 'l'.repeat(64),
        nonce: 'n'.repeat(43),
        credential: 'signed-google-id-token',
      },
      headers: {
        origin: 'https://app.example.test',
        'sec-fetch-site': 'same-origin',
      },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.completeHostedLink(req, res);

    expect(res.statusCode).to.equal(200);
    expect(res._getJSONData()).to.deep.equal({
      linked: true,
      provider: 'google',
      returnUri: 'http://127.0.0.1:54321/account-access/callback',
    });
    sinon.assert.calledWithExactly(googleAuthService.completeHostedLink as sinon.SinonStub, {
      linkToken: 'l'.repeat(64),
      nonce: 'n'.repeat(43),
      credential: 'signed-google-id-token',
    });
  });

  it('rejects hosted Google link completion from an untrusted origin', async () => {
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: {
        linkToken: 'l'.repeat(64),
        nonce: 'n'.repeat(43),
        credential: 'signed-google-id-token',
      },
      headers: { origin: 'https://app.example.test.evil.test' },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.completeHostedLink(req, res);

    expect(res.statusCode).to.equal(403);
    expect(res._getJSONData().code).to.equal('untrusted_browser_origin');
    sinon.assert.notCalled(googleAuthService.completeHostedLink as sinon.SinonStub);
  });

  it('completes a redirect credential with double-submit CSRF and a one-time challenge state', async () => {
    const challengeToken = 'c'.repeat(43);
    const nonce = 'n'.repeat(43);
    (googleAuthService.complete as sinon.SinonStub).resolves({
      kind: 'login',
      result: {
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        expires_in: 900,
        session: { id: 'session-1' },
      },
    });
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: {
        credential: 'signed-google-id-token',
        g_csrf_token: 'g'.repeat(32),
        state: `${challengeToken}.${nonce}`,
      },
      cookies: { g_csrf_token: 'g'.repeat(32) },
      headers: { 'user-agent': 'Custom Tab' },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.completeRedirect(req, res);

    expect(res.statusCode).to.equal(303);
    expect(res._getRedirectUrl()).to.equal('https://app.example.test/auth/google/redirect-complete');
    sinon.assert.calledWithMatch(googleAuthService.complete as sinon.SinonStub, {
      purpose: 'login',
      challengeToken,
      nonce,
      credential: 'signed-google-id-token',
      clientId: 'gaia-web',
    });
    sinon.assert.calledOnceWithExactly(
      (browserSessionCookies as unknown as { replace: sinon.SinonStub }).replace,
      req,
      res,
      'access-token',
      'refresh-token',
    );
    sinon.assert.calledWithExactly(
      (googleRedirectResults as unknown as { set: sinon.SinonStub }).set,
      res,
      { kind: 'success' },
    );
  });

  it('rejects a redirect when the Google CSRF cookie and form value differ', async () => {
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: {
        credential: 'signed-google-id-token',
        g_csrf_token: 'a'.repeat(32),
        state: `${'c'.repeat(43)}.${'n'.repeat(43)}`,
      },
      cookies: { g_csrf_token: 'b'.repeat(32) },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.completeRedirect(req, res);

    expect(res.statusCode).to.equal(303);
    sinon.assert.notCalled(googleAuthService.complete as sinon.SinonStub);
    const setResult = (googleRedirectResults as unknown as { set: sinon.SinonStub }).set;
    sinon.assert.calledOnce(setResult);
    expect(setResult.firstCall.args[0]).to.equal(res);
    expect(setResult.firstCall.args[1]).to.deep.include({ kind: 'error', code: 'invalid_google_redirect' });
    sinon.assert.calledWithExactly(
      (loggerService as unknown as { warn: sinon.SinonStub }).warn,
      'Google redirect response rejected before credential verification',
      {
        category: 'google_redirect_invalid',
        payloadValid: true,
        stateValid: true,
        csrfValid: false,
      },
    );
    expect(JSON.stringify((loggerService as unknown as { warn: sinon.SinonStub }).warn.args))
      .not.to.include('signed-google-id-token');
  });

  it('preserves the existing TOTP login challenge across the redirect completion', async () => {
    const challenge = {
      requiresTotp: true as const,
      challengeToken: 't'.repeat(43),
      expiresAt: '2099-01-01T00:00:00.000Z',
      primaryAuthMethod: 'federated' as const,
    };
    (googleAuthService.complete as sinon.SinonStub).resolves({ kind: 'login', result: challenge });
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: {
        credential: 'signed-google-id-token',
        g_csrf_token: 'g'.repeat(32),
        state: `${'c'.repeat(43)}.${'n'.repeat(43)}`,
      },
      cookies: { g_csrf_token: 'g'.repeat(32) },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.completeRedirect(req, res);

    sinon.assert.notCalled((browserSessionCookies as unknown as { replace: sinon.SinonStub }).replace);
    sinon.assert.calledWithExactly(
      (googleRedirectResults as unknown as { set: sinon.SinonStub }).set,
      res,
      { kind: 'totp', challenge },
    );
    expect(res.statusCode).to.equal(303);
  });

  it('returns a bounded exposed provider error without placing it in the redirect URL', async () => {
    (googleAuthService.complete as sinon.SinonStub).rejects(
      new AppError(403, 'This Google account is not allowed to access GAIA.', { code: 'access_denied', expose: true }),
    );
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: {
        credential: 'signed-google-id-token',
        g_csrf_token: 'g'.repeat(32),
        state: `${'c'.repeat(43)}.${'n'.repeat(43)}`,
      },
      cookies: { g_csrf_token: 'g'.repeat(32) },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.completeRedirect(req, res);

    expect(res._getRedirectUrl()).to.equal('https://app.example.test/auth/google/redirect-complete');
    expect(res._getRedirectUrl()).not.to.include('access_denied');
    sinon.assert.calledWithExactly(
      (googleRedirectResults as unknown as { set: sinon.SinonStub }).set,
      res,
      {
        kind: 'error',
        code: 'access_denied',
        message: 'This Google account is not allowed to access GAIA.',
      },
    );
  });

  it('consumes a redirect result only for an exact configured browser origin', () => {
    (googleRedirectResults as unknown as { consume: sinon.SinonStub }).consume
      .returns({ kind: 'totp', challenge: { requiresTotp: true, challengeToken: 'c'.repeat(43), expiresAt: '2099-01-01T00:00:00.000Z', primaryAuthMethod: 'federated' } });
    const req = nodeMocksHttp.createRequest({ headers: {
      origin: 'https://app.example.test',
      'sec-fetch-site': 'same-site',
    } });
    const res = nodeMocksHttp.createResponse();

    controller.consumeRedirectResult(req, res);

    expect(res.statusCode).to.equal(200);
    expect(res._getJSONData().kind).to.equal('totp');
    sinon.assert.calledOnceWithExactly(
      (googleRedirectResults as unknown as { consume: sinon.SinonStub }).consume,
      req,
      res,
    );
  });

  it('does not consume a redirect result for an untrusted browser origin', () => {
    const req = nodeMocksHttp.createRequest({ headers: {
      origin: 'https://app.example.test.evil.test',
      'sec-fetch-site': 'same-site',
    } });
    const res = nodeMocksHttp.createResponse();

    controller.consumeRedirectResult(req, res);

    expect(res.statusCode).to.equal(403);
    expect(res._getJSONData().code).to.equal('untrusted_browser_origin');
    sinon.assert.notCalled((googleRedirectResults as unknown as { consume: sinon.SinonStub }).consume);
  });

  it('returns a retryable error after an absent, expired, or already-consumed result', () => {
    (googleRedirectResults as unknown as { consume: sinon.SinonStub }).consume.returns(undefined);
    const req = nodeMocksHttp.createRequest({ headers: {
      origin: 'https://app.example.test',
      'sec-fetch-site': 'same-site',
    } });
    const res = nodeMocksHttp.createResponse();

    controller.consumeRedirectResult(req, res);

    expect(res.statusCode).to.equal(400);
    expect(res._getJSONData().code).to.equal('google_redirect_result_unavailable');
  });
});
