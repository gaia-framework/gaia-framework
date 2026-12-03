import { injectable } from 'inversify';
import type { BotServiceApiKeyStore as BotServiceApiKeyStorePort } from '../../application/ports/BotServiceApiKeyStore.js';
import { BOT_API_KEY_CAPABILITIES, type ApiKey } from '../../domain/models/ApiKey.js';
import type { DatabaseTransactionContext } from '../../../../shared/persistence/DatabaseUnitOfWork.js';
import { getKnexTransaction } from '../../../../shared/persistence/knex/KnexDatabaseUnitOfWork.js';

@injectable()
export class KnexBotServiceApiKeyStore implements BotServiceApiKeyStorePort {
  async create(apiKey: ApiKey, context: DatabaseTransactionContext): Promise<void> {
    if (apiKey.authorizationMode !== 'scoped' || !this.hasCurrentBotCapabilities(apiKey.capabilities ?? [])) {
      throw new Error('Invalid bot service credential');
    }
    await getKnexTransaction(context)('api_keys').insert({
      id: apiKey.id,
      userId: apiKey.userId,
      name: apiKey.name,
      hashedSecret: apiKey.hashedSecret,
      createdBy: apiKey.createdBy,
      createdAt: apiKey.createdAt,
      updatedAt: apiKey.createdAt,
      lastUsedAt: apiKey.lastUsedAt ?? null,
      revokedAt: apiKey.revokedAt ?? null,
      authorizationMode: 'scoped',
      capabilities: JSON.stringify(apiKey.capabilities),
    });
  }

  async activeScopedCredentialExists(
    userId: string,
    keyId: string,
    context: DatabaseTransactionContext,
  ): Promise<boolean> {
    const row = await getKnexTransaction(context)('api_keys')
      .where({ id: keyId, userId, authorizationMode: 'scoped' })
      .whereNull('revokedAt')
      .first('id');
    return Boolean(row);
  }

  async revokeExpected(
    userId: string,
    keyId: string,
    context: DatabaseTransactionContext,
  ): Promise<boolean> {
    const now = new Date();
    return (await getKnexTransaction(context)('api_keys')
      .where({ id: keyId, userId })
      .whereNull('revokedAt')
      .update({ revokedAt: now, updatedAt: now })) === 1;
  }

  async deleteByUserId(userId: string, context: DatabaseTransactionContext): Promise<void> {
    await getKnexTransaction(context)('api_keys').where({ userId }).del();
  }

  private hasCurrentBotCapabilities(capabilities: readonly unknown[]): boolean {
    return this.hasExactCapabilities(capabilities, BOT_API_KEY_CAPABILITIES);
  }

  private hasExactCapabilities(
    actual: readonly unknown[],
    expected: readonly string[],
  ): boolean {
    return actual.length === expected.length
      && expected.every(capability => actual.includes(capability));
  }
}
