import { expect } from 'chai';
import nodeMocksHttp from 'node-mocks-http';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import { GoogleRedirectResultCookieService } from './GoogleRedirectResultCookieService.js';

describe('GoogleRedirectResultCookieService', () => {
  const createConfig = (environment = 'test') => ({
    getString: sinon.stub().callsFake((key: string) => key === 'nodeEnv' ? environment : 'c'.repeat(64)),
  }) as unknown as ConfigService;

  it('encrypts a result and consumes it once without exposing its payload in the cookie', () => {
    const service = new GoogleRedirectResultCookieService(createConfig());
    const writeResponse = nodeMocksHttp.createResponse();
    const cookie = sinon.stub(writeResponse, 'cookie');
    service.set(writeResponse, {
      kind: 'error',
      code: 'access_denied',
      message: 'The account is not allowed.',
    });

    const value = cookie.firstCall.args[1] as string;
    expect(value).not.to.include('access_denied');
    expect(value).not.to.include('account');

    const readResponse = nodeMocksHttp.createResponse();
    const clearCookie = sinon.stub(readResponse, 'clearCookie');
    const result = service.consume(
      nodeMocksHttp.createRequest({ cookies: { gaia_google_redirect_result: value } }),
      readResponse,
    );

    expect(result).to.deep.equal({
      kind: 'error',
      code: 'access_denied',
      message: 'The account is not allowed.',
    });
    sinon.assert.calledOnce(clearCookie);
  });

  it('rejects a tampered envelope and still clears it', () => {
    const service = new GoogleRedirectResultCookieService(createConfig());
    const response = nodeMocksHttp.createResponse();
    const clearCookie = sinon.stub(response, 'clearCookie');

    const result = service.consume(
      nodeMocksHttp.createRequest({ cookies: { gaia_google_redirect_result: 'invalid.envelope.value' } }),
      response,
    );

    expect(result).to.be.undefined;
    sinon.assert.calledOnce(clearCookie);
  });

  it('rejects shortened authentication tags and clears each rejected cookie', () => {
    const service = new GoogleRedirectResultCookieService(createConfig());
    const response = nodeMocksHttp.createResponse();
    const cookie = sinon.stub(response, 'cookie');
    service.set(response, { kind: 'success' });
    const [iv, ciphertext, tag] = (cookie.firstCall.args[1] as string).split('.');
    for (const length of [4, 8, 12, 13, 14, 15]) {
      const readResponse = nodeMocksHttp.createResponse();
      const clear = sinon.stub(readResponse, 'clearCookie');
      const shortened = Buffer.from(tag, 'base64url').subarray(0, length).toString('base64url');
      expect(service.consume(nodeMocksHttp.createRequest({
        cookies: { gaia_google_redirect_result: `${iv}.${ciphertext}.${shortened}` },
      }), readResponse)).to.be.undefined;
      sinon.assert.calledOnce(clear);
    }
  });

  it('rejects an expired envelope and still clears it', () => {
    const clock = sinon.useFakeTimers({ now: new Date('2026-08-24T12:00:00.000Z') });
    try {
      const service = new GoogleRedirectResultCookieService(createConfig());
      const writeResponse = nodeMocksHttp.createResponse();
      const cookie = sinon.stub(writeResponse, 'cookie');
      service.set(writeResponse, { kind: 'success' });
      const value = cookie.firstCall.args[1] as string;

      clock.tick(5 * 60 * 1000 + 1);
      const readResponse = nodeMocksHttp.createResponse();
      const clearCookie = sinon.stub(readResponse, 'clearCookie');
      const result = service.consume(
        nodeMocksHttp.createRequest({ cookies: { gaia_google_redirect_result: value } }),
        readResponse,
      );

      expect(result).to.be.undefined;
      sinon.assert.calledOnce(clearCookie);
    } finally {
      clock.restore();
    }
  });

  it('uses a secure host-only cookie in production', () => {
    const service = new GoogleRedirectResultCookieService(createConfig('production'));
    const response = nodeMocksHttp.createResponse();
    const cookie = sinon.stub(response, 'cookie');

    service.set(response, { kind: 'success' });

    const [name, , options] = cookie.firstCall.args as unknown as [string, string, Record<string, unknown>];
    expect(name).to.equal('__Host-gaia_google_redirect_result');
    expect(options).to.include({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
  });
});
