import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { v4 as uuidv4 } from "uuid";
import { WorkspaceRunDao } from "../WorkspaceRunDao.js";
import { canTransitionWorkspaceRun, WorkspaceArtifact, WorkspaceRun, WorkspaceRunPage, WorkspaceRunPageOptions, WorkspaceRunStatus } from "../../../../../../shared/domain/models/workspaces/WorkspaceRun.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";
import type { MediaReferenceRecorder } from '../../../../../../core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { ComputerLifecycleError } from '../../../../domain/errors/ComputerLifecycleError.js';
import { computerPageLimit } from '../../../../domain/policies/computerPageLimit.js';
import type { WorkspaceExecutionPlacement } from '../../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

const TERMINAL_STATUSES = ["completed", "failed", "cancelled", "timeout", "retained", "deleting", "deleted"];
@injectable()
export class KnexWorkspaceRunDao implements WorkspaceRunDao {
  private readonly knex: Knex;

  constructor(
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(CoreTypes.MediaReferenceRecorder) private readonly mediaReferenceRecorder: MediaReferenceRecorder,
  ) {
    this.knex = knexClient;
  }

  async create(run: Omit<WorkspaceRun, 'createdAt' | 'startedAt' | 'finishedAt'>): Promise<WorkspaceRun> {
    const now = new Date();
    const id = run.id ?? uuidv4();
    const data = { ...run, id, createdAt: now };
    if (data.computerId) {
      await this.knex.transaction(async transaction => {
        const query = transaction('workspace_computers').where({ id: data.computerId, userId: data.userId, status: 'ready' });
        if (this.knex.client.config.client === 'pg') query.forUpdate();
        const computer: { placement: string | WorkspaceExecutionPlacement } | undefined = await query.first('placement');
        if (!computer) throw new ComputerLifecycleError('computer_conflict', 'Computer is not accepting workspaces');
        const saved = typeof computer.placement === 'string' ? JSON.parse(computer.placement) as WorkspaceExecutionPlacement : computer.placement;
        if (!data.placement || saved.profileId !== data.placement.profileId || saved.profileRevision !== data.placement.profileRevision
          || saved.provider !== data.runnerProvider) {
          throw new ComputerLifecycleError('computer_conflict', 'Workspace placement does not match its Computer');
        }
        await transaction('workspace_runs').insert(this.toPersistence(data));
        if (data.durable && data.storageId && data.stateStorageId) {
          await transaction('workspace_storage_bindings').insert({ id, workspaceId: id, computerId: data.computerId,
            userId: data.userId, workspaceStorageRef: data.storageId, stateStorageRef: data.stateStorageId,
            status: 'allocated', createdAt: now, updatedAt: now });
        }
      });
    } else {
      await this.knex("workspace_runs").insert(this.toPersistence(data));
    }
    return { ...data };
  }

  async transitionStatus(
    id: string,
    expected: WorkspaceRunStatus[],
    status: WorkspaceRunStatus,
    updates?: Partial<WorkspaceRun>,
  ): Promise<WorkspaceRun | null> {
    if (expected.length === 0 || expected.some(current => !canTransitionWorkspaceRun(current, status))) {
      throw new Error(`Invalid workspace run transition to ${status}`);
    }
    const rows = await this.knex("workspace_runs")
      .where({ id })
      .whereIn("status", expected)
      .update(this.toPersistence({ status, ...updates, finishedAt: updates?.finishedAt ?? undefined }))
      .returning("*");
    return rows[0] ? this.toDomain(rows[0]) : null;
  }

  async findById(id: string): Promise<WorkspaceRun | null> {
    const row = await this.knex("workspace_runs").where({ id }).first();
    return row ? this.toDomain(row) : null;
  }

  async listForComputer(computerId: string, userId: string, options: WorkspaceRunPageOptions = {}): Promise<WorkspaceRunPage> {
    const limit = computerPageLimit(options.limit);
    const query = this.knex('workspace_runs').where({ computerId, userId }).whereNot('status', 'deleted');
    if (options.cursor) query.where('id', '>', options.cursor);

    const rows = await query.orderBy('id').limit(limit + 1);
    const workspaces = rows.slice(0, limit).map(row => this.toDomain(row));
    return { workspaces, nextCursor: rows.length > limit ? workspaces.at(-1)!.id : undefined };
  }

  async findByRunnerId(runnerId: string): Promise<WorkspaceRun | null> {
    const row = await this.knex("workspace_runs").where({ runnerId }).first();
    return row ? this.toDomain(row) : null;
  }

  async findActiveRunsByUserId(userId: string): Promise<WorkspaceRun[]> {
    const rows = await this.knex("workspace_runs")
      .where({ userId })
      .whereNotIn("status", TERMINAL_STATUSES);
    return rows.map(row => this.toDomain(row));
  }

  async findByParentRunId(parentRunId: string, userId: string): Promise<WorkspaceRun[]> {
    const rows = await this.knex('workspace_runs').where({ parentRunId, userId });
    return rows.map(row => this.toDomain(row));
  }

  async addArtifact(
    runId: string,
    userId: string,
    artifact: WorkspaceArtifact,
    limits: { maxFiles: number; maxTotalBytes: number },
  ): Promise<WorkspaceRun> {
    return this.knex.transaction(async transaction => {
      const query = transaction('workspace_runs').where({ id: runId, userId });
      if (transaction.client.config.client === 'pg') query.forUpdate();
      const row = await query.first();
      if (!row) throw new Error('Workspace run not found');
      const run = this.toDomain(row);
      if (TERMINAL_STATUSES.includes(run.status)) throw new Error('Workspace run is no longer active');
      if (artifact.lastPublishedForRunId !== run.parentRunId && (run.durable || artifact.lastPublishedForRunId !== undefined)) {
        throw new Error('Workspace artifact publication authority changed');
      }
      const artifacts = run.outputs?.artifacts ?? [];
      const duplicate = artifacts.find(existing =>
        existing.path === artifact.path && existing.contentHash === artifact.contentHash,
      );
      if (duplicate) {
        if (duplicate.lastPublishedForRunId === artifact.lastPublishedForRunId) return run;
        const outputs = { artifacts: artifacts.map(existing => existing === duplicate
          ? { ...existing, lastPublishedForRunId: artifact.lastPublishedForRunId } : existing) };
        await transaction('workspace_runs').where({ id: runId }).update({ outputs: JSON.stringify(outputs) });
        return { ...run, outputs };
      }
      if (artifacts.some(existing => existing.path === artifact.path)) {
        throw new Error('Workspace artifact path already contains different content');
      }
      const totalBytes = artifacts.reduce((sum, existing) => sum + existing.fileSize, 0);
      if (artifacts.length >= limits.maxFiles || totalBytes + artifact.fileSize > limits.maxTotalBytes) {
        throw new Error('Workspace artifact quota exceeded');
      }
      const outputs = { artifacts: [...artifacts, artifact] };
      await transaction('workspace_runs').where({ id: runId }).update({ outputs: JSON.stringify(outputs) });
      await this.mediaReferenceRecorder.replaceReferences(
        transaction,
        'workspace_run',
        runId,
        outputs,
      );
      return { ...run, outputs };
    });
  }

  private toPersistence(run: Partial<WorkspaceRun>): Record<string, unknown> {
    const { storageProvisioned: _observation, ...persisted } = run;
    return {
      ...persisted,
      ...(run.metadata === undefined ? {} : { metadata: JSON.stringify(run.metadata) }),
      ...(run.outputs === undefined ? {} : { outputs: JSON.stringify(run.outputs) }),
      ...(run.placement === undefined ? {} : { placement: JSON.stringify(run.placement) }),
    };
  }

  private toDomain(row: any): WorkspaceRun {
    const { renewalTokenHash: _renewalTokenHash, lifecycleLeaseOwner: _leaseOwner, poolStoragePrepared: _poolStoragePrepared,
      lifecycleLeaseExpiresAt: _leaseExpiresAt, ...publicRow } = row;
    return {
      ...publicRow,
      ...(row.runnerProvider === 'kubernetes' && { storageProvisioned: Boolean(_poolStoragePrepared) && row.status !== 'deleted' }),
      durable: Boolean(row.durable),
      gui: Boolean(row.gui),
      lastActivityAt: row.lastActivityAt ? new Date(row.lastActivityAt) : undefined,
      metadata: this.parseJson(row.metadata),
      outputs: this.parseJson(row.outputs),
      placement: this.parseJson(row.placement) ?? undefined,
      computerId: row.computerId ?? undefined,
      createdAt: new Date(row.createdAt),
      startedAt: row.startedAt ? new Date(row.startedAt) : undefined,
      finishedAt: row.finishedAt ? new Date(row.finishedAt) : undefined,
      expiresAt: row.expiresAt ? new Date(row.expiresAt) : undefined,
    };
  }

  private parseJson(value: unknown): any {
    if (typeof value !== "string") return value;
    return JSON.parse(value);
  }
}
