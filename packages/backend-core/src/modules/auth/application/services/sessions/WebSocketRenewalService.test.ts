import { expect } from 'chai';
import { generateKeyPairSync } from 'node:crypto';
import sinon from 'sinon';
import { WebSocketRenewalService } from './WebSocketRenewalService.js';
import { TokenServiceImpl } from '../../../infrastructure/services/TokenServiceImpl.js';
import { WinstonLoggerService } from '../../../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import type { SocketRenewalBinding } from '../../../../../shared/types/WebSocketRenewal.js';

describe('WebSocket renewal signed authority', () => {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const config = {
    jwtIssuer: 'https://api.gaia.test',
    audience: 'gaia-api',
    activeKid: 'test',
    privateKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeys: { test: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    accessTokenLifetimeSeconds: 900,
    clockToleranceSeconds: 30,
  };
  let tokens: TokenServiceImpl;
  let service: WebSocketRenewalService;
  let binding: SocketRenewalBinding;
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    clock = sinon.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    tokens = new TokenServiceImpl(config, sinon.createStubInstance(WinstonLoggerService));
    service = new WebSocketRenewalService(tokens);
    binding = {
      connectionId: 'socket-1',
      route: 'live',
      revision: 0,
      nonce: 'nonce-1',
      authority: {
        userId: 'user',
        sessionId: 'login',
        clientId: 'gaia-web',
        sessionVersion: 2,
        expiresAt: Date.now() + 100_000
      }
    };
  });

  afterEach(() => sinon.restore());

  const fresh = (value: SocketRenewalBinding) => ({ ...value.authority, expiresAt: value.authority.expiresAt + 900_000 });

  it('exchanges a signed connection challenge for a purpose-specific grant', () => {
    const challenge = service.challenge(binding);
    const { grant } = service.issue(challenge, fresh(binding));

    expect(service.accept(grant, binding).authority).to.deep.equal(fresh(binding));
    expect(tokens.validateBearerToken(grant).decoded).to.include({ aud: 'gaia-websocket-renewal', token_use: 'websocket_renewal' });
  });

  for (const field of ['connectionId', 'route', 'nonce', 'revision'] as const) {
    it('rejects a grant for another ' + field, () => {
      const { grant } = service.issue(service.challenge(binding), fresh(binding));
      const changed = { ...binding, [field]: field === 'revision' ? 1 : 'different' };

      expect(() => service.accept(grant, changed)).to.throw(Error, 'Socket grant does not match');
    });
  }
  for (const field of ['userId', 'sessionId', 'clientId', 'sessionVersion'] as const) {
    it('cannot exchange across ' + field, () => {
      const changed = { ...fresh(binding), [field]: field === 'sessionVersion' ? 3 : 'different' };

      expect(() => service.issue(service.challenge(binding), changed)).to.throw(Error, 'Socket authority cannot change identity');
    });
  }

  it('rejects a challenge presented as a grant, and an API token presented as a challenge', () => {
    expect(() => service.accept(service.challenge(binding), binding)).to.throw(Error, 'Invalid socket proof');

    const token = tokens.generateBearerToken({ sub: 'user' }).token;

    expect(() => service.issue(token, fresh(binding))).to.throw(Error, 'Invalid socket proof');
  });

  it('requires newer authority instead of extending the original credential', () => {
    expect(() => service.issue(service.challenge(binding), binding.authority)).to.throw(Error, 'A refreshed access credential is required');
  });

  it('applies strict grant expiry even when API validation permits clock tolerance', () => {
    const { grant } = service.issue(service.challenge(binding), fresh(binding));
    clock.tick(60_000);

    expect(tokens.validateBearerToken(grant).isValid).to.equal(true);
    expect(() => service.accept(grant, binding)).to.throw(Error, 'Invalid socket proof');
  });

  it('does not exchange an expired connection challenge', () => {
    const challenge = service.challenge(binding);
    clock.tick(100_000);

    expect(() => service.issue(challenge, fresh(binding))).to.throw(Error, 'Invalid socket proof');
  });

  it('rejects a proof changed after signing', () => {
    const { grant } = service.issue(service.challenge(binding), fresh(binding));
    const [header, payload, signature] = grant.split('.');
    const changed = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), authority: fresh(binding) })).toString('base64url');
    // A different binding is necessary because JSON serialization of an unchanged payload preserves its signature.
    const foreign = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(changed, 'base64url').toString()), binding: { ...binding, nonce: 'foreign' } })).toString('base64url');

    expect(() => service.accept([header, foreign, signature].join('.'), binding)).to.throw(Error, 'Invalid socket proof');
  });
});
