import { inject, injectable } from 'inversify';
import { AccountAccessRecoveryCompletion, AccountAccessRecoveryEffect, AccountAccessRecoveryEffectInput, AccountAccessRecoveryRequest } from '../../../domain/models/AccountAccessRecoveryRequest.js';
import { AccountAccessRecoveryRequestRepository } from '../../../domain/ports/repositories/AccountAccessRecoveryRequestRepository.js';
import UserTypes from '../../di/types.js';
import { AccountAccessRecoveryRequestDao } from '../dao/AccountAccessRecoveryRequestDao.js';

@injectable()
export class AccountAccessRecoveryRequestRepositoryImpl implements AccountAccessRecoveryRequestRepository {
  constructor(
    @inject(UserTypes.AccountAccessRecoveryRequestDao) private readonly dao: AccountAccessRecoveryRequestDao,
  ) {}

  create(request: Omit<AccountAccessRecoveryRequest, 'createdAt' | 'updatedAt'>, effects?: AccountAccessRecoveryEffectInput[]): Promise<AccountAccessRecoveryRequest> {
    return this.dao.create(request, effects);
  }

  saveIfVersion(request: AccountAccessRecoveryRequest, expectedVersion: number, effects?: AccountAccessRecoveryEffectInput[]): Promise<AccountAccessRecoveryRequest | null> {
    return this.dao.saveIfVersion(request, expectedVersion, effects);
  }

  claimOperation(id: string, expectedVersion: number, operationToken: string, operationExpiresAt: Date, now: Date): Promise<AccountAccessRecoveryRequest | null> {
    return this.dao.claimOperation(id, expectedVersion, operationToken, operationExpiresAt, now);
  }

  completeRecovery(input: AccountAccessRecoveryCompletion): Promise<AccountAccessRecoveryRequest | null> {
    return this.dao.completeRecovery(input);
  }

  findById(id: string): Promise<AccountAccessRecoveryRequest | null> {
    return this.dao.findById(id);
  }

  findActiveByUserId(userId: string, now: Date = new Date()): Promise<AccountAccessRecoveryRequest[]> {
    return this.dao.findActiveByUserId(userId, now);
  }

  listPendingPrivilegedApproval(now: Date, limit: number): Promise<AccountAccessRecoveryRequest[]> {
    return this.dao.listPendingPrivilegedApproval(now, limit);
  }

  claimNextEffect(now: Date, leaseToken: string, leaseExpiresAt: Date): Promise<AccountAccessRecoveryEffect | null> {
    return this.dao.claimNextEffect(now, leaseToken, leaseExpiresAt);
  }

  beginEffectDelivery(id: string, leaseToken: string, now: Date): Promise<boolean> {
    return this.dao.beginEffectDelivery(id, leaseToken, now);
  }

  completeEffect(id: string, leaseToken: string, now: Date): Promise<boolean> {
    return this.dao.completeEffect(id, leaseToken, now);
  }

  retryEffect(id: string, leaseToken: string, nextAttemptAt: Date, errorCode: string, now: Date): Promise<boolean> {
    return this.dao.retryEffect(id, leaseToken, nextAttemptAt, errorCode, now);
  }

  failEffect(id: string, leaseToken: string, errorCode: string, now: Date): Promise<boolean> {
    return this.dao.failEffect(id, leaseToken, errorCode, now);
  }

  markEffectOutcomeUnknown(id: string, leaseToken: string, errorCode: string, now: Date): Promise<boolean> {
    return this.dao.markEffectOutcomeUnknown(id, leaseToken, errorCode, now);
  }
}
