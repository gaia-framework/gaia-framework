import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { AdminAuthorizationMiddlewareImpl } from '../../../../src/infrastructure/api/v1/middleware/AdminAuthorizationMiddlewareImpl.js';
import type { ExecutionRunAppService } from '../../../../src/modules/executions/application/services/ExecutionRunAppService.js';
import { AuthMiddlewareImpl } from '../../../../src/infrastructure/api/v1/middleware/AuthMiddlewareImpl.js';
import { OAuthController } from '../../../../src/modules/auth/infrastructure/api/v1/controllers/OAuthController.js';
import { OAuthRouter } from '../../../../src/modules/auth/infrastructure/api/v1/routers/OAuthRouter.js';
import { CliOAuthServiceImpl } from '../../../../src/modules/auth/application/services/oauth/CliOAuthServiceImpl.js';
import { AuthController } from '../../../../src/modules/auth/infrastructure/api/v1/controllers/AuthController.js';
import { BrowserSessionCookieService } from '../../../../src/modules/auth/infrastructure/api/v1/services/BrowserSessionCookieService.js';
import { NotificationsController } from '../../../../src/modules/notifications/infrastructure/api/v1/controllers/NotificationsController.js';
import { NotificationsRouter } from '../../../../src/modules/notifications/infrastructure/api/v1/routers/NotificationsRouter.js';
import { notificationsHttpContract } from '../../../../src/modules/notifications/infrastructure/api/v1/routers/openapi/NotificationsRouter.openapi.js';
import { ExecutionRunController } from '../../../../src/modules/executions/infrastructure/api/ExecutionRunController.js';
import { ExecutionRunRouter } from '../../../../src/modules/executions/infrastructure/api/ExecutionRunRouter.js';
import { UsersController } from '../../../../src/modules/user/infrastructure/api/v1/controllers/UsersController.js';
import { AdminController } from '../../../../src/modules/admin/infrastructure/api/v1/AdminController.js';
import type { AuthenticatedRequest } from '../../../../src/shared/types/authTypes.js';

function unused<T>(): T {
  return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T;
}

describe('Module HTTP contracts include middleware and optional boundary inputs', () => {
  const sandbox = sinon.createSandbox();
  const document = createGaiaOpenApiDocument();
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(document, 'module-boundaries');
  afterEach(() => sandbox.restore());

  function assertResponse(path: string, method: string, response: request.Response): void {
    const pointer = `/api/v1${path}`.replace(/\/$/, '').replaceAll('~', '~0').replaceAll('/', '~1');
    const validate = ajv.getSchema(
      `module-boundaries#/paths/${pointer}/${method}/responses/${response.status}/content/application~1json/schema`,
    );
    assert(validate, `Missing ${response.status} response for ${method} ${path}`);
    assert(validate(response.body), ajv.errorsText(validate.errors));
  }

  function config() {
    const service = sandbox.createStubInstance(ConfigService);
    service.getString.withArgs('nodeEnv').returns('development');
    service.getOptionalString.withArgs('frontendBaseUrl').returns('https://gaia.example');
    service.getStringArray.withArgs('frontendAllowedUrls').returns(['https://gaia.example']);
    return service;
  }

  function middleware(status = 'active', role = 'user') {
    const settings = config();
    const sessions = { validateActive: async () => true };
    const cookies = new BrowserSessionCookieService(settings, sessions as unknown as ConstructorParameters<typeof BrowserSessionCookieService>[1]);
    return new AuthMiddlewareImpl(
      { validateBearerToken: () => ({ isValid: true, decoded: {
        sub: 'user-1', token_use: 'access', aud: 'gaia-api', sid: 'session-1', azp: 'gaia-web', scope: 'gaia:api',
        auth_time: 1, amr: ['password'], acr: 'baseline', gaiaAssuranceLevel: 'baseline', gaiaSessionVersion: 0,
      } }) } as unknown as ConstructorParameters<typeof AuthMiddlewareImpl>[0],
      {
        findByRawSecret: async (key: string) => ({
          id: 'key-1', userId: 'user-1', authorizationMode: key === 'sk-gaia-scoped' ? 'scoped' : 'full',
        }),
        updateLastUsedAt: async () => {},
      } as unknown as ConstructorParameters<typeof AuthMiddlewareImpl>[1],
      { findByUserId: async () => ({ id: 'user-1', status, type: 'user', role, authSessionVersion: 0 }) } as unknown as ConstructorParameters<typeof AuthMiddlewareImpl>[2],
      unused(), unused(), settings,
      sessions as unknown as ConstructorParameters<typeof AuthMiddlewareImpl>[6],
      cookies, unused(),
    );
  }

  it('documents anonymous failures from every human-authenticated OAuth route', async () => {
    const controller = new OAuthController(unused(), unused(), unused(), unused(), unused());
    const app = express().use(new OAuthRouter(controller, middleware()).router);
    for (const [method, route, template] of [
      ['post', '/authorize/complete', '/authorize/complete'],
      ['post', '/operation-authorizations', '/operation-authorizations'],
      ['get', '/operation-authorizations/request-1', '/operation-authorizations/{id}'],
      ['post', '/operation-authorizations/request-1/complete', '/operation-authorizations/{id}/complete'],
    ] as const) {
      const response = await request(app)[method](route).expect(401);
      assert.match(response.headers['www-authenticate'], /^Bearer /);
      assertResponse(`/oauth${template}`, method, response);
    }
  });

  it('accepts the actual generic authentication 401/403 envelopes on every protected module operation', async () => {
    const anonymous = await request(express().use(middleware().authenticate)).get('/probe').expect(401);
    const unavailable = await request(express().use(middleware('pending_deletion').authenticate))
      .get('/probe').auth('synthetic-token', { type: 'bearer' }).expect(403);
    const moduleTags = new Set(['Administration', 'Authentication', 'OAuth', 'Users', 'Notifications', 'Integrations', 'Executions', 'Code review']);
    let checked = 0;
    for (const [path, item] of Object.entries(document.paths ?? {})) {
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        const operation = item?.[method];
        if (!operation?.tags?.some((tag) => moduleTags.has(tag))) continue;
        const security = operation.security ?? [];
        if (security.some((entry) => Object.keys(entry).length === 0)
          || !security.some((entry) => Object.hasOwn(entry, 'bearerAuth'))) continue;
        assertResponse(path.replace(/^\/api\/v1/, ''), method, anonymous);
        assertResponse(path.replace(/^\/api\/v1/, ''), method, unavailable);
        checked++;
      }
    }
    assert(checked > 100, `Expected broad module authentication coverage, checked ${checked}`);
  });

  it('documents account-state authorization failures across every notification operation', async () => {
    const controller = new NotificationsController(unused(), unused(), unused(), unused(), unused(), unused());
    const app = express().use(middleware('pending_deletion').authenticate, new NotificationsRouter(controller).router);
    for (const [template, item] of Object.entries(notificationsHttpContract.paths)) {
      const route = template.replace(/\{\w+\}/g, 'synthetic-id');
      for (const method of ['get', 'post', 'patch', 'delete'] as const) {
        if (!item[method]) continue;
        const response = await request(app)[method](route).auth('synthetic-token', { type: 'bearer' }).expect(403);
        assertResponse(`/notifications${template}`, method, response);
      }
    }
  });

  it('documents the operation lookup 404 produced by the real OAuth service for a different owner', async () => {
    const settings = config();
    settings.getString.withArgs('auth.identityLinkTokenHmacKey').returns('synthetic-key');
    const service = new CliOAuthServiceImpl(settings,
      { findByTokenHash: async () => ({ userId: 'other-user', metadata: { tokenPurpose: 'operation_request' } }) } as unknown as ConstructorParameters<typeof CliOAuthServiceImpl>[1],
      unused(), unused(), unused(), unused(), unused(), unused(), unused());
    const controller = new OAuthController(service, unused(), unused(), unused(), unused());
    const app = express().get('/request-1', (req, res) => {
      Object.assign(req, { userId: 'user-1', authType: 'bearer' });
      (req as AuthenticatedRequest).params.id = 'request-1';
      return controller.getOperationAuthorization(req, res);
    });
    const response = await request(app).get('/request-1').expect(404);
    assert.equal(response.body.code, 'not_found');
    assertResponse('/oauth/operation-authorizations/{id}', 'get', response);
  });

  it('documents the real notification cookie-write CSRF rejection', async () => {
    const controller = new NotificationsController(unused(), unused(), unused(), unused(), unused(), unused());
    const app = express().use(cookieParser(), middleware().authenticate, new NotificationsRouter(controller).router);
    const response = await request(app).post('/read-all').set('Cookie', 'gaia_access=synthetic-token').expect(403);
    assert.equal(response.body.code, 'csrf_validation_failed');
    assertResponse('/notifications/read-all', 'post', response);
  });

  describe('Deployment-wide execution status', () => {
    const routes = [
      ['/execution-1', '/{runId}'],
      ['/?triggerKind=webhook_delivery&triggerId=delivery-1', '/'],
    ];

    function executions(role: string, status = 'active', service: ExecutionRunAppService = unused()) {
      const router = new ExecutionRunRouter(new ExecutionRunController(service), new AdminAuthorizationMiddlewareImpl());
      return express().use(cookieParser(), middleware(status, role).authenticate, router.router);
    }

    for (const [route, template] of routes) {
      it(`requires authentication and an active administrator or owner before reading ${template}`, async () => {
        const app = executions('user');
        const anonymous = await request(app).get(route).expect(401);
        assertResponse(`/executions${template}`, 'get', anonymous);
        for (const response of [
          await request(app).get(route).auth('synthetic-token', { type: 'bearer' }).expect(403),
          await request(app).get(route).set('Cookie', 'gaia_access=synthetic-token').expect(403),
          await request(app).get(route).set('x-api-key', 'sk-gaia-full').expect(403),
          await request(executions('owner')).get(route).set('x-api-key', 'sk-gaia-scoped').expect(403),
          await request(executions('admin', 'pending_deletion')).get(route).auth('synthetic-token', { type: 'bearer' }).expect(403),
        ]) {
          assertResponse(`/executions${template}`, 'get', response);
        }
      });
    }

    for (const role of ['admin', 'owner']) {
      it(`preserves the polling contract for ${role} while excluding all worker internals`, async () => {
        const at = new Date('2026-10-23T12:00:00Z');
        const run = {
          id: 'execution-1', type: 'webhook.process', status: 'running', attempts: 2,
          triggerKind: 'webhook_delivery', triggerId: 'delivery-1', createdAt: at, updatedAt: at, startedAt: at,
          queueProvider: 'test', queueName: 'queue', queueJobId: 'job', idempotencyKey: 'internal',
          lastError: 'provider diagnostics', metadata: { source: 'worker' },
          processingToken: 'synthetic', processingOwnerId: 'worker-1', processingLeaseExpiresAt: at,
        };
        const expected = {
          id: run.id, type: run.type, status: run.status, attempts: 2,
          triggerKind: run.triggerKind, triggerId: run.triggerId, createdAt: at.toISOString(),
          updatedAt: at.toISOString(), startedAt: at.toISOString(),
        };
        const getRunById = sandbox.stub().withArgs(run.id).resolves(run);
        const getRunsByTrigger = sandbox.stub().withArgs(run.triggerKind, run.triggerId).resolves([run]);
        const app = executions(role, 'active', { getRunById, getRunsByTrigger } as unknown as ExecutionRunAppService);
        for (const [route, template] of routes) {
          for (const response of [
            await request(app).get(route).auth('synthetic-token', { type: 'bearer' }).expect(200),
            await request(app).get(route).set('Cookie', 'gaia_access=synthetic-token').expect(200),
            await request(app).get(route).set('x-api-key', 'sk-gaia-full').expect(200),
          ]) {
            assert.equal(response.headers['cache-control'], 'no-store');
            assert.deepEqual(response.body, template === '/' ? { runs: [expected] } : { run: expected });
            assertResponse(`/executions${template}`, 'get', response);
          }
        }
      });
    }

    it('rejects missing or repeated trigger parameters before querying history', async () => {
      const app = executions('admin');
      for (const route of ['/', '/?triggerKind=task', '/?triggerKind=task&triggerId=a&triggerId=b']) {
        const response = await request(app).get(route).auth('synthetic-token', { type: 'bearer' }).expect(400);
        assertResponse('/executions/', 'get', response);
      }
    });
  });

  it('allows identity unlinking without a request body when the session satisfies assurance', async () => {
    const unlinkIdentity = sandbox.stub().resolves();
    const controller = new UsersController(
      { unlinkIdentity } as unknown as ConstructorParameters<typeof UsersController>[0],
      unused(), unused(), unused(), unused(), unused(),
      { evaluate: () => ({ satisfied: true }) } as unknown as ConstructorParameters<typeof UsersController>[6],
      unused(),
      { initializeRouteMetrics: () => undefined } as unknown as ConstructorParameters<typeof UsersController>[8],
      unused(), unused(), unused(),
    );
    const app = express().delete('/identity-1', (req, res) => {
      (req as AuthenticatedRequest).userId = 'user-1';
      (req as AuthenticatedRequest).params.identityId = 'identity-1';
      return controller.unlinkIdentity(req, res);
    });
    await request(app).delete('/identity-1').expect(204);
    sinon.assert.calledOnceWithExactly(unlinkIdentity, 'user-1', 'identity-1');
    const body = document.paths?.['/api/v1/users/me/identities/{identityId}']?.delete?.requestBody;
    assert.equal(body, undefined);
  });

  it('does not offer API-key authentication for the unconditional TOTP enrollment-start rejection', async () => {
    const controller = new AuthController(unused(), unused(), unused(), unused(), unused(), unused(),
      { initializeRouteMetrics: () => undefined } as unknown as ConstructorParameters<typeof AuthController>[6], unused(), unused());
    const app = express().post('/start', (req, res) => {
      Object.assign(req, { userId: 'user-1', authType: 'apiKey' });
      return controller.startTotpEnrollment(req, res);
    });
    const response = await request(app).post('/start').expect(403);
    assert.equal(response.body.code, 'assurance_required');
    const security = document.paths?.['/api/v1/auth/totp/enrollment/start']?.post?.security;
    assert(security && !security.some((entry) => Object.hasOwn(entry, 'apiKeyAuth')));
  });

  it('advertises the proof header consumed by the privileged recovery-list GET', async () => {
    const findByTokenHash = sandbox.stub().resolves({ id: 'proof-1', userId: 'user-1', metadata: { requestedAction: 'admin_account_access_recovery_approval' } });
    const markUsed = sandbox.stub().resolves();
    const settings = config();
    settings.getString.withArgs('auth.identityLinkTokenHmacKey').returns('synthetic-hmac-key');
    const controller = new AdminController(
      { listPendingAccountAccessRecoveryApprovals: async () => [] } as unknown as ConstructorParameters<typeof AdminController>[0],
      unused(),
      { evaluate: (_action: unknown, context: { satisfiedMethods?: string[] }) => ({ satisfied: context.satisfiedMethods?.includes('passkey') ?? false }) } as unknown as ConstructorParameters<typeof AdminController>[2],
      settings,
      { findByTokenHash, markUsed } as unknown as ConstructorParameters<typeof AdminController>[4],
      unused(),
    );
    const app = express().get('/requests', (req, res) => {
      Object.assign(req, { userId: 'user-1', authType: 'bearer' });
      return controller.listPendingAccountAccessRecoveryApprovals(req, res);
    });
    await request(app).get('/requests').set('x-passkey-verification-token', 'synthetic-proof').expect(200);
    sinon.assert.calledOnce(markUsed);
    const parameters = document.paths?.['/api/v1/admin/recovery/access-requests']?.get?.parameters;
    assert(parameters?.some((parameter) => !('$ref' in parameter) && parameter.in === 'header' && parameter.name === 'x-passkey-verification-token'));
  });

  it('advertises the development refresh cookie accepted by the actual browser-session controller', async () => {
    const settings = config();
    settings.getString.withArgs('auth.csrfHmacKey').returns('synthetic-csrf-key');
    const session = {
      id: 'session-1', clientId: 'gaia-web', clientLabel: 'GAIA Web', scopes: ['gaia:api'], assuranceLevel: 'baseline',
      createdAt: '2026-10-24T12:00:00.000Z', lastUsedAt: '2026-10-24T12:00:00.000Z',
      expiresAt: '2026-10-25T12:00:00.000Z', current: true,
    };
    const rotate = sandbox.stub().resolves({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh-new', expires_in: 900, session });
    const sessions = { rotate } as unknown as ConstructorParameters<typeof BrowserSessionCookieService>[1];
    const cookies = new BrowserSessionCookieService(settings, sessions);
    const controller = new AuthController(unused(), unused(), unused(), unused(), unused(), settings,
      { initializeRouteMetrics: () => undefined } as unknown as ConstructorParameters<typeof AuthController>[6], sessions, cookies);
    const app = express().use(cookieParser()).post('/refresh', (req, res) => controller.refreshBrowserSession(req, res));
    const response = await request(app).post('/refresh').set('Origin', 'https://gaia.example')
      .set('X-GAIA-Client', 'gaia-web').set('Cookie', 'gaia_refresh=synthetic-refresh-old').expect(200);
    sinon.assert.calledWith(rotate, 'synthetic-refresh-old', 'gaia-web');
    assertResponse('/auth/session/refresh', 'post', response);
    const security = document.paths?.['/api/v1/auth/session/refresh']?.post?.security;
    assert(security?.some((entry) => Object.keys(entry).some((name) => {
      const scheme = document.components?.securitySchemes?.[name];
      return scheme && !('$ref' in scheme) && scheme.type === 'apiKey' && scheme.in === 'cookie' && scheme.name === 'gaia_refresh';
    })));
  });
});
