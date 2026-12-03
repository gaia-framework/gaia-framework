import { expect } from 'chai';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { MicrosoftIntegrationsController } from './MicrosoftIntegrationsController.js';
import { MicrosoftIntegrationAppService } from '../../application/services/microsoft/MicrosoftIntegrationAppService.js';
import { MicrosoftWorkspaceOperations } from '../../application/services/microsoft/MicrosoftWorkspaceOperations.js';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { MicrosoftCalendarService } from '../../application/services/microsoft/calendar/MicrosoftCalendarService.js';

describe('MicrosoftIntegrationsController', () => {
  const sandbox = sinon.createSandbox();
  let service: sinon.SinonStubbedInstance<MicrosoftIntegrationAppService>;
  let operations: sinon.SinonStubbedInstance<MicrosoftWorkspaceOperations>;
  let calendar: sinon.SinonStubbedInstance<MicrosoftCalendarService>;
  let app: express.Express;

  beforeEach(() => {
    service = sandbox.createStubInstance(MicrosoftIntegrationAppService);
    operations = sandbox.createStubInstance(MicrosoftWorkspaceOperations);
    calendar = sandbox.createStubInstance(MicrosoftCalendarService);
    app = express();
    app.use(express.json());
    const authenticate: RequestHandler = (req, res, next) => {
      if (req.headers.authorization !== 'Bearer session') {
        res.sendStatus(401);

        return;
      }

      (req as AuthenticatedRequest).userId = 'owner';
      next();
    };
    const router = express.Router();
    const passThrough: RequestHandler = (_req, _res, next) => next();
    new MicrosoftIntegrationsController(service, operations, calendar).mount(
      router,
      authenticate,
      passThrough,
      passThrough,
    );
    app.use('/integrations', router);
  });
  afterEach(() => sandbox.restore());

  it('binds OAuth starts to authenticated ownership and validates requested capabilities', async () => {
    const input = { capabilities: ['outlook.read'], redirectUri: 'https://app.example/' };

    await request(app).post('/integrations/microsoft/oauth/start').send(input).expect(401);

    sinon.assert.notCalled(service.startOAuth);
    service.startOAuth.resolves({
      txnId: 'transaction',
      url: 'https://accounts.microsoft.com/consent',
    });

    const response = await request(app)
      .post('/integrations/microsoft/oauth/start')
      .set('Authorization', 'Bearer session')
      .send(input)
      .expect(200);

    expect(response.headers['cache-control']).to.equal('no-store');
    expect(response.headers['referrer-policy']).to.equal('no-referrer');
    sinon.assert.calledWithExactly(
      service.startOAuth,
      'owner',
      ['outlook.read'],
      'https://app.example/',
      undefined,
    );

    await request(app)
      .post('/integrations/microsoft/oauth/start')
      .set('Authorization', 'Bearer session')
      .send({ ...input, capabilities: ['outlook.modify'] })
      .expect(400);

    sinon.assert.calledOnce(service.startOAuth);
  });

  it('supports public one-time callback transport and keeps transaction polling owner scoped', async () => {
    service.callback.resolves('https://app.example/?integrationTxnId=transaction');

    const callback = await request(app)
      .get('/integrations/microsoft/oauth/callback')
      .query({ state: 'microsoft:state', code: 'code' })
      .expect(302);

    expect(callback.headers.location).to.equal('https://app.example/?integrationTxnId=transaction');
    sinon.assert.calledWithExactly(service.callback, 'microsoft:state', 'code', undefined);
    service.transaction.rejects(
      new AppError(404, 'Microsoft authorization not found.', { code: 'not_found' }),
    );

    await request(app)
      .get('/integrations/microsoft/oauth/transactions/foreign')
      .set('Authorization', 'Bearer session')
      .expect(404);

    sinon.assert.calledWithExactly(service.transaction, 'owner', 'foreign');
  });

  it('delivers private downloads as attachments with no sniffing or caching', async () => {
    operations.download.resolves({
      reference: {
        id: 'download',
        userId: 'owner',
        providerAccountId: 'account',
        service: 'onedrive',
        resource: { itemId: 'file' },
        name: 'report\r\n.pdf',
        mimeType: 'application/pdf',
        size: 5,
        sha256: 'hash',
        expiresAt: Date.now() + 60_000,
      },
      bytes: Buffer.from('bytes'),
    });

    await request(app).get('/integrations/microsoft/downloads/download').expect(401);

    sinon.assert.notCalled(operations.download);

    const response = await request(app)
      .get('/integrations/microsoft/downloads/download')
      .set('Authorization', 'Bearer session')
      .expect(200);

    expect(response.headers['cache-control']).to.equal('no-store');
    expect(response.headers['content-type']).to.equal('application/octet-stream');
    expect(response.headers['x-content-type-options']).to.equal('nosniff');
    expect(response.headers['access-control-expose-headers']).to.equal('Content-Disposition');
    expect(response.headers['content-disposition']).to.equal(
      "attachment; filename*=UTF-8''report.pdf",
    );
    sinon.assert.calledWithExactly(operations.download, 'owner', 'download');
  });

  it('sanitizes internal failures and exposes no direct HTTP send bypass', async () => {
    service.listAccounts.rejects(new Error('refresh-secret private-mail'));

    const response = await request(app)
      .get('/integrations/microsoft/accounts')
      .set('Authorization', 'Bearer session')
      .expect(500);

    expect(response.body).to.deep.equal({
      error: 'Microsoft integration request failed.',
      code: 'microsoft_internal_error',
    });

    await request(app)
      .post('/integrations/microsoft/send')
      .set('Authorization', 'Bearer session')
      .send({ body: 'Hello' })
      .expect(404);
  });

  it('authenticates calendar selection routes, binds the owner and preserves opaque calendar IDs', async () => {
    calendar.listForSettings.resolves({
      calendars: [{ id: 'team@example.com', name: 'Team', primary: false, canWrite: true }],
      preferredCalendarId: 'team@example.com',
    });

    await request(app).get('/integrations/microsoft/accounts/account/calendars').expect(401);

    sinon.assert.notCalled(calendar.listForSettings);

    const list = await request(app)
      .get('/integrations/microsoft/accounts/account/calendars')
      .set('Authorization', 'Bearer session')
      .expect(200);

    expect(list.body.preferredCalendarId).to.equal('team@example.com');
    sinon.assert.calledWith(calendar.listForSettings, 'owner', 'account', undefined);

    await request(app)
      .put('/integrations/microsoft/accounts/account/default-calendar')
      .set('Authorization', 'Bearer session')
      .send({ calendarId: 'team@example.com' })
      .expect(200, { success: true, calendarId: 'team@example.com' });

    sinon.assert.calledWithExactly(
      calendar.setPreferredCalendar,
      'owner',
      'account',
      'team@example.com',
    );

    await request(app)
      .put('/integrations/microsoft/accounts/account/default-calendar')
      .set('Authorization', 'Bearer session')
      .send({ calendarId: 'team@example.com', userId: 'other' })
      .expect(400);
    await request(app)
      .post('/integrations/microsoft/calendar/create')
      .set('Authorization', 'Bearer session')
      .send({ summary: 'Bypass' })
      .expect(404);
  });

  it('retains owner management routes while the operator disables new integration authority', async () => {
    service.ensureEnabled.throws(
      new AppError(404, 'Microsoft integration is unavailable.', { code: 'microsoft_disabled' }),
    );
    service.listAccounts.resolves({ accounts: [], defaults: {} });
    service.disconnect.resolves();
    service.transaction.resolves({
      txnId: 'transaction',
      provider: 'microsoft',
      status: 'connected',
    });

    await request(app)
      .get('/integrations/microsoft/accounts')
      .set('Authorization', 'Bearer session')
      .expect(200);
    await request(app)
      .get('/integrations/microsoft/oauth/transactions/transaction')
      .set('Authorization', 'Bearer session')
      .expect(200);
    await request(app)
      .delete('/integrations/microsoft/accounts/account')
      .set('Authorization', 'Bearer session')
      .expect(200);

    sinon.assert.calledWithExactly(service.disconnect, 'owner', 'account');
    sinon.assert.notCalled(service.ensureEnabled);
    service.startOAuth.rejects(
      new AppError(404, 'Microsoft integration is unavailable.', { code: 'microsoft_disabled' }),
    );

    await request(app)
      .post('/integrations/microsoft/oauth/start')
      .set('Authorization', 'Bearer session')
      .send({ capabilities: ['outlook.read'], redirectUri: 'https://app.example/' })
      .expect(404);
  });
});
