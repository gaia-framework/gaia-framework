import { expect } from 'chai';
import type { ConfigService } from '@gaia-framework/config';
import {
  isOrganizationTenantAllowed,
  isMicrosoftSessionAllowed,
  MICROSOFT_CONSUMER_TENANT_ID,
  resolveMicrosoftIdentityPolicy,
} from './MicrosoftIdentityPolicyResolver.js';

const APP_TENANT = '11111111-1111-1111-1111-111111111111';
const OTHER_TENANT = '22222222-2222-2222-2222-222222222222';

describe('MicrosoftIdentityPolicyResolver', () => {
  it('preserves single-tenant behavior by default', () => {
    const policy = resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
    }));

    expect(policy.organizationTenantPolicy.mode).to.equal('single');
    expect(policy.authority).to.equal(`https://login.microsoftonline.com/${APP_TENANT}`);
    expect(isOrganizationTenantAllowed(policy, APP_TENANT)).to.equal(true);
    expect(isOrganizationTenantAllowed(policy, OTHER_TENANT)).to.equal(false);
  });

  it('treats an allowlist as complete without implicitly adding the registration tenant', () => {
    const policy = resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.organizationTenantPolicy.mode': 'allowlist',
      'auth.providers.msentra.organizationTenantPolicy.allowedTenantIds': [OTHER_TENANT],
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
    }));

    expect(policy.authority).to.equal('https://login.microsoftonline.com/organizations');
    expect(isOrganizationTenantAllowed(policy, APP_TENANT)).to.equal(false);
    expect(isOrganizationTenantAllowed(policy, OTHER_TENANT)).to.equal(true);
  });

  it('uses common only when personal accounts are enabled', () => {
    const policy = resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.organizationTenantPolicy.mode': 'any_organization',
      'auth.providers.msentra.enablePersonalAccounts': true,
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
      'auth.providers.msentra.msaTenantId': MICROSOFT_CONSUMER_TENANT_ID,
    }));

    expect(policy.authority).to.equal('https://login.microsoftonline.com/common');
    expect(policy.enablePersonalAccounts).to.equal(true);
  });

  it('accepts the canonical deprecated personal issuer when personal accounts are disabled', () => {
    const policy = resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.organizationTenantPolicy.mode': 'allowlist',
      'auth.providers.msentra.organizationTenantPolicy.allowedTenantIds': [OTHER_TENANT],
      'auth.providers.msentra.enablePersonalAccounts': false,
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
      'auth.providers.msentra.personalAccountIssuer':
        `https://login.microsoftonline.com/${MICROSOFT_CONSUMER_TENANT_ID}/v2.0`,
    }));

    expect(policy.authority).to.equal('https://login.microsoftonline.com/organizations');
    expect(policy.enablePersonalAccounts).to.equal(false);
  });

  it('accepts an unused canonical legacy metadata URL while deriving the current authority', () => {
    const policy = resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.organizationTenantPolicy.mode': 'single',
      'auth.providers.msentra.enablePersonalAccounts': false,
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
      'auth.providers.msentra.appIdentityMetadataUrl':
        'https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration',
    }));

    expect(policy.authority).to.equal(`https://login.microsoftonline.com/${APP_TENANT}`);
  });

  it('rejects non-Microsoft legacy metadata URLs', () => {
    expect(() => resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
      'auth.providers.msentra.appIdentityMetadataUrl':
        'https://example.com/.well-known/openid-configuration',
    }))).to.throw('must match Microsoft\'s canonical metadata URL');
  });

  it('rejects malformed mode combinations and scope bypasses', () => {
    expect(() => resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.organizationTenantPolicy.mode': 'single',
      'auth.providers.msentra.organizationTenantPolicy.allowedTenantIds': [OTHER_TENANT],
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
    }))).to.throw('valid only in allowlist mode');

    expect(() => resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
      'auth.providers.msentra.enforceScopes': false,
    }))).to.throw('no longer supported');
  });

  it('keeps Microsoft disabled without requiring registration settings', () => {
    const policy = resolveMicrosoftIdentityPolicy(config({ gaiaAuthAzureEnabled: false }));

    expect(policy.enabled).to.equal(false);
    expect(policy.organizationTenantPolicy.mode).to.equal('single');
  });

  it('rejects empty, malformed, and duplicate tenant allowlists', () => {
    const base = {
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.organizationTenantPolicy.mode': 'allowlist',
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
    };
    expect(() => resolveMicrosoftIdentityPolicy(config(base))).to.throw('at least one tenant');
    expect(() => resolveMicrosoftIdentityPolicy(config({
      ...base,
      'auth.providers.msentra.organizationTenantPolicy.allowedTenantIds': ['not-a-guid'],
    }))).to.throw('must be a GUID');
    expect(() => resolveMicrosoftIdentityPolicy(config({
      ...base,
      'auth.providers.msentra.organizationTenantPolicy.allowedTenantIds': [OTHER_TENANT, OTHER_TENANT.toUpperCase()],
    }))).to.throw('must be unique');
  });

  it('requires a valid app-registration tenant in every organizational mode', () => {
    for (const mode of ['allowlist', 'any_organization'] as const) {
      const modeValues = mode === 'allowlist'
        ? { 'auth.providers.msentra.organizationTenantPolicy.allowedTenantIds': [OTHER_TENANT] }
        : {};
      expect(() => resolveMicrosoftIdentityPolicy(config({
        gaiaAuthAzureEnabled: true,
        'auth.providers.msentra.appClientId': 'gaia-api',
        'auth.providers.msentra.organizationTenantPolicy.mode': mode,
        'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
        ...modeValues,
      }))).to.throw('valid appRegistrationTenantId GUID');
      expect(() => resolveMicrosoftIdentityPolicy(config({
        gaiaAuthAzureEnabled: true,
        'auth.providers.msentra.appRegistrationTenantId': 'not-a-guid',
        'auth.providers.msentra.appClientId': 'gaia-api',
        'auth.providers.msentra.organizationTenantPolicy.mode': mode,
        'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
        ...modeValues,
      }))).to.throw('valid appRegistrationTenantId GUID');
    }
  });

  it('does not accept the removed delegated scope alias', () => {
    expect(() => resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.requiredScopes': ['api.access'],
    }))).to.throw('At least one Microsoft delegated scope is required.');
  });

  it('reapplies tenant policy to active Microsoft session provenance', () => {
    const policy = resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.organizationTenantPolicy.mode': 'allowlist',
      'auth.providers.msentra.organizationTenantPolicy.allowedTenantIds': [OTHER_TENANT],
      'auth.providers.msentra.enablePersonalAccounts': false,
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
    }));
    const session = (overrides: Record<string, unknown>) => ({
      authenticationProvider: 'msentra',
      authenticationAccountType: 'organization',
      authenticationTenantId: OTHER_TENANT,
      ...overrides,
    }) as never;

    expect(isMicrosoftSessionAllowed(policy, session({}))).to.equal(true);
    expect(isMicrosoftSessionAllowed(policy, session({ authenticationTenantId: APP_TENANT }))).to.equal(false);
    expect(isMicrosoftSessionAllowed(policy, session({
      authenticationAccountType: 'personal',
      authenticationTenantId: MICROSOFT_CONSUMER_TENANT_ID,
    }))).to.equal(false);
    expect(isMicrosoftSessionAllowed(policy, session({
      authenticationAccountType: undefined,
      authenticationTenantId: undefined,
    }))).to.equal(false);
    expect(isMicrosoftSessionAllowed(policy, session({ authenticationProvider: 'google' }))).to.equal(true);

    const disabledPolicy = resolveMicrosoftIdentityPolicy(config({ gaiaAuthAzureEnabled: false }));
    expect(isMicrosoftSessionAllowed(disabledPolicy, session({}))).to.equal(false);
  });

  it('rejects unqualified Microsoft sessions even in single-tenant mode', () => {
    const policy = resolveMicrosoftIdentityPolicy(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': 'gaia-api',
      'auth.providers.msentra.organizationTenantPolicy.mode': 'single',
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
    }));
    expect(isMicrosoftSessionAllowed(policy, {
      authenticationProvider: 'msentra',
      authenticationAccountType: undefined,
      authenticationTenantId: undefined,
    } as never)).to.equal(false);
  });
});

function config(values: Record<string, unknown>): ConfigService {
  return {
    getOptionalBoolean: (key: string) => typeof values[key] === 'boolean' ? values[key] as boolean : undefined,
    getOptionalString: (key: string) => typeof values[key] === 'string' ? values[key] as string : undefined,
    getOptionalStringArray: (key: string) => Array.isArray(values[key]) ? values[key] as string[] : undefined,
  } as unknown as ConfigService;
}
