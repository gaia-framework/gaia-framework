
import { inject, injectable } from 'inversify';
import bcrypt from 'bcrypt';
import AuthTypes from '../../../infrastructure/di/types.js';
import { API_KEY_AUTHORIZATION_MODES, BOT_API_KEY_CAPABILITIES, ApiKey, BotApiKeyCapability } from '../../../domain/models/ApiKey.js';
import { ApiKeyAppService } from './ApiKeyAppService.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { ApiKeyRepository } from '../../../domain/ports/repositories/ApiKeyRepository.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import { ApiKeyDto } from '../../dtos/responses/ApiKeyDto.js';
import { ApiKeyLastUsedThrottleCache } from '../../cache/ApiKeyLastUsedThrottleCache.js';

@injectable()
export class ApiKeyAppServiceImpl implements ApiKeyAppService {
  private static readonly LAST_USED_TTL_SECONDS = 3600;

  constructor(
    @inject(AuthTypes.ApiKeyRepository) private readonly apiKeyRepository: ApiKeyRepository,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(AuthTypes.ApiKeyLastUsedThrottleCache) private readonly apiKeyLastUsedThrottleCache: ApiKeyLastUsedThrottleCache,
  ) {
  }

  async createApiKey(options: {
    userId: string;
    name: string;
    createdBy: string;
    authorizationMode?: NonNullable<ApiKey['authorizationMode']>;
    capabilities?: BotApiKeyCapability[];
  }): Promise<{ apiKey: ApiKey; secret: string }> {
    const credential = await this.prepareApiKeyCredential(options);
    const created = await this.apiKeyRepository.create(credential.apiKey);
    return { apiKey: created, secret: credential.secret };
  }

  async prepareApiKeyCredential(options: {
    userId: string;
    name: string;
    createdBy: string;
    authorizationMode?: NonNullable<ApiKey['authorizationMode']>;
    capabilities?: BotApiKeyCapability[];
  }): Promise<{ apiKey: ApiKey; secret: string }> {
    const id = randomUUID();
    const secretId = randomBytes(32).toString('hex'); // 64 chars, 256-bit
    const rawSecret = `sk-gaia-${id}.${secretId}`;

    const hashedSecret = await bcrypt.hash(rawSecret, 10);
    const authorizationMode = options.authorizationMode ?? 'full';
    if (!API_KEY_AUTHORIZATION_MODES.includes(authorizationMode)) {
      throw new Error('Invalid API key authorization mode');
    }
    const capabilities = this.normalizeCapabilities(options.capabilities ?? []);
    if (authorizationMode === 'full' && capabilities.length > 0) {
      throw new Error('Full API keys cannot contain scoped capabilities');
    }

    const apiKey: ApiKey = {
      id,
      userId: options.userId,
      name: options.name,
      createdBy: options.createdBy,
      hashedSecret,
      createdAt: new Date(),
      authorizationMode,
      capabilities,
    };

    return { apiKey, secret: rawSecret };
  }

  async listAllApiKeys(): Promise<ApiKeyDto[]> {
    const keys = await this.apiKeyRepository.findAll();
    return keys.map(key => ({
      id: key.id,
      name: key.name,
      userId: key.userId,
      createdAt: key.createdAt,
      lastUsedAt: key.lastUsedAt,
      revokedAt: key.revokedAt,
      createdBy: key.createdBy,
      authorizationMode: key.authorizationMode ?? 'full',
      capabilities: key.capabilities ?? [],
    }));
  }

  async listApiKeys(userId: string): Promise<ApiKeyDto[]> {
    const keys = await this.apiKeyRepository.findByUserId(userId);
    return keys.map(key => ({
      id: key.id,
      name: key.name,
      userId: key.userId,
      createdAt: key.createdAt,
      lastUsedAt: key.lastUsedAt,
      revokedAt: key.revokedAt,
      createdBy: key.createdBy,
      authorizationMode: key.authorizationMode ?? 'full',
      capabilities: key.capabilities ?? [],
    }));
  }

  async revokeApiKey(userId: string, keyId: string): Promise<void> {
    const key = await this.apiKeyRepository.findById(keyId);
    if (!key) throw new Error("API key not found");
    if (key.userId !== userId) throw new Error("Not authorized to revoke this key");
    await this.apiKeyRepository.revoke(keyId);
  }

  async findByRawSecret(rawSecret: string): Promise<ApiKey | null> {
    const parsedId = this.parseStructuredKeyId(rawSecret);
    if (parsedId) {
      const key = await this.apiKeyRepository.findById(parsedId);
      if (!key || key.revokedAt) return null;
      return await bcrypt.compare(rawSecret, key.hashedSecret) ? key : null;
    }

    const allKeys = (await this.apiKeyRepository.findAll()).filter(key => !key.revokedAt);

    for (const key of allKeys) {
      const match = await bcrypt.compare(rawSecret, key.hashedSecret);
      if (match) return key;
    }

    return null;
  }

  async findById(keyId: string): Promise<ApiKey | null> {
    return this.apiKeyRepository.findById(keyId);
  }

  async revokeApiKeyAsAdmin(keyId: string): Promise<void> {
    const key = await this.apiKeyRepository.findById(keyId);
    if (!key) throw new Error('API key not found');
    if (key.revokedAt) return;
    await this.apiKeyRepository.revoke(keyId);
  }

  async updateLastUsedAt(apiKeyId: string): Promise<void> {
    const recentlyUpdated = await this.apiKeyLastUsedThrottleCache.wasRecentlyUpdated(apiKeyId);
    if (recentlyUpdated) {
      return;
    }

    try {
      await this.persistLastUsedAt(apiKeyId);
      await this.apiKeyLastUsedThrottleCache.markUpdated(apiKeyId, ApiKeyAppServiceImpl.LAST_USED_TTL_SECONDS);
    } catch (err: any) {
      this.loggerService.warn(`Failed to update lastUsedAt for API key ${apiKeyId}: ${err.message}`);
    }
  }

  private async persistLastUsedAt(apiKeyId: string): Promise<void> {
    const apiKey = await this.apiKeyRepository.findById(apiKeyId);
    if (!apiKey) throw new Error("API key not found");
    apiKey.lastUsedAt = new Date();
    await this.apiKeyRepository.touchLastUsedAt(apiKeyId, apiKey.lastUsedAt);
  }

  private normalizeCapabilities(capabilities: BotApiKeyCapability[]): BotApiKeyCapability[] {
    for (const capability of capabilities) {
      if (!BOT_API_KEY_CAPABILITIES.includes(capability)) {
        throw new Error('Unsupported API key capability');
      }
    }
    return [...new Set(capabilities)].sort((left, right) => left.localeCompare(right));
  }

  private parseStructuredKeyId(rawSecret: string): string | null {
    const match = /^sk-gaia-([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.[0-9a-f]{64}$/i.exec(rawSecret);
    return match?.[1] ?? null;
  }
}
