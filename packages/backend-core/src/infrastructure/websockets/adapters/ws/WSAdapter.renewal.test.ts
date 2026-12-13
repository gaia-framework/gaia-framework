import express from 'express';
import cookieParser from 'cookie-parser';
import { AuthMiddlewareImpl } from '../../../api/v1/middleware/AuthMiddlewareImpl.js';
import { AuthRouter } from '../../../../modules/auth/infrastructure/api/v1/routers/AuthRouter.js';
import { AuthController } from '../../../../modules/auth/infrastructure/api/v1/controllers/AuthController.js';
import { AppleController } from '../../../../modules/auth/infrastructure/api/v1/controllers/AppleController.js';
import { GoogleAuthController } from '../../../../modules/auth/infrastructure/api/v1/controllers/GoogleAuthController.js';
import { WebSocketRenewalController } from '../../../../modules/auth/infrastructure/api/v1/controllers/WebSocketRenewalController.js';
import { BrowserSessionCookieService } from '../../../../modules/auth/infrastructure/api/v1/services/BrowserSessionCookieService.js';
import { MicrosoftIdentityGatewayImpl } from '../../../../modules/auth/infrastructure/providers/MicrosoftIdentityGatewayImpl.js';
import { MemoryRateLimitStoreFactory } from '../../../server/rateLimiting/MemoryRateLimitStoreFactory.js';
import { expect } from 'chai';
import { createServer, type Server } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import WebSocket from 'ws';
import sinon from 'sinon';
import { WSAdapter } from './WSAdapter.js';
import { WebSocketAuthService } from '../../services/auth/WebSocketAuthService.js';
import { WebSocketRenewalService } from '../../../../modules/auth/application/services/sessions/WebSocketRenewalService.js';
import { TokenServiceImpl } from '../../../../modules/auth/infrastructure/services/TokenServiceImpl.js';
import { ApiKeyAppServiceImpl } from '../../../../modules/auth/application/services/api-keys/ApiKeyAppServiceImpl.js';
import { ExternalSessionExchangeServiceImpl } from '../../../../modules/auth/application/services/external-sessions/ExternalSessionExchangeServiceImpl.js';
import { AuthorizationSessionServiceImpl } from '../../../../modules/auth/application/services/sessions/AuthorizationSessionServiceImpl.js';
import { UserServiceImpl } from '../../../../modules/user/domain/services/UserServiceImpl.js';
import { WinstonLoggerService } from '../../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import { LiveTranscriptionAppService } from '../../../../core/application/services/media/LiveTranscriptionAppService.js';
import { ConfigService } from '@gaia-framework/config';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';

describe('Negotiated renewal over actual application WebSockets', function() {
  this.timeout(15_000);
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  let server: Server, adapter: WSAdapter, client: WebSocket | undefined;
  let tokens: TokenServiceImpl, renewal: WebSocketRenewalService, auth: WebSocketAuthService;
  let authority: sinon.SinonStubbedInstance<AuthorizationSessionServiceImpl>;
  let cookies: BrowserSessionCookieService;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  const claims = {
    sub: 'user',
    sid: 'login',
    azp: 'gaia-web',
    scope: 'openid profile',
    auth_time: 1,
    amr: ['password'],
    acr: 'baseline',
    gaiaAssuranceLevel: 'baseline',
    gaiaSessionVersion: 0
  };

  beforeEach(() => {
    const logger = sinon.createStubInstance(WinstonLoggerService);
    tokens = new TokenServiceImpl({
      jwtIssuer: 'https://api.gaia.test',
      audience: 'gaia-api',
      activeKid: 'test',
      privateKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeys: { test: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
      accessTokenLifetimeSeconds: 900,
      clockToleranceSeconds: 0
    }, logger);
    renewal = new WebSocketRenewalService(tokens);
    const users = sinon.createStubInstance(UserServiceImpl);
    users.findByUserId.resolves({
      id: 'user',
      status: 'active',
      type: 'user',
      role: 'user',
      createdAt: new Date(),
      updatedAt: new Date(),
      authSessionVersion: 0
    });
    authority = sinon.createStubInstance(AuthorizationSessionServiceImpl);
    authority.validateActive.resolves(true);
    config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('auth.accessTokens.audience').returns('gaia-api');
    config.getString.withArgs('nodeEnv').returns('development');
    config.getString.withArgs('auth.csrfHmacKey').returns('disposable-csrf-key');
    config.getOptionalString.withArgs('frontendBaseUrl').returns('https://chat.gaia.test');
    auth = new WebSocketAuthService(
      tokens,
      sinon.createStubInstance(ApiKeyAppServiceImpl),
      users,
      sinon.createStubInstance(ExternalSessionExchangeServiceImpl),
      authority,
      config
    );
    cookies = new BrowserSessionCookieService(config, authority);
    const middleware = new AuthMiddlewareImpl(
      tokens,
      sinon.createStubInstance(ApiKeyAppServiceImpl),
      users,
      sinon.createStubInstance(ExternalSessionExchangeServiceImpl),
      logger,
      config,
      authority,
      cookies,
      sinon.createStubInstance(MicrosoftIdentityGatewayImpl)
    );
    const app = express();
    app.use(express.json(), cookieParser());
    app.use(
      '/api/v1/auth',
      new AuthRouter(
        sinon.createStubInstance(AuthController),
        middleware,
        sinon.createStubInstance(AppleController),
        sinon.createStubInstance(GoogleAuthController),
        config,
        new MemoryRateLimitStoreFactory(),
        new WebSocketRenewalController(renewal)
      ).router
    );
    server = createServer(app);
    adapter = new WSAdapter(
      server,
      logger,
      auth,
      {} as WorkspaceRunAppService,
      sinon.createStubInstance(LiveTranscriptionAppService),
      config,
      undefined,
      renewal
    );
    adapter.setup();
    adapter.onConnection(() => undefined);
    adapter.onMessage((_message, socket) => socket.send(JSON.stringify({
      type: 'fixture.echo',
      connectionId: socket.connectionId,
      route: socket.route,
    })));
  });

  afterEach(async () => {
    client?.terminate();
    client = undefined;

    await adapter.disconnect();
    await new Promise<void>(resolve => server.close(() => resolve()));

    sinon.restore();
  });

  it('exchanges a real connection challenge only through authenticated, CSRF-protected HTTP', async () => {
    config.getOptionalBoolean.withArgs('auth.websocketRenewal.enabled').returns(true);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

    const address = server.address();

    if (!address || typeof address === 'string')
      throw new Error('No fixture port');

    const base = 'http://127.0.0.1:' + address.port;
    client = new WebSocket(base.replace('http:', 'ws:') + '/session?authRenewal=1',
      { headers: { Authorization: 'Bearer ' + tokens.generateBearerToken(claims, 90).token } });
    const challengeReceived = new Promise<string>(resolve => client!.on('message', data => {
      const message = JSON.parse(data.toString());

      if (message.type === 'connection.auth.challenge')
        resolve(message.payload.challenge);
    }));
    const challenge = await challengeReceived;
    const fresh = tokens.generateBearerToken(claims, 180).token;

    const post = (headers: Record<string, string>) => fetch(base + '/api/v1/auth/websocket/renewal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ challenge }),
      signal: AbortSignal.timeout(2_000),
    });

    const browser = {
      cookie: 'gaia_access=' + fresh,
      origin: 'https://chat.gaia.test',
      'sec-fetch-site': 'same-origin',
      'x-gaia-csrf': cookies.createCsrfToken('login')
    };

    expect((await post({})).status).to.equal(401);

    for (const headers of [
      { ...browser, 'x-gaia-csrf': '' },
      { ...browser, origin: 'https://untrusted.test' },
      { ...browser, origin: '' },
      { ...browser, 'sec-fetch-site': 'cross-site' },
      { ...browser, 'x-gaia-csrf': cookies.createCsrfToken('different-session') },
      { ...browser, 'x-gaia-csrf': cookies.createCsrfToken('login', new Date(Date.now() - 10_000)) },
    ])
      expect((await post(headers)).status).to.equal(403);

    // Rolling rollback stops new offers, but existing signed challenges remain usable.
    config.getOptionalBoolean.withArgs('auth.websocketRenewal.enabled').returns(false);
    const newcomer = new WebSocket(base.replace('http:', 'ws:') + '/session?authRenewal=1',
      { headers: { Authorization: 'Bearer ' + fresh } });
    const newcomerTypes: string[] = [];
    newcomer.on('message', data => newcomerTypes.push(JSON.parse(data.toString()).type));

    try {
      await once(newcomer, 'open');

      newcomer.send(JSON.stringify({ type: 'fixture.ping' }));

      await until(() => newcomerTypes.includes('fixture.echo'));

      expect(newcomerTypes).not.to.include('connection.auth.challenge');
    } finally {
      newcomer.terminate();
    }

    const response = await post(browser);

    expect(response.status).to.equal(200);
    expect(response.headers.get('cache-control')).to.equal('no-store');

    const proof = await response.json() as { grant: string };
    const renewed = new Promise<Record<string, unknown>>(resolve => client!.on('message', data => {
      const event = JSON.parse(data.toString());

      if (event.type === 'connection.auth.renewed')
        resolve(event);
    }));
    client.send(JSON.stringify({ type: 'connection.auth.renew', id: 'rollback-renew', payload: { grant: proof.grant } }));

    expect(await renewed).to.include({ id: 'rollback-renew' });
    expect(client.readyState).to.equal(WebSocket.OPEN);
    // Proofs never authorize a general API request, including this same exchange.
    expect((await post({ authorization: 'Bearer ' + proof.grant })).status).to.equal(401);
    expect((await post({ authorization: 'Bearer ' + fresh })).status).to.equal(200);

    const otherLogin = tokens.generateBearerToken({ ...claims, sid: 'another-login' }, 180).token;

    expect((await post({ authorization: 'Bearer ' + otherLogin })).status).to.equal(409);

    authority.validateActive.resolves(false);

    expect((await post(browser)).status).to.equal(401);
    expect((await post({ authorization: 'Bearer ' + fresh })).status).to.equal(401);
  });

  for (const route of ['live', 'session', 'realtime']) {
    for (const rollback of [false, true]) {
      const reason = rollback ? 'after explicit rollback' : 'for a client without renewal support';

      it('keeps ' + route + ' on authenticated reconnect ' + reason, async () => {
        if (rollback)
          config.getOptionalBoolean.withArgs('auth.websocketRenewal.enabled').returns(false);

        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('No fixture port');

        const query = rollback ? '?authRenewal=1' : '';
        client = new WebSocket('ws://127.0.0.1:' + address.port + '/' + route + query,
          { headers: { Authorization: 'Bearer ' + tokens.generateBearerToken(claims, 90).token } });
        const types: string[] = [];
        client.on('message', data => types.push(JSON.parse(data.toString()).type));
        await once(client, 'open');

        client.send(route === 'live' ? Buffer.alloc(1_952) : JSON.stringify({ type: 'fixture.ping' }));
        await until(() => types.includes('fixture.echo'));
        expect(types).not.to.include('connection.auth.challenge');
      });
    }

    it('preserves the ' + route + ' socket by default through two real access expiries, then enforces revocation', async () => {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

      const address = server.address();

      if (!address || typeof address === 'string')
        throw new Error('No fixture port');

      const initialToken = tokens.generateBearerToken(claims, 3).token;
      client = new WebSocket('ws://127.0.0.1:' + address.port + '/' + route + '?authRenewal=1',
        { headers: { Authorization: 'Bearer ' + initialToken } });
      const events: Array<{
        type: string;
        id?: string;
        connectionId?: string;
        payload?: {
          connectionId: string;
          challenge: string;
          revision: number;
          expiresAt: number
        }
      }> = [];
      client.on('message', data => events.push(JSON.parse(data.toString())));

      await once(client, 'open');
      await until(() => events.some(event => event.type === 'connection.auth.challenge'));

      let offer = events.find(event => event.type === 'connection.auth.challenge')!.payload!;
      const connectionId = offer.connectionId;

      for (let cycle = 1; cycle <= 2; cycle++) {
        const priorExpiry = offer.expiresAt;
        const freshToken = tokens.generateBearerToken(claims, 6).token;

        await auth.validateUserToken('Bearer ' + freshToken);

        const fresh = auth.humanAuthority('Bearer ' + freshToken)!;
        const proof = renewal.issue(offer.challenge, fresh);
        const command = JSON.stringify({ type: 'connection.auth.renew', id: 'renew-' + cycle, payload: { grant: proof.grant } });
        client.send(command);

        await until(() => events.some(event => event.type === 'connection.auth.renewed' && event.id === 'renew-' + cycle));

        offer = events.find(event => event.type === 'connection.auth.renewed' && event.id === 'renew-' + cycle)!.payload!;

        expect(offer).to.include({ connectionId, revision: cycle, expiresAt: fresh.expiresAt });

        client.send(command);

        await until(() => events.filter(event => event.type === 'connection.auth.renewed'
          && event.id === 'renew-' + cycle).length === 2);
        await new Promise(resolve => setTimeout(resolve, Math.max(0, priorExpiry - Date.now() + 100)));

        const before = events.filter(event => event.type === 'fixture.echo').length;
        client.send(route === 'live' ? Buffer.alloc(1_952) : JSON.stringify({ type: 'fixture.ping' }));

        await until(() => events.filter(event => event.type === 'fixture.echo').length > before);

        expect(events.at(-1)).to.include({ connectionId, route });
        expect(client.readyState).to.equal(WebSocket.OPEN);
      }

      expect(tokens.validateBearerToken(initialToken).isValid).to.equal(false);

      authority.validateActive.resolves(false);
      const closed = once(client, 'close');
      client.send(JSON.stringify({ type: 'fixture.ping' }));
      const [code] = await closed;

      expect(code).to.equal(1008);
    });
  }
});

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;

  while (!predicate()) {
    if (Date.now() >= deadline)
      throw new Error('Fixture event was not received');

    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

