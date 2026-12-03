import { expect } from 'chai';
import express, { type ErrorRequestHandler } from 'express';
import { createServer, type Server } from 'node:http';
import sinon from 'sinon';
import { AuthMiddlewareImpl } from '../../../../../../infrastructure/api/v1/middleware/AuthMiddlewareImpl.js';
import { SessionsController } from '../../controllers/conversations/SessionsController.js';
import { SessionsRouter } from './SessionsRouter.js';

describe('local-agent session authentication boundary', () => {
  const sandbox = sinon.createSandbox();
  let server: Server;
  let base: string;
  let auth: sinon.SinonStubbedInstance<AuthMiddlewareImpl>;
  let controller: sinon.SinonStubbedInstance<SessionsController>;

  beforeEach(async () => {
    auth = sandbox.createStubInstance(AuthMiddlewareImpl);
    auth.authenticate = sandbox.stub<Parameters<AuthMiddlewareImpl['authenticate']>, ReturnType<AuthMiddlewareImpl['authenticate']>>()
      .callsFake((_req, _res, next) => { next(); return Promise.resolve(); });
    controller = sandbox.createStubInstance(SessionsController);
    const success = (_req: express.Request, res: express.Response) => { res.status(201).json({ ok: true }); return Promise.resolve(); };
    controller.createLocalAgentSession.callsFake(success);
    controller.verifyLocalAgentSession.callsFake(success);
    const app = express();
    app.use(new SessionsRouter(controller, auth).router);
    const failure: ErrorRequestHandler = (_error, _req, res, _next) => { res.status(500).json({ error: 'authentication_failed' }); };
    app.use(failure);
    server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a private TCP listener');
    base = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    sandbox.restore();
  });

  it('lets Express handle rejected authentication on both protected entrypoints', async () => {
    auth.authenticate.rejects(new Error('synthetic authentication failure'));
    for (const path of ['/local-agent', '/local-agent/verify']) {
      const response = await fetch(base + path, { method: 'POST', signal: AbortSignal.timeout(3000) });
      expect(response.status).to.equal(500);
      expect(await response.json()).to.deep.equal({ error: 'authentication_failed' });
    }
    sinon.assert.notCalled(controller.createLocalAgentSession);
    sinon.assert.notCalled(controller.verifyLocalAgentSession);
  });

  it('preserves human authentication and the separately authorized device-key path', async () => {
    expect((await fetch(base + '/local-agent', { method: 'POST' })).status).to.equal(201);
    sinon.assert.calledOnce(auth.authenticate);
    expect((await fetch(base + '/local-agent/verify', {
      method: 'POST', headers: { Authorization: 'Bearer gdk_synthetic' },
    })).status).to.equal(201);
    sinon.assert.calledOnce(auth.authenticate);
    sinon.assert.calledOnce(controller.createLocalAgentSession);
    sinon.assert.calledOnce(controller.verifyLocalAgentSession);
  });
});
