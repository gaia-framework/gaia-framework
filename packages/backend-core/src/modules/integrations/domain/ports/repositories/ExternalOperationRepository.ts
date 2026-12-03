import type { CalendarProvider } from '../../../../../shared/integrations/calendar/CalendarIntegrationService.js';

export interface ExternalOperationIdentity {
  userId: string;
  operationKey: string;
  provider: CalendarProvider;
  providerAccountId: string;
  operation: string;
  digest: string;
}

export interface ExternalOperationClaim extends ExternalOperationIdentity {
  claimed: boolean;
  status: ExternalOperationStatus;
  result?: Record<string, unknown>;
}

export type ExternalOperationStatus = 'dispatching' | 'succeeded' | 'unknown' | 'not_dispatched' | 'cancelled' | 'failed';

export interface ExternalOperationRepository {
  claim(identity: ExternalOperationIdentity): Promise<ExternalOperationClaim>;
  finish(
    identity: ExternalOperationIdentity,
    status: Exclude<ExternalOperationStatus, 'dispatching'>,
    result?: Record<string, unknown>
  ): Promise<void>;
  reconcile(identity: ExternalOperationIdentity, result: Record<string, unknown>): Promise<void>;
  preferredCalendar(userId: string, provider: CalendarProvider, providerAccountId: string): Promise<string | undefined>;
  setPreferredCalendar(userId: string, provider: CalendarProvider, providerAccountId: string, calendarId: string): Promise<void>;
}
