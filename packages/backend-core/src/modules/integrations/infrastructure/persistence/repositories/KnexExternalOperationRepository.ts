import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { SharedTypes } from '../../../../../shared/di/types.js';
import type { CalendarProvider } from '../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import type { ExternalOperationIdentity, ExternalOperationRepository, ExternalOperationStatus } from '../../../domain/ports/repositories/ExternalOperationRepository.js';

@injectable()
export class KnexExternalOperationRepository implements ExternalOperationRepository {
  constructor(@inject(SharedTypes.KnexClient) private readonly knex: Knex) {}

  async claim(identity: ExternalOperationIdentity): ReturnType<ExternalOperationRepository['claim']> {
    const inserted = await this.knex('integration_external_operations').insert({ ...identity, status: 'dispatching' })
      .onConflict(['userId', 'operationKey']).ignore().returning('operationKey');
    const row = await this.knex('integration_external_operations')
      .where({ userId: identity.userId, operationKey: identity.operationKey }).first();

    return { ...row, claimed: inserted.length === 1, result: row.result ? JSON.parse(row.result) : undefined };
  }

  async finish(
    identity: ExternalOperationIdentity,
    status: Exclude<ExternalOperationStatus, 'dispatching'>,
    result?: Record<string, unknown>
  ): Promise<void> {
    await this.knex('integration_external_operations').where({ ...identity, status: 'dispatching' })
      .update({ status, result: result ? JSON.stringify(result) : null });
  }

  async reconcile(identity: ExternalOperationIdentity, result: Record<string, unknown>): Promise<void> {
    await this.knex('integration_external_operations').where(identity).whereIn('status', ['unknown', 'dispatching'])
      .update({ status: 'succeeded', result: JSON.stringify(result) });
  }

  async preferredCalendar(
    userId: string,
    provider: CalendarProvider,
    providerAccountId: string
  ): Promise<string | undefined> {
    const row = await this.knex('integration_preferred_calendars').where({ userId, provider, providerAccountId }).first();

    return row?.calendarId;
  }

  async setPreferredCalendar(
    userId: string,
    provider: CalendarProvider,
    providerAccountId: string,
    calendarId: string
  ): Promise<void> {
    await this.knex('integration_preferred_calendars').insert({ userId, provider, providerAccountId, calendarId })
      .onConflict(['userId', 'provider', 'providerAccountId']).merge({ calendarId });
  }
}
