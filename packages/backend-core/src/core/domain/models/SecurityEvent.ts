export type SecurityEventSeverity = 'info' | 'warning' | 'critical';
export type SecurityEventOutcome = 'success' | 'failure' | 'blocked' | 'alerted';

export interface SecurityEvent {
  id: string;
  userId?: string | null;
  eventType: string;
  severity: SecurityEventSeverity;
  outcome: SecurityEventOutcome;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: Date;
}

export interface SecurityEventCountFilters {
  types?: string[];
  userId?: string;
  ip?: string;
  since: Date;
  outcome?: SecurityEventOutcome;
}