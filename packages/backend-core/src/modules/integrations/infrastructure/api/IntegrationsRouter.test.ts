import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { AuthMiddleware } from "../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { IntegrationsController } from "./IntegrationsController.js";
import { IntegrationsRouter } from "./IntegrationsRouter.js";
import { GoogleIntegrationsController } from './GoogleIntegrationsController.js';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { GoogleIntegrationAppService } from '../../application/services/google/GoogleIntegrationAppService.js';
import { GoogleWorkspaceOperations } from '../../application/services/google/GoogleWorkspaceOperations.js';
import type { PersonalMcpAccounts } from '../../../../shared/interfaces/PersonalMcpAccounts.js';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';

interface ExpressLayer {
  route?: {
    path: string;
  };
}

describe("IntegrationsRouter", () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("mounts authenticated list routes when every integration is disabled", () => {
    const controller = sandbox.createStubInstance(IntegrationsController);
    const authMiddleware = {
      authenticate: sandbox.stub(),
    } as unknown as AuthMiddleware;
    const configService = sandbox.createStubInstance(ConfigService);
    const loggerService = sandbox.createStubInstance(WinstonLoggerService);
    configService.getOptionalBoolean.returns(false);

    const integrationsRouter = new IntegrationsRouter(
      controller,
      authMiddleware,
      configService,
      loggerService,
    );
    const paths = (integrationsRouter.router.stack as ExpressLayer[])
      .flatMap((layer) => layer.route?.path ?? []);

    expect(paths).to.include("/");
    expect(paths).to.include("/connected");
    expect(paths).to.not.include("/:provider/oauth/authorize");
  });

  it('limits MCP operations per signed-in owner behind a shared IP and reserves callback capacity', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('integrations.github.enabled').returns(true);
    const controller = sandbox.createStubInstance(IntegrationsController);
    controller.handleGithubOAuthCallback.callsFake(async (_, res) => { res.sendStatus(200); });
    const authenticate: RequestHandler = (req, res, next) => {
      const owner = req.get('Authorization');
      if (!owner) { res.sendStatus(401); return; }
      (req as AuthenticatedRequest).userId = owner;
      next();
    };
    const accounts: PersonalMcpAccounts = {
      list: sandbox.stub().resolves([]), start: sandbox.stub().resolves({ authorizationUrl: 'https://tasks.example', state: 'fixture' }),
      appleReturn: sandbox.stub().resolves("a".repeat(43)), redeemApple: sandbox.stub().resolves(), finish: sandbox.stub().resolves(), disconnect: sandbox.stub().resolves(),
    };
    const router = new IntegrationsRouter(controller,
      { authenticate, authenticateHumanSession: authenticate } as AuthMiddleware, config,
      sandbox.createStubInstance(WinstonLoggerService), undefined, undefined, undefined, accounts);
    const api = request(express().use(express.json()).use(router.router));
    const state = 'mcp-11111111-1111-4111-8111-111111111111';
    const target = '/mcp/native/ios/callback';
    await api.get(target).query({ state, iss: 'https://tasks.example', error: 'access_denied', code: 'ambiguous' }).expect(400);
    await api.get(target).query({ state, error: 'access_denied' }).expect(400).expect('Content-Type', /text\/plain/);
    sinon.assert.notCalled(accounts.appleReturn as sinon.SinonStub);
    const denied = await api.get(target).query({ state, error: 'access_denied', iss: 'https://tasks.example' }).expect(302);
    expect(denied.headers.location).to.match(/^com\.gaiaframework\.gaia:\/mcp\/callback\?/);
    const result = await api.get(target).query({ state, code: 'provider-code', iss: 'https://tasks.example' })
      .expect(302).expect('Cache-Control', 'no-store').expect('Referrer-Policy', 'no-referrer');
    expect(result.headers.location).to.equal('com.gaiaframework.gaia:/mcp/callback?state=' + state + '&receipt=' + 'a'.repeat(43));
    for (let i = 0; i < 4; i++) await api.get(target).expect(400);
    await api.get(target).expect(429);
    const redeem = '/mcp/servers/tasks/apple-receipt';
    await api.post(redeem).expect(401);
    await api.post(redeem).set('Authorization', 'web-owner').expect(403);
    const start = (owner: string) => api.post('/mcp/servers/tasks/connect').set('Authorization', owner);
    for (let i = 0; i < 8; i++) await start('alice').expect(200);
    await start('alice').expect(429);
    await start('bob').expect(200);
    const complete = (owner: string) => api.post('/mcp/servers/tasks/complete').set('Authorization', owner)
      .send({ state: 'mcp-11111111-1111-4111-8111-111111111111', code: 'fixture', issuer: 'https://tasks.example' });
    for (let i = 0; i < 8; i++) await complete('alice').expect(200);
    await complete('alice').expect(429);
    await complete('bob').expect(200);
    await api.get('/github/oauth/callback').expect(200);
  });

  it('keeps the Google owner-management controller mounted when the provider is disabled', () => {
    const controller = sandbox.createStubInstance(IntegrationsController);
    const google = sandbox.createStubInstance(GoogleIntegrationsController);
    const authMiddleware = { authenticate: sandbox.stub() } as unknown as AuthMiddleware;
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(false);
    const router = new IntegrationsRouter(controller, authMiddleware, config,
      sandbox.createStubInstance(WinstonLoggerService), undefined, google);

    sinon.assert.calledOnce(google.mount);
    expect(google.mount.firstCall.args[0]).to.equal(router.router);
    expect(google.mount.firstCall.args[1]).to.equal(authMiddleware.authenticate);
    expect(google.mount.firstCall.args[2]).not.to.equal(google.mount.firstCall.args[3]);
  });

  it('isolates authenticated Google changes from the shared eight-request OAuth callback budget', async () => {
    const controller = sandbox.createStubInstance(IntegrationsController);
    controller.handleTwitterOAuthCallback.callsFake(async (_req, res) => { res.sendStatus(200); });
    controller.handleGithubOAuthCallback.callsFake(async (_req, res) => { res.sendStatus(200); });
    controller.handleSpotifyOAuthCallback.callsFake(async (_req, res) => { res.sendStatus(200); });
    const service = sandbox.createStubInstance(GoogleIntegrationAppService);
    service.startOAuth.resolves({ txnId: 'transaction', url: 'https://accounts.google.com/consent' });
    service.callback.resolves('https://app.example/?integrationStatus=connected');
    service.setCapabilities.resolves({
      account: {
        provider: 'google',
        providerAccountId: 'account',
        providerAccountUsername: 'person@example.com',
        email: 'person@example.com',
        grantedCapabilities: ['gmail.read'],
        enabledCapabilities: ['gmail.read'],
        missingCapabilities: [],
        reconnectRequired: false,
        revocationPending: false,
        status: 'connected',
        isDefaultFor: [],
      }
    });
    const authenticate: RequestHandler = (req, res, next) => {
      if (req.headers.authorization !== 'Bearer session') {
        res.sendStatus(401);

        return;
      }

      (req as AuthenticatedRequest).userId = 'owner';
      next();
    };
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    const createStore = sandbox.spy((_namespace: string) => undefined);
    const integrations = new IntegrationsRouter(controller, { authenticate } as AuthMiddleware, config,
      sandbox.createStubInstance(WinstonLoggerService), { create: createStore },
      new GoogleIntegrationsController(service, sandbox.createStubInstance(GoogleWorkspaceOperations)));
    const app = express();
    app.use(express.json(), integrations.router);

    for (let index = 0; index < 31; index++) {
      await request(app).delete('/google/accounts/account').expect(401);
    }

    for (let index = 0; index < 7; index++) {
      await request(app).patch('/google/accounts/account').set('Authorization', 'Bearer session')
        .send({ enabledCapabilities: ['gmail.read'] }).expect(200);
    }

    await request(app).post('/google/oauth/start').set('Authorization', 'Bearer session')
      .send({ capabilities: ['gmail.read'], redirectUri: 'https://app.example/' }).expect(200);

    for (let index = 0; index < 22; index++) {
      await request(app).delete('/google/accounts/account').set('Authorization', 'Bearer session').expect(200);
    }

    await request(app).delete('/google/accounts/account').set('Authorization', 'Bearer session').expect(429);

    await request(app).get('/google/oauth/callback').query({ state: 'google:state', code: 'code' }).expect(302);

    for (const provider of ['x', 'github', 'spotify']) {
      await request(app).get(`/${provider}/oauth/callback`).expect(200);
    }

    for (let index = 0; index < 4; index++) await request(app).get('/x/oauth/callback').expect(200);

    await request(app).get('/google/oauth/callback').query({ state: 'google:state', code: 'code' }).expect(429);

    expect(createStore.calledWith('integration-google-mutation')).to.equal(true);
    expect(createStore.calledWith('integration-oauth-callback')).to.equal(true);
    sinon.assert.calledOnce(service.callback);
  });
});
