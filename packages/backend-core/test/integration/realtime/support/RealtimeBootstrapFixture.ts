import 'reflect-metadata';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { RealtimeRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/live/RealtimeRouter.js';
import { RealtimeController } from '../../../../src/core/infrastructure/api/v1/controllers/media/RealtimeController.js';
import { SpeechProviderFactory } from '../../../../src/core/domain/factories/speech/SpeechProviderFactory.js';
import { OpenAIRealtimeProvider } from '../../../../src/core/infrastructure/ai/llm/providers/openai/realtime/OpenAIRealtimeProvider.js';
import { AuthMiddlewareImpl } from '../../../../src/infrastructure/api/v1/middleware/AuthMiddlewareImpl.js';
import { TokenServiceImpl } from '../../../../src/modules/auth/infrastructure/services/TokenServiceImpl.js';
import { ApiKeyAppServiceImpl } from '../../../../src/modules/auth/application/services/api-keys/ApiKeyAppServiceImpl.js';
import { UserServiceImpl } from '../../../../src/modules/user/domain/services/UserServiceImpl.js';
import { ExternalSessionExchangeServiceImpl } from '../../../../src/modules/auth/application/services/external-sessions/ExternalSessionExchangeServiceImpl.js';
import { AuthorizationSessionServiceImpl } from '../../../../src/modules/auth/application/services/sessions/AuthorizationSessionServiceImpl.js';
import { BrowserSessionCookieService } from '../../../../src/modules/auth/infrastructure/api/v1/services/BrowserSessionCookieService.js';
import { MicrosoftIdentityGatewayImpl } from '../../../../src/modules/auth/infrastructure/providers/MicrosoftIdentityGatewayImpl.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';

/** Real HTTP/authentication with disposable identities and controlled persistence/provider ports. */
export async function startRealtimeBootstrapFixture() {
  const sandbox = sinon.createSandbox();
  const config = sandbox.createStubInstance(ConfigService);
  config.getString.withArgs('nodeEnv').returns('test');
  config.getString.withArgs('auth.csrfHmacKey').returns(randomBytes(32).toString('hex'));
  config.getOptionalString.withArgs('auth.accessTokens.audience').returns('gaia-api');
  const logger = sandbox.createStubInstance(WinstonLoggerService);
  const sessions = sandbox.createStubInstance(AuthorizationSessionServiceImpl);
  sessions.validateActive.callsFake((id, userId) => Promise.resolve(id === 'realtime-session' && userId === 'realtime-user'));
  const cookies = new BrowserSessionCookieService(config, sessions);
  const keys = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const tokens = new TokenServiceImpl({
    jwtIssuer: 'realtime-bootstrap-fixture', audience: 'gaia-api', activeKid: 'fixture',
    privateKeyPem: keys.privateKey, publicKeys: { fixture: keys.publicKey },
    accessTokenLifetimeSeconds: 600, clockToleranceSeconds: 0,
  }, logger);
  const claims = {
    sub: 'realtime-user', sid: 'realtime-session', azp: 'gaia-web', scope: 'openid profile',
    auth_time: Math.floor(Date.now() / 1000), amr: ['password'], acr: 'baseline',
    gaiaAssuranceLevel: 'baseline', gaiaSessionVersion: 0,
  };
  const token = tokens.generateBearerToken(claims).token;
  const users = sandbox.createStubInstance(UserServiceImpl);
  users.findByUserId.withArgs('realtime-user').resolves({
    id: 'realtime-user', status: 'active', type: 'user', role: 'user', authSessionVersion: 0,
    createdAt: new Date(), updatedAt: new Date(),
  });
  const apiKeys = sandbox.createStubInstance(ApiKeyAppServiceImpl);
  apiKeys.findByRawSecret.withArgs('sk-gaia-bootstrap-fixture').resolves({
    id: 'fixture-key', userId: 'realtime-user', name: 'Fixture', hashedSecret: 'fixture-only',
    authorizationMode: 'full', createdAt: new Date(),
  });
  apiKeys.findByRawSecret.withArgs('sk-gaia-scoped-fixture').resolves({
    id: 'scoped-key', userId: 'realtime-user', name: 'Scoped fixture', hashedSecret: 'fixture-only',
    authorizationMode: 'scoped', capabilities: [], createdAt: new Date(),
  });
  const auth = new AuthMiddlewareImpl(tokens, apiKeys, users,
    sandbox.createStubInstance(ExternalSessionExchangeServiceImpl), logger, config, sessions, cookies,
    sandbox.createStubInstance(MicrosoftIdentityGatewayImpl));
  const provider = sandbox.createStubInstance(OpenAIRealtimeProvider);
  provider.createRealtimeSession.resolves('fixture-ephemeral-secret');
  provider.handleWebRtcOffer.resolves('v=0\r\nfixture-answer\r\n');
  const factory = sandbox.createStubInstance(SpeechProviderFactory);
  factory.getRealtimeSpeechProvider.withArgs('openai').returns(provider);
  factory.listRealtimeProviders.returns([]);
  const router = new RealtimeRouter(new RealtimeController(factory), auth);
  const app = express();
  app.disable('x-powered-by');
  app.use(cookieParser());
  app.use(express.json());
  app.use('/api/v1/realtime', router.router);
  // Mirrors the session bootstrap response consumed by BrowserTransport; no login bypass exists in production.
  app.get('/api/v1/auth/session', auth.authenticate, (_req, res) => {
    res.json({ csrfToken: cookies.createCsrfToken('realtime-session'), expiresIn: 600 });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.getOptionalString.withArgs('frontendBaseUrl').returns(origin);

  return {
    app, origin, endpoint: `${origin}/api/v1`, provider, factory, token, tokens, claims,
    cookies, sessions, users, apiKeys,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      sandbox.restore();
    },
  };
}
