export type UserAuthenticatorType = 'webauthn' | 'totp' | string;

export interface UserAuthenticator {
  id: string;
  userId: string;
  type: UserAuthenticatorType;
  provider?: string;
  credentialId?: string;
  publicKey?: string;
  signCount?: number;
  transports?: string[];
  aaguid?: string;
  nickname?: string;
  backedUp?: boolean;
  deviceType?: string;
  verifiedAt?: Date | null;
  secretEncrypted?: string;
  totpAlgorithm?: 'SHA1' | 'SHA256' | 'SHA512';
  totpDigits?: number;
  totpPeriodSeconds?: number;
  createdAt: Date;
  updatedAt: Date;
  lastUsedAt?: Date | null;
  revokedAt?: Date | null;
}