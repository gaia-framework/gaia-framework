import { inject, injectable, optional } from 'inversify';
import type { Knex } from 'knex';
import type { RunEventSequenceGenerator } from '../../../domain/services/runs/RunEventSequenceGenerator.js';
import CoreTypes from '../../di/types.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';

@injectable()
export class KnexRunEventSequenceGenerator implements RunEventSequenceGenerator {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly knex: Knex,
    @inject(CoreTypes.MetricsService) @optional() private readonly metrics?: MetricsService,
  ) {}

  async initialize(runId: string, initialSequence = 0): Promise<void> {
    const maximum = this.knex.client.config.client === 'pg' ? 'GREATEST' : 'MAX';

    await this.knex('run_event_sequences')
      .insert({ runId, lastSequence: initialSequence })
      .onConflict('runId')
      .merge({
        lastSequence: this.knex.raw(`${maximum}(??, excluded.??)`, [
          'run_event_sequences.lastSequence', 'lastSequence',
        ]),
      });
  }

  async next(runId: string): Promise<number> {
    // Allocation commits before publication/append, so an outstanding event's
    // identity also survives a Redis reset or replacement allocator process.
    try {
      const [row] = await this.knex('run_event_sequences')
        .insert({ runId, lastSequence: 1 })
        .onConflict('runId')
        .merge({ lastSequence: this.knex.raw('?? + 1', ['run_event_sequences.lastSequence']) })
        .returning<{ lastSequence: number }[]>('lastSequence');

      this.metrics?.incrementCounter('run_sequence_allocations_total');

      return row.lastSequence;
    } catch (error) {
      this.metrics?.incrementCounter('run_sequence_allocation_failures_total');

      throw error;
    }
  }

  async clear(_runId: string): Promise<void> {
    // Terminal replay and late cancellation must not reuse event identities.
    // The Run foreign key removes this small high-water row with its owner.
  }
}
