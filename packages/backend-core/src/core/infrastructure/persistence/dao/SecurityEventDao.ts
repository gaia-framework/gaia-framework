import { SecurityEvent, SecurityEventCountFilters } from '../../../domain/models/SecurityEvent.js';

export interface SecurityEventDao {
  create(event: Omit<SecurityEvent, 'id' | 'createdAt'>): Promise<SecurityEvent>;
  countRecent(filters: SecurityEventCountFilters): Promise<number>;
}