import { User } from '../../../domain/models/User.js';
import { UserAuthenticator } from '../../../domain/models/UserAuthenticator.js';
import { UserIdentity } from '../../../domain/models/UserIdentity.js';

export interface UserIdentitySummaryDto {
  id: string;
  userId: string;
  provider: string;
  providerUserId: string;
  providerUsername?: string;
  providerDisplayName?: string;
  email?: string;
  verifiedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CurrentUserResponseDto {
  id: string;
  email?: string;
  name?: string;
  role: string;
  type: string;
  status: string;
  identities: UserIdentitySummaryDto[];
  authenticators: UserAuthenticatorSummaryDto[];
}

export interface UserAuthenticatorSummaryDto {
  id: string;
  type: string;
  provider?: string;
  nickname?: string;
  vendorName?: string;
  authenticatorName?: string;
  providerIcon?: string;
  providerLogoLight?: string;
  providerLogoDark?: string;
  transports?: string[];
  backedUp?: boolean;
  deviceType?: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

type ResolvedPasskeyMetadata = {
  vendorName?: string;
  authenticatorName?: string;
  providerIcon?: string;
  providerLogoLight?: string;
  providerLogoDark?: string;
};

export const toUserIdentitySummaryDto = (identity: UserIdentity): UserIdentitySummaryDto => ({
  id: identity.id,
  userId: identity.userId,
  provider: identity.provider,
  providerUserId: identity.providerUserId,
  providerUsername: identity.providerUsername,
  providerDisplayName: identity.providerDisplayName,
  email: identity.email,
  verifiedAt: identity.verifiedAt?.toISOString(),
  createdAt: identity.createdAt.toISOString(),
  updatedAt: identity.updatedAt.toISOString(),
});

export const toUserAuthenticatorSummaryDto = (
  authenticator: UserAuthenticator,
  resolvedPasskeyMetadata?: ResolvedPasskeyMetadata,
): UserAuthenticatorSummaryDto => ({
  id: authenticator.id,
  type: authenticator.type,
  provider: authenticator.provider,
  nickname: authenticator.nickname,
  vendorName: resolvedPasskeyMetadata?.vendorName,
  authenticatorName: resolvedPasskeyMetadata?.authenticatorName,
  providerIcon: resolvedPasskeyMetadata?.providerIcon,
  providerLogoLight: resolvedPasskeyMetadata?.providerLogoLight,
  providerLogoDark: resolvedPasskeyMetadata?.providerLogoDark,
  transports: authenticator.transports,
  backedUp: authenticator.backedUp,
  deviceType: authenticator.deviceType,
  createdAt: authenticator.createdAt.toISOString(),
  updatedAt: authenticator.updatedAt.toISOString(),
  lastUsedAt: authenticator.lastUsedAt?.toISOString(),
});

export const toCurrentUserResponseDto = (
  user: User,
  identities: UserIdentity[],
  authenticators: UserAuthenticator[],
  resolvePasskeyMetadata?: (authenticator: UserAuthenticator) => ResolvedPasskeyMetadata | undefined,
): CurrentUserResponseDto => ({
  id: user.id,
  email: user.email,
  name: user.name,
  role: user.role,
  type: user.type,
  status: user.status,
  identities: identities.map(toUserIdentitySummaryDto),
  authenticators: authenticators
    .filter((authenticator) => !authenticator.revokedAt)
    .map((authenticator) => toUserAuthenticatorSummaryDto(authenticator, resolvePasskeyMetadata?.(authenticator))),
});