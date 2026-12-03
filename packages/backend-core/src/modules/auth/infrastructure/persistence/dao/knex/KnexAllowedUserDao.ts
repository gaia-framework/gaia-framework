import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { v4 as uuidv4 } from 'uuid';
import { AllowedUser } from '../../../../domain/models/AllowedUser.js';
import { AllowedUserDao } from '../AllowedUserDao.js';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';

@injectable()
export class KnexAllowedUserDao implements AllowedUserDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async create(data: Omit<AllowedUser, 'id'>): Promise<AllowedUser> {
    const id = uuidv4();
    const [row] = await this.knexClient('allowed_users')
      .insert({
        id,
        email: data.email,
        addedBy: data.addedBy ?? null,
        addedAt: new Date(),
      })
      .returning('*');

    return this.toDomain(row);
  }

  async findByEmail(email: string): Promise<AllowedUser | null> {
    const row = await this.knexClient('allowed_users').where({ email }).first();
    return row ? this.toDomain(row) : null;
  }

  async findAll(): Promise<AllowedUser[]> {
    const rows = await this.knexClient('allowed_users').select();
    return rows.map(this.toDomain);
  }

  async deleteByEmail(email: string): Promise<void> {
    await this.knexClient('allowed_users').where({ email }).del();
  }

  private toDomain(row: any): AllowedUser {
    return {
      id: row.id,
      email: row.email,
      addedBy: row.addedBy ?? undefined,
      addedAt: row.addedAt,
    };
  }
}