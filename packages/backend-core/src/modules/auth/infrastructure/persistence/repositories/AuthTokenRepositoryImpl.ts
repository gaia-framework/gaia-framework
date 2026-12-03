import { inject, injectable } from "inversify";
import AuthTypes from "../../di/types.js";
import { AuthToken, AuthTokenType } from "../../../domain/models/AuthToken.js";
import { AuthTokenRepository } from "../../../domain/ports/repositories/AuthTokenRepository.js";
import type { DatabaseTransactionContext } from "../../../../../shared/persistence/DatabaseUnitOfWork.js";
import { AuthTokenDao } from "../dao/AuthTokenDao.js";

@injectable()
export class AuthTokenRepositoryImpl implements AuthTokenRepository {
  constructor(
    @inject(AuthTypes.AuthTokenDao) private readonly dao: AuthTokenDao
  ) {}

  async create(token: Omit<AuthToken, 'id' | 'createdAt'>): Promise<AuthToken> {
    return this.dao.create(token);
  }

  async findByTokenHash(tokenHash: Buffer, type: AuthTokenType): Promise<AuthToken | undefined> {
    return this.dao.findByTokenHash(tokenHash, type);
  }

  async findAnyByTokenHash(tokenHash: Buffer, type: AuthTokenType): Promise<AuthToken | undefined> {
    return this.dao.findAnyByTokenHash(tokenHash, type);
  }

  async findActiveByUserId(userId: string, type?: AuthTokenType): Promise<AuthToken[]> {
    return this.dao.findActiveByUserId(userId, type);
  }

  async markUsed(
    id: string,
    consumedIp?: string,
    consumedUserAgent?: string,
    transaction?: DatabaseTransactionContext,
  ): Promise<boolean> {
    return transaction
      ? this.dao.markUsed(id, consumedIp, consumedUserAgent, transaction)
      : this.dao.markUsed(id, consumedIp, consumedUserAgent);
  }

  async markRevoked(id: string): Promise<void> {
    await this.dao.markRevoked(id);
  }

  async deleteExpired(): Promise<number> {
    return this.dao.deleteExpired();
  }
}
