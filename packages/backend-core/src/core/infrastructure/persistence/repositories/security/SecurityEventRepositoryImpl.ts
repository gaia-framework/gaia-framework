import { inject, injectable } from 'inversify';
import CoreTypes from '../../../di/types.js';
import { SecurityEvent, SecurityEventCountFilters } from '../../../../domain/models/SecurityEvent.js';
import { SecurityEventRepository } from '../../../../domain/ports/repositories/security/SecurityEventRepository.js';
import { SecurityEventDao } from '../../dao/SecurityEventDao.js';

@injectable()
export class SecurityEventRepositoryImpl implements SecurityEventRepository {
  constructor(
    @inject(CoreTypes.SecurityEventDao) private readonly dao: SecurityEventDao,
  ) {}

  async create(event: Omit<SecurityEvent, 'id' | 'createdAt'>): Promise<SecurityEvent> {
    return this.dao.create(event);
  }

  async countRecent(filters: SecurityEventCountFilters): Promise<number> {
    return this.dao.countRecent(filters);
  }
}