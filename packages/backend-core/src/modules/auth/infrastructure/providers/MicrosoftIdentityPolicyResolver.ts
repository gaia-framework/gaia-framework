import type { ConfigService } from '@gaia-framework/config';
import {
  MICROSOFT_ORGANIZATION_TENANT_MODES,
  type MicrosoftIdentityPolicy,
  type MicrosoftOrganizationTenantMode,
} from '../../domain/models/MicrosoftIdentity.js';
import type { AuthorizationSession } from '../../domain/models/AuthorizationSession.js';

export const MICROSOFT_CONSUMER_TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad';
const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolveMicrosoftIdentityPolicy(config: ConfigService): MicrosoftIdentityPolicy {
  const enabled = config.getOptionalBoolean('gaiaAuthAzureEnabled') ?? false;
  const appRegistrationTenantId = normalize(
    config.getOptionalString('auth.providers.msentra.appRegistrationTenantId'),
  ) || undefined;
  const mode = resolveMode(config.getOptionalString('auth.providers.msentra.organizationTenantPolicy.mode'));
  const allowedTenantIds = uniqueTenantIds(
    config.getOptionalStringArray('auth.providers.msentra.organizationTenantPolicy.allowedTenantIds') ?? [],
  );
  const enablePersonalAccounts = config.getOptionalBoolean('auth.providers.msentra.enablePersonalAccounts') ?? false;
  const appClientId = normalize(config.getOptionalString('auth.providers.msentra.appClientId'));
  const requiredDelegatedScopes = uniqueScopes(
    config.getOptionalStringArray('auth.providers.msentra.requiredDelegatedScopes') ?? [],
  );

  if (enabled) {
    if (!appClientId) throw new Error('MS_ENTRA_ID_APP_CLIENT_ID is required when Microsoft authentication is enabled.');
    if (requiredDelegatedScopes.length === 0) throw new Error('At least one Microsoft delegated scope is required.');
    validateMode(mode, appRegistrationTenantId, allowedTenantIds);
    validateDeprecatedCanonicalSettings(config, appRegistrationTenantId);
    validateDeprecatedVerificationSettings(config, appClientId, appRegistrationTenantId, mode, enablePersonalAccounts);
  }

  return Object.freeze({
    enabled,
    appClientId,
    appRegistrationTenantId,
    organizationTenantPolicy: Object.freeze({ mode, allowedTenantIds: Object.freeze(allowedTenantIds) }),
    enablePersonalAccounts,
    requiredDelegatedScopes: Object.freeze(requiredDelegatedScopes),
    authority: resolveAuthority(mode, appRegistrationTenantId, enablePersonalAccounts),
  });
}

function validateDeprecatedVerificationSettings(
  config: ConfigService,
  appClientId: string,
  appRegistrationTenantId: string | undefined,
  mode: MicrosoftOrganizationTenantMode,
  personalEnabled: boolean,
): void {
  const configuredAudience = normalize(config.getOptionalString('auth.providers.msentra.appAudience'));
  if (configuredAudience && configuredAudience !== appClientId) {
    throw new Error('MS_ENTRA_ID_APP_AUDIENCE is deprecated and must match MS_ENTRA_ID_APP_CLIENT_ID.');
  }
  const configuredConsumerTenant = normalize(config.getOptionalString('auth.providers.msentra.msaTenantId'));
  if (configuredConsumerTenant && configuredConsumerTenant !== MICROSOFT_CONSUMER_TENANT_ID) {
    throw new Error('MS_ENTRA_ID_MSA_TENANT_ID is deprecated and must match Microsoft\'s consumer tenant.');
  }
  if (config.getOptionalBoolean('auth.providers.msentra.enforceScopes') === false) {
    throw new Error('MS_ENTRA_ID_ENFORCE_SCOPES=false is no longer supported for human authentication.');
  }

  const authority = resolveAuthority(mode, appRegistrationTenantId, personalEnabled);
  const configuredMetadataUrl = normalizeUrl(
    config.getOptionalString('auth.providers.msentra.appIdentityMetadataUrl'),
  );
  const canonicalMetadataUrls = new Set([
    `${authority}/v2.0/.well-known/openid-configuration`,
    'https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration',
    'https://login.microsoftonline.com/organizations/v2.0/.well-known/openid-configuration',
    appRegistrationTenantId
      ? `https://login.microsoftonline.com/${appRegistrationTenantId}/v2.0/.well-known/openid-configuration`
      : undefined,
  ].filter((value): value is string => Boolean(value)));
  if (configuredMetadataUrl && !canonicalMetadataUrls.has(configuredMetadataUrl)) {
    throw new Error('MS_ENTRA_ID_APP_METADATA_URL is deprecated and must match Microsoft\'s canonical metadata URL.');
  }
}

export function isOrganizationTenantAllowed(policy: MicrosoftIdentityPolicy, tenantId: string): boolean {
  const normalized = normalizeTenantId(tenantId);
  if (!normalized) return false;
  switch (policy.organizationTenantPolicy.mode) {
    case 'single': return normalized === policy.appRegistrationTenantId;
    case 'allowlist': return policy.organizationTenantPolicy.allowedTenantIds.includes(normalized);
    case 'any_organization': return true;
  }
}

export function isMicrosoftSessionAllowed(policy: MicrosoftIdentityPolicy, session: AuthorizationSession): boolean {
  if (session.authenticationProvider !== 'msentra') return true;
  if (!policy.enabled) return false;
  if (!session.authenticationAccountType || !session.authenticationTenantId) {
    return false;
  }
  if (session.authenticationAccountType === 'personal') {
    return policy.enablePersonalAccounts && session.authenticationTenantId === MICROSOFT_CONSUMER_TENANT_ID;
  }
  return isOrganizationTenantAllowed(policy, session.authenticationTenantId);
}

function resolveMode(value: string | undefined): MicrosoftOrganizationTenantMode {
  const normalized = normalize(value) || 'single';
  if (!MICROSOFT_ORGANIZATION_TENANT_MODES.includes(normalized as MicrosoftOrganizationTenantMode)) {
    throw new Error('MS_ENTRA_ORGANIZATION_TENANT_MODE must be single, allowlist, or any_organization.');
  }
  return normalized as MicrosoftOrganizationTenantMode;
}

function validateMode(
  mode: MicrosoftOrganizationTenantMode,
  appRegistrationTenantId: string | undefined,
  allowedTenantIds: readonly string[],
): void {
  if (!normalizeTenantId(appRegistrationTenantId)) {
    throw new Error('A valid appRegistrationTenantId GUID is required when Microsoft authentication is enabled.');
  }
  if (mode === 'allowlist' && allowedTenantIds.length === 0) {
    throw new Error('MS_ENTRA_ALLOWED_TENANT_IDS must contain at least one tenant in allowlist mode.');
  }
  if (mode !== 'allowlist' && allowedTenantIds.length > 0) {
    throw new Error('MS_ENTRA_ALLOWED_TENANT_IDS is valid only in allowlist mode.');
  }
}

function validateDeprecatedCanonicalSettings(
  config: ConfigService,
  appRegistrationTenantId: string | undefined,
): void {
  const canonicalIssuer = appRegistrationTenantId
    ? `https://login.microsoftonline.com/${appRegistrationTenantId}/v2.0`
    : undefined;
  assertCanonical(config.getOptionalString('auth.providers.msentra.appIssuerUrl'), canonicalIssuer, 'MS_ENTRA_ID_APP_ISSUER_URL');
  assertCanonical(
    config.getOptionalString('auth.providers.msentra.personalAccountIssuer'),
    `https://login.microsoftonline.com/${MICROSOFT_CONSUMER_TENANT_ID}/v2.0`,
    'MS_ENTRA_ID_PERSONAL_ACCOUNT_ISSUER',
  );
}

function assertCanonical(value: string | undefined, canonical: string | undefined, name: string): void {
  const normalized = normalize(value);
  if (normalized && normalized !== canonical) throw new Error(`${name} is deprecated and must match Microsoft's canonical value.`);
}

function resolveAuthority(
  mode: MicrosoftOrganizationTenantMode,
  appRegistrationTenantId: string | undefined,
  personalEnabled: boolean,
): string {
  if (personalEnabled) return 'https://login.microsoftonline.com/common';
  if (mode !== 'single') return 'https://login.microsoftonline.com/organizations';
  return `https://login.microsoftonline.com/${appRegistrationTenantId ?? 'organizations'}`;
}

function uniqueTenantIds(values: readonly string[]): string[] {
  const result = values.map(value => {
    const normalized = normalizeTenantId(value);
    if (!normalized) throw new Error('Every Microsoft tenant ID must be a GUID.');
    return normalized;
  });
  if (new Set(result).size !== result.length) throw new Error('Microsoft tenant allowlist entries must be unique.');
  return result;
}

function uniqueScopes(values: readonly string[]): string[] {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))];
}

function normalizeTenantId(value: string | undefined): string | undefined {
  const normalized = normalize(value);
  return GUID_PATTERN.test(normalized) ? normalized : undefined;
}

function normalize(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? '';
}

function normalizeUrl(value: string | undefined): string {
  return normalize(value).replace(/\/$/, '');
}
