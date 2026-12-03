import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { SecurityEventService } from '../../../domain/ports/services/security/SecurityEventService.js';
import { TurnstileMetricsService } from '../../../domain/ports/services/security/TurnstileMetricsService.js';
import { TurnstileVerificationService } from '../../../domain/ports/services/security/TurnstileVerificationService.js';
import { SecurityEventServiceImpl } from './SecurityEventServiceImpl.js';
import { TurnstileMetricsServiceImpl } from './TurnstileMetricsServiceImpl.js';
import { TurnstileProtectionServiceImpl } from './TurnstileProtectionServiceImpl.js';
import { TurnstileVerificationServiceImpl } from './TurnstileVerificationServiceImpl.js';

describe('TurnstileProtectionServiceImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let configServiceStub: sinon.SinonStubbedInstance<ConfigService>;
  let securityEventServiceStub: sinon.SinonStubbedInstance<SecurityEventService>;
  let turnstileMetricsServiceStub: sinon.SinonStubbedInstance<TurnstileMetricsService>;
  let turnstileVerificationServiceStub: sinon.SinonStubbedInstance<TurnstileVerificationService>;
  let service: TurnstileProtectionServiceImpl;

  const request = {
    ip: '1.2.3.4',
    userAgent: 'test-agent',
    requestEventType: 'forgot_password_public_request',
    requiredEventType: 'forgot_password_turnstile_required',
    failedEventType: 'forgot_password_turnstile_failed',
    succeededEventType: 'forgot_password_turnstile_succeeded',
    threshold: 3,
    route: 'forgot_password',
    action: 'forgot_password',
    message: 'Additional verification is required before another password reset email can be sent.',
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    configServiceStub = sandbox.createStubInstance<ConfigService>(ConfigService);
    securityEventServiceStub = sandbox.createStubInstance<SecurityEventService>(SecurityEventServiceImpl as any);
    turnstileMetricsServiceStub = sandbox.createStubInstance<TurnstileMetricsService>(TurnstileMetricsServiceImpl as any);
    turnstileVerificationServiceStub = sandbox.createStubInstance<TurnstileVerificationService>(TurnstileVerificationServiceImpl as any);
    turnstileVerificationServiceStub.isEnabled.returns(true);
    configServiceStub.getOptionalNumber.withArgs('auth.turnstile.abuseWindowMinutes').returns(30);
    securityEventServiceStub.record.resolves({} as any);

    service = new TurnstileProtectionServiceImpl(
      configServiceStub,
      securityEventServiceStub,
      turnstileMetricsServiceStub,
      turnstileVerificationServiceStub,
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('allows the request immediately when Turnstile is disabled', async () => {
    turnstileVerificationServiceStub.isEnabled.returns(false);

    const result = await service.enforceIfNeeded(request);

    expect(result).to.deep.equal({ allowed: true });
    sinon.assert.notCalled(securityEventServiceStub.record);
    sinon.assert.notCalled(turnstileMetricsServiceStub.recordChallenge);
  });

  it('allows the request when the abuse threshold is not exceeded', async () => {
    securityEventServiceStub.countRecent.resolves(3);

    const result = await service.enforceIfNeeded(request);

    expect(result).to.deep.equal({ allowed: true });
    sinon.assert.calledOnce(securityEventServiceStub.record);
    sinon.assert.notCalled(turnstileVerificationServiceStub.verifyToken);
  });

  it('returns a threshold challenge when no token is provided after the threshold is exceeded', async () => {
    securityEventServiceStub.countRecent.resolves(4);
    turnstileVerificationServiceStub.buildChallenge.returns({
      provider: 'turnstile',
      siteKey: 'site-key',
      action: 'forgot_password',
    });

    const result = await service.enforceIfNeeded(request);

    expect(result).to.deep.equal({
      allowed: false,
      message: request.message,
      details: {
        provider: 'turnstile',
        siteKey: 'site-key',
        action: 'forgot_password',
        route: 'forgot_password',
        trigger: 'threshold_exceeded',
        errorCodes: [],
      },
    });
    sinon.assert.calledOnceWithExactly(turnstileMetricsServiceStub.recordChallenge, 'forgot_password', 'forgot_password', 'threshold_exceeded');
  });

  it('returns a verification-failed challenge when Cloudflare rejects the token', async () => {
    securityEventServiceStub.countRecent.resolves(4);
    turnstileVerificationServiceStub.verifyToken.resolves({
      success: false,
      errorCodes: ['timeout-or-duplicate'],
      action: 'forgot_password',
      hostname: 'app.example.com',
    });
    turnstileVerificationServiceStub.buildChallenge.returns({
      provider: 'turnstile',
      siteKey: 'site-key',
      action: 'forgot_password',
    });

    const result = await service.enforceIfNeeded({
      ...request,
      turnstileToken: 'token',
    });

    expect(result).to.deep.equal({
      allowed: false,
      message: request.message,
      details: {
        provider: 'turnstile',
        siteKey: 'site-key',
        action: 'forgot_password',
        route: 'forgot_password',
        trigger: 'verification_failed',
        errorCodes: ['timeout-or-duplicate'],
      },
    });
    sinon.assert.calledOnceWithExactly(turnstileMetricsServiceStub.recordVerification, 'forgot_password', 'forgot_password', 'failure');
    sinon.assert.calledOnceWithExactly(turnstileMetricsServiceStub.recordChallenge, 'forgot_password', 'forgot_password', 'verification_failed');
  });

  it('records a successful verification and allows the request', async () => {
    securityEventServiceStub.countRecent.resolves(4);
    turnstileVerificationServiceStub.verifyToken.resolves({
      success: true,
      errorCodes: [],
      action: 'forgot_password',
      hostname: 'app.example.com',
    });

    const result = await service.enforceIfNeeded({
      ...request,
      turnstileToken: 'token',
    });

    expect(result).to.deep.equal({ allowed: true });
    sinon.assert.calledOnceWithExactly(turnstileMetricsServiceStub.recordVerification, 'forgot_password', 'forgot_password', 'success');
  });
});