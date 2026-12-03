import type { FederatedAuthChallenge } from '../../models/FederatedAuthChallenge.js';

export interface FederatedAuthChallengeRepository {
  create(challenge: FederatedAuthChallenge): Promise<void>;
  findByChallengeHash(challengeHash: string): Promise<FederatedAuthChallenge | undefined>;
  consume(id: string, consumedAt: Date): Promise<boolean>;
  deleteExpired(before: Date): Promise<number>;
}
