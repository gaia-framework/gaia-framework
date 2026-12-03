import express, { type Request, type Response, type NextFunction } from 'express';
import { expect } from 'chai';
import sinon from 'sinon';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AdminRouter } from './AdminRouter.js';
import { AdminController } from './AdminController.js';
import { AuthMiddlewareImpl } from '../../../../../infrastructure/api/v1/middleware/AuthMiddlewareImpl.js';
import { AdminAuthorizationMiddlewareImpl } from '../../../../../infrastructure/api/v1/middleware/AdminAuthorizationMiddlewareImpl.js';

describe('Admin read access boundaries', () => {
  let server: Server;
  let endpoint: string;
  let sandbox: sinon.SinonSandbox;
  let controller: sinon.SinonStubbedInstance<AdminController>;
  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    const authentication = sandbox.createStubInstance(AuthMiddlewareImpl);
    Object.assign(authentication, { authenticate: async (req: Request & { user?: { role: string } }, res: Response, next: NextFunction) => {
      const role = req.headers['x-preview-role'];
      if (!role) { res.status(401).json({ error: 'Unauthorized' }); return; }
      req.user = { role: String(role) }; next();
    } });
    controller = sandbox.createStubInstance(AdminController);
    controller.getUsers.callsFake(async (_req, res) => { res.json([{ id: 'synthetic-user', providers: ['google'] }]); });
    controller.listApiKeys.callsFake(async (_req, res) => { res.json([{ id: 'synthetic-key', userId: 'synthetic-user' }]); });
    controller.getOperationsStatus.callsFake(async (_req, res) => { res.json({ ready: true }); });
    const app = express();
    app.use('/admin', new AdminRouter(authentication, new AdminAuthorizationMiddlewareImpl(), controller).router);
    server = await new Promise<Server>(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); sandbox.restore(); });
  for (const path of ['/users', '/api-keys', '/operations/status']) {
    it(`protects ${path} and prevents caching for both successful and denied responses`, async () => {
      for (const [role, expected] of [['', 401], ['user', 403], ['admin', 200], ['owner', 200]] as const) {
        const response = await fetch(`${endpoint}/admin${path}`, { headers: role ? { 'x-preview-role': role } : {} });
        expect(response.status).to.equal(expected);
        expect(response.headers.get('cache-control')).to.equal('no-store');
        if (expected !== 200) expect(await response.text()).not.to.include('synthetic-user');
      }
    });
  }
});
