import { AccountAccessRecoveryCompletion, AccountAccessRecoveryEffect, AccountAccessRecoveryEffectInput, AccountAccessRecoveryRequest } from '../../../domain/models/AccountAccessRecoveryRequest.js';

export interface AccountAccessRecoveryRequestDao {
  create(request: Omit<AccountAccessRecoveryRequest, 'createdAt' | 'updatedAt'>, effects?: AccountAccessRecoveryEffectInput[]): Promise<AccountAccessRecoveryRequest>;
  saveIfVersion(request: AccountAccessRecoveryRequest, expectedVersion: number, effects?: AccountAccessRecoveryEffectInput[]): Promise<AccountAccessRecoveryRequest | null>;
  claimOperation(id: string, expectedVersion: number, operationToken: string, operationExpiresAt: Date, now: Date): Promise<AccountAccessRecoveryRequest | null>;
  completeRecovery(input: AccountAccessRecoveryCompletion): Promise<AccountAccessRecoveryRequest | null>;
  findById(id: string): Promise<AccountAccessRecoveryRequest | null>;
  findActiveByUserId(userId: string, now: Date): Promise<AccountAccessRecoveryRequest[]>;
  listPendingPrivilegedApproval(now: Date, limit: number): Promise<AccountAccessRecoveryRequest[]>;
  claimNextEffect(now: Date, leaseToken: string, leaseExpiresAt: Date): Promise<AccountAccessRecoveryEffect | null>;
  beginEffectDelivery(id: string, leaseToken: string, now: Date): Promise<boolean>;
  completeEffect(id: string, leaseToken: string, now: Date): Promise<boolean>;
  retryEffect(id: string, leaseToken: string, nextAttemptAt: Date, errorCode: string, now: Date): Promise<boolean>;
  failEffect(id: string, leaseToken: string, errorCode: string, now: Date): Promise<boolean>;
  markEffectOutcomeUnknown(id: string, leaseToken: string, errorCode: string, now: Date): Promise<boolean>;
}
