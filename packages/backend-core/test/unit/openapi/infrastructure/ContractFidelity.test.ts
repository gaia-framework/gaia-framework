import 'reflect-metadata';
import assert from 'node:assert/strict';
import { OperationAuthorizationRequestSchema } from '../../../../src/modules/auth/infrastructure/api/v1/requests/OAuthRequestSchemas.js';
import { createHmac } from 'node:crypto';
import { expect } from 'chai';
import sinon from 'sinon';
import { createRequest, createResponse } from 'node-mocks-http';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import type { Response } from 'express';
import express from 'express';
import request from 'supertest';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';
import type { AuthenticatedRequest } from '../../../../src/shared/types/authTypes.js';
import { CodeReviewWebhookController } from '../../../../src/modules/code-review/infrastructure/api/CodeReviewWebhookController.js';
import { CodeReviewWebhookRouter } from '../../../../src/modules/code-review/infrastructure/api/CodeReviewWebhookRouter.js';
import { codeReviewWebhookHttpContract } from '../../../../src/modules/code-review/infrastructure/api/openapi/CodeReviewWebhookRouter.openapi.js';
import { CodeReviewController } from '../../../../src/modules/code-review/infrastructure/api/CodeReviewController.js';
import { CodeReviewRouter } from '../../../../src/modules/code-review/infrastructure/api/CodeReviewRouter.js';
import { GitHubActionsOidcMiddleware } from '../../../../src/modules/code-review/infrastructure/api/GitHubActionsOidcMiddleware.js';
import { CodeReviewAdminAppService } from '../../../../src/modules/code-review/application/services/CodeReviewAdminAppService.js';
import { codeReviewHttpContract } from '../../../../src/modules/code-review/infrastructure/api/openapi/CodeReviewRouter.openapi.js';
import { codeReviewExamples } from '../../../../src/modules/code-review/infrastructure/api/openapi/CodeReviewExamples.openapi.js';
import type { CodeReviewRepositorySettings } from '../../../../src/modules/code-review/domain/ports/CodeReviewRepository.js';
import { assertValidCodeReviewPolicy } from '../../../../src/modules/code-review/domain/models/CodeReviewPolicy.js';
import { NotificationsController } from '../../../../src/modules/notifications/infrastructure/api/v1/controllers/NotificationsController.js';
import { notificationsHttpContract } from '../../../../src/modules/notifications/infrastructure/api/v1/routers/openapi/NotificationsRouter.openapi.js';
import { SessionsController } from '../../../../src/core/infrastructure/api/v1/controllers/conversations/SessionsController.js';
import { SessionsRouter } from '../../../../src/core/infrastructure/api/v1/routers/conversations/SessionsRouter.js';
import { sessionsContract } from '../../../../src/core/infrastructure/api/v1/routers/conversations/openapi/SessionsRouter.openapi.js';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { RealtimeMediaController } from '../../../../src/modules/realtime-media/infrastructure/api/RealtimeMediaController.js';
import { WebhookController } from '../../../../src/modules/webhooks/infrastructure/api/WebhookController.js';
import { WebhookRouter } from '../../../../src/modules/webhooks/infrastructure/api/WebhookRouter.js';
import { webhookHttpContract } from '../../../../src/modules/webhooks/infrastructure/api/openapi/WebhookRouter.openapi.js';
import { VoiceController } from '../../../../src/core/infrastructure/api/v1/controllers/media/VoiceController.js';
import { VoiceRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/audio/VoiceRouter.js';
import { VoiceAppServiceImpl } from '../../../../src/core/application/services/media/VoiceAppServiceImpl.js';
import VoiceServiceImpl from '../../../../src/core/domain/services/media/VoiceServiceImpl.js';
import { GoogleTextToSpeechProvider } from '../../../../src/core/infrastructure/ai/speech/tts/google/GoogleTextToSpeechProvider.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { ConfigService } from '@gaia-framework/config';
import { createErrorHandler } from '../../../../src/core/infrastructure/api/v1/middleware/errorMiddleware.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';

function unused<T>(): T {
  return new Proxy({}, {
    get: (_target, name) => {
      throw new Error(`Unexpected port access: ${String(name)}`);
    },
  }) as T;
}

function requestValidator(contract: HttpApiContract, path: string, method: 'put' | 'patch') {
  const document = createDocument({
    openapi: '3.1.1',
    info: { title: contract.router, version: 'test' },
    paths: contract.paths,
  });
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  const root = 'https://gaia.example/contract-request';
  ajv.addSchema(document, root);
  const escapedPath = path.replace(/~/g, '~0').replace(/\//g, '~1');
  const validate = ajv.getSchema(`${root}#/paths/${escapedPath}/${method}/requestBody/content/application~1json/schema`);
  expect(validate).to.be.a('function');
  return validate!;
}

describe('HTTP contracts match real adapter behavior', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('accepts the supported admin CLI email change and rejects unrelated step-up actions', () => {
    const action = OperationAuthorizationRequestSchema.shape.action;
    expect(action.safeParse('account_email_change').success).to.equal(true);
    expect(action.safeParse('account_deletion').success).to.equal(false);
  });

  it('publishes optional filters and correlation headers without weakening required inputs', () => {
    const paths = createGaiaOpenApiDocument().paths!;
    const parameters = (path: string, method: 'get' | 'post') =>
      paths[path]?.[method]?.parameters?.flatMap(p => 'name' in p ? [[p.name, p.required === true] as const] : []);
    expect(parameters('/api/v1/conversations', 'get')).to.deep.include(['source', false]);
    expect(parameters('/api/v1/conversations', 'post')).to.deep.include(['Client-Mutation-Id', false]);
    expect(parameters('/api/v1/runs/{runId}/events', 'get')).to.deep.include(['Last-Event-ID', false]);
    expect(parameters('/api/v1/media', 'get')).to.deep.include(['cursor', false]);
    expect(parameters('/api/v1/runs', 'get')).to.deep.include(['conversationId', true]);
  });

  it('matches code-review webhook response media types through the real raw-body router', async () => {
    const secret = 'synthetic-contract-secret';
    const profiles = {
      resolve: sandbox.stub().resolves({ name: 'default', appId: '123', privateKey: 'unused', webhookSecret: secret }),
    };
    const runtime = { isEnabled: () => true, appProfile: () => 'default' } as ConstructorParameters<
      typeof CodeReviewWebhookController
    >[2];
    const controller = new CodeReviewWebhookController(profiles, unused(), runtime, unused());
    const app = express().use(new CodeReviewWebhookRouter(controller).router);
    const document = createDocument({
      openapi: '3.1.1', info: { title: 'Code-review webhook', version: 'test' },
      paths: codeReviewWebhookHttpContract.paths,
    });

    for (const scenario of [
      { body: '{}', status: 202, mime: 'text/plain', text: 'Accepted' },
      { body: '{', status: 400, mime: 'text/html', text: 'Invalid webhook request' },
      { body: '{}', invalidSignature: true, status: 401, mime: 'text/html', text: 'Unauthorized' },
      { body: '{}', unavailable: true, status: 503, mime: 'text/html', text: 'Code review is temporarily unavailable' },
    ]) {
      if (scenario.unavailable) profiles.resolve.rejects(new Error('Unavailable test profile'));
      const signature = scenario.invalidSignature
        ? '0'.repeat(64)
        : createHmac('sha256', secret).update(scenario.body).digest('hex');
      const response = await request(app).post('/github')
        .set('Content-Type', 'application/json')
        .set('x-github-event', 'ping')
        .set('x-hub-signature-256', `sha256=${signature}`)
        .send(scenario.body).expect(scenario.status);
      assert.equal(response.text, scenario.text);
      assert.equal(response.headers['content-type'].split(';')[0], scenario.mime);
      const documented = document.paths?.['/github']?.post?.responses?.[scenario.status];
      assert(documented && !('$ref' in documented));
      assert.deepEqual(Object.keys(documented.content ?? {}), [scenario.mime]);
      assert.deepEqual(documented.content?.[scenario.mime]?.schema, { type: 'string' });
    }
  });

  it('documents size and encoding rejections before either signed GitHub webhook controller', async () => {
    const codeReview = new CodeReviewWebhookController(unused(), unused(), unused(), unused());
    const codeReviewHandle = sandbox.spy(codeReview, 'handle');
    const webhook = sandbox.createStubInstance(WebhookController);
    const config = sandbox.createStubInstance(ConfigService);
    config.getBoolean.withArgs('integrations.github.enabled').returns(true);
    const cases = [
      {
        router: new CodeReviewWebhookRouter(codeReview).router, contract: codeReviewWebhookHttpContract,
        bytes: 2 * 1024 * 1024 + 1, handle: codeReviewHandle,
      },
      {
        router: new WebhookRouter(webhook, config).router, contract: webhookHttpContract,
        bytes: 100 * 1024 + 1, handle: webhook.handleGithubWebhook,
      },
    ];
    for (const scenario of cases) {
      const app = express().use(scenario.router, createErrorHandler(sandbox.createStubInstance(WinstonLoggerService)));
      const response = await request(app).post('/github').set('Content-Type', 'application/json')
        .send(Buffer.alloc(scenario.bytes, ' ')).expect(413);
      assert.match(response.headers['content-type'], /^application\/json/);
      assert.deepEqual(response.body, { error: 'Request body is too large' });
      sinon.assert.notCalled(scenario.handle);
      const document = createDocument({
        openapi: '3.1.1', info: { title: 'Webhook parser rejection', version: 'test' },
        paths: scenario.contract.paths,
      });
      const ajv = new Ajv2020({ strict: false });
      ajv.addSchema(document, 'webhook');
      const validate = ajv.getSchema('webhook#/paths/~1github/post/responses/413/content/application~1json/schema');
      assert(validate, 'HTTP 413 must have an application/json response contract');
      assert(validate(response.body), ajv.errorsText(validate.errors));

      const encodingResponse = await request(app).post('/github').set('Content-Type', 'application/json')
        .set('Content-Encoding', 'unsupported').send('{}').expect(415);
      const validateEncoding = ajv.getSchema('webhook#/paths/~1github/post/responses/415/content/application~1json/schema');
      assert(validateEncoding, 'HTTP 415 must have an application/json response contract');
      assert(validateEncoding(encodingResponse.body), ajv.errorsText(validateEncoding.errors));
      sinon.assert.notCalled(scenario.handle);
    }
  });

  it('matches the provider-to-HTTP voice mapper on canonical and compatibility routes', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns('synthetic-catalog-key');
    const platform = await new GoogleTextToSpeechProvider(config).listVoices();
    assert(platform.voices.length > 0);
    const voiceService = sandbox.createStubInstance(VoiceServiceImpl);
    voiceService.listVoices.resolves({ platforms: [platform] });
    const controller = new VoiceController(
      new VoiceAppServiceImpl(voiceService), sandbox.createStubInstance(WinstonLoggerService), config,
    );
    const router = new VoiceRouter(controller, {
      authenticate: (req, _res, next) => { Object.assign(req, { userId: 'user-fixture' }); next(); },
    } as ConstructorParameters<typeof VoiceRouter>[1], config);
    const app = express().use('/voices', router.router).use('/audio/voices', router.router);
    const ajv = new Ajv2020({ strict: false });
    (addFormats as unknown as FormatsPlugin)(ajv);
    ajv.addSchema(createGaiaOpenApiDocument(), 'voices');
    for (const route of ['/voices', '/audio/voices']) {
      const response = await request(app).get(route).expect(200);
      assert.equal(response.body.platforms[0].voices[0].metatadata.multilingual, true);
      assert(!Object.hasOwn(response.body.platforms[0].voices[0], 'id'));
      const pointer = `/api/v1${route}`.replace(/\//g, '~1');
      const validate = ajv.getSchema(`voices#/paths/${pointer}/get/responses/200/content/application~1json/schema`);
      assert(validate);
      assert(validate(response.body), ajv.errorsText(validate.errors));
    }
  });

  it('accepts the save sample through the real router, which supplies the repository ID from the path', async () => {
    const sample = codeReviewExamples.codeReviewSaveRepository.request as Omit<
      CodeReviewRepositorySettings,
      'appProfile' | 'repositoryId'
    >;
    const body = { ...sample, enabled: false };
    const validate = requestValidator(codeReviewHttpContract, '/admin/repositories/{repositoryId}', 'put');
    expect(validate(body), JSON.stringify(validate.errors)).to.equal(true);

    const repositoryId = '123456';
    const existing = { ...sample, repositoryId, appProfile: 'default' };
    const saveRepositorySettings = sandbox.stub().resolves();
    const admin = new CodeReviewAdminAppService(
      { getRepositorySettings: async () => existing, saveRepositorySettings } as unknown as ConstructorParameters<
        typeof CodeReviewAdminAppService
      >[0],
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
    );
    const controller = new CodeReviewController(unused(), admin);
    const router = new CodeReviewRouter(
      controller,
      new GitHubActionsOidcMiddleware(unused(), unused()),
      {
        authenticate: async (req, _res, next) => {
          (req as AuthenticatedRequest).userId = 'admin-1';
          next();
        },
      },
      { authorize: (_req, _res, next) => next() },
    );
    await request(express().use(express.json(), router.router))
      .put(`/admin/repositories/${repositoryId}`)
      .send(body)
      .expect(204);
    sinon.assert.calledOnce(saveRepositorySettings);
    expect(saveRepositorySettings.firstCall.args[0].repositoryId).to.equal(repositoryId);
  });

  it('rejects empty or unknown-only notification patches in both the contract and controller', async () => {
    const validate = requestValidator(notificationsHttpContract, '/{notificationId}', 'patch');
    const controller = new NotificationsController(unused(), unused(), unused(), unused(), unused(), unused());
    for (const body of [{}, { unknown: true }]) {
      const response = createResponse();
      await controller.updateNotification(
        createRequest<AuthenticatedRequest>({ userId: 'user-1', params: { notificationId: 'notification-1' }, body }),
        response as Response,
      );
      expect(response.statusCode).to.equal(400);
      expect(validate(body), JSON.stringify(body)).to.equal(false);
    }
    expect(validate({ title: 'Updated', ignored: true })).to.equal(true);
  });

  it('only offers the currently supported refetch evidence mode when saving a code-review policy', () => {
    const sample = codeReviewExamples.codeReviewSaveRepository.request as Omit<
      CodeReviewRepositorySettings,
      'appProfile' | 'repositoryId'
    >;
    const validate = requestValidator(codeReviewHttpContract, '/admin/repositories/{repositoryId}', 'put');
    expect(() => assertValidCodeReviewPolicy(sample.policy)).not.to.throw();
    expect(validate(sample), JSON.stringify(validate.errors)).to.equal(true);
    const unsupported = { ...sample, policy: { ...sample.policy, evidenceMode: 'encrypted-snapshot' as const } };
    expect(() => assertValidCodeReviewPolicy(unsupported.policy)).to.throw('not available');
    expect(validate(unsupported)).to.equal(false);
  });

  it('requires a known notification category and a known channel in each supplied category', async () => {
    const validate = requestValidator(notificationsHttpContract, '/preferences', 'patch');
    const controller = new NotificationsController(unused(), unused(), unused(), unused(), unused(), unused());
    for (const body of [
      { categories: {} },
      { categories: { unknown: { toast: true } } },
      { categories: { security: {} } },
      { categories: { security: { unknown: true } } },
    ]) {
      const response = createResponse();
      await controller.updateNotificationPreferences(
        createRequest<AuthenticatedRequest>({ userId: 'user-1', body }),
        response as Response,
      );
      expect(response.statusCode).to.equal(400);
      expect(validate(body), JSON.stringify(body)).to.equal(false);
    }
    expect(validate({ categories: { security: { toast: true, ignored: true }, ignored: {} } })).to.equal(true);
  });

  it('advertises Bearer device keys for local-agent sessions, matching the actual router admission', async () => {
    for (const path of ['/local-agent', '/local-agent/verify']) {
      const security = sessionsContract.paths[path].post?.security;
      expect(security).to.deep.include({ deviceBearerAuth: [] });
      expect(security).not.to.deep.include({ deviceAuth: [] });
    }
    const document = createGaiaOpenApiDocument();
    expect(document.components?.securitySchemes?.deviceBearerAuth).to.include({ type: 'http', scheme: 'bearer' });
    const controller = sandbox.createStubInstance(SessionsController);
    controller.createLocalAgentSession.callsFake(async (_req, res) => {
      res.sendStatus(201);
    });
    const authenticate = sandbox.stub().callsFake(async (_req, res: Response) => {
      res.sendStatus(401);
    });
    const router = new SessionsRouter(
      controller,
      { authenticate } as unknown as ConstructorParameters<typeof SessionsRouter>[1],
    );
    const app = express().use(router.router);
    await request(app).post('/local-agent').set('Authorization', 'Bearer gdk_synthetic').expect(201);
    await request(app).post('/local-agent').set('Authorization', 'Device gdk_synthetic').expect(401);
    sinon.assert.calledOnce(authenticate);
  });

  it('accepts serialized AppError status/details and actual realtime-media validation errors', async () => {
    const document = createGaiaOpenApiDocument();
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    (addFormats as unknown as FormatsPlugin)(ajv);
    ajv.addSchema(document, 'https://gaia.example/errors');
    const body = JSON.parse(JSON.stringify(new AppError(403, 'Verification required', {
      code: 'assurance_required',
      details: { action: 'account_email_change' },
    }).toJSON()));
    for (const [path, method] of [
      ['/api/v1/realtime-media/sessions', 'post'],
      ['/api/v1/users/me/account-email-change', 'post'],
      ['/api/v1/admin/users/{id}', 'put'],
    ]) {
      const escapedPath = path.replace(/~/g, '~0').replace(/\//g, '~1');
      const validate = ajv.getSchema(
        `https://gaia.example/errors#/paths/${escapedPath}/${method}/responses/403/content/application~1json/schema`,
      );
      expect(validate).to.be.a('function');
      expect(validate!(body), ajv.errorsText(validate!.errors)).to.equal(true);
    }
    const controller = new RealtimeMediaController(unused());
    const response = createResponse();
    await controller.createSession(
      createRequest<AuthenticatedRequest>({ userId: 'user-1', body: {} }),
      response as Response,
    );
    expect(response.statusCode).to.equal(400);
    const validate = ajv.getSchema(
      'https://gaia.example/errors#/paths/~1api~1v1~1realtime-media~1sessions/post/responses/400/content/application~1json/schema',
    );
    expect(validate!(response._getJSONData()), ajv.errorsText(validate!.errors)).to.equal(true);
  });
});
