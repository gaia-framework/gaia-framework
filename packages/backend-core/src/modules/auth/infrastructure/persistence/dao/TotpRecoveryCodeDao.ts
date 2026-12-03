import { TotpRecoveryCode } from '../../../domain/models/TotpRecoveryCode.js';

export interface TotpRecoveryCodeDao {
  createMany(codes: Omit<TotpRecoveryCode, 'id' | 'createdAt'>[]): Promise<TotpRecoveryCode[]>;
  findActiveByUserId(userId: string): Promise<TotpRecoveryCode[]>;
  markUsed(id: string): Promise<boolean>;
  revokeActiveByUserId(userId: string): Promise<void>;
}
