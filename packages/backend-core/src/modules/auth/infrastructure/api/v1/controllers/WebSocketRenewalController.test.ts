import { expect } from 'chai';
import sinon from 'sinon';
import nodeMocksHttp from 'node-mocks-http';
import { WebSocketRenewalController } from './WebSocketRenewalController.js';
import { WebSocketRenewalService } from '../../../../application/services/sessions/WebSocketRenewalService.js';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';

type RenewalAuthority = Partial<Pick<AuthenticatedRequest, 'body' | 'authType' | 'userId' | 'sessionId' | 'clientId' | 'accessExpiresAt' | 'actorServiceUserId' | 'user'>>;

describe('WebSocket renewal HTTP boundary', () => {
  const sandbox = sinon.createSandbox();
  let grants: sinon.SinonStubbedInstance<WebSocketRenewalService>;
  let controller: WebSocketRenewalController;

  beforeEach(() => {
    grants = sandbox.createStubInstance(WebSocketRenewalService);
    controller = new WebSocketRenewalController(grants);
    grants.issue.returns({ grant: 'signed-proof', expiresAt: 123_000 });
  });

  afterEach(() => sandbox.restore());

  function call(overrides: RenewalAuthority = {}) {
    const { req, res } = nodeMocksHttp.createMocks<AuthenticatedRequest>({
      body: { challenge: 'connection-challenge' },
      authType: 'bearer',
      userId: 'user',
      sessionId: 'login',
      clientId: 'gaia-web',
      accessExpiresAt: new Date(900_000),
      user: {
        id: 'user',
        type: 'user',
        role: 'user',
        status: 'active',
        authSessionVersion: 2,
        createdAt: new Date(),
        updatedAt: new Date()
      },
      ...overrides,
      method: 'POST',
    });
    controller.renew(req, res);

    return res;
  }

  it('issues only from the authenticated authority and disallows caching', () => {
    const response = call();

    expect(response.statusCode).to.equal(200);
    expect(response.getHeader('Cache-Control')).to.equal('no-store');
    sinon.assert.calledWithExactly(grants.issue, 'connection-challenge', {
      userId: 'user',
      sessionId: 'login',
      clientId: 'gaia-web',
      sessionVersion: 2,
      expiresAt: 900_000,
    });
  });

  it('cannot supply authority fields in the request body', () => {
    expect(call({ body: { challenge: 'proof', userId: 'someone' } }).statusCode).to.equal(400);
    sinon.assert.notCalled(grants.issue);
  });

  it('requires a negotiated connection challenge even when authenticated', () => {
    expect(call({ body: {} }).statusCode).to.equal(400);
    sinon.assert.notCalled(grants.issue);
  });

  for (const authority of [
    { authType: 'apiKey' },
    { sessionId: undefined },
    { actorServiceUserId: 'bot' },
    { clientId: undefined },
    { accessExpiresAt: undefined },
    { user: undefined }
  ] as RenewalAuthority[]) {
    it('rejects incomplete or non-human authority ' + Object.keys(authority)[0], () => {
      expect(call(authority).statusCode).to.equal(401);
      sinon.assert.notCalled(grants.issue);
    });
  }

  it('reports binding rejection without reflecting secrets', () => {
    grants.issue.throws(new Error('private proof diagnostic'));
    const response = call();

    expect(response.statusCode).to.equal(409);
    expect(response._getData()).not.to.include('private proof diagnostic');
  });
});

