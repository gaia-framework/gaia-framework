export const MICROSOFT_ORGANIZATION_TENANT_MODES = [
  'single',
  'allowlist',
  'any_organization',
] as const;

export type MicrosoftOrganizationTenantMode = typeof MICROSOFT_ORGANIZATION_TENANT_MODES[number];
export type MicrosoftAccountType = 'organization' | 'personal';

export interface MicrosoftOrganizationTenantPolicy {
  mode: MicrosoftOrganizationTenantMode;
  allowedTenantIds: readonly string[];
}

export interface MicrosoftIdentityPolicy {
  enabled: boolean;
  appClientId: string;
  appRegistrationTenantId?: string;
  organizationTenantPolicy: MicrosoftOrganizationTenantPolicy;
  enablePersonalAccounts: boolean;
  requiredDelegatedScopes: readonly string[];
  authority: string;
}

export interface MicrosoftPrincipal {
  accountType: MicrosoftAccountType;
  tenantId: string;
  subjectId: string;
  email: string;
  displayName?: string;
  delegatedScopes: readonly string[];
}

export type MicrosoftIdentityFailureCode =
  | 'msentra_invalid_credential'
  | 'msentra_delegated_scope_required'
  | 'msentra_tenant_not_allowed'
  | 'msentra_personal_accounts_disabled';

export type MicrosoftIdentityVerificationResult =
  | { ok: true; principal: MicrosoftPrincipal }
  | { ok: false; status: 401 | 403; code: MicrosoftIdentityFailureCode };
