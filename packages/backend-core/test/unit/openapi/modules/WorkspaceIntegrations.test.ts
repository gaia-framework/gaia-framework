import { GOOGLE_CAPABILITIES } from '../../../../src/shared/integrations/google/GoogleIntegrationService.js';
import { MICROSOFT_CAPABILITIES } from '../../../../src/shared/integrations/microsoft/MicrosoftIntegrationService.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import { ConfigService } from '@gaia-framework/config';
import { createRequest, createResponse } from 'node-mocks-http';
import type { Response } from 'express';
import { IntegrationsController } from '../../../../src/modules/integrations/infrastructure/api/IntegrationsController.js';
import { integrationsHttpContract } from '../../../../src/modules/integrations/infrastructure/api/openapi/IntegrationsRouter.openapi.js';
import { deskPaths } from '../../../../src/modules/integrations/infrastructure/api/openapi/Desk.openapi.js';
import { findPeople } from '../../../../src/modules/integrations/infrastructure/services/desk/DeskContacts.js';
import { DeskHttp } from '../../../../src/modules/integrations/infrastructure/services/desk/DeskHttp.js';
import { deskPrepare } from '../../../../src/modules/integrations/infrastructure/api/requests/DeskSchemas.js';
import { IntegrationAppServiceImpl } from '../../../../src/modules/integrations/application/services/integrations/IntegrationAppServiceImpl.js';
import { OAuthFlowAppService } from '../../../../src/modules/integrations/application/services/oauth/OAuthFlowAppService.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { GoogleIntegrationsController } from '../../../../src/modules/integrations/infrastructure/api/GoogleIntegrationsController.js';
import { MicrosoftIntegrationsController } from '../../../../src/modules/integrations/infrastructure/api/MicrosoftIntegrationsController.js';
import { GoogleIntegrationAppService } from '../../../../src/modules/integrations/application/services/google/GoogleIntegrationAppService.js';
import { MicrosoftIntegrationAppService } from '../../../../src/modules/integrations/application/services/microsoft/MicrosoftIntegrationAppService.js';
import { GoogleWorkspaceOperations } from '../../../../src/modules/integrations/application/services/google/GoogleWorkspaceOperations.js';
import { MicrosoftWorkspaceOperations } from '../../../../src/modules/integrations/application/services/microsoft/MicrosoftWorkspaceOperations.js';
import { GoogleCalendarService } from '../../../../src/modules/integrations/application/services/google/calendar/GoogleCalendarService.js';
import { MicrosoftCalendarService } from '../../../../src/modules/integrations/application/services/microsoft/calendar/MicrosoftCalendarService.js';
import { workspaceIntegrationHttpContracts } from '../../../../src/modules/integrations/infrastructure/api/openapi/WorkspaceIntegrations.openapi.js';
import { googleOAuthStartSchema, microsoftOAuthStartSchema } from '../../../../src/modules/integrations/infrastructure/api/requests/WorkspaceIntegrationRequestSchemas.js';
import type { AuthenticatedRequest } from '../../../../src/shared/types/authTypes.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';

const document = createDocument({
  openapi: '3.1.1',
  info: { title: 'Workspace integrations', version: 'test' },
  paths: Object.assign({}, integrationsHttpContract.paths, deskPaths, ...workspaceIntegrationHttpContracts.map(contract => contract.paths))
});
const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as unknown as FormatsPlugin)(ajv);
ajv.addSchema(document, 'https://gaia.example.test/workspace-contracts');

function validateResponse(path: string, method: string, status: number, body: unknown): void {
  const pointer = path.replaceAll('~', '~0').replaceAll('/', '~1');
  const validate = ajv.getSchema(`https://gaia.example.test/workspace-contracts#/paths/${pointer}/${method}/responses/${status}/content/application~1json/schema`);

  assert(validate, `Missing ${method} ${path} HTTP ${status} schema`);
  assert(validate(body), ajv.errorsText(validate.errors));
}

describe('Workspace integration HTTP contracts', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('documents private responses and human-session authentication for every MCP management route', () => {
    const operations = [
      ['get', '/mcp/endpoints'], ['post', '/mcp/endpoints'], ['delete', '/mcp/endpoints/{serverId}'],
      ['get', '/mcp/servers'], ['post', '/mcp/servers/{serverId}/connect'],
      ['post', '/mcp/servers/{serverId}/complete'], ['delete', '/mcp/servers/{serverId}'],
    ] as const;
    for (const [method, path] of operations) {
      const operation = document.paths?.[path]?.[method];
      assert(operation, `Missing ${method} ${path}`);
      const browserWrite = method === 'get' ? {} : { csrfToken: [] };
      assert.deepEqual(operation.security, [
        { bearerAuth: [] }, { browserSession: [], ...browserWrite }, { browserSessionDevelopment: [], ...browserWrite },
      ]);
      const response = operation.responses?.['200'];
      assert(response && 'headers' in response);
      assert.deepEqual(response.headers?.['Cache-Control'], { schema: { type: 'string', enum: ['no-store'] } });
    }
  });

  it('retains required connection identity fields while allowing Microsoft’s absent credential timestamp', () => {
    const account: Record<string, string> = { provider: 'microsoft', providerAccountId: 'account', authType: 'oauth' };
    validateResponse('/connected', 'get', 200, { integrations: [account] });
    const validate = ajv.getSchema('https://gaia.example.test/workspace-contracts#/paths/~1connected/get/responses/200/content/application~1json/schema');

    assert(validate);

    for (const field of Object.keys(account)) {
      const incomplete = { ...account };
      delete incomplete[field];

      assert.equal(validate({ integrations: [incomplete] }), false, field);
    }

    assert.equal(validate({ integrations: [{ ...account, createdAt: 'not-a-date' }] }), false);
  });

  it('describes unverified directory values without accepting them as saved contact addresses', async () => {
    const http = sandbox.createStubInstance(DeskHttp);
    const addresses = ['owner@example.test', 'notify@example'];
    http.json.onFirstCall().resolves({
      connections: [{ resourceName: 'people/account', emailAddresses: addresses.map(value => ({ value })) }],
    });
    http.json.onSecondCall().resolves({
      value: [{ id: 'account', emailAddresses: addresses.map(address => ({ address })) }],
    });

    for (const google of [true, false]) {
      const matches = await findPeople(http, google, '');
      assert.deepEqual(matches.entries[0].otherEmails, ['notify@example']);
      validateResponse('/desk/search', 'post', 200, matches);
    }
    const saved = { provider: 'local', kind: 'contact', title: 'Owner', email: addresses[0] };
    assert.ok(deskPrepare.safeParse(saved).success);
    assert.equal(deskPrepare.safeParse({ ...saved, otherEmails: addresses.slice(1) }).success, false);
  });

  it('describes real capability discovery and both rich provider accounts on the existing connected endpoint', async () => {
    const unused = <T>(): T => new Proxy({}, { get: () => { throw new Error('Unexpected unused port access'); } }) as T;
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.callsFake(key => key === 'integrations.google.enabled' || key === 'integrations.microsoft.enabled');
    const google = sandbox.createStubInstance(GoogleIntegrationAppService);
    const microsoft = sandbox.createStubInstance(MicrosoftIntegrationAppService);
    const common = {
      providerAccountId: 'account', providerAccountUsername: 'owner@example.test', email: 'owner@example.test',
      grantedCapabilities: ['contacts.read' as const], enabledCapabilities: ['contacts.read' as const],
      missingCapabilities: ['contacts.write' as const], reconnectRequired: false,
      status: 'connected' as const, isDefaultFor: ['contacts' as const],
    };
    google.listAccounts.resolves({ accounts: [{ ...common, provider: 'google' }], defaults: {} });
    microsoft.listAccounts.resolves({ accounts: [{ ...common, provider: 'microsoft', tenantId: 'tenant', accountKind: 'organization' }], defaults: {} });
    const legacy = sandbox.createStubInstance(IntegrationAppServiceImpl);
    legacy.listConnectedIntegrations.resolves({
      integrations: [{
        provider: 'google',
        providerAccountId: 'account',
        providerAccountUsername: 'owner@example.test',
        createdAt: new Date('2026-10-25T00:00:00Z'),
        authType: 'oauth',
        isPrimary: false
      }]
    });
    const flow = new OAuthFlowAppService(unused(), unused(), unused(), unused(), config);
    const controller = new IntegrationsController(unused(), sandbox.createStubInstance(WinstonLoggerService), legacy,
      config, unused(), unused(), unused(), flow, google, microsoft);
    const req = createRequest<AuthenticatedRequest>({ userId: 'owner' });
    const available = createResponse<Response>();

    await controller.listAvailableIntegrations(req, available);

    validateResponse('/', 'get', 200, available._getJSONData());

    assert.equal(available._getJSONData().integrations.length, 2);
    const catalog = available._getJSONData().integrations;
    for (const item of catalog) {
      const expected = item.provider === 'google' ? GOOGLE_CAPABILITIES : MICROSOFT_CAPABILITIES;
      const ids = item.capabilities.map((entry: { id: string }) => entry.id);
      assert.deepEqual(ids.sort(), [...expected].sort());
    }

    const connected = createResponse<Response>();

    await controller.listConnectedIntegrations(req, connected);

    validateResponse('/connected', 'get', 200, connected._getJSONData());

    assert.equal(connected._getJSONData().integrations.length, 2);
    for (const account of connected._getJSONData().integrations) {
      assert.deepEqual(account.grantedCapabilities, []);
      assert.deepEqual(account.deskPermissions, {
        granted: ['contacts.read'], enabled: ['contacts.read'], missing: ['contacts.write'], isDefaultFor: ['contacts'],
      });
    }
    assert.equal(Object.hasOwn(connected._getJSONData().integrations[1], 'createdAt'), false);
  });

  for (const provider of ['google', 'microsoft'] as const) {
    function fixture() {
      const google = sandbox.createStubInstance(GoogleIntegrationAppService);
      const microsoft = sandbox.createStubInstance(MicrosoftIntegrationAppService);
      const googleFiles = sandbox.createStubInstance(GoogleWorkspaceOperations);
      const microsoftFiles = sandbox.createStubInstance(MicrosoftWorkspaceOperations);
      const googleCalendar = sandbox.createStubInstance(GoogleCalendarService);
      const microsoftCalendar = sandbox.createStubInstance(MicrosoftCalendarService);
      const service = provider === 'google' ? google : microsoft;
      const files = provider === 'google' ? googleFiles : microsoftFiles;
      const common = {
        providerAccountId: 'account', providerAccountUsername: 'owner@example.test',
        grantedCapabilities: ['calendar.read' as const], enabledCapabilities: ['calendar.read' as const],
        missingCapabilities: [], reconnectRequired: false, status: 'connected' as const,
        isDefaultFor: ['calendar' as const], preferredCalendarId: 'calendar',
      };
      const googleAccount = { ...common, provider: 'google' as const, revocationPending: false };
      const microsoftAccount = { ...common, provider: 'microsoft' as const, tenantId: 'tenant', accountKind: 'personal' as const };

      service.startOAuth.resolves({ txnId: 'txn-example', url: 'https://provider.example.test/authorize' });
      google.listAccounts.resolves({ accounts: [googleAccount], defaults: { calendar: 'account' } });
      microsoft.listAccounts.resolves({ accounts: [microsoftAccount], defaults: { calendar: 'account' } });
      google.setCapabilities.resolves({ account: googleAccount });
      microsoft.setCapabilities.resolves({ account: microsoftAccount });
      service.callback.resolves(`https://app.example.test/settings/integrations?integrationTxnId=txn-example&integrationProvider=${provider}&integrationStatus=connected`);
      google.transaction.resolves({ txnId: 'txn-example', provider: 'google', status: 'connected', providerAccountId: 'account' });
      microsoft.transaction.resolves({ txnId: 'txn-example', provider: 'microsoft', status: 'connected', providerAccountId: 'account' });
      const calendars = {
        provider,
        providerAccountId: 'account',
        calendars: [{ id: 'calendar', name: 'Synthetic', primary: true, canWrite: true }],
        incomplete: true, notice: 'Some calendars were unavailable.'
      };
      googleCalendar.listForSettings.resolves(calendars);
      microsoftCalendar.listForSettings.resolves(calendars);
      const app = express();
      app.use(express.json());
      const authenticate: RequestHandler = (req, res, next) => {
        if (req.headers.authorization !== 'Bearer synthetic') {
          res.status(401).json({ error: 'Unauthorized' });

          return;
        }

        (req as AuthenticatedRequest).userId = 'owner';
        next();
      };
      const pass: RequestHandler = (_req, _res, next) => next();
      const router = express.Router();
      new GoogleIntegrationsController(google, googleFiles, googleCalendar).mount(router, authenticate, pass, pass);
      new MicrosoftIntegrationsController(microsoft, microsoftFiles, microsoftCalendar).mount(
        router,
        authenticate,
        pass,
        pass
      );
      app.use(router);

      return { app, service, files, google, microsoft, googleFiles, microsoftFiles, calendars };
    }

    it(`${provider}: emitted schemas accept actual OAuth, account and calendar JSON responses`, async () => {
      const { app, calendars } = fixture();

      for (const [suffix, template] of [
        ['/accounts', '/accounts'], ['/oauth/transactions/txn-example', '/oauth/transactions/{txnId}'],
        ['/accounts/account/calendars', '/accounts/{id}/calendars'],
      ]) {
        const response = await request(app).get(`/${provider}${suffix}`).set('Authorization', 'Bearer synthetic').expect(200);

        validateResponse(`/${provider}${template}`, 'get', 200, response.body);
        if (suffix.endsWith('/calendars')) assert.deepEqual(response.body, calendars);

        assert.equal(response.headers['cache-control'], 'no-store');
      }

      const response = await request(app).post(`/${provider}/oauth/start`).set('Authorization', 'Bearer synthetic')
        .send({ capabilities: ['calendar.read'], redirectUri: 'https://app.example.test/settings/integrations' }).expect(200);

      validateResponse(`/${provider}/oauth/start`, 'post', 200, response.body);

      const preferred = await request(app).put(`/${provider}/accounts/account/default-calendar`).set('Authorization', 'Bearer synthetic')
        .send({ calendarId: 'calendar' }).expect(200);

      validateResponse(`/${provider}/accounts/{id}/default-calendar`, 'put', 200, preferred.body);

      assert.deepEqual(
        preferred.body,
        provider === 'google' ? { calendarId: 'calendar' } : { success: true, calendarId: 'calendar' }
      );
    });

    it(`${provider}: preserves runtime request boundaries and public callback redirects`, async () => {
      const { app, service } = fixture();
      const schemaPath = `/${provider}/oauth/start`.replaceAll('/', '~1');
      const validateInput = ajv.getSchema(`https://gaia.example.test/workspace-contracts#/paths/${schemaPath}/post/requestBody/content/application~1json/schema`);

      assert(validateInput, 'Missing OAuth input schema');

      for (const input of [
        { capabilities: [], redirectUri: 'https://app.example.test' },
        { capabilities: ['calendar.admin'], redirectUri: 'https://app.example.test' },
        { capabilities: ['calendar.read'], redirectUri: 'https://app.example.test', unknown: true },
      ]) {
        assert.equal(validateInput(input), false, 'The emitted request schema must reject the same invalid input');

        const response = await request(app).post(`/${provider}/oauth/start`).set('Authorization', 'Bearer synthetic').send(input).expect(400);

        validateResponse(`/${provider}/oauth/start`, 'post', 400, response.body);
      }

      sinon.assert.notCalled(service.startOAuth);

      const response = await request(app).get(`/${provider}/oauth/callback`).query({ state: `${provider}:state`, error: 'access_denied' }).expect(302);

      assert.equal(response.headers.location, `https://app.example.test/settings/integrations?integrationTxnId=txn-example&integrationProvider=${provider}&integrationStatus=connected`);
      sinon.assert.calledWithExactly(service.callback, `${provider}:state`, undefined, 'access_denied');

      const anonymous = await request(app).get(`/${provider}/accounts`).expect(401);

      validateResponse(`/${provider}/accounts`, 'get', 401, anonymous.body);
    });

    it(`${provider}: validates capability updates, default selection and disconnect envelopes`, async () => {
      const { app, service } = fixture();
      const update = await request(app).patch(`/${provider}/accounts/account`)
        .set('Authorization', 'Bearer synthetic').send({ enabledCapabilities: ['calendar.read'] }).expect(200);

      validateResponse(`/${provider}/accounts/{id}`, 'patch', 200, update.body);
      assert.equal(service.setCapabilities.callCount, 1);
      assert.deepEqual(service.setCapabilities.firstCall.args, ['owner', 'account', ['calendar.read']]);

      const defaults = await request(app).put(`/${provider}/defaults/calendar`)
        .set('Authorization', 'Bearer synthetic').send({ providerAccountId: 'account' }).expect(200);

      validateResponse(`/${provider}/defaults/{service}`, 'put', 200, defaults.body);
      assert.equal(service.setDefault.callCount, 1);
      assert.deepEqual(service.setDefault.firstCall.args, ['owner', 'calendar', 'account']);

      const removed = await request(app).delete(`/${provider}/accounts/account`)
        .set('Authorization', 'Bearer synthetic').expect(200);

      validateResponse(`/${provider}/accounts/{id}`, 'delete', 200, removed.body);
      sinon.assert.calledWithExactly(service.disconnect, 'owner', 'account');
    });

    it(`${provider}: generated mutation bodies retain the runtime validators' boundaries`, async () => {
      const { app } = fixture();
      const cases = [
        {
          method: 'patch' as const, suffix: '/accounts/account', template: '/accounts/{id}',
          valid: { enabledCapabilities: [] },
          invalid: [{ enabledCapabilities: ['calendar.admin'] }, { enabledCapabilities: [], extra: true }, {}],
        },
        {
          method: 'put' as const, suffix: '/defaults/calendar', template: '/defaults/{service}',
          valid: { providerAccountId: 'account' },
          invalid: [{ providerAccountId: '' }, { providerAccountId: 'a'.repeat(257) }, { providerAccountId: 'account', extra: true }],
        },
        {
          method: 'put' as const, suffix: '/accounts/account/default-calendar', template: '/accounts/{id}/default-calendar',
          valid: { calendarId: 'calendar' },
          invalid: [{ calendarId: '' }, { calendarId: 'a'.repeat(2049) }, { calendarId: 'calendar', extra: true }],
        },
      ];

      for (const { method, suffix, template, valid, invalid } of cases) {
        const pointer = `/${provider}${template}`.replaceAll('/', '~1');
        const validate = ajv.getSchema(`https://gaia.example.test/workspace-contracts#/paths/${pointer}/${method}/requestBody/content/application~1json/schema`);

        assert(validate);
        assert(validate(valid), ajv.errorsText(validate.errors));

        for (const input of invalid) {
          assert.equal(validate(input), false, JSON.stringify(input));

          const response = await request(app)[method](`/${provider}${suffix}`)
            .set('Authorization', 'Bearer synthetic').send(input).expect(400);

          validateResponse(`/${provider}${template}`, method, 400, response.body);
        }
      }
    });

    it(`${provider}: describes binary downloads and sanitized provider failures`, async () => {
      const { app, files, googleFiles, microsoftFiles } = fixture();
      const bytes = Buffer.from('synthetic attachment');
      const reference = {
        id: 'download', userId: 'owner', providerAccountId: 'account', name: 'report\r\n.txt',
        mimeType: 'text/plain', size: bytes.length, sha256: 'synthetic-hash', expiresAt: Date.now() + 60_000,
      };
      googleFiles.download.resolves({ reference: { ...reference, service: 'drive', resource: { fileId: 'file' } }, bytes });
      microsoftFiles.download.resolves({ reference: { ...reference, service: 'onedrive', resource: { itemId: 'file' } }, bytes });

      const response = await request(app).get(`/${provider}/downloads/download`)
        .set('Authorization', 'Bearer synthetic').expect(200);

      assert.deepEqual(response.body, bytes);
      assert.equal(response.headers['content-type'], 'application/octet-stream');
      assert.equal(response.headers['content-disposition'], "attachment; filename*=UTF-8''report.txt");
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(response.headers['referrer-policy'], 'no-referrer');
      assert.equal(response.headers['x-content-type-options'], 'nosniff');
      assert.equal(response.headers['access-control-expose-headers'], 'Content-Disposition');
      sinon.assert.calledWithExactly(files.download, 'owner', 'download');

      for (const status of [403, 404, 409, 413, 429, 502]) {
        files.download.rejects(new AppError(status, 'Sanitized provider failure.', {
          code: `${provider}_resource_error`, details: { retryAfterSeconds: 12 },
        }));

        const failed = await request(app).get(`/${provider}/downloads/download`)
          .set('Authorization', 'Bearer synthetic').expect(status);

        validateResponse(`/${provider}/downloads/{id}`, 'get', status, failed.body);
        assert.equal(failed.headers['retry-after'], provider === 'microsoft' ? '12' : undefined);
        assert.deepEqual(failed.body.details, provider === 'microsoft' ? { retryAfterSeconds: 12 } : undefined);
      }

      files.download.rejects(new Error('Private upstream details must not be serialized.'));
      const failed = await request(app).get(`/${provider}/downloads/download`)
        .set('Authorization', 'Bearer synthetic').expect(500);

      validateResponse(`/${provider}/downloads/{id}`, 'get', 500, failed.body);
      assert.equal(JSON.stringify(failed.body).includes('Private upstream'), false);
    });

    it(`${provider}: preserves failed transaction responses and invalid callback state`, async () => {
      const { app, service, google, microsoft } = fixture();
      google.transaction.resolves({ txnId: 'txn-example', provider: 'google', status: 'failed', error: 'consent_denied' });
      microsoft.transaction.resolves({ txnId: 'txn-example', provider: 'microsoft', status: 'failed', error: 'consent_denied' });
      const failed = await request(app).get(`/${provider}/oauth/transactions/txn-example`)
        .set('Authorization', 'Bearer synthetic').expect(200);

      validateResponse(`/${provider}/oauth/transactions/{txnId}`, 'get', 200, failed.body);
      assert.equal(Object.hasOwn(failed.body, 'providerAccountId'), false);

      const invalid = await request(app).get(`/${provider}/oauth/callback`).expect(400);

      validateResponse(`/${provider}/oauth/callback`, 'get', 400, invalid.body);
      assert.equal(invalid.headers.location, undefined);
      sinon.assert.notCalled(service.callback);
    });
  }

  it('keeps shared runtime capability normalization and provider-specific sets intact', () => {
    assert.deepEqual(
      googleOAuthStartSchema.parse({ capabilities: ['gmail.read', 'gmail.read'], redirectUri: '' }).capabilities,
      ['gmail.read']
    );
    assert.deepEqual(
      microsoftOAuthStartSchema.parse({ capabilities: ['outlook.read', 'outlook.read'], redirectUri: '' }).capabilities,
      ['outlook.read']
    );
    assert.equal(googleOAuthStartSchema.safeParse({ capabilities: ['outlook.read'], redirectUri: '' }).success, false);
    assert.equal(microsoftOAuthStartSchema.safeParse({ capabilities: ['gmail.read'], redirectUri: '' }).success, false);
  });
});
