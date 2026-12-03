import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { RunEventDao } from '../RunEventDao.js';
import { RunEvent } from '../../../../domain/models/runs/RunEvent.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../di/types.js';
import { assertNoResolvedMediaForPersistence } from '../../../../domain/services/media/DurableMediaGuard.js';
import type { MediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';

@injectable()
export class KnexRunEventDao implements RunEventDao {
  private readonly terminalStatuses = ["completed", "failed", "cancelled"];
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(CoreTypes.MediaReferenceRecorder)
    private readonly mediaReferenceRecorder: MediaReferenceRecorder,
  ) {
    this.knexClient = knexClient;
  }

  async findById(runId: string, eventId: string): Promise<RunEvent | null> {
    const row = await this.knexClient('run_events').where({ runId, id: eventId }).first();
    return row ? this.fromPersistenceRow(row as RunEvent) : null;
  }

  async append(event: RunEvent): Promise<void> {
    assertNoResolvedMediaForPersistence(event.payload);

    // A single insert is already atomic when there are no media references to attach.
    if (this.mediaReferenceRecorder.hasReferences?.('run_event', event.payload) === false) {
      await this.knexClient('run_events').insert(this.toPersistenceRow(event));
      return;
    }

    await this.knexClient.transaction(async trx => {
      await trx('run_events').insert(this.toPersistenceRow(event));
      await this.mediaReferenceRecorder.addReferences(trx, 'run_event', event.id, event.payload);
    });
  }

  async appendMany(events: RunEvent[]): Promise<void> {
    if (events.length === 0) {
      return;
    }
    events.forEach((event) => assertNoResolvedMediaForPersistence(event.payload));

    await this.knexClient.transaction(async trx => {
      await trx.batchInsert('run_events', events.map(event => this.toPersistenceRow(event)), 100);
      for (const event of events) {
        await this.mediaReferenceRecorder.addReferences(trx, 'run_event', event.id, event.payload);
      }
    });
  }

  async getLatestSequence(runId: string): Promise<number> {
    const row = await this.knexClient('run_events').where({ runId }).max({ sequence: 'sequence' }).first();

    return Number(row?.sequence ?? 0);
  }

  async list(runId: string, afterSequence?: number): Promise<RunEvent[]> {
    let query = this.knexClient('run_events').where({ runId });
    if (afterSequence) {
      query = query.andWhere('sequence', '>', afterSequence);
    }
    const rows = await query.orderBy('sequence');
    return rows.map(row => this.fromPersistenceRow(row));
  }

  async deleteTerminalRunEventsOlderThan(
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    if (limit <= 0) {
      this.loggerService.debug("[KnexRunEventDao] Skipping terminal run event prune because limit is non-positive", {
        cutoff: cutoff.toISOString(),
        limit,
      });
      return 0;
    }

    const rows = await this.knexClient("run_events as e")
      .join("runs as r", "r.id", "e.runId")
      .whereIn("r.status", this.terminalStatuses)
      .andWhere((builder: any) => {
        builder
          .where("r.completedAt", "<=", cutoff)
          .orWhere((nested: any) => {
            nested.whereNull("r.completedAt").andWhere("r.updatedAt", "<=", cutoff);
          });
      })
      .orderBy("e.createdAt", "asc")
      .limit(limit)
      .select("e.id");

    const eventIds = rows.map((row: { id: string }) => row.id);

    if (eventIds.length === 0) {
      this.loggerService.debug("[KnexRunEventDao] No terminal run events eligible for pruning", {
        cutoff: cutoff.toISOString(),
        limit,
      });
      return 0;
    }

    await this.knexClient.transaction(async trx => {
      for (const eventId of eventIds) {
        await this.mediaReferenceRecorder.deleteReferences(trx, 'run_event', eventId);
      }
      await trx("run_events").whereIn("id", eventIds).delete();
    });

    this.loggerService.debug("[KnexRunEventDao] Pruned terminal run events", {
      cutoff: cutoff.toISOString(),
      limit,
      deletedCount: eventIds.length,
      eventIds,
    });

    return eventIds.length;
  }

  private toPersistenceRow(event: RunEvent): RunEvent | Omit<RunEvent, 'payload'> & { payload: string } {
    if (this.knexClient.client.config.client === 'pg') {
      return event;
    }

    return {
      ...event,
      payload: JSON.stringify(event.payload),
    };
  }

  private fromPersistenceRow(row: RunEvent): RunEvent {
    if (this.knexClient.client.config.client === 'pg' || typeof row.payload !== 'string') {
      return row;
    }

    return {
      ...row,
      payload: JSON.parse(row.payload),
    };
  }
}
