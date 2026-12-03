import { SecurityEvent, SecurityEventCountFilters } from '../../../models/SecurityEvent.js';

export interface SecurityEventRepository {
  create(event: Omit<SecurityEvent, 'id' | 'createdAt'>): Promise<SecurityEvent>;
  countRecent(filters: SecurityEventCountFilters): Promise<number>;
}
