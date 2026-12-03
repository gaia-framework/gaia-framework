import { expect } from 'chai';
import nodeMocksHttp from 'node-mocks-http';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { AuthorizationSessionService } from '../../../../application/services/sessions/AuthorizationSessionService.js';
import { BrowserSessionCookieService } from './BrowserSessionCookieService.js';

describe('BrowserSessionCookieService', () => {
  const createConfig = () => ({
    getString: sinon.stub().callsFake((key: string) => key === 'nodeEnv' ? 'test' : 'csrf-key'),
    getOptionalNumber: sinon.stub(),
  }) as unknown as ConfigService;

  const createSessions = () => ({
    revokeByRefreshToken: sinon.stub().resolves(),
  }) as unknown as AuthorizationSessionService;

  it('revokes the browser session replaced by a successful reauthentication', async () => {
    const sessions = createSessions();
    const service = new BrowserSessionCookieService(createConfig(), sessions);
    const req = nodeMocksHttp.createRequest({ cookies: { gaia_refresh: 'previous-refresh' } });
    const res = nodeMocksHttp.createResponse();
    const cookie = sinon.stub(res, 'cookie');

    await service.replace(req, res, 'next-access', 'next-refresh');

    sinon.assert.calledOnceWithExactly(
      (sessions as unknown as { revokeByRefreshToken: sinon.SinonStub }).revokeByRefreshToken,
      'previous-refresh',
      'browser_session_replaced',
    );
    expect(cookie.callCount).to.equal(2);
  });

  it('does not revoke anything when the browser has no prior refresh session', async () => {
    const sessions = createSessions();
    const service = new BrowserSessionCookieService(createConfig(), sessions);
    const req = nodeMocksHttp.createRequest();
    const res = nodeMocksHttp.createResponse();

    await service.replace(req, res, 'next-access', 'next-refresh');

    sinon.assert.notCalled((sessions as unknown as { revokeByRefreshToken: sinon.SinonStub }).revokeByRefreshToken);
  });

  it('revokes the newly created session and fails closed when replacement cannot finish', async () => {
    const sessions = createSessions();
    const revoke = (sessions as unknown as { revokeByRefreshToken: sinon.SinonStub }).revokeByRefreshToken;
    revoke.onFirstCall().rejects(new Error('store unavailable'));
    revoke.onSecondCall().resolves();
    const service = new BrowserSessionCookieService(createConfig(), sessions);
    const req = nodeMocksHttp.createRequest({ cookies: { gaia_refresh: 'previous-refresh' } });
    const res = nodeMocksHttp.createResponse();
    const cookie = sinon.stub(res, 'cookie');

    await expect(service.replace(req, res, 'next-access', 'next-refresh')).to.be.rejectedWith('store unavailable');

    expect(revoke.secondCall.args).to.deep.equal(['next-refresh', 'browser_session_replacement_failed']);
    sinon.assert.notCalled(cookie);
  });

  it('defaults CSRF validity to the configured access-token lifetime', () => {
    const config = createConfig() as unknown as { getOptionalNumber: sinon.SinonStub };
    config.getOptionalNumber.withArgs('auth.accessTokens.lifetimeSeconds').returns(3600);
    const service = new BrowserSessionCookieService(config as unknown as ConfigService, createSessions());

    const [payload] = service.createCsrfToken('session-1').split('.');
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp: number };

    expect(decoded.exp).to.be.closeTo(Math.floor(Date.now() / 1000) + 3600, 1);
  });
});
