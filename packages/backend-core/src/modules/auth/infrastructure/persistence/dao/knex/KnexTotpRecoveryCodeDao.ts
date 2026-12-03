import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { v4 as uuidv4 } from 'uuid';
import { TotpRecoveryCode } from '../../../../domain/models/TotpRecoveryCode.js';
import { TotpRecoveryCodeDao } from '../TotpRecoveryCodeDao.js';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';

@injectable()
export class KnexTotpRecoveryCodeDao implements TotpRecoveryCodeDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async createMany(codes: Omit<TotpRecoveryCode, 'id' | 'createdAt'>[]): Promise<TotpRecoveryCode[]> {
    const createdAt = new Date();
    const rows = codes.map((code) => ({
      id: uuidv4(),
      userId: code.userId,
      codeHash: code.codeHash,
      createdAt,
      usedAt: code.usedAt ?? null,
      revokedAt: code.revokedAt ?? null,
    }));
    const created = await this.knexClient('totp_recovery_codes').insert(rows).returning('*');
    return created.map((row: any) => this.toDomain(row));
  }

  async findActiveByUserId(userId: string): Promise<TotpRecoveryCode[]> {
    const rows = await this.knexClient('totp_recovery_codes')
      .where({ userId })
      .whereNull('usedAt')
      .whereNull('revokedAt')
      .orderBy('createdAt', 'asc');

    return rows.map((row: any) => this.toDomain(row));
  }

  async markUsed(id: string): Promise<boolean> {
    const updated = await this.knexClient('totp_recovery_codes')
      .where({ id })
      .whereNull('usedAt')
      .whereNull('revokedAt')
      .update({ usedAt: new Date() });
    return updated === 1;
  }

  async revokeActiveByUserId(userId: string): Promise<void> {
    await this.knexClient('totp_recovery_codes')
      .where({ userId })
      .whereNull('usedAt')
      .whereNull('revokedAt')
      .update({ revokedAt: new Date() });
  }

  private toDomain(row: any): TotpRecoveryCode {
    return {
      id: row.id,
      userId: row.userId,
      codeHash: row.codeHash,
      createdAt: new Date(row.createdAt),
      usedAt: row.usedAt ? new Date(row.usedAt) : null,
      revokedAt: row.revokedAt ? new Date(row.revokedAt) : null,
    };
  }
}
