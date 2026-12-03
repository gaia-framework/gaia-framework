import { expect } from 'chai';
import sinon from 'sinon';
import { AssurancePolicyService } from '../../../domain/ports/services/assurance/AssurancePolicyService.js';
import { AssurancePolicyServiceImpl } from './AssurancePolicyServiceImpl.js';
import { AssuranceEvaluationServiceImpl } from './AssuranceEvaluationServiceImpl.js';
import { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { TelemetryMetricsService } from '../telemetry/TelemetryMetricsService.js';

describe('AssuranceEvaluationServiceImpl', () => {
  let policyServiceStub: sinon.SinonStubbedInstance<AssurancePolicyService>;
  let metricsServiceStub: sinon.SinonStubbedInstance<MetricsService>;
  let service: AssuranceEvaluationServiceImpl;

  beforeEach(() => {
    policyServiceStub = sinon.createStubInstance(AssurancePolicyServiceImpl as any);
    metricsServiceStub = sinon.createStubInstance(TelemetryMetricsService as any);
    policyServiceStub.isEnabled.returns(true);
    policyServiceStub.getRecentAuthMaxAgeMinutes.returns(15);
    policyServiceStub.getRequirement.callsFake((action: string) => ({
      action,
      requiredLevel: action === 'admin_role_change' ? 'phishing_resistant' : 'elevated',
      allowApiKey: false,
      allowTotp: action !== 'admin_role_change',
      maxAgeMinutes: 15,
    }));

    service = new AssuranceEvaluationServiceImpl(policyServiceStub, metricsServiceStub);
  });

  it('allows everything when assurance is disabled', () => {
    policyServiceStub.isEnabled.returns(false);

    const result = service.evaluate('account_deletion', {});

    expect(result.satisfied).to.equal(true);
    expect(result.reason).to.equal('disabled');
  });

  it('still rejects API keys for Admin credential management when assurance challenges are disabled', () => {
    policyServiceStub.isEnabled.returns(false);

    const result = service.evaluate('admin_credential_management', {
      authType: 'apiKey',
      principalClass: 'admin_user',
      role: 'owner',
    });

    expect(result.satisfied).to.equal(false);
    expect(result.enabled).to.equal(true);
    expect(result.reason).to.equal('api_key_disallowed');
  });

  it('treats fresh bearer auth as elevated', () => {
    const result = service.evaluate('account_deletion', {
      authType: 'bearer',
      authIssuedAt: new Date(),
    });

    expect(result.satisfied).to.equal(true);
    expect(result.currentLevel).to.equal('elevated');
  });

  it('treats a fresh baseline bearer session as elevated for recent-auth actions', () => {
    const result = service.evaluate('identity_linking', {
      authType: 'bearer',
      authIssuedAt: new Date(),
      sessionLevel: 'baseline',
      satisfiedLevels: ['baseline'],
      satisfiedMethods: ['federated'],
    });

    expect(result.satisfied).to.equal(true);
    expect(result.currentLevel).to.equal('elevated');
  });

  it('rejects stale bearer auth for elevated actions', () => {
    const result = service.evaluate('account_deletion', {
      authType: 'bearer',
      authIssuedAt: new Date(Date.now() - (20 * 60 * 1000)),
    });

    expect(result.satisfied).to.equal(false);
    expect(result.reason).to.equal('auth_too_old');
  });

  it('rejects api keys when the policy disallows them', () => {
    const result = service.evaluate('account_deletion', {
      authType: 'apiKey',
    });

    expect(result.satisfied).to.equal(false);
    expect(result.reason).to.equal('api_key_disallowed');
  });

  it('rejects API keys for Admin credential management regardless of an invalid permissive policy', () => {
    policyServiceStub.getRequirement.withArgs('admin_credential_management').returns({
      action: 'admin_credential_management',
      requiredLevel: 'phishing_resistant',
      allowApiKey: true,
      apiKeyAllowedPrincipalClasses: ['admin_user'],
      apiKeyAllowedRoles: ['admin', 'owner'],
      allowTotp: false,
      maxAgeMinutes: 15,
    });

    const result = service.evaluate('admin_credential_management', {
      authType: 'apiKey',
      principalClass: 'end_user',
      role: 'user',
    });

    expect(result.satisfied).to.equal(false);
    expect(result.reason).to.equal('api_key_disallowed');
  });

  it('accepts explicit phishing resistant assurance', () => {
    const result = service.evaluate('admin_role_change', {
      authType: 'bearer',
      authIssuedAt: new Date(Date.now() - (30 * 60 * 1000)),
      satisfiedLevels: ['phishing_resistant'],
      satisfiedMethods: ['passkey'],
    });

    expect(result.satisfied).to.equal(true);
    expect(result.currentLevel).to.equal('phishing_resistant');
  });

  it('rejects totp when the action policy disallows it', () => {
    policyServiceStub.getRequirement.withArgs('admin_role_change').returns({
      action: 'admin_role_change',
      requiredLevel: 'phishing_resistant',
      allowApiKey: false,
      allowTotp: false,
      maxAgeMinutes: 15,
    });

    const result = service.evaluate('admin_role_change', {
      authType: 'bearer',
      authIssuedAt: new Date(),
      satisfiedMethods: ['totp'],
      satisfiedLevels: ['elevated'],
    });

    expect(result.satisfied).to.equal(false);
    expect(result.reason).to.equal('totp_disallowed');
  });

  it('allows a fresh bearer session with a primary factor plus totp when totp-only proof is disallowed', () => {
    policyServiceStub.getRequirement.withArgs('totp_disable').returns({
      action: 'totp_disable',
      requiredLevel: 'elevated',
      allowApiKey: false,
      allowTotp: false,
      maxAgeMinutes: 15,
    });

    const result = service.evaluate('totp_disable', {
      authType: 'bearer',
      authIssuedAt: new Date(),
      satisfiedMethods: ['password', 'totp'],
      satisfiedLevels: ['elevated'],
    });

    expect(result.satisfied).to.equal(true);
    expect(result.reason).to.equal('met');
  });

  it('still rejects totp-only elevated proof when the action disallows totp', () => {
    policyServiceStub.getRequirement.withArgs('totp_disable').returns({
      action: 'totp_disable',
      requiredLevel: 'elevated',
      allowApiKey: false,
      allowTotp: false,
      maxAgeMinutes: 15,
    });

    const result = service.evaluate('totp_disable', {
      satisfiedMethods: ['totp'],
      satisfiedLevels: ['elevated'],
    });

    expect(result.satisfied).to.equal(false);
    expect(result.reason).to.equal('totp_disallowed');
  });

  it('previews the same credential decision without counting an enforcement or denial', () => {
    const context = { authType: 'bearer' as const, authIssuedAt: new Date(0) };
    const preview = service.evaluate('admin_credential_management', context, 'preview');

    expect(preview.satisfied).to.equal(false);
    sinon.assert.notCalled(metricsServiceStub.incrementCounter);

    expect(service.evaluate('admin_credential_management', context)).to.deep.equal(preview);
    sinon.assert.calledWith(metricsServiceStub.incrementCounter, 'auth_assurance_evaluations_total', 1, sinon.match.has('result', 'denied'));
    sinon.assert.calledWith(metricsServiceStub.incrementCounter, 'auth_assurance_denials_total', 1, sinon.match.has('reason', 'auth_too_old'));
  });

  it('records denial metrics for failed assurance evaluations', () => {
    service.evaluate('account_deletion', {
      authType: 'apiKey',
    });

    sinon.assert.calledWith(metricsServiceStub.incrementCounter, 'auth_assurance_evaluations_total', 1, sinon.match.has('result', 'denied'));
    sinon.assert.calledWith(metricsServiceStub.incrementCounter, 'auth_assurance_denials_total', 1, sinon.match.has('reason', 'api_key_disallowed'));
  });
});
