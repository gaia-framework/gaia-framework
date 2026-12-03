import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { v4 as uuidv4 } from 'uuid';
import { SecurityEvent, SecurityEventCountFilters } from '../../../../domain/models/SecurityEvent.js';
import { SecurityEventDao } from '../SecurityEventDao.js';
import CoreTypes from '../../../di/types.js';

@injectable()
export class KnexSecurityEventDao implements SecurityEventDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async create(event: Omit<SecurityEvent, 'id' | 'createdAt'>): Promise<SecurityEvent> {
    const id = uuidv4();
    const [created] = await this.knexClient('security_events')
      .insert({
        id,
        userId: event.userId ?? null,
        eventType: event.eventType,
        severity: event.severity,
        outcome: event.outcome,
        ip: event.ip ?? null,
        userAgent: event.userAgent ?? null,
        metadata: event.metadata ? JSON.stringify(event.metadata) : null,
        createdAt: new Date(),
      })
      .returning('*');

    return this.toDomain(created);
  }

  async countRecent(filters: SecurityEventCountFilters): Promise<number> {
    const query = this.knexClient('security_events')
      .count<{ count: string | number }[]>({ count: '*' })
      .where('createdAt', '>=', filters.since);

    if (filters.userId) {
      query.andWhere({ userId: filters.userId });
    }

    if (filters.ip) {
      query.andWhere({ ip: filters.ip });
    }

    if (filters.outcome) {
      query.andWhere({ outcome: filters.outcome });
    }

    if (filters.types?.length) {
      query.whereIn('eventType', filters.types);
    }

    const [result] = await query;
    return Number(result?.count ?? 0);
  }

  private toDomain(row: any): SecurityEvent {
    return {
      ...row,
      metadata: row.metadata
        ? typeof row.metadata === 'string'
          ? JSON.parse(row.metadata)
          : row.metadata
        : null,
    };
  }
}