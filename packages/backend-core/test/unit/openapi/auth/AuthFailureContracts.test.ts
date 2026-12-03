import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import express from 'express';
import { ConfigService } from '@gaia-framework/config';
import { providerAwareCors } from '../../../../src/infrastructure/server/cors.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';
import { AuthAppServiceImpl } from '../../../../src/modules/auth/application/services/auth/AuthAppServiceImpl.js';
import { BrowserSessionCookieService } from '../../../../src/modules/auth/infrastructure/api/v1/services/BrowserSessionCookieService.js';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { GoogleAuthController } from '../../../../src/modules/auth/infrastructure/api/v1/controllers/GoogleAuthController.js';
import { GoogleAuthServiceImpl } from '../../../../src/modules/auth/application/services/providers/GoogleAuthServiceImpl.js';
import { AppleController } from '../../../../src/modules/auth/infrastructure/api/v1/controllers/AppleController.js';
import { AppleAuthServiceImpl } from '../../../../src/modules/auth/application/services/providers/AppleAuthServiceImpl.js';
import { OAuthController } from '../../../../src/modules/auth/infrastructure/api/v1/controllers/OAuthController.js';
import { AuthorizationSessionServiceImpl } from '../../../../src/modules/auth/application/services/sessions/AuthorizationSessionServiceImpl.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { createErrorHandler } from '../../../../src/core/infrastructure/api/v1/middleware/errorMiddleware.js';

function unused<T>(): T {
  return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T;
}

describe('Authentication failure response contracts', () => {
  const sandbox = sinon.createSandbox();
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(createGaiaOpenApiDocument(), 'auth-failures');
  afterEach(() => sandbox.restore());

  function assertResponse(path: string, response: request.Response): void {
    const mime = response.headers['content-type'].split(';')[0];
    const pointer = `/api/v1${path}`.replaceAll('~', '~0').replaceAll('/', '~1');
    const validate = ajv.getSchema(
      `auth-failures#/paths/${pointer}/post/responses/${response.status}/content/${mime.replaceAll('/', '~1')}/schema`,
    );
    assert(validate, `Missing ${response.status} ${mime} contract for ${path}`);
    assert(validate(mime === 'application/json' ? response.body : response.text), ajv.errorsText(validate.errors));
    assert(!response.text.includes('synthetic internal failure'));
  }

  it('serves the Apple continuation and mismatch through the deployment origin middleware', async () => {
    const path = '/api/v1/auth/apple/callback';
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('apiBasePath').returns('/api/v1');
    config.getOptionalString
      .withArgs('auth.providers.apple.callbackUrl')
      .returns('https://api.example.test' + path);
    config.getOptionalStringArray.returns([]);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const auth = sandbox.createStubInstance(AuthAppServiceImpl);
    auth.getIdentityLinkReturnTarget.rejects(
      new AppError(403, 'Sign in again', { code: 'account_access_session_mismatch' }),
    );
    const cookies = sandbox.createStubInstance(BrowserSessionCookieService);
    cookies.access.callsFake(req => req.headers.cookie);
    const apple = sandbox.createStubInstance(AppleAuthServiceImpl);
    const controller = new AppleController(unused(), apple, auth, logger, unused(), config, cookies);
    const app = express().use(providerAwareCors(logger, config)).use(express.urlencoded({ extended: false }))
      .post(path, (req, res) => controller.handleCallback(req, res))
      .use(createErrorHandler(logger));
    const fields = {
      state: Buffer.from(
        JSON.stringify({
          clientRedirectURI: 'com.gaiaframework.gaia:/account-access/callback?client_state=' + 'a'.repeat(43),
          linkToken: 'fixture',
        }),
      ).toString('base64'),
      code: 'example-code',
    };
    const initial = await request(app)
      .post(path)
      .set('Origin', 'https://appleid.apple.com')
      .type('form')
      .send(fields)
      .expect(200);
    assertResponse('/auth/apple/callback', initial);
    assert.match(initial.text, /name="continueLink" value="1"/);
    assert.equal(initial.headers['cache-control'], 'no-store');
    assert.equal(initial.headers['referrer-policy'], 'same-origin');
    const style = initial.text.match(/<style>([\s\S]+?)<\/style>/)?.[1];
    assert(style);
    const styleHash = createHash('sha256').update(style).digest('base64');
    const script = initial.text.match(/<script>([\s\S]+?)<\/script>/)?.[1];
    assert(script);
    const scriptHash = createHash('sha256').update(script).digest('base64');
    const assets = `default-src 'none'; style-src 'sha256-${styleHash}';`;
    const navigation = "base-uri 'none'; frame-ancestors 'none'; form-action";
    assert.equal(
      initial.headers['content-security-policy'],
      `${assets} script-src 'sha256-${scriptHash}'; ${navigation} 'self' com.gaiaframework.gaia:`,
    );
    assert.equal(initial.headers['access-control-allow-origin'], undefined);
    for (const cookie of ['', 'fixture-wrong-user']) {
      const denied = await request(app)
        .post(path)
        .set('Cookie', cookie)
        .type('form')
        .send({ ...fields, continueLink: 'auto' })
        .expect(403);
      assertResponse('/auth/apple/callback', denied);
      assert.match(denied.text, /same GAIA account/);
      assert.equal(denied.headers['cache-control'], 'no-store');
      assert.equal(denied.headers['referrer-policy'], 'no-referrer');
      assert.equal(denied.headers['content-security-policy'], `${assets} ${navigation} 'none'`);
      assert(!denied.text.includes('<script>'));
      assert(!denied.text.includes('<form'));
      assert(!denied.text.includes(fields.code));
    }
    await request(app)
      .post(path + '/other')
      .set('Origin', 'https://appleid.apple.com')
      .type('form')
      .send(fields)
      .expect(403);
    await request(app)
      .post(path)
      .set('Origin', 'https://other.example')
      .type('form')
      .send(fields)
      .expect(403);
    sinon.assert.notCalled(apple.exchangeCodeForTokens);
  });

  it('describes Apple account cookies and legacy authorization for each hosted action', () => {
    const doc = createGaiaOpenApiDocument();
    for (const path of [
      '/google/hosted-link/complete',
      '/passkeys/account-access/start',
      '/passkeys/account-access/complete',
      '/link/msentra/verify',
    ]) {
      const op = doc.paths?.['/api/v1/auth' + path]?.post;
      assert(op, path);
      assert(op.description?.includes('account_access_session_mismatch'), path);
      const provider = path.endsWith('/msentra/verify') ? { msEntraAuth: [] } : {};
      assert(
        op.security?.some(s => JSON.stringify(s) === JSON.stringify(provider)),
        path,
      );
      assert(
        op.security?.some(
          s => 'browserSession' in s && (!path.endsWith('/msentra/verify') || 'msEntraAuth' in s),
        ),
        path,
      );
    }
  });

  it('documents the sanitized Google challenge service failure', async () => {
    const service = sandbox.createStubInstance(GoogleAuthServiceImpl);
    service.createChallenge.rejects(new Error('synthetic internal failure'));
    const controller = new GoogleAuthController(service, unused(), unused(), unused(), unused(), unused());
    const app = express().use(express.json()).post('/google/challenges', (req, res) => controller.createChallenge(req, res));
    const response = await request(app).post('/google/challenges').send({ purpose: 'identity_link' }).expect(500);
    sinon.assert.calledOnce(service.createChallenge);
    assertResponse('/auth/google/challenges', response);
  });

  it('documents the OAuth failure forwarded through production error middleware', async () => {
    const sessions = sandbox.createStubInstance(AuthorizationSessionServiceImpl);
    sessions.rotate.rejects(new Error('synthetic internal failure'));
    const controller = new OAuthController(unused(), unused(), unused(), sessions, unused());
    const app = express().use(express.urlencoded({ extended: true }))
      .post('/token', (req, res, next) => controller.token(req, res, next))
      .use(createErrorHandler(sandbox.createStubInstance(WinstonLoggerService)));
    const response = await request(app).post('/token').type('form')
      .send({ grant_type: 'refresh_token', client_id: 'synthetic-client', refresh_token: 'synthetic-token' }).expect(500);
    sinon.assert.calledOnce(sessions.rotate);
    assertResponse('/oauth/token', response);
  });

  it('distinguishes Apple JSON sign-in failures from HTML callback failures', async () => {
    const service = sandbox.createStubInstance(AppleAuthServiceImpl);
    service.verifyIdToken.rejects(new Error('synthetic internal failure'));
    service.exchangeCodeForTokens.rejects(new Error('synthetic internal failure'));
    const controller = new AppleController(
      unused(), service, unused(), sandbox.createStubInstance(WinstonLoggerService), unused(), unused(), unused(),
    );
    const app = express().use(express.json()).use(express.urlencoded({ extended: true }))
      .post('/apple', (req, res) => controller.signInWithApple(req, res))
      .post('/apple/callback', (req, res) => controller.handleCallback(req, res));
    const signIn = await request(app).post('/apple').send({ idToken: 'synthetic-token' }).expect(500);
    assertResponse('/auth/apple', signIn);
    const callback = await request(app).post('/apple/callback').type('form').send({ code: 'synthetic-code' }).expect(500);
    assertResponse('/auth/apple/callback', callback);
    sinon.assert.calledOnce(service.verifyIdToken);
    sinon.assert.calledOnce(service.exchangeCodeForTokens);
    const invalid = await request(app).post('/apple/callback').type('form').send({ code: 'synthetic-code', state: 'invalid' }).expect(400);
    assertResponse('/auth/apple/callback', invalid);
  });
});
