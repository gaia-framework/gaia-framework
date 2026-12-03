import 'reflect-metadata';
import { IntegrationsController } from '../../../../src/modules/integrations/infrastructure/api/IntegrationsController.js';
import { integrationsHttpContract } from '../../../../src/modules/integrations/infrastructure/api/openapi/IntegrationsRouter.openapi.js';
import { GithubIntegrationAppService } from '../../../../src/modules/integrations/application/services/providers/GithubIntegrationAppService.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';

import { expect } from 'chai';
import sinon from 'sinon';
import { createRequest, createResponse } from 'node-mocks-http';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import type { Response } from 'express';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';
import type { AuthenticatedRequest } from '../../../../src/shared/types/authTypes.js';
import { AuthController } from '../../../../src/modules/auth/infrastructure/api/v1/controllers/AuthController.js';
import { UsersController } from '../../../../src/modules/user/infrastructure/api/v1/controllers/UsersController.js';
import { NotificationsController } from '../../../../src/modules/notifications/infrastructure/api/v1/controllers/NotificationsController.js';
import { ExecutionRunController } from '../../../../src/modules/executions/infrastructure/api/ExecutionRunController.js';
import { authHttpContract } from '../../../../src/modules/auth/infrastructure/api/v1/routers/openapi/AuthRouter.openapi.js';
import { usersHttpContract } from '../../../../src/modules/user/infrastructure/api/v1/routers/openapi/UsersRouter.openapi.js';
import { notificationsHttpContract } from '../../../../src/modules/notifications/infrastructure/api/v1/routers/openapi/NotificationsRouter.openapi.js';
import { executionRunHttpContract } from '../../../../src/modules/executions/infrastructure/api/openapi/ExecutionRunRouter.openapi.js';
import type { AuthorizationSessionService } from '../../../../src/modules/auth/application/services/sessions/AuthorizationSessionService.js';
import type { UserAppService } from '../../../../src/modules/user/application/services/UserAppService.js';
import type { NotificationAppService } from '../../../../src/modules/notifications/application/services/notifications/NotificationAppService.js';
import type { ExecutionRunAppService } from '../../../../src/modules/executions/application/services/ExecutionRunAppService.js';
import type { User } from '../../../../src/modules/user/domain/models/User.js';
import type { AuthorizationSessionSummary } from '../../../../src/modules/auth/domain/models/AuthorizationSession.js';
import type { Notification } from '../../../../src/modules/notifications/domain/models/Notification.js';
import type { ExecutionRun } from '../../../../src/modules/executions/domain/models/ExecutionRun.js';

// Interface ports unused by the exercised HTTP path fail immediately if it starts using them.
function unused<T>(): T {
  return new Proxy(
    {},
    {
      get: (_target, name) => {
        throw new Error(`Unexpected port access: ${String(name)}`);
      },
    },
  ) as T;
}
const metricsInitializer = { initializeRouteMetrics: () => undefined };
const at = new Date('2026-10-23T12:00:00.000Z');
const session: AuthorizationSessionSummary = {
  id: 'session-example',
  clientId: 'gaia-web',
  clientLabel: 'GAIA Web',
  scopes: ['gaia:api'],
  assuranceLevel: 'baseline',
  createdAt: at.toISOString(),
  lastUsedAt: at.toISOString(),
  expiresAt: '2026-10-24T12:00:00.000Z',
  current: true,
};
const user: User = {
  id: 'user-example',
  type: 'user',
  status: 'active',
  role: 'user',
  email: 'alex@example.com',
  name: 'Alex Example',
  createdAt: at,
  updatedAt: at,
};

function assertResponse(
  contract: HttpApiContract,
  path: string,
  method: 'get' | 'post' | 'put',
  response: ReturnType<typeof createResponse<Response>>,
): unknown {
  const document = createDocument({
    openapi: '3.1.1',
    info: { title: contract.router, version: 'test' },
    paths: contract.paths,
  });
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(document, 'https://gaia.example/module-response');
  const escapedPath = path.replace(/~/g, '~0').replace(/\//g, '~1');
  const validate = ajv.getSchema(
    `https://gaia.example/module-response#/paths/${escapedPath}/${method}/responses/${response.statusCode}/content/application~1json/schema`,
  );
  expect(validate, `${method} ${path} HTTP ${response.statusCode} JSON schema`).to.be.a('function');
  const body: unknown = response._getJSONData();
  expect(validate!(body), ajv.errorsText(validate!.errors)).to.equal(true);
  return body;
}

describe('Module controller responses match emitted HTTP schemas', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function authController(sessions: Pick<AuthorizationSessionService, 'list' | 'getCurrent'>): AuthController {
    return new AuthController(
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      metricsInitializer as unknown as ConstructorParameters<typeof AuthController>[6],
      sessions as AuthorizationSessionService,
      { createCsrfToken: () => 'synthetic-csrf-token' } as unknown as ConstructorParameters<typeof AuthController>[8],
    );
  }

  function usersController(service: Partial<UserAppService>): UsersController {
    return new UsersController(
      service as UserAppService,
      unused(),
      unused(),
      unused(),
      { resolveMany: async () => new Map() } as unknown as ConstructorParameters<typeof UsersController>[4],
      unused(),
      unused(),
      unused(),
      metricsInitializer as unknown as ConstructorParameters<typeof UsersController>[8],
      { error: () => undefined } as unknown as ConstructorParameters<typeof UsersController>[9],
      unused(),
      unused(),
    );
  }

  it('serializes real authorization-session list and current-session controller responses', async () => {
    const list = sandbox.stub().resolves([session]);
    const getCurrent = sandbox.stub().resolves(session);
    const controller = authController({ list, getCurrent });
    const req = createRequest<AuthenticatedRequest>({ user: { ...user, authSessionVersion: 7 }, userId: user.id, sessionId: session.id });
    const sessionsResponse = createResponse();
    await controller.listSessions(req, sessionsResponse as Response);
    expect(assertResponse(authHttpContract, '/sessions', 'get', sessionsResponse)).to.deep.equal({
      sessions: [session],
    });
    const currentResponse = createResponse();
    await controller.currentSession(req, currentResponse as Response);
    const body = assertResponse(authHttpContract, '/session', 'get', currentResponse);
    expect(body).to.deep.equal({ session, csrfToken: 'synthetic-csrf-token' });
    sinon.assert.calledOnceWithExactly(list, user.id, session.id);
    sinon.assert.calledOnceWithExactly(getCurrent, user.id, session.id, 7);
  });

  it('documents the actual unauthorized and stale-current-session responses', async () => {
    const controller = authController({ list: async () => [], getCurrent: async () => null });
    for (const req of [
      createRequest<AuthenticatedRequest>(),
      createRequest<AuthenticatedRequest>({ user, userId: user.id, sessionId: session.id }),
    ]) {
      const response = createResponse();
      await controller.currentSession(req, response as Response);
      expect(response.statusCode).to.equal(401);
      assertResponse(authHttpContract, '/session', 'get', response);
    }
  });

  it('validates the actual user DTO with ISO dates and filtered revoked authenticators', async () => {
    const controller = usersController({
      getUserIdentities: async () => [
        {
          id: 'identity-example',
          userId: user.id,
          provider: 'email',
          providerNamespace: 'global',
          providerUserId: user.email!,
          email: user.email,
          createdAt: at,
          updatedAt: at,
          verifiedAt: at,
        },
      ],
      getUserAuthenticators: async () => [
        { id: 'active-passkey', userId: user.id, type: 'webauthn', nickname: 'Laptop', createdAt: at, updatedAt: at },
        { id: 'revoked-passkey', userId: user.id, type: 'webauthn', createdAt: at, updatedAt: at, revokedAt: at },
      ],
    });
    const response = createResponse();
    await controller.getCurrentUser(
      createRequest<AuthenticatedRequest>({ userId: user.id, user }),
      response as Response,
    );
    const body = assertResponse(usersHttpContract, '/me', 'get', response) as {
      identities: Array<{ verifiedAt: string }>;
      authenticators: Array<{ id: string }>;
    };
    expect(body.identities[0].verifiedAt).to.equal(at.toISOString());
    expect(body.authenticators.map((entry) => entry.id)).to.deep.equal(['active-passkey']);
    expect(response.getHeader('Cache-Control')).to.equal('no-store');
  });

  it('documents cleared instructions and actual request-validation error shapes', async () => {
    const service = { replaceCustomInstructions: sandbox.stub().resolves({ instructions: null, updatedAt: null }) };
    const controller = usersController(service);
    const response = createResponse();
    await controller.replaceCustomInstructions(
      createRequest<AuthenticatedRequest>({ userId: user.id, body: { instructions: null } }),
      response as Response,
    );
    expect(assertResponse(usersHttpContract, '/me/preferences/instructions', 'put', response)).to.deep.equal({
      instructions: null,
      updatedAt: null,
    });
    sinon.assert.calledWithExactly(service.replaceCustomInstructions, user.id, null);
    const invalid = createResponse();
    await controller.replaceCustomInstructions(
      createRequest<AuthenticatedRequest>({ userId: user.id, body: { instructions: 123 } }),
      invalid as Response,
    );
    expect(invalid.statusCode).to.equal(400);
    assertResponse(usersHttpContract, '/me/preferences/instructions', 'put', invalid);
  });

  it('validates notification hydration with a durable event cursor and serialized dates', async () => {
    const notification: Notification = {
      id: 'notification-example',
      userId: user.id,
      type: 'reminder',
      title: 'Review ready',
      preview: 'Open your review.',
      priority: 'normal',
      read: false,
      archived: false,
      createdAt: at,
      updatedAt: at,
    };
    const listNotifications = sandbox.stub().resolves({ notifications: [notification], unreadCount: 1 });
    const controller = new NotificationsController(
      { listNotifications } as unknown as NotificationAppService,
      unused(),
      unused(),
      { getLatestSequence: async () => 42 } as unknown as ConstructorParameters<typeof NotificationsController>[3],
      { recordHistogram: () => undefined } as unknown as ConstructorParameters<typeof NotificationsController>[4],
      { info: () => undefined, error: () => undefined } as unknown as ConstructorParameters<
        typeof NotificationsController
      >[5],
    );
    const response = createResponse();
    await controller.listNotifications(
      createRequest<AuthenticatedRequest>({ userId: user.id, query: { limit: '10', includeArchived: 'true' } }),
      response as Response,
    );
    const body = assertResponse(notificationsHttpContract, '/', 'get', response);
    expect(body).to.deep.equal({
      notifications: [{ ...notification, createdAt: at.toISOString(), updatedAt: at.toISOString() }],
      unreadCount: 1,
      continuation: { userEvents: { cursor: 42 } },
    });
    sinon.assert.calledWithExactly(listNotifications, user.id, { limit: 10, includeArchived: true });
  });

  it('validates execution-run Date serialization and the actual missing-run error', async () => {
    const run: ExecutionRun = {
      id: 'execution-example',
      type: 'scheduled_task',
      status: 'succeeded',
      attempts: 1,
      metadata: { taskId: 'task-example' },
      createdAt: at,
      updatedAt: at,
    };
    const getRunById = sandbox.stub().resolves(run);
    const controller = new ExecutionRunController({ getRunById } as unknown as ExecutionRunAppService);
    const req = createRequest<AuthenticatedRequest>({ params: { runId: run.id } });
    const response = createResponse();
    await controller.getExecutionRun(req, response as Response);
    assertResponse(executionRunHttpContract, '/{runId}', 'get', response);
    getRunById.resolves(undefined);
    const missing = createResponse();
    await controller.getExecutionRun(req, missing as Response);
    expect(missing.statusCode).to.equal(404);
    expect(assertResponse(executionRunHttpContract, '/{runId}', 'get', missing)).to.deep.equal({
      error: 'Execution run not found',
    });
  });
});

describe('Integration conflict responses', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  for (const scenario of [
    { path: '/github/app/installations', method: 'get', service: 'listAppInstallations', controller: 'listGithubAppInstallations', code: 'refresh_in_progress' },
    { path: '/github/app/link-installation', method: 'post', service: 'linkAppInstallation', controller: 'linkGithubAppInstallation', code: 'github_authorization_conflict' },
  ] as const) {
    it(`documents the actual 409 envelope for ${scenario.path}`, async () => {
      const github = sandbox.createStubInstance(GithubIntegrationAppService);
      github[scenario.service].rejects(new AppError(409, 'The installation operation conflicts with another request.', {
        code: scenario.code,
      }));
      const logger = sandbox.createStubInstance(WinstonLoggerService);
      const controller = new IntegrationsController(
        unused(), logger, unused(), unused(), unused(), github, unused(), unused(),
      );
      const req = createRequest<AuthenticatedRequest>({
        userId: 'example-user', body: { installationId: '123', accountLogin: 'example-org' },
      });
      const res = createResponse<Response>();

      await controller[scenario.controller](req, res);

      expect(res.statusCode).to.equal(409);
      expect(assertResponse(integrationsHttpContract, scenario.path, scenario.method, res)).to.include({ code: scenario.code });
    });
  }
});
