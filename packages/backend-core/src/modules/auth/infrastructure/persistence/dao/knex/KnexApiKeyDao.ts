import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { ApiKey, ApiKeyCreate } from '../../../../domain/models/ApiKey.js';
import { v4 as uuidv4 } from 'uuid';
import { ApiKeyDao } from '../ApiKeyDao.js';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';

@injectable()
export class KnexApiKeyDao implements ApiKeyDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async findById(id: string): Promise<ApiKey | null> {
    const result = await this.knexClient('api_keys').where({ id }).first();
    return result ? this.toDomain(result) : null;
  }

  async findByUserId(userId: string): Promise<ApiKey[]> {
    const rows = await this.knexClient('api_keys').where({ userId });
    return rows.map(row => this.toDomain(row));
  }

  async findByHashedSecret(hashedSecret: string): Promise<ApiKey | null> {
    const result = await this.knexClient('api_keys').where({ hashedSecret }).first();
    return result ? this.toDomain(result) : null;
  }

  async findAll(): Promise<ApiKey[]> {
    const rows = await this.knexClient('api_keys').select();
    return rows.map(row => this.toDomain(row));
  }

  async revoke(id: string): Promise<void> {
    const now = new Date();
    await this.knexClient('api_keys')
      .where({ id })
      .update({ revokedAt: now, updatedAt: now });
  }

  async delete(id: string): Promise<void> {
    await this.knexClient('api_keys').where({ id }).del();
  }

  async update(id: string, updates: Partial<ApiKey>): Promise<void> {
    const now = new Date();
    await this.knexClient('api_keys')
      .where({ id })
      .update({ ...updates, updatedAt: now });
  }

  async touchLastUsedAt(id: string, lastUsedAt: Date): Promise<boolean> {
    const updated = await this.knexClient('api_keys')
      .where({ id })
      .whereNull('revokedAt')
      .andWhere(builder => builder.whereNull('lastUsedAt').orWhere('lastUsedAt', '<', lastUsedAt))
      .update({ lastUsedAt, updatedAt: lastUsedAt });
    return updated > 0;
  }

  async create(apiKeyData: ApiKeyCreate): Promise<ApiKey> {
    const now = new Date();
    const id = apiKeyData.id ?? uuidv4();
    const data = {
      ...apiKeyData,
      id,
      authorizationMode: apiKeyData.authorizationMode ?? 'full',
      capabilities: this.serializeCapabilities(apiKeyData.capabilities ?? []),
      createdAt: now,
      updatedAt: now,
    };
    await this.knexClient('api_keys').insert(data);
    return {
      ...apiKeyData,
      id,
      authorizationMode: apiKeyData.authorizationMode ?? 'full',
      capabilities: apiKeyData.capabilities ?? [],
      createdAt: now,
    };
  }

  private serializeCapabilities(capabilities: ApiKey['capabilities']): string {
    return JSON.stringify(capabilities);
  }

  private deserializeCapabilities(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private toDomain(row: Record<string, unknown>): ApiKey {
    const capabilities = this.deserializeCapabilities(row.capabilities);
    return {
      ...row,
      authorizationMode: row.authorizationMode ?? 'full',
      capabilities: Array.isArray(capabilities) ? capabilities : [],
    } as ApiKey;
  }
}
