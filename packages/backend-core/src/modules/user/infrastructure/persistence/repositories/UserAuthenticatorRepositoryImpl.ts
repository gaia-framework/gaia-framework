import { inject, injectable } from 'inversify';
import { UserAuthenticator } from '../../../domain/models/UserAuthenticator.js';
import { UserAuthenticatorRepository } from '../../../domain/ports/repositories/UserAuthenticatorRepository.js';
import UserTypes from '../../di/types.js';
import { UserAuthenticatorDao } from '../dao/UserAuthenticatorDao.js';

@injectable()
export class UserAuthenticatorRepositoryImpl implements UserAuthenticatorRepository {
  constructor(
    @inject(UserTypes.UserAuthenticatorDao) private readonly dao: UserAuthenticatorDao,
  ) {}

  async findById(authenticatorId: string): Promise<UserAuthenticator | null> {
    return this.dao.findById(authenticatorId);
  }

  async findByCredentialId(credentialId: string): Promise<UserAuthenticator | null> {
    return this.dao.findByCredentialId(credentialId);
  }

  async findByUserId(userId: string): Promise<UserAuthenticator[]> {
    return this.dao.findByUserId(userId);
  }

  async findActiveByUserId(userId: string): Promise<UserAuthenticator[]> {
    return this.dao.findActiveByUserId(userId);
  }

  async save(authenticator: UserAuthenticator): Promise<void> {
    await this.dao.save(authenticator);
  }

  recordPasskeyUse(authenticatorId: string, input: { signCount: number; backedUp?: boolean; deviceType?: string; usedAt: Date }): Promise<boolean> {
    return this.dao.recordPasskeyUse(authenticatorId, input);
  }

  async revoke(authenticatorId: string, revokedAt: Date): Promise<void> {
    await this.dao.revoke(authenticatorId, revokedAt);
  }
}
