import { Provider } from "./User.js";

export const GLOBAL_IDENTITY_NAMESPACE = 'global';
export const ENTRA_CONSUMER_IDENTITY_NAMESPACE = 'entra-consumer';

export type ProviderIdentityNamespace =
  | typeof GLOBAL_IDENTITY_NAMESPACE
  | typeof ENTRA_CONSUMER_IDENTITY_NAMESPACE
  | `entra-org:${string}`;

const ENTRA_ORGANIZATION_NAMESPACE_PATTERN = /^entra-org:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function assertProviderIdentityNamespace(provider: string, providerNamespace: string): asserts providerNamespace is ProviderIdentityNamespace {
  const valid = provider === 'msentra'
    ? providerNamespace === ENTRA_CONSUMER_IDENTITY_NAMESPACE
      || ENTRA_ORGANIZATION_NAMESPACE_PATTERN.test(providerNamespace)
    : providerNamespace === GLOBAL_IDENTITY_NAMESPACE;
  if (!valid) throw new Error('Invalid provider identity namespace.');
}

export interface ProviderIdentityLocator {
  provider: string;
  providerNamespace: ProviderIdentityNamespace;
  providerUserId: string;
}

export function microsoftIdentityNamespace(accountType: 'organization' | 'personal', tenantId: string): ProviderIdentityNamespace {
  if (accountType === 'personal') return ENTRA_CONSUMER_IDENTITY_NAMESPACE;
  const providerNamespace = `entra-org:${tenantId.toLowerCase()}`;
  assertProviderIdentityNamespace('msentra', providerNamespace);
  return providerNamespace;
}

export interface UserIdentity {
  id: string;
  userId: string;
  provider: Provider;
  providerNamespace: ProviderIdentityNamespace;
  providerUserId: string;
  providerUsername?: string;
  providerDisplayName?: string;
  email?: string;
  passwordHash?: string;
  verifiedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}
