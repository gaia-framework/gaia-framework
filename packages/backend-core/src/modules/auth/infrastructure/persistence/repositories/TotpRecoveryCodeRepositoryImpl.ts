import { inject, injectable } from 'inversify';
import AuthTypes from '../../di/types.js';
import { TotpRecoveryCode } from '../../../domain/models/TotpRecoveryCode.js';
import { TotpRecoveryCodeRepository } from '../../../domain/ports/repositories/TotpRecoveryCodeRepository.js';
import { TotpRecoveryCodeDao } from '../dao/TotpRecoveryCodeDao.js';

@injectable()
export class TotpRecoveryCodeRepositoryImpl implements TotpRecoveryCodeRepository {
  constructor(
    @inject(AuthTypes.TotpRecoveryCodeDao) private readonly dao: TotpRecoveryCodeDao,
  ) {}

  createMany(codes: Omit<TotpRecoveryCode, 'id' | 'createdAt'>[]): Promise<TotpRecoveryCode[]> {
    return this.dao.createMany(codes);
  }

  findActiveByUserId(userId: string): Promise<TotpRecoveryCode[]> {
    return this.dao.findActiveByUserId(userId);
  }

  markUsed(id: string): Promise<boolean> {
    return this.dao.markUsed(id);
  }

  revokeActiveByUserId(userId: string): Promise<void> {
    return this.dao.revokeActiveByUserId(userId);
  }
}
