import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { AssurancePolicyServiceImpl } from './AssurancePolicyServiceImpl.js';

describe('AssurancePolicyServiceImpl', () => {
  let configServiceStub: sinon.SinonStubbedInstance<ConfigService>;
  let service: AssurancePolicyServiceImpl;

  beforeEach(() => {
    configServiceStub = sinon.createStubInstance(ConfigService);
    configServiceStub.getOptionalBoolean.withArgs('auth.assurance.enabled').returns(true);
    configServiceStub.getOptionalNumber.withArgs('auth.assurance.recentAuthMaxAgeMinutes').returns(15);
    service = new AssurancePolicyServiceImpl(configServiceStub);
  });

  it('returns configured requirements for known actions', () => {
    configServiceStub.getOptional.withArgs('auth.assurance.actions.accountDeletion.requiredLevel').returns('elevated');
    configServiceStub.getOptionalBoolean.withArgs('auth.assurance.actions.accountDeletion.allowApiKey').returns(false);
    configServiceStub.getOptionalStringArray.withArgs('auth.assurance.actions.accountDeletion.apiKeyAllowedPrincipalClasses').returns(['end_user']);
    configServiceStub.getOptionalStringArray.withArgs('auth.assurance.actions.accountDeletion.apiKeyAllowedRoles').returns(['user']);
    configServiceStub.getOptionalBoolean.withArgs('auth.assurance.actions.accountDeletion.allowTotp').returns(true);

    const requirement = service.getRequirement('account_deletion');

    expect(requirement.requiredLevel).to.equal('elevated');
    expect(requirement.allowApiKey).to.equal(false);
    expect(requirement.apiKeyAllowedPrincipalClasses).to.deep.equal(['end_user']);
    expect(requirement.apiKeyAllowedRoles).to.deep.equal(['user']);
    expect(requirement.allowTotp).to.equal(true);
    expect(requirement.maxAgeMinutes).to.equal(15);
  });

  it('falls back to defaults for unknown actions', () => {
    const requirement = service.getRequirement('custom_sensitive_action');

    expect(requirement.requiredLevel).to.equal('elevated');
    expect(requirement.allowApiKey).to.equal(false);
    expect(requirement.apiKeyAllowedPrincipalClasses).to.deep.equal([]);
    expect(requirement.apiKeyAllowedRoles).to.deep.equal([]);
    expect(requirement.allowTotp).to.equal(false);
  });

  it('uses phishing resistant default for admin role changes', () => {
    const requirement = service.getRequirement('admin_role_change');

    expect(requirement.requiredLevel).to.equal('phishing_resistant');
    expect(requirement.allowTotp).to.equal(false);
  });

  it('uses phishing resistant default for privileged recovery approval', () => {
    const requirement = service.getRequirement('admin_account_access_recovery_approval');

    expect(requirement.requiredLevel).to.equal('phishing_resistant');
    expect(requirement.allowApiKey).to.equal(false);
    expect(requirement.allowTotp).to.equal(false);
  });

  it('uses phishing resistant defaults for privileged admin mutations', () => {
    const credentialRequirement = service.getRequirement('admin_credential_management');
    expect(credentialRequirement.requiredLevel).to.equal('phishing_resistant');
    expect(credentialRequirement.allowApiKey).to.equal(false);
    expect(credentialRequirement.apiKeyAllowedPrincipalClasses).to.deep.equal([]);
    expect(credentialRequirement.apiKeyAllowedRoles).to.deep.equal([]);
    expect(service.getRequirement('admin_user_deletion').requiredLevel).to.equal('phishing_resistant');
    expect(service.getRequirement('admin_allowlist_write').requiredLevel).to.equal('phishing_resistant');
  });

  it('lists all protected actions with their requirements', () => {
    const requirements = service.listProtectedActions();

    expect(requirements.map((requirement) => requirement.action)).to.deep.equal([
      'account_deletion',
      'duplicate_resolution',
      'api_key_creation',
      'identity_linking',
      'account_email_change',
      'password_change',
      'totp_disable',
      'totp_recovery_codes_regeneration',
      'admin_account_access_recovery_approval',
      'admin_role_change',
      'admin_credential_management',
      'admin_user_deletion',
      'admin_allowlist_write',
    ]);
    expect(requirements.every((requirement) => requirement.maxAgeMinutes === 15)).to.equal(true);
  });
});
