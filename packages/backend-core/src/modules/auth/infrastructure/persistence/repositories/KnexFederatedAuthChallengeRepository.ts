import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import type { FederatedAuthChallenge } from '../../../domain/models/FederatedAuthChallenge.js';
import type { FederatedAuthChallengeRepository } from '../../../domain/ports/repositories/FederatedAuthChallengeRepository.js';

@injectable()
export class KnexFederatedAuthChallengeRepository implements FederatedAuthChallengeRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly knex: Knex) {}

  async create(challenge: FederatedAuthChallenge): Promise<void> {
    await this.knex('federated_auth_challenges').insert({
      ...challenge,
      userId: challenge.userId ?? null,
      sourceSessionId: challenge.sourceSessionId ?? null,
      authorizationTokenHash: challenge.authorizationTokenHash ?? null,
      consumedAt: challenge.consumedAt ?? null,
    });
  }

  async findByChallengeHash(challengeHash: string): Promise<FederatedAuthChallenge | undefined> {
    const row = await this.knex('federated_auth_challenges').where({ challengeHash }).first();
    if (!row) return undefined;
    return {
      id: String(row.id),
      provider: 'google',
      purpose: row.purpose,
      challengeHash: String(row.challengeHash),
      nonceHash: String(row.nonceHash),
      clientId: row.clientId,
      userId: row.userId ?? undefined,
      sourceSessionId: row.sourceSessionId ?? undefined,
      authorizationTokenHash: row.authorizationTokenHash ?? undefined,
      expiresAt: new Date(row.expiresAt),
      consumedAt: row.consumedAt ? new Date(row.consumedAt) : undefined,
      createdAt: new Date(row.createdAt),
    };
  }

  async consume(id: string, consumedAt: Date): Promise<boolean> {
    return await this.knex('federated_auth_challenges')
      .where({ id })
      .whereNull('consumedAt')
      .where('expiresAt', '>', consumedAt)
      .update({ consumedAt }) === 1;
  }

  async deleteExpired(before: Date): Promise<number> {
    return await this.knex('federated_auth_challenges')
      .where('expiresAt', '<=', before)
      .delete();
  }
}
