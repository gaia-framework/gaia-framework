import { markWorkspaceGuiControlBeforeSend } from '../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import type { Knex } from 'knex';
import type { WorkspaceExecutionProfiles } from '../../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import { usesWorkspaceGuiActivities } from '../../../domain/policies/WorkspaceExecutionProfileRegistry.js';
import { hasWorkspaceExecutionExpired, type WorkspaceRun } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { assertGuiControl, assertGuiControlTransition, sameGuiBinding, WorkspaceGuiControlError, type WorkspaceGuiBinding,
  type WorkspaceGuiControl } from '../../../domain/models/WorkspaceGuiControl.js';
import type { WorkspaceGuiControlRepository } from '../../../domain/ports/repositories/WorkspaceGuiControlRepository.js';

import { journaledWorkspaceGuiActivities, mayLeaveWorkspaceEffects, type WorkspaceGuiActivity } from '../../../../../shared/domain/models/workspaces/WorkspaceGuiActivity.js';

const activities = 'workspace_gui_activities';
const table = 'workspace_gui_controls';
interface ControlRow extends WorkspaceGuiBinding { revision: number; document: unknown }

/** Lock the owning workspace before its GUI row, matching durable lifecycle ownership. */
export class KnexWorkspaceGuiControlRepository implements WorkspaceGuiControlRepository {
  constructor(private readonly knex: Knex, private readonly profiles: Pick<WorkspaceExecutionProfiles, 'resolvePlacement'>) {}

  async find(binding: WorkspaceGuiBinding): Promise<WorkspaceGuiControl | null> {
    const row: ControlRow | undefined = await this.knex(table).where(binding).first();
    return row ? readControl(row) : null;
  }

  async beginActivity(binding: WorkspaceGuiBinding, activity: WorkspaceGuiActivity): Promise<boolean> {
    this.assertDialect();
    return this.knex.transaction(async transaction => {
      const active = await this.lockActiveWorkspace(transaction, binding);
      if (!active) throw new WorkspaceGuiControlError('authority_unavailable');
      if (!usesWorkspaceGuiActivities(active, this.profiles)) return false;
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(activity.operationId) || !/^[a-z][a-z0-9_]{0,63}$/.test(activity.action)
        || !/^[a-f0-9]{64}$/.test(activity.requestHash)) throw new WorkspaceGuiControlError('invalid_control');
      const state = await this.currentControl(transaction, active, binding);
      if (state) {
        const control = readControl(state);
        if (!sameGuiBinding(control.binding, binding)) throw new WorkspaceGuiControlError('control_conflict');
        if (control.controller.kind === 'human') throw markWorkspaceGuiControlBeforeSend(new WorkspaceGuiControlError('control_conflict'));
      }
      const key = { workspaceId: binding.workspaceId, generation: binding.generation, operationId: activity.operationId };
      const existing = await transaction(activities).where(key).first();
      if (existing) {
        if (existing.action !== activity.action || existing.requestHash !== activity.requestHash) throw new WorkspaceGuiControlError('control_conflict');
        return true;
      }
      await transaction(activities).insert({ ...key, action: activity.action, requestHash: activity.requestHash });
      return true;
    });
  }

  async findUnsettledJournalActivity(binding: WorkspaceGuiBinding): Promise<WorkspaceGuiActivity | undefined> {
    return this.knex(activities).select('operationId', 'action', 'requestHash')
      .where({ workspaceId: binding.workspaceId, generation: binding.generation })
      .whereIn('action', journaledWorkspaceGuiActivities).orderBy('operationId').first();
  }

  async settleActivity(binding: WorkspaceGuiBinding, activity: WorkspaceGuiActivity): Promise<void> {
    if (mayLeaveWorkspaceEffects(activity.action)) throw new WorkspaceGuiControlError('uncontained_activity');
    await this.knex.transaction(async transaction => {
      if (!await this.lockActiveWorkspace(transaction, binding)) throw new WorkspaceGuiControlError('authority_unavailable');
      await transaction(activities).where({ workspaceId: binding.workspaceId, generation: binding.generation,
        operationId: activity.operationId, action: activity.action, requestHash: activity.requestHash }).delete();
    });
  }

  async compareAndSwap(expected: WorkspaceGuiControl | null, next: WorkspaceGuiControl): Promise<boolean> {
    assertGuiControl(next);
    if (expected) {
      assertGuiControlTransition(expected, next);
    } else if (next.revision !== 1 || next.epoch !== 1 || next.pendingInput) {
      throw new WorkspaceGuiControlError('invalid_control');
    }
    this.assertDialect();
    return this.knex.transaction(async transaction => {
      const active = await this.lockActiveWorkspace(transaction, next.binding);
      if (!active) return false;
      if (next.controller.kind === 'human' && (expected?.controller.kind !== 'human')
        && usesWorkspaceGuiActivities(active, this.profiles)) {
        const query = transaction(activities).where({ workspaceId: next.binding.workspaceId, generation: next.binding.generation });
        const held = await query.clone().select('action').first();
        if (held) throw new WorkspaceGuiControlError(mayLeaveWorkspaceEffects(held.action) ? 'uncontained_activity' : 'activity_unresolved');
      }
      const row = await this.currentControl(transaction, active, next.binding);
      if (!expected) {
        if (row) return false;
        await transaction(table).insert(writeControl(next));
        return true;
      }
      if (!row || !sameControl(readControl(row), expected)) return false;
      return await transaction(table).where({ ...expected.binding, revision: expected.revision })
        .update(writeControl(next)) === 1;
    });
  }

  private async currentControl(transaction: Knex.Transaction, active: WorkspaceRun, binding: WorkspaceGuiBinding): Promise<ControlRow | undefined> {
    const row: ControlRow | undefined = await transaction(table).where({ workspaceId: binding.workspaceId }).first();
    if (!row || sameGuiBinding(row, binding)) return row;
    const previous = readControl(row);
    const restarted = binding.generation === row.generation + 1;
    if (row.userId !== binding.userId || binding.generation <= row.generation || !active.computerId
      || (restarted && row.parentRunId !== binding.parentRunId)
      || previous.pendingInput || previous.controller.kind !== 'run' || !active.placement
      || !this.profiles.resolvePlacement(active.placement).machine) return row;

    // The workspace row is locked. A confirmed stop settles the old finish action only.
    const scope = { workspaceId: binding.workspaceId, userId: binding.userId, computerId: active.computerId, workspaceGeneration: row.generation };
    const operations = transaction('workspace_machine_operations').where(scope);
    const stops = operations.clone().where({ state: 'stopped', code: 'ok' })
      .whereRaw("?? ->> 'kind' = ?", ['operation', 'workspace.stop']);
    const pending = operations.clone().whereIn('state', ['prepared', 'accepted', 'outcome_unknown']);

    // Retained workspaces can carry the same unfinished read-only poll as an in-Run restart.
    // Require signed stop and successor receipts before disregarding any such poll.
    const preparedObservation = () => operations.clone().where({ state: 'prepared' })
      .whereRaw("?? ->> 'kind' = ?", ['operation', 'workspace.observe']);

    if (restarted || await preparedObservation().first('id')) {
      const stop = await stops.orderBy('updatedAt', 'desc').first('machineId', 'assignmentGeneration', 'updatedAt');
      if (!stop) return row;
      const assignment = { machineId: stop.machineId, assignmentGeneration: stop.assignmentGeneration };
      const successor = await transaction('workspace_machine_operations').where({ ...scope, ...assignment,
        workspaceGeneration: binding.generation, state: 'running', code: 'ok' })
        .whereRaw("?? ->> 'kind' = ?", ['operation', 'workspace.ensure']).where('createdAt', '>', stop.updatedAt).first('id');
      if (!successor) return row;

      const laterWriter = await operations.clone().where('updatedAt', '>', stop.updatedAt)
        .whereRaw("coalesce(?? ->> 'kind', '') <> ?", ['operation', 'workspace.observe']).first('id');
      if (laterWriter) return row;

      // A prepared status observation cannot send desktop input. Only disregard observations
      // of this assignment recorded before the stop. Keep every uncertain writer fenced.
      pending.whereNotIn('id', preparedObservation().select('id')
        .where(assignment).where('createdAt', '<=', stop.updatedAt));
    } else if (!await stops.first('id')) {
      return row;
    }
    if (await pending.first('id')) return row;
    const unsettled = await transaction(activities).where({ workspaceId: row.workspaceId, generation: row.generation })
      .whereNot('action', 'workspace_finish').first('operationId');
    if (unsettled) return row;
    await transaction(table).where({ ...previous.binding, revision: previous.revision }).delete();
    return undefined;
  }

  private assertDialect(): void {
    if (!['pg', 'better-sqlite3', 'sqlite3'].includes(String(this.knex.client.config.client))) {
      throw new WorkspaceGuiControlError('authority_unavailable');
    }
  }

  private async lockActiveWorkspace(transaction: Knex.Transaction, binding: WorkspaceGuiBinding): Promise<WorkspaceRun | null> {
    const query = transaction<WorkspaceRun>('workspace_runs').where({ id: binding.workspaceId, userId: binding.userId,
      parentRunId: binding.parentRunId, generation: binding.generation, status: 'running', durable: true, gui: true });
    if (this.knex.client.config.client === 'pg') query.forUpdate();
    const row = await query.first();
    if (!row) return null;
    const run = { ...row, createdAt: date(row.createdAt), ...(row.expiresAt !== null && row.expiresAt !== undefined ? { expiresAt: date(row.expiresAt) } : {}) };

    return Number.isFinite(run.createdAt.getTime()) && (!run.expiresAt || Number.isFinite(run.expiresAt.getTime()))
      && !hasWorkspaceExecutionExpired(run) ? { ...run, placement: typeof row.placement === 'string' ? JSON.parse(row.placement) : row.placement } : null;
  }
}

function writeControl(control: WorkspaceGuiControl) {
  return { ...control.binding, revision: control.revision, document: JSON.stringify(control) };
}

function readControl(row: ControlRow): WorkspaceGuiControl {
  const control = (typeof row.document === 'string' ? JSON.parse(row.document) : row.document) as WorkspaceGuiControl;
  assertGuiControl(control);
  if (!sameGuiBinding(row, control.binding) || row.revision !== control.revision) throw new WorkspaceGuiControlError('invalid_control');
  return control;
}

function sameControl(one: WorkspaceGuiControl, two: WorkspaceGuiControl): boolean {
  // Both snapshots are validated; compare every persisted field without relying on JSON key order.
  const fields = (control: WorkspaceGuiControl) => [control.binding.workspaceId, control.binding.userId,
    control.binding.parentRunId, control.binding.generation, control.revision, control.epoch,
    control.controller.kind, control.controller.kind === 'human' ? control.controller.sessionId : control.controller.runId,
    control.pendingInput?.commandId, control.pendingInput?.requestHash, control.pendingInput?.action, control.pendingInput?.epoch];
  return JSON.stringify(fields(one)) === JSON.stringify(fields(two));
}

function date(value: unknown): Date {
  if (value instanceof Date) return new Date(value.getTime());
  return new Date(typeof value === 'number' || typeof value === 'string' ? value : Number.NaN);
}
