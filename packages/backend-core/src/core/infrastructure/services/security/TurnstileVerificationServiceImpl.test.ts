import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { TurnstileVerificationServiceImpl } from './TurnstileVerificationServiceImpl.js';

describe('TurnstileVerificationServiceImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let service: TurnstileVerificationServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    configService = sandbox.createStubInstance(ConfigService);
    configService.getOptionalBoolean.withArgs('auth.turnstile.enabled').returns(true);
    configService.getString.withArgs('auth.turnstile.siteKey').returns('site-key');
    configService.getString.withArgs('auth.turnstile.secretKey').returns('secret-key');
    configService.getOptionalNumber.withArgs('auth.turnstile.timeoutMs').returns(5000);
    configService.getOptionalString.withArgs('auth.turnstile.expectedHostname').returns(undefined);
    configService.getOptionalBoolean.withArgs('auth.turnstile.verifyRemoteIp').returns(true);
    service = new TurnstileVerificationServiceImpl(configService);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('builds a challenge when enabled', () => {
    expect(service.buildChallenge('forgot_password')).to.deep.equal({
      provider: 'turnstile',
      siteKey: 'site-key',
      action: 'forgot_password',
    });
  });

  it('returns a validation failure for malformed tokens', async () => {
    const result = await service.verifyToken('', { expectedAction: 'forgot_password' });
    expect(result.success).to.equal(false);
    expect(result.errorCodes).to.deep.equal(['invalid-input-response']);
  });

  it('validates a token and enforces expected action and hostname', async () => {
    sandbox.stub(globalThis, 'fetch').resolves({
      ok: true,
      json: async () => ({
        success: true,
        action: 'forgot_password',
        hostname: 'app.example.com',
        challenge_ts: '2026-03-30T12:00:00.000Z',
      }),
    } as Response);

    const result = await service.verifyToken('token', {
      remoteIp: '1.2.3.4',
      expectedAction: 'forgot_password',
      expectedHostname: 'app.example.com',
    });

    expect(result.success).to.equal(true);
    expect(result.hostname).to.equal('app.example.com');
  });

  it('returns a failure when Cloudflare reports the wrong action', async () => {
    sandbox.stub(globalThis, 'fetch').resolves({
      ok: true,
      json: async () => ({
        success: true,
        action: 'account_recovery_resend',
        hostname: 'app.example.com',
      }),
    } as Response);

    const result = await service.verifyToken('token', {
      expectedAction: 'forgot_password',
      expectedHostname: 'app.example.com',
    });

    expect(result.success).to.equal(false);
    expect(result.errorCodes).to.deep.equal(['action-mismatch']);
  });
});