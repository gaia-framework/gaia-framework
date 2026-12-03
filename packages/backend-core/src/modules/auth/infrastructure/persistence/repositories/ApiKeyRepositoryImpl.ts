import { inject, injectable } from 'inversify';
import AuthTypes from '../../di/types.js';
import { ApiKey, ApiKeyCreate } from '../../../domain/models/ApiKey.js';
import { ApiKeyDao } from '../dao/ApiKeyDao.js';
import { ApiKeyRepository } from '../../../domain/ports/repositories/ApiKeyRepository.js';

@injectable()
export class ApiKeyRepositoryImpl implements ApiKeyRepository {
  constructor(@inject(AuthTypes.ApiKeyDao) private readonly dao: ApiKeyDao) {}

  async create(data: ApiKeyCreate): Promise<ApiKey> {
    return this.dao.create(data);
  }

  async findById(id: string): Promise<ApiKey | null> {
    return this.dao.findById(id);
  }

  async findByUserId(userId: string): Promise<ApiKey[]> {
    return this.dao.findByUserId(userId);
  }

  async findByHashedSecret(hashedSecret: string): Promise<ApiKey | null> {
    return this.dao.findByHashedSecret(hashedSecret);
  }

  async findAll(): Promise<ApiKey[]> {
    return this.dao.findAll();
  }

  async revoke(id: string): Promise<void> {
    return this.dao.revoke(id);
  }

  async delete(id: string): Promise<void> {
    return this.dao.delete(id);
  }

  async update(id: string, updates: Partial<ApiKey>): Promise<void> {
    return this.dao.update(id, updates);
  }

  async touchLastUsedAt(id: string, lastUsedAt: Date): Promise<boolean> {
    return this.dao.touchLastUsedAt(id, lastUsedAt);
  }
}
