import { runVersions } from './RunVersions.js';
import { inject, injectable, optional } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { Knex } from "knex";
import {
  PersistedStartRunInput,
  RecoverableRunExecution,
  RunRecoveryCursor,
  RunExecutionSnapshot,
} from "../../../../domain/models/runs/RunExecutionSnapshot.js";
import { Run } from "../../../../domain/models/runs/Run.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { RunExecutionSnapshotDao } from "../RunExecutionSnapshotDao.js";
import { StartRunInput } from "../../../../domain/services/runs/RunEngine.js";
import CoreTypes from "../../../di/types.js";
import { assertNoResolvedMediaForPersistence } from "../../../../domain/services/media/DurableMediaGuard.js";
import type { MediaReferenceRecorder } from "../../repositories/media/KnexMediaReferenceRecorder.js";

interface SnapshotRow {
  runId: string;
  payload: string | PersistedStartRunInput;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface RecoverableRunRow extends Run {
  snapshotPayload: string | PersistedStartRunInput;
  leaseOwnerId?: string | null;
  leaseExpiresAt?: Date | string | null;
}

interface SnapshotDeleteRow {
  runId: string;
}

@injectable()
export class KnexRunExecutionSnapshotDao implements RunExecutionSnapshotDao {
  private readonly knexClient: Knex;
  private readonly captureVersions: boolean;

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(CoreTypes.MediaReferenceRecorder)
    private readonly mediaReferenceRecorder: MediaReferenceRecorder,
    @inject(CoreTypes.ConfigService) @optional() config?: ConfigService,
  ) {
    this.knexClient = knexClient;
    this.captureVersions = config?.getOptionalBoolean("observability.runDiagnostics.enabled") ?? true;
  }

  async save(
    runId: string,
    input: Omit<StartRunInput, "executionControl">,
  ): Promise<void> {
    assertNoResolvedMediaForPersistence(input);
    const now = new Date();
    const payload = JSON.stringify(input);
    const inspectionVersions = this.captureVersions ? JSON.stringify(runVersions(input)) : null;

    await this.knexClient.transaction(async trx => {
      await trx("run_execution_snapshots")
        // A re-save during recovery must not replace the original revision markers.
        .insert({ runId, payload, inspectionVersions, createdAt: now, updatedAt: now })
        .onConflict("runId")
        .merge({ payload, updatedAt: now });
      await this.mediaReferenceRecorder.replaceReferences(trx, 'run_snapshot', runId, input);
    });

    this.loggerService.debug("[KnexRunExecutionSnapshotDao] Snapshot upserted", {
      runId,
      trimmedMessageCount: input.trimmedMessageHistory.length,
      updatedAt: now.toISOString(),
    });
  }

  async getByRunId(runId: string): Promise<RunExecutionSnapshot | null> {
    const row = (await this.knexClient("run_execution_snapshots")
      .where({ runId })
      .first()) as SnapshotRow | undefined;

    if (!row) {
      this.loggerService.debug("[KnexRunExecutionSnapshotDao] Snapshot not found", {
        runId,
      });
      return null;
    }

    this.loggerService.debug("[KnexRunExecutionSnapshotDao] Snapshot loaded", {
      runId,
    });

    return {
      runId: row.runId,
      input: this.deserializeInput(row.payload),
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  async deleteByRunId(runId: string): Promise<void> {
    await this.knexClient.transaction(async trx => {
      await this.mediaReferenceRecorder.deleteReferences(trx, "run_snapshot", runId);
      await trx("run_execution_snapshots").where({ runId }).delete();
    });
  }

  async listRecoverableRuns(
    asOf: Date,
    limit: number,
    after?: RunRecoveryCursor,
    scope?: 'delegated',
  ): Promise<RecoverableRunExecution[]> {
    const query = this.knexClient("runs as r")
      .join("run_execution_snapshots as s", "s.runId", "r.id")
      .leftJoin("run_processing_leases as l", "l.runId", "r.id")
      .whereIn("r.status", ["queued", "running"])
      .andWhere(builder => builder.whereNull('r.statusDetail').orWhereNot('r.statusDetail', 'waiting_for_budget').orWhereNotNull('r.cancelRequestedAt'))
      .andWhere(builder => builder.whereNull('r.statusDetail').orWhereNot('r.statusDetail', 'queued_subagent'))
      .andWhere(builder => builder.whereNull('r.statusDetail')
        .orWhereNot('r.statusDetail', 'waiting_for_subagents')
        .orWhereNotNull('r.cancelRequestedAt')
        .orWhere(this.expiredDurableDeadline(asOf))
        .orWhereExists(this.readySubagentWait()))
      .andWhere((builder) => {
        builder.whereNull("l.runId").orWhere("l.expiresAt", "<=", asOf);
      })
      .modify(query => {
        if (after) {
          query.andWhere(cursor => {
            cursor.where('r.updatedAt', '>', after.updatedAt)
              .orWhere(tied => tied.where('r.updatedAt', after.updatedAt).andWhere('r.id', '>', after.runId));
          });
        }
      })
      .orderBy("r.updatedAt", "asc")
      .orderBy("r.id", "asc")
      .limit(limit);

    if (scope === 'delegated') this.restrictStandaloneDelegatedRecovery(query, asOf);

    const rows = (await query
      .select(
        "r.*",
        "s.payload as snapshotPayload",
        "l.ownerId as leaseOwnerId",
        "l.expiresAt as leaseExpiresAt",
      )) as RecoverableRunRow[];

    this.loggerService.debug("[KnexRunExecutionSnapshotDao] Recoverable runs loaded", {
      asOf: asOf.toISOString(),
      limit,
      count: rows.length,
    });

    return rows.map((row) => ({
      run: this.mapRun(row),
      input: this.deserializeInput(row.snapshotPayload),
      leaseOwnerId: row.leaseOwnerId ?? null,
      leaseExpiresAt: row.leaseExpiresAt ? new Date(row.leaseExpiresAt) : null,
    }));
  }

  private restrictStandaloneDelegatedRecovery(query: Knex.QueryBuilder, asOf: Date): void {
    const enabled = (field: string) => this.knexClient.client.config.client === 'pg'
      ? this.knexClient.raw('(??::jsonb ->> ?) = ?', ['s.payload', field, 'true'])
      : this.knexClient.raw('json_extract(??, ?) = ?', ['s.payload', `$.${field}`, 1]);
    // Filter before LIMIT: unrelated Runs and parked waits cannot monopolize every recovery batch.
    query.where(builder => builder.where(enabled('subagentCoordination')).orWhere(enabled('subagentBudget')))
      .where(builder => builder.whereNotNull('r.cancelRequestedAt').orWhereNull('r.statusDetail')
        .orWhereNotIn('r.statusDetail', ['waiting_for_subagents', 'waiting_for_approval', 'waiting_for_voice_context', 'waiting_for_recovery'])
        .orWhere(this.expiredDurableDeadline(asOf)));
  }

  private expiredDurableDeadline(asOf: Date): Knex.Raw {
    // Resolved deadlines are normalized ISO strings. An absent deadline stays unlimited.
    return this.knexClient.client.config.client === 'pg'
      ? this.knexClient.raw("((??::jsonb #>> '{execution,durable}') = ? AND (??::jsonb #>> '{execution,deadlineAt}') <= ?)",
        ['s.payload', 'true', 's.payload', asOf.toISOString()])
      : this.knexClient.raw("(json_extract(??, '$.execution.durable') = ? AND json_extract(??, '$.execution.deadlineAt') <= ?)",
        ['s.payload', 1, 's.payload', asOf.toISOString()]);
  }

  private readySubagentWait(): Knex.QueryBuilder {
    const unfinishedChildren = this.knexClient('subagent_wait_runs as d')
      .leftJoin('runs as child', 'child.id', 'd.childRunId')
      .whereRaw('?? = ??', ['d.parentRunId', 'w.parentRunId'])
      .where(builder => builder.whereNull('child.id')
        .orWhereNotIn('child.status', ['completed', 'failed', 'cancelled'])
        .orWhereRaw('?? <> ??', ['child.userId', 'r.userId']));

    const pendingReports = this.knexClient('subagent_reports as p')
      .join('subagent_wait_runs as d', join => join.on('d.childRunId', 'p.childRunId').andOn('d.parentRunId', 'p.parentRunId'))
      .join('runs as child', 'child.id', 'p.childRunId')
      .whereRaw('?? = ??', ['p.parentRunId', 'w.parentRunId'])
      .whereRaw('?? = ??', ['p.userId', 'r.userId'])
      .whereRaw('?? = ??', ['child.userId', 'r.userId'])
      .whereNull('p.deliveredBy');

    return this.knexClient('subagent_waits as w')
      .select(this.knexClient.raw('1'))
      .whereRaw('?? = ??', ['w.parentRunId', 'r.id'])
      .whereRaw('?? = ??', ['w.userId', 'r.userId'])
      .where(builder => builder.whereNotExists(unfinishedChildren).orWhereExists(pendingReports));
  }

  async deleteTerminalSnapshotsOlderThan(
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    if (limit <= 0) {
      this.loggerService.debug(
        "[KnexRunExecutionSnapshotDao] Skipping terminal snapshot prune because limit is non-positive",
        {
          cutoff: cutoff.toISOString(),
          limit,
        },
      );
      return 0;
    }

    const rows = (await this.knexClient("run_execution_snapshots as s")
      .join("runs as r", "r.id", "s.runId")
      .whereIn("r.status", ["completed", "failed", "cancelled"])
      .andWhere((builder) => {
        builder
          .where("r.completedAt", "<=", cutoff)
          .orWhere((nested) => {
            nested.whereNull("r.completedAt").andWhere("r.updatedAt", "<=", cutoff);
          });
      })
      .orderBy("s.updatedAt", "asc")
      .limit(limit)
      .select("s.runId")) as SnapshotDeleteRow[];

    const runIds = rows.map((row) => row.runId);

    if (runIds.length === 0) {
      this.loggerService.debug(
        "[KnexRunExecutionSnapshotDao] No terminal run execution snapshots eligible for pruning",
        {
          cutoff: cutoff.toISOString(),
          limit,
        },
      );
      return 0;
    }

    await this.knexClient.transaction(async trx => {
      for (const runId of runIds) {
        await this.mediaReferenceRecorder.deleteReferences(trx, 'run_snapshot', runId);
      }
      await trx("run_execution_snapshots").whereIn("runId", runIds).delete();
    });

    this.loggerService.debug(
      "[KnexRunExecutionSnapshotDao] Pruned terminal run execution snapshots",
      {
        cutoff: cutoff.toISOString(),
        deletedCount: runIds.length,
      },
    );

    return runIds.length;
  }

  private deserializeInput(
    payload: string | PersistedStartRunInput,
  ): PersistedStartRunInput {
    const parsed =
      typeof payload === "string"
        ? (JSON.parse(payload) as PersistedStartRunInput)
        : payload;

    return {
      ...parsed,
      trimmedMessageHistory: Array.isArray(parsed.trimmedMessageHistory)
        ? parsed.trimmedMessageHistory.map((message) => ({
            ...message,
            timestamp: message.timestamp ? new Date(message.timestamp) : message.timestamp,
          }))
        : [],
    };
  }

  private mapRun(row: RecoverableRunRow): Run {
    return {
      id: row.id,
      conversationId: row.conversationId,
      triggerMessageId: row.triggerMessageId,
      userId: row.userId,
      status: row.status,
      statusDetail: row.statusDetail,
      cancelRequestedAt: row.cancelRequestedAt
        ? new Date(row.cancelRequestedAt)
        : undefined,
      engineType: row.engineType,
      engineExecutionId: row.engineExecutionId,
      resultMessageId: row.resultMessageId,
      errorMessage: row.errorMessage,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
      completedAt: row.completedAt ? new Date(row.completedAt) : undefined,
    };
  }
}
