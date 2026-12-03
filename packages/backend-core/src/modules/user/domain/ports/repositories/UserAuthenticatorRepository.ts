import { UserAuthenticator } from '../../models/UserAuthenticator.js';

export interface UserAuthenticatorRepository {
  findById(authenticatorId: string): Promise<UserAuthenticator | null>;
  findByCredentialId(credentialId: string): Promise<UserAuthenticator | null>;
  findByUserId(userId: string): Promise<UserAuthenticator[]>;
  findActiveByUserId(userId: string): Promise<UserAuthenticator[]>;
  save(authenticator: UserAuthenticator): Promise<void>;
  recordPasskeyUse(authenticatorId: string, input: { signCount: number; backedUp?: boolean; deviceType?: string; usedAt: Date }): Promise<boolean>;
  revoke(authenticatorId: string, revokedAt: Date): Promise<void>;
}
