import { SecurityEvent, SecurityEventCountFilters } from '../../../models/SecurityEvent.js';

export interface SecurityEventService {
  record(event: Omit<SecurityEvent, 'id' | 'createdAt'>): Promise<SecurityEvent>;
  countRecent(filters: SecurityEventCountFilters): Promise<number>;
}
